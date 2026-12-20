/**
 * dsh-hold-to-talk · host 半身
 *
 * 职责:
 *  1. 注册 HTTP 路由(浏览器半身通过它上传 PCM、查询模型状态、取配置)
 *  2. 管理本地 SenseVoice 识别引擎(懒加载 + worker 线程,避免阻塞宿主事件循环)
 *  3. 首次使用按需下载模型(hf-mirror,断点续传,带进度)
 *  4. 维护每个"长按会话"的音频缓冲:实时预览只解码尾部滑动窗口,松手定稿用完整音频
 *
 * 路由:
 *   POST /dsh-hold-to-talk/asr?mode=interim|final|drop&hold=<id>  body = 小端 f32 PCM
 *   GET  /dsh-hold-to-talk/health[?prepare=1]
 *   GET  /dsh-hold-to-talk/config
 */
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { DEFAULT_MIRROR, ensureModels, modelsReady, modelPaths } from "./model-cache.js";
import { cloudInfo, cloudReady, transcribeCloud } from "./cloud-provider.js";

export const name = "dsh-hold-to-talk";

const NS = "dsh-hold-to-talk";
const ROUTE = "/dsh-hold-to-talk";
const SAMPLE_RATE = 16000;
/** 单次上传上限:60 秒 @16k f32 ≈ 3.8MB,留足余量 */
const MAX_BODY_BYTES = 64 * 1024 * 1024;
/** 长按会话缓冲的存活时间(客户端异常退出后的兜底清理) */
const MAX_HOLD_AGE_MS = 5 * 60 * 1000;
const MAX_HOLDS = 8;
/** 太短的音频不值得解码 */
const MIN_DECODE_SAMPLES = Math.round(SAMPLE_RATE * 0.2);

export const DEFAULT_CONFIG = {
  enabled: true,
  holdThresholdMs: 400,
  cancelSlidePx: 60,
  // 实测(原生引擎 RTF≈0.15):6 秒窗口解码约 0.9 秒,1.5 秒一轮留足余量。
  // 原定 900ms/12s 在 WASM 单线程下要 4.4 秒一轮,预览会拖到 4 秒以上,已按实测调宽。
  interimIntervalMs: 1500,
  minHoldMs: 250,
  maxHoldMs: 60000,
  maxWindowSec: 6,
  autoSend: false,
  language: "auto",
  useItn: true,
  numThreads: 2,
  mirror: DEFAULT_MIRROR,
  modelDir: "",
  // ---- 识别来源：双优先级，每一路可有自己的模型配置 ----
  // 优先第一选择，第一不可用/失败才用第二。none = 不设置第二选择。
  primaryProvider: "local",
  secondaryProvider: "none",

  // 本地模型（两路各自可选；目前只有 SenseVoice）
  primaryLocalModel: "sensevoice",
  secondaryLocalModel: "sensevoice",
  // 自定义本地模型：目录里要同时有 model.onnx(或 model.int8.onnx) 和 tokens.txt
  primaryLocalModelDir: "",
  secondaryLocalModelDir: "",

  // 云端参数（两路各自独立，可以接不同的厂商）
  primaryCloudEndpoint: "",
  primaryCloudModel: "",
  primaryCloudApiKey: "",
  secondaryCloudEndpoint: "",
  secondaryCloudModel: "",
  secondaryCloudApiKey: "",

  // 兼容旧字段
  provider: "local",
  cloudEndpoint: "",
  cloudApiKey: "",
  cloudModel: "sensevoice",
  cloudTimeoutMs: 20000,
  // hold = 按住说话（默认）；toggle = 点一下开始、再点一下结束
  gestureMode: "hold",
};

/** ---------- 小工具 ---------- */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * 廉价防护:自定义路由不在 `/api` 的浏览器信任栅栏后面,这里自己挡一下跨站请求
 * (DNS rebinding / 恶意页面直接 POST)。同源 fetch 的 sec-fetch-site 是 same-origin,
 * 用户直接在地址栏打开是 none;两者都放行。
 */
function crossSite(req) {
  const site = req.headers["sec-fetch-site"];
  return typeof site === "string" && site !== "same-origin" && site !== "none";
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** 小端 f32 裸字节 → Float32Array(x86/arm 都是小端,直接视图即可) */
function toFloat32(buf) {
  const usable = buf.byteLength - (buf.byteLength % 4);
  if (usable <= 0) return new Float32Array(0);
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + usable));
}

