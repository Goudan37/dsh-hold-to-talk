/**
 * dsh-hold-to-talk · 云端语音识别 provider
 *
 * 与本地 SenseVoice 并存的第二种识别方式。默认不启用：provider 的默认值是 "local"，
 * 只有显式把 provider 设为 "cloud" 才会走这里。
 *
 * 设计取舍：
 *  - 只依赖全局 fetch，不引第三方 SDK，避免给插件加装包负担。
 *  - 协议对齐 OpenAI 兼容的 /audio/transcriptions（多数国内厂商都兼容这套），
 *    这样换厂商只需要改 endpoint / model。
 *  - 云端返回的文本和本地一致地交给上层，上层不需要知道是哪一边出的。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 云端请求默认超时（毫秒）。识别一般 1-3 秒，留足余量但别无限等。 */
const DEFAULT_TIMEOUT_MS = 20000;

/** 把 Float32 PCM 包成 WAV（16bit 单声道 16k），多数云端接口吃这个格式 */
function toWav(samples, sampleRate = 16000) {
  const n = samples.length;
  const dataBytes = n * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);          // fmt chunk size
  buf.writeUInt16LE(1, 20);           // PCM
  buf.writeUInt16LE(1, 22);           // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32);           // block align
  buf.writeUInt16LE(16, 34);          // bits per sample
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < n; i++) {
    let v = samples[i];
    if (v > 1) v = 1; else if (v < -1) v = -1;
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

/** 云端是否配置完整（endpoint 与 apiKey 都有） */
export function cloudReady(cfg = {}) {
  const endpoint = typeof cfg.cloudEndpoint === "string" ? cfg.cloudEndpoint.trim() : "";
  const apiKey = typeof cfg.cloudApiKey === "string" ? cfg.cloudApiKey.trim() : "";
  return endpoint !== "" && apiKey !== "";
}

/**
 * 调云端识别一段音频。
 * @param {Float32Array} samples 16k 单声道 PCM，取值 [-1,1]
 * @param {object} cfg 插件配置
 * @returns {Promise<{text:string, ms:number, provider:string}>}
 */
export async function transcribeCloud(samples, cfg = {}) {
  const endpoint = String(cfg.cloudEndpoint || "").trim();
  const apiKey = String(cfg.cloudApiKey || "").trim();
  const model = String(cfg.cloudModel || "").trim() || "sensevoice";
  const language = String(cfg.language || "auto");
  const timeoutMs = Number(cfg.cloudTimeoutMs) > 0 ? Number(cfg.cloudTimeoutMs) : DEFAULT_TIMEOUT_MS;

  if (!endpoint) throw new Error("云端识别未配置 endpoint");
  if (!apiKey) throw new Error("云端识别未配置 API Key");

  const t0 = Date.now();
  const wav = toWav(samples, 16000);

  const form = new FormData();
  form.append("file", new Blob([wav], { type: "audio/wav" }), "audio.wav");

  // DeepSeek 官方 ASR（/v1/tools/asr）只认 file 字段，不收 model；
  // 其它 OpenAI 兼容服务才需要 model / language / response_format。
  // 按端点特征区分，而不是要求用户去记该填什么。
  const isDeepSeek = /api\.deepseek\.com/i.test(endpoint) || /\/v1\/tools\/asr/i.test(endpoint);
  if (!isDeepSeek) {
    if (model) form.append("model", model);
    if (language && language !== "auto") form.append("language", language);
    form.append("response_format", "json");
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: ctrl.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === "AbortError") throw new Error(`云端识别超时（${timeoutMs}ms）`);
    // fetch failed 是笼统错误，把 cause 里的根因（DNS/连接/代理）也带上，便于排查
    const cause = (err && err.cause && (err.cause.code || err.cause.message)) || "";
    const detail = cause ? `（${cause}）` : "";
    throw new Error(`云端识别请求失败：${(err && err.message) || err}${detail}`);
  }
  clearTimeout(timer);

  const raw = await res.text();
  if (!res.ok) {
    // 从服务端返回里提取人能看懂的一句话，不要把整段 JSON 糊到浮层上
    let friendly = "";
    try {
      const j = JSON.parse(raw);
      friendly = String((j && j.error && (j.error.message || j.error.code)) || j.error || "").trim();
    } catch {
      friendly = "";
    }
    if (!friendly) {
      // 非 JSON（例如网关层 503 的纯文本）
      friendly = raw.length > 160 ? raw.slice(0, 160) + "…" : raw.trim();
    }
    // 把服务端夹带的 request_id 之类的技术噪音去掉，只留结论
    friendly = friendly.replace(/\(request_id:[^)]*\)/gi, "").replace(/\s{2,}/g, " ").trim();

    const hint =
      res.status === 401
        ? "API Key 无效或已失效，请到设置里重新填写"
        : res.status === 429
          ? "请求太频繁或额度已用完"
          : res.status === 413
            ? "音频太大，超过服务端限制"
            : res.status === 400
              ? "音频格式不被接受"
              : res.status === 503 || res.status === 504
                ? "服务端繁忙或超时，稍后重试"
                : "";
    const detail = friendly || "服务端未返回详细原因";
    throw new Error(hint ? `${hint}（${res.status}）` : `云端识别失败（${res.status}）：${detail}`);
  }

  let text = "";
  try {
    const j = JSON.parse(raw);
    text = String(j.text ?? j.transcript ?? j.result ?? "").trim();
    if (!text && j.data && typeof j.data.text === "string") text = j.data.text.trim();
  } catch {
    // 少数接口直接返回纯文本
    text = String(raw || "").trim();
  }

  return { text, ms: Date.now() - t0, provider: "cloud" };
}

/** 供上层写进 health,让界面能显示当前用的是哪一路 */
export function cloudInfo(cfg = {}) {
  return {
    configured: cloudReady(cfg),
    endpoint: String(cfg.cloudEndpoint || "").trim(),
    model: String(cfg.cloudModel || "").trim() || "sensevoice",
  };
}