function concatChunks(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** ---------- 插件 ---------- */

export function apply(ctx, entryConfig) {
  // 配置来源 = 插件条目 config(即 cordis.patch.yml 里 insert[].config)。
  // 界面改配置走 POST /dsh-hold-to-talk/config -> configEditor.edit()，
  // 由它安全写回 profile(保留注释与其它插件内容)，然后同步刷新内存。
  let config = { ...DEFAULT_CONFIG, ...(entryConfig || {}) };

  const state = {
    model: { status: "idle", progress: 0, file: "", error: null, dir: modelsDirSafe() },
    engine: { ready: false, error: null },
    holds: new Map(),
  };

  /**
   * 判断 DSH 是否登录了 DeepSeek 账号。
   *
   * 注意：登录态**不能**直接拿来调 ASR —— 官方 ASR 要的是 API Key（Bearer），
   * 账号登录给的是会话凭据，两者不是一回事。这里只用来在界面上如实提示用户
   * "你登录了，但云端识别仍需要单独填 API Key"，避免他以为登录了就能直接用。
   */
  async function accountStatus() {
    let account = null;
    try {
      account = typeof ctx.get === "function" ? ctx.get("deepseekAccount") : null;
    } catch {
      account = null;
    }
    if (!account) return { available: false, signedIn: false, reason: "当前 DSH 没有账号服务" };
    let state = null;
    try {
      state = typeof account.getState === "function" ? account.getState() : null;
    } catch {
      state = null;
    }
    const userId = (state && (state.userId || (state.profile && state.profile.userId))) || null;
    return {
      available: true,
      signedIn: Boolean(userId),
      userId: userId || null,
    };
  }

  /**
   * 把界面提交的配置写进 profile 的 cordis.patch.yml。
   *
   * 用 configEditor 而不是自己改文件：它会保留其它插件的行与注释、校验候选值、
   * 并与其它 profile 变更串行化。写失败必须如实报错，不能假装保存成功。
   */
  async function savePluginConfig(patch) {
    const entry = ctx?.fiber?.entry;
    const editor = typeof ctx?.get === "function" ? ctx.get("configEditor") : undefined;

    if (entry === undefined || entry === null) {
      return { ok: false, error: "拿不到插件在配置里的条目，无法保存" };
    }
    if (editor === undefined || typeof editor.edit !== "function") {
      return { ok: false, error: "当前 profile 不支持保存插件配置" };
    }
    try {
      await editor.edit(entry, (current) => {
        const base = current !== null && typeof current === "object" ? current : {};
        return { ...base, ...patch };
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }

  function modelsDirSafe() {
    try {
      return modelPaths(config).dir;
    } catch {
      return "";
    }
  }

  function log(level, message) {
    try {
      const logger = ctx.logger;
      if (logger && typeof logger[level] === "function") logger[level](message);
    } catch {
      /* ignore */
    }
  }

  /** ---------- 识别引擎(worker 线程) ---------- */

  let worker = null;
  const pending = new Map();
  let nextId = 1;

  function spawnEngine(override) {
    if (worker && !override) return worker;
    const { modelPath, tokensPath } = override
      ? { modelPath: override.modelPath, tokensPath: override.tokensPath }
      : modelPaths(config);
    // 自定义模型每次换一套路径，就不能复用旧 worker，先收掉
    if (worker && override) {
      const old = worker;
      worker = null;
      old.removeAllListeners();
      old.terminate().catch(() => {});
    }
    worker = new Worker(new URL("./asr-worker.mjs", import.meta.url), {
      workerData: {
        modelPath,
        tokensPath,
        language: config.language,
        useItn: config.useItn,
        numThreads: config.numThreads,
      },
    });

    worker.on("message", (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "ready") {
        state.engine.ready = true;
        state.engine.error = null;
        log("info", `${NS}: 识别引擎就绪 (${path.basename(modelPath)})`);
        return;
      }
      const slot = pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      if (msg.type === "result") slot.resolve(msg);
      else slot.reject(new Error(msg.message || "worker 报错"));
    });

    worker.on("error", (err) => {
      const message = String((err && err.message) || err);
      state.engine.ready = false;
      state.engine.error = message;
      log("warn", `${NS}: 识别引擎异常:${message}`);
      for (const slot of pending.values()) slot.reject(new Error(message));
      pending.clear();
      worker = null;
    });

    worker.on("exit", () => {
      worker = null;
      state.engine.ready = false;
    });

    worker.postMessage({ type: "warmup", id: 0 });
    return worker;
  }

  /**
   * 本地识别。
   *
   * - localModel === "sensevoice"：用内置模型（默认路径，自动下载）。
   * - 其它名字：视为自定义模型，必须配合 localModelDir 指向一个目录，
   *   目录里要有 model.onnx / model.int8.onnx 之一，以及 tokens.txt。
   *   sherpa-onnx 的 SenseVoice 识别器就靠这两个文件，缺一不可。
   */
  function decodeLocal(samples, localModel, localModelDir) {
    const model = String(localModel || "sensevoice").trim();
    const dir = String(localModelDir || "").trim();

    let override = null;
    if (model !== "sensevoice") {
      if (!dir) {
        return Promise.reject(new Error(`本地模型「${model}」需要指定模型目录`));
      }
      const { modelPath, tokensPath } = resolveCustomModel(dir);
      if (!modelPath || !tokensPath) {
        return Promise.reject(
          new Error(
            `模型目录里找不到必要文件。需要：model.onnx（或 model.int8.onnx）+ tokens.txt\n目录：${dir}`,
          ),
        );
      }
      override = { modelPath, tokensPath };
    }

    return new Promise((resolve, reject) => {
      let target;
      try {
        target = spawnEngine(override);
      } catch (err) {
        reject(err);
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      const copy = samples.slice();
      target.postMessage({ type: "decode", id, samples: copy }, [copy.buffer]);
    });
  }

  /** 在给定目录里找 SenseVoice 需要的两个文件 */
  function resolveCustomModel(dir) {
    const exists = (p) => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    };
    const candidates = ["model.onnx", "model.int8.onnx"];
    let modelPath = null;
    for (const c of candidates) {
      const p = path.join(dir, c);
      if (exists(p)) {
        modelPath = p;
        break;
      }
    }
    const tokensPath = exists(path.join(dir, "tokens.txt")) ? path.join(dir, "tokens.txt") : null;
    return { modelPath, tokensPath };
  }

  /** 把旧配置 provider 兼容映射成 primary/secondary，避免老用户配置失效 */
  function resolvePriorities() {
    const norm = (v) => String(v || "").toLowerCase();
    let first = norm(config.primaryProvider);
    let second = norm(config.secondaryProvider);

    // 老配置只有 provider：按其语义翻译
    if (!first || first === "undefined") {
      const legacy = norm(config.provider);
      if (legacy === "cloud") { first = "cloud"; second = second || "local"; }
      else if (legacy === "auto") { first = "local"; second = second || "cloud"; }
      else { first = "local"; }
    }
    if (!second) second = "none";
    // 两个都选同一边没有意义，第二选择自动失效
    if (second === first) second = "none";
    return { first, second };
  }

  /**
   * 跑一路识别。每一路读自己的配置（模型/端点/密钥），互不干扰，
   * 这样第一选择用本地、第二选择用某家云端时，两边参数不会互相覆盖。
   * @param {"local"|"cloud"} which
   * @param {string} slot "primary" | "secondary"
   */
  async function runProvider(which, samples, slot) {
    const isPrimary = slot !== "secondary";
    if (which === "local") {
      const localModel = isPrimary ? config.primaryLocalModel : config.secondaryLocalModel;
      const localDir = isPrimary ? config.primaryLocalModelDir : config.secondaryLocalModelDir;
      const r = await decodeLocal(samples, localModel, localDir);
      return { text: r.text, ms: r.ms, provider: "local", model: localModel || "sensevoice" };
    }
    if (which === "cloud") {
      const cloudCfg = {
        ...config,
        cloudEndpoint: isPrimary ? config.primaryCloudEndpoint : config.secondaryCloudEndpoint,
        cloudModel: isPrimary ? config.primaryCloudModel : config.secondaryCloudModel,
        cloudApiKey: isPrimary ? config.primaryCloudApiKey : config.secondaryCloudApiKey,
      };
      if (!String(cloudCfg.cloudEndpoint || "").trim() || !String(cloudCfg.cloudApiKey || "").trim()) {
        throw new Error("云端未配置（缺少接口地址或 API Key）");
      }
      const r = await transcribeCloud(samples, cloudCfg);
      return { text: r.text, ms: r.ms, provider: "cloud", model: cloudCfg.cloudModel };
    }
    throw new Error(`未知的识别来源：${which}`);
  }

  /**
   * 按「第一选择 → 第二选择」的顺序识别。
   *
   * 规则：
   *  - 优先第一选择；它成功就直接返回。
   *  - 第一选择失败（未配置/报错/超时）且有第二选择时，自动换第二选择，并标记 fallback。
   *  - 第二选择为 none 时，第一选择失败即报错，不偷偷挪到别的通道。
   *  - 空音频不触发换路（安静环境别白花钱）。
   */
  async function decode(samples) {
    const { first, second } = resolvePriorities();

    try {
      const r = await runProvider(first, samples, "primary");
      return { ...r, usedProvider: first };
    } catch (firstErr) {
      if (second === "none") throw firstErr;
      try {
        const r = await runProvider(second, samples, "secondary");
        return {
          ...r,
          usedProvider: second,
          fallback: true,
          fallbackReason:
            `${labelOf(first)}识别失败，这次改用${labelOf(second)}。原因：` + String((firstErr && firstErr.message) || firstErr),
        };
      } catch (secondErr) {
        throw new Error(
          `第一选择（${labelOf(first)}）和第二选择（${labelOf(second)}）都失败了。` +
            `第一：${String((firstErr && firstErr.message) || firstErr)}；` +
            `第二：${String((secondErr && secondErr.message) || secondErr)}`,
        );
      }
    }
  }

  function labelOf(p) {
    if (p === "local") return "本地";
    if (p === "cloud") return "云端";
    return p;
  }

  function shutdownEngine() {
    if (!worker) return;
    const dying = worker;
    worker = null;
    state.engine.ready = false;
    dying.removeAllListeners();
    dying.terminate().catch(() => {});
    for (const slot of pending.values()) slot.reject(new Error("引擎已重启"));
    pending.clear();
  }

  /** ---------- 模型准备 ---------- */

  let preparePromise = null;

  function prepareModel() {
    if (preparePromise) return preparePromise;
    if (modelsReady(config)) {
      state.model.status = "ready";
      state.model.progress = 1;
      state.model.dir = modelsDirSafe();
      spawnEngine();
      return Promise.resolve();
    }
    state.model.status = "downloading";
    state.model.error = null;
    preparePromise = ensureModels(config, (p) => {
      state.model.status = "downloading";
      state.model.progress = Math.max(0, Math.min(1, p.ratio || 0));
      state.model.file = p.file;
    })
      .then(() => {
        state.model.status = "ready";
        state.model.progress = 1;
        state.model.dir = modelsDirSafe();
        spawnEngine();
      })
      .catch((err) => {
        state.model.status = "error";
        state.model.error = String((err && err.message) || err);
        log("warn", `${NS}: 模型准备失败:${state.model.error}`);
      })
      .finally(() => {
        preparePromise = null;
      });
    return preparePromise;
  }

  /** ---------- 长按会话缓冲 ---------- */

  function getHold(id) {
    const now = Date.now();
    for (const [key, entry] of state.holds) {
      if (now - entry.updatedAt > MAX_HOLD_AGE_MS) state.holds.delete(key);
    }
    let entry = state.holds.get(id);
    if (!entry) {
      if (state.holds.size >= MAX_HOLDS) {
        const oldest = [...state.holds.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0];
        if (oldest) state.holds.delete(oldest[0]);
      }
      entry = { chunks: [], updatedAt: now, createdAt: now };
      state.holds.set(id, entry);
    }
    entry.updatedAt = now;
    return entry;
  }

  /** ---------- 路由 ---------- */

  async function handleAsr(req, res) {
    if (crossSite(req)) {
      sendJson(res, 403, { error: "拒绝跨站请求" });
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "只接受 POST" });
      return;
    }
    if (!config.enabled) {
      sendJson(res, 503, { error: "插件已禁用" });
      return;
    }

    const url = new URL(req.url || ROUTE, "http://127.0.0.1");
    const mode = url.searchParams.get("mode") === "interim" ? "interim" : url.searchParams.get("mode") === "drop" ? "drop" : "final";
    const holdId = (url.searchParams.get("hold") || "default").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64) || "default";

    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      sendJson(res, 413, { error: String((err && err.message) || err) });
      return;
    }

    if (mode === "drop") {
      state.holds.delete(holdId);
      sendJson(res, 200, { ok: true, dropped: true });
      return;
    }

    if (state.model.status !== "ready") {
      prepareModel();
      sendJson(res, 409, {
        code: "model-preparing",
        status: state.model.status,
        progress: state.model.progress,
        error: state.model.error,
      });
      return;
    }

    const samples = toFloat32(body);
    const entry = getHold(holdId);
    if (samples.length > 0) entry.chunks.push(samples);

    const total = entry.chunks.reduce((sum, c) => sum + c.length, 0);
    const all = mode === "final" ? concatChunks(entry.chunks) : null;
    // 实时预览只解码尾部窗口,避免长按越久单次解码越贵;定稿用完整音频
    let window = all;
    if (mode === "interim") {
      const cap = Math.max(1, Math.round(config.maxWindowSec * SAMPLE_RATE));
      if (total <= cap) {
        window = concatChunks(entry.chunks);
      } else {
        const skip = total - cap;
        let seen = 0;
        const tail = [];
        for (const c of entry.chunks) {
          if (seen + c.length <= skip) {
            seen += c.length;
            continue;
          }
          const from = Math.max(0, skip - seen);
          tail.push(c.subarray(from));
          seen += c.length;
        }
        window = concatChunks(tail);
      }
    }

    if (mode === "final") state.holds.delete(holdId);

    if (!window || window.length < MIN_DECODE_SAMPLES) {
      sendJson(res, 200, { text: "", samples: total, skipped: true });
      return;
    }

    try {
      const result = await decode(window);
      sendJson(res, 200, {
        text: result.text || "",
        ms: result.ms || 0,
        samples: total,
        provider: result.provider || "local",
        model: result.model || "",
        // 回退时必须让界面知道"你选的云端没成功，这次是本地出的字"，否则用户无从判断
        ...(result.fallback ? { fallback: true, fallbackReason: result.fallbackReason || "" } : {}),
      });
    } catch (err) {
      // 明确给出可读原因：前端会把 message 直接显示给用户
      const reason = String((err && err.message) || err || "识别失败，原因未知");
      log("warn", `${NS}: 识别失败 ${reason}`);
      sendJson(res, 500, { error: reason, message: reason });
    }
  }

  function handleHealth(req, res) {
    if (crossSite(req)) {
      sendJson(res, 403, { error: "拒绝跨站请求" });
      return;
    }
    const url = new URL(req.url || ROUTE, "http://127.0.0.1");
    // 页面挂载时用 prepare=1 让宿主在后台把模型/引擎准备好(不占关键路径)
    if (url.searchParams.get("prepare") === "1" && config.enabled && !state.engine.ready) {
      prepareModel();
    }
    sendJson(res, 200, {
      ok: true,
      enabled: config.enabled,
      model: {
        status: state.model.status,
        progress: state.model.progress,
        file: state.model.file,
        error: state.model.error,
        dir: state.model.dir,
        ready: modelsReady(config),
      },
      engine: { ready: state.engine.ready, error: state.engine.error },
      provider: {
        // 兼容旧字段
        mode: String(config.provider || "local").toLowerCase(),
        // 双优先级：界面按这两个值渲染「第一选择 / 第二选择」
        primary: resolvePriorities().first,
        secondary: resolvePriorities().second,
        // 当前实际会先走哪一路
        active: resolvePriorities().first,
        cloud: {
          ...cloudInfo(config),
          // 只回传「有没有配」，绝不回传密钥本身
          apiKeySet: String(config.cloudApiKey || "").trim() !== "",
        },
      },
      activeHolds: state.holds.size,
    });
  }

  /** 只暴露浏览器半身需要的字段（密钥永远不回传） */
  function configSnapshot() {
    return {
      enabled: config.enabled,
      holdThresholdMs: config.holdThresholdMs,
      cancelSlidePx: config.cancelSlidePx,
      interimIntervalMs: config.interimIntervalMs,
      minHoldMs: config.minHoldMs,
      maxHoldMs: config.maxHoldMs,
      autoSend: config.autoSend,
      provider: String(config.provider || "local").toLowerCase(),
      primaryProvider: resolvePriorities().first,
      secondaryProvider: resolvePriorities().second,
      gestureMode: String(config.gestureMode || "hold").toLowerCase(),

      // 每一路自己的模型配置（密钥只回"有没有配"）
      primaryLocalModel: config.primaryLocalModel || "sensevoice",
      secondaryLocalModel: config.secondaryLocalModel || "sensevoice",
      primaryLocalModelDir: config.primaryLocalModelDir || "",
      secondaryLocalModelDir: config.secondaryLocalModelDir || "",
      primaryCloudEndpoint: config.primaryCloudEndpoint || "",
      primaryCloudModel: config.primaryCloudModel || "",
      primaryCloudApiKeySet: String(config.primaryCloudApiKey || "").trim() !== "",
      secondaryCloudEndpoint: config.secondaryCloudEndpoint || "",
      secondaryCloudModel: config.secondaryCloudModel || "",
      secondaryCloudApiKeySet: String(config.secondaryCloudApiKey || "").trim() !== "",

      // 兼容旧字段
      cloudEndpoint: config.cloudEndpoint || "",
      cloudModel: config.cloudModel || "sensevoice",
      cloudApiKeySet: String(config.cloudApiKey || "").trim() !== "",
    };
  }

  /**
   * GET  = 读当前生效配置（界面填表单用）
   * POST = 写回 cordis.patch.yml，并让新值立刻生效（不用重启宿主）
   */
  function handleConfig(req, res) {
    if (crossSite(req)) {
      sendJson(res, 403, { error: "拒绝跨站请求" });
      return;
    }

    if (req.method === "GET") {
      accountStatus()
        .then((acct) => {
          sendJson(res, 200, { ...configSnapshot(), account: acct });
        })
        .catch(() => {
          sendJson(res, 200, { ...configSnapshot(), account: { available: false, signedIn: false } });
        });
      return;
    }

    // ---------- POST：保存 ----------
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on("end", async () => {
      let body;
      try {
        body = raw === "" ? {} : JSON.parse(raw);
      } catch {
        sendJson(res, 400, { ok: false, error: "请求内容不是合法 JSON" });
        return;
      }
      if (body === null || typeof body !== "object" || Array.isArray(body)) {
        sendJson(res, 400, { ok: false, error: "请求内容必须是一个对象" });
        return;
      }

      // 白名单 + 校验：只接受认识的字段，值不合法就整条拒绝并说明原因
      const patch = {};
      const bad = (msg) => {
        sendJson(res, 400, { ok: false, error: msg });
      };

      if (body.primaryProvider !== undefined) {
        const v = String(body.primaryProvider).toLowerCase();
        if (v !== "local" && v !== "cloud") return bad("第一选择只能是 local 或 cloud");
        patch.primaryProvider = v;
      }
      if (body.secondaryProvider !== undefined) {
        const v = String(body.secondaryProvider).toLowerCase();
        if (!["local", "cloud", "none"].includes(v)) return bad("第二选择只能是 local / cloud / none");
        patch.secondaryProvider = v;
      }
      if (body.gestureMode !== undefined) {
        const v = String(body.gestureMode).toLowerCase();
        if (v !== "hold" && v !== "toggle") return bad("说话方式只能是 hold 或 toggle");
        patch.gestureMode = v;
      }
      if (body.autoSend !== undefined) {
        patch.autoSend = Boolean(body.autoSend);
      }
      if (body.cloudEndpoint !== undefined) {
        const v = String(body.cloudEndpoint).trim();
        if (v !== "" && !/^https?:\/\//i.test(v)) return bad("云端接口地址必须以 http:// 或 https:// 开头");
        patch.cloudEndpoint = v;
      }
      if (body.cloudModel !== undefined) {
        patch.cloudModel = String(body.cloudModel).trim().slice(0, 120) || "sensevoice";
      }
      if (body.cloudApiKey !== undefined) {
        const v = String(body.cloudApiKey).trim();
        // 空串 = 不修改（界面留空表示"保持原样"）
        if (v !== "") patch.cloudApiKey = v.slice(0, 400);
      }

      // ---- 每一路自己的模型配置 ----
      for (const slot of ["primary", "secondary"]) {
        const localKey = `${slot}LocalModel`;
        if (body[localKey] !== undefined) {
          patch[localKey] = String(body[localKey]).trim().slice(0, 80) || "sensevoice";
        }
        const dirKey = `${slot}LocalModelDir`;
        if (body[dirKey] !== undefined) {
          patch[dirKey] = String(body[dirKey]).trim().slice(0, 400);
        }
        const epKey = `${slot}CloudEndpoint`;
        if (body[epKey] !== undefined) {
          const v = String(body[epKey]).trim();
          if (v !== "" && !/^https?:\/\//i.test(v)) return bad(`${slot === "primary" ? "第一" : "第二"}选择的云端地址必须以 http:// 或 https:// 开头`);
          patch[epKey] = v;
        }
        const modelKey = `${slot}CloudModel`;
        if (body[modelKey] !== undefined) {
          patch[modelKey] = String(body[modelKey]).trim().slice(0, 120);
        }
        const keyKey = `${slot}CloudApiKey`;
        if (body[keyKey] !== undefined) {
          const v = String(body[keyKey]).trim();
          if (v !== "") {
            // 当场拦下明显填错的 Key，别等用户说完一段话才报 401。
            // DeepSeek 的 Key 一律 sk- 开头；Tracking ID（UUID）常被误当成 Key。
            const looksLikeUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(v);
            if (looksLikeUuid) {
              return bad(
                "这看起来是 Key 的 Tracking ID，不是 Key 本身。请到申请页点「创建 API key」，复制弹窗里那串以 sk- 开头的字符串。",
              );
            }
            if (!/^sk-/.test(v)) {
              return bad("API Key 通常以 sk- 开头，请确认复制的是完整密钥，而不是名称或 ID。");
            }
            patch[keyKey] = v.slice(0, 400);
          }
        }
        // 明确要求清除密钥（界面的"清除"按钮会传 clearXxxCloudApiKey: true）
        const clearKey = `${slot}CloudApiKeyClear`;
        if (body[clearKey] === true) {
          patch[keyKey] = "";
        }
      }

      if (Object.keys(patch).length === 0) {
        sendJson(res, 400, { ok: false, error: "没有提交任何可保存的字段" });
        return;
      }

      const saved = await savePluginConfig(patch);
      if (!saved.ok) {
        sendJson(res, 500, { ok: false, error: saved.error });
        return;
      }

      // 同步刷新内存，下一次录音立刻用新值，不必重启宿主
      config = { ...config, ...patch };
      log("info", `${NS}: 配置已保存 ${JSON.stringify(Object.keys(patch))}`);
      sendJson(res, 200, { ok: true, config: configSnapshot() });
    });
  }

  // host 侧路由靠 webServer 服务;它可能晚于本插件就绪,用 ctx.inject 等它就位
  ctx.inject(["webServer"], (serverCtx) => {
    const routes = [
      { kind: "exact", path: `${ROUTE}/asr`, handler: handleAsr },
      { kind: "exact", path: `${ROUTE}/health`, handler: handleHealth },
      { kind: "exact", path: `${ROUTE}/config`, handler: handleConfig },
    ];
    for (const route of routes) {
      try {
        serverCtx.webServer.register(route);
      } catch (err) {
        log("warn", `${NS}: 路由注册失败 ${route.path}:${String((err && err.message) || err)}`);
      }
    }
    log("info", `${NS}: 路由已注册 (${ROUTE})`);
  });

  if (modelsReady(config)) {
    // 只标记就绪,不在这里预热引擎:启动时加载 228MB 模型要多花 ~3.5 秒并常驻
    // ~250MB 内存。改由页面挂载时的 /health?prepare=1 在后台预热。
    state.model.status = "ready";
    state.model.progress = 1;
  }

  ctx.effect(() => () => {
    shutdownEngine();
    state.holds.clear();
  }, `${NS}.teardown`);
}
