/**
 * dsh-hold-to-talk · 浏览器半身
 *
 * 微信式长按说话:在输入框(data-lexical-editor)上按住鼠标不动 400ms 进入录音,
 * 浮层里边说边出字(interim 只进浮层,绝不回写输入框),松手把定稿文字追加进草稿,
 * 按住上滑则丢弃。
 *
 * 经典脚本 + window.__ModuleLoader__,无构建步骤,因此不能写 JSX,一律 React.createElement。
 */
window.__ModuleLoader__.load({
	id: "dsh-hold-to-talk",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

		const React = require("react");
		const h = React.createElement;
		const { useEffect, useRef, useState } = React;

		const API = "/dsh-hold-to-talk";
		const TAG = "[hold-to-talk]";
		const TARGET_RATE = 16000;
		const MOVE_TOLERANCE_PX = 8;
		// 太短的音频送进非流式模型会吐幻觉词(实测 1.2s 得 "哈。",2s 才稳定),首次预览前先攒够
		const INTERIM_MIN_AUDIO_SEC = 2.0;
		const INTERIM_MIN_STEP_SEC = 0.3;
		const FALLBACK_CONFIG = {
			enabled: true,
			holdThresholdMs: 400,
			cancelSlidePx: 60,
			interimIntervalMs: 1500,
			minHoldMs: 250,
			maxHoldMs: 60000,
			autoSend: true,
			provider: "local",
			// hold = 按住输入框说话，松手出字（默认）
			// toggle = 点一下开始录，再点一下结束
			gestureMode: "hold",
		};

		/* ------------------------------------------------------------------ 样式 */

		const CSS_TAG_ID = "dsh-hold-to-talk/overlay.css";
		const CSS = [
			".dsh-htt{position:fixed;left:50%;transform:translateX(-50%);bottom:132px;z-index:2147483000;",
			"display:flex;justify-content:center;width:min(600px,calc(100vw - 32px));pointer-events:none;",
			"font-family:inherit}",
			".dsh-htt__card{min-width:210px;max-width:100%;padding:10px 14px;border-radius:14px;",
			"background:rgba(22,24,29,.95);color:#f5f6f8;border:1px solid rgba(255,255,255,.08);",
			"box-shadow:0 12px 32px rgba(0,0,0,.34);font-size:13px;line-height:1.5;",
			"-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);transition:background .15s ease}",
			".dsh-htt__card.is-armed{background:rgba(140,38,40,.96)}",
			// 浮层右上角取消按钮
			".dsh-htt__close{margin-left:auto;width:22px;height:22px;display:inline-flex;align-items:center;",
			"justify-content:center;border:none;border-radius:6px;background:rgba(255,255,255,.12);",
			"color:inherit;font-size:12px;cursor:pointer;opacity:.85;flex-shrink:0}",
			".dsh-htt__close:hover{background:rgba(255,255,255,.24);opacity:1}",
			".dsh-htt__row{display:flex;align-items:center;gap:8px}",
			".dsh-htt__mic{font-size:13px;line-height:1;flex:none}",
			".dsh-htt__mic.is-live{color:#ff5d5d;animation:dsh-htt-pulse 1s ease-in-out infinite}",
			"@keyframes dsh-htt-pulse{0%,100%{opacity:1}50%{opacity:.35}}",
			".dsh-htt__wave{display:flex;align-items:center;gap:2px;height:18px;flex:1 1 auto;min-width:60px}",
			".dsh-htt__wave i{display:block;width:3px;border-radius:2px;background:#8ab4ff;opacity:.85;",
			"transition:height .09s linear}",
			".dsh-htt__time{flex:none;font-variant-numeric:tabular-nums;font-size:12px;opacity:.7}",
			".dsh-htt__hint{margin-top:6px;font-size:12px;opacity:.72}",
			".dsh-htt__text{margin-top:6px;max-height:9em;overflow:hidden;white-space:pre-wrap;word-break:break-word}",
			".dsh-htt__text--pending{opacity:.75}",
			".dsh-htt__text--warn{color:#ffd08a}",
			".dsh-htt__bar{margin-top:7px;height:3px;border-radius:2px;background:rgba(255,255,255,.16);overflow:hidden}",
			".dsh-htt__bar span{display:block;height:100%;background:#8ab4ff;transition:width .2s ease}",
			"body.dsh-htt-holding [data-lexical-editor=\"true\"],body.dsh-htt-holding .dsh-htt-src",
			"{-webkit-user-select:none!important;user-select:none!important}",
			".dsh-htt-set{font-family:inherit;display:flex;flex-direction:column;gap:13px;padding:4px 2px}",
			".dsh-htt-set h4{margin:0;font-size:13px;font-weight:600;opacity:.92}",
			".dsh-htt-set .row{display:flex;align-items:center;justify-content:space-between;gap:12px}",
			".dsh-htt-set .row .label{font-size:13px;opacity:.86}",
			".dsh-htt-set .desc{font-size:11.5px;opacity:.55;margin-top:2px;line-height:1.45}",
			".dsh-htt-set input[type=text],.dsh-htt-set input[type=password],.dsh-htt-set select",
			"{background:rgba(127,127,127,.12);border:1px solid rgba(127,127,127,.26);border-radius:8px;",
			"padding:6px 9px;color:inherit;font-size:12.5px;font-family:inherit;min-width:190px;outline:none}",
			".dsh-htt-set input:focus,.dsh-htt-set select:focus{border-color:rgba(120,170,255,.65)}",
			".dsh-htt-set .badge{font-size:11px;padding:2px 8px;border-radius:999px;white-space:nowrap}",
			".dsh-htt-set .badge.on{background:rgba(70,170,110,.18);color:#6ad19a;border:1px solid rgba(70,170,110,.32)}",
			".dsh-htt-set .badge.off{background:rgba(200,160,60,.16);color:#e0b95c;border:1px solid rgba(200,160,60,.3)}",
			".dsh-htt-set .hint{font-size:11.5px;line-height:1.55;opacity:.6;background:rgba(127,127,127,.08);",
			"border-left:2px solid rgba(120,170,255,.5);padding:7px 10px;border-radius:0 6px 6px 0}",
			".dsh-htt-set .divider{height:1px;background:rgba(127,127,127,.18);margin:2px 0}",
			".dsh-htt-set .cloudfields{display:flex;flex-direction:column;gap:14px;align-items:stretch}",
			".dsh-htt-set .cloudfields[data-disabled=\"true\"]{opacity:.45;pointer-events:none}",
			".dsh-htt-set .field{display:flex;flex-direction:column;gap:5px}",
			".dsh-htt-set .field-label{font-size:12.5px;font-weight:600;opacity:.82}",
			".dsh-htt-set .field-desc{font-size:11px;opacity:.5;line-height:1.4}",
			".dsh-htt-set .field input{width:100%;box-sizing:border-box}",
			".dsh-htt-set .presets{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px}",
			".dsh-htt-set .preset{background:rgba(127,127,127,.12);border:1px solid rgba(127,127,127,.26);",
			"color:inherit;border-radius:6px;padding:3px 9px;font-size:11px;font-family:inherit;cursor:pointer;opacity:.8}",
			".dsh-htt-set .preset:hover{opacity:1;background:rgba(127,127,127,.2)}",
			// 消费提醒：橙黄底，让人一眼看到会花钱
			".dsh-htt-set .cost-warn{font-size:11.5px;line-height:1.55;color:#e8c07a;background:rgba(220,160,60,.12);",
			"border:1px solid rgba(220,160,60,.28);border-radius:7px;padding:8px 10px}",
			// 账号状态条
			".dsh-htt-set .account{font-size:11.5px;line-height:1.5;padding:7px 10px;border-radius:7px}",
			".dsh-htt-set .account.on{background:rgba(70,170,110,.1);border:1px solid rgba(70,170,110,.25);color:#8fd4ac}",
			".dsh-htt-set .account.off{background:rgba(127,127,127,.1);border:1px solid rgba(127,127,127,.22);opacity:.8}",
			// 本地模型选择行 + 自定义区
			".dsh-htt-set .picker{display:flex;gap:6px;align-items:center}",
			".dsh-htt-set .picker select{flex:1}",
			".dsh-htt-set .mini{background:transparent;border:1px solid rgba(127,127,127,.3);border-radius:6px;",
			"color:inherit;padding:4px 8px;font-size:11px;cursor:pointer;opacity:.75;white-space:nowrap}",
			".dsh-htt-set .mini:hover{opacity:1}",
			".dsh-htt-set .custom-box{display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:7px;",
			"background:rgba(127,127,127,.07);border:1px dashed rgba(127,127,127,.28)}",
			// 保存 / 取消
			".dsh-htt-set .savebar{display:flex;gap:8px;align-items:center;padding-top:4px}",
			".dsh-htt-set button.save{background:rgba(70,140,255,.18);border:1px solid rgba(70,140,255,.45);",
			"color:inherit;border-radius:7px;padding:6px 16px;font-size:12.5px;cursor:pointer}",
			".dsh-htt-set button.save.is-dirty{background:rgba(70,140,255,.34);border-color:rgba(70,140,255,.7);font-weight:600}",
			".dsh-htt-set button.save:disabled{opacity:.45;cursor:default}",
			".dsh-htt-set button.cancel{background:transparent;border:1px solid rgba(127,127,127,.32);",
			"color:inherit;border-radius:7px;padding:6px 14px;font-size:12.5px;cursor:pointer;opacity:.8}",
			".dsh-htt-set button.cancel:disabled{opacity:.35;cursor:default}",
			".dsh-htt-set .status{font-size:11.5px;opacity:.65}",
			// API Key 旁边的申请入口
			".dsh-htt-set .key-link{margin-left:8px;font-size:11px;font-weight:400;color:#7fb0ff;",
			"text-decoration:none;opacity:.9}",
			".dsh-htt-set .key-link:hover{text-decoration:underline;opacity:1}",
			".dsh-htt-set button{background:rgba(120,170,255,.18);border:1px solid rgba(120,170,255,.4);",
			"color:inherit;border-radius:7px;padding:5px 12px;font-size:12px;font-family:inherit;cursor:pointer}",
			".dsh-htt-set button:hover{background:rgba(120,170,255,.28)}",
			// 输入框右侧麦克风按钮：与 DSH 工具行按钮同尺寸同圆角
			".dsh-htt-mic{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;",
			"border:1px solid transparent;border-radius:8px;background:transparent;color:inherit;",
			"cursor:pointer;padding:0;opacity:.72;transition:opacity .15s,background .15s,color .15s}",
			".dsh-htt-mic:hover{opacity:1;background:rgba(127,127,127,.16)}",
			".dsh-htt-mic.is-recording{opacity:1;color:#ff5d5d;background:rgba(255,93,93,.14);",
			"border-color:rgba(255,93,93,.4);animation:dsh-htt-mic-pulse 1.2s ease-in-out infinite}",
			".dsh-htt-mic.is-busy{opacity:.9;color:#8ab4ff}",
			"@keyframes dsh-htt-mic-pulse{0%,100%{box-shadow:0 0 0 0 rgba(255,93,93,.45)}",
			"50%{box-shadow:0 0 0 5px rgba(255,93,93,0)}}",
			// 全局浮层（设置页等没有输入框页面的录音入口）
			".dsh-htt--global{bottom:auto;top:72px;z-index:2147483001}",
			".dsh-htt__head{font-size:12px;opacity:.9;display:flex;align-items:center;gap:6px}",
		].join("");

		function ensureCss() {
			if (typeof document === "undefined") return;
			if (document.querySelector("style[data-plugin-css=" + JSON.stringify(CSS_TAG_ID) + "]") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-hold-to-talk";
			tag.dataset.pluginCss = CSS_TAG_ID;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		/* ------------------------------------------------------- AudioWorklet 源码 */

		// 插件没有独立的静态文件服务,worklet 用 Blob URL 内联加载。
		const WORKLET_SRC = [
			"class DshPcmTap extends AudioWorkletProcessor {",
			"  process(inputs) {",
			"    const ch = inputs[0] && inputs[0][0];",
			"    if (ch && ch.length) {",
			"      const copy = new Float32Array(ch.length);",
			"      copy.set(ch);",
			"      let sum = 0;",
			"      for (let i = 0; i < copy.length; i++) sum += copy[i] * copy[i];",
			"      this.port.postMessage({ samples: copy, rms: Math.sqrt(sum / copy.length) });",
			"    }",
			"    return true;",
			"  }",
			"}",
			"registerProcessor('dsh-pcm-tap', DshPcmTap);",
		].join("\n");

		/* ------------------------------------------------------------ 音频基础设施 */

		// AudioContext 必须在真实用户手势里创建/解挂,否则自动播放策略会让它一直 suspended。
		// 这里不碰麦克风(没有权限弹窗、没有录音指示灯),只是一台常备的静音引擎。
		let warmCtx = null;
		function warmAudioContext() {
			if (warmCtx) return warmCtx;
			try {
				const Ctor = window.AudioContext || window.webkitAudioContext;
				if (!Ctor) return null;
				let ctx;
				try {
					ctx = new Ctor({ sampleRate: TARGET_RATE });
				} catch (err) {
					ctx = new Ctor();
				}
				if (ctx.state === "suspended") ctx.resume().catch(() => {});
				warmCtx = ctx;
			} catch (err) {
				console.warn(TAG, "创建 AudioContext 失败", err);
				warmCtx = null;
			}
			return warmCtx;
		}

		async function startCapture(onChunk) {
			const ctx = warmAudioContext();
			if (!ctx) throw new Error("当前浏览器不支持音频采集");
			if (ctx.state === "suspended") {
				try {
					await ctx.resume();
				} catch (err) {
					/* ignore */
				}
			}
			if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
				throw new Error("当前页面无法访问麦克风(需要 https 或 127.0.0.1)");
			}
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
			});

			const source = ctx.createMediaStreamSource(stream);
			// 采集节点必须连到 destination 才会被拉动;串一个 0 增益的 sink 保证不外放(否则啸叫)
			const sink = ctx.createGain();
			sink.gain.value = 0;
			sink.connect(ctx.destination);

			let node = null;
			if (ctx.audioWorklet) {
				try {
					const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: "application/javascript" }));
					try {
						await ctx.audioWorklet.addModule(url);
					} finally {
						URL.revokeObjectURL(url);
					}
					node = new AudioWorkletNode(ctx, "dsh-pcm-tap");
					node.port.onmessage = (ev) => onChunk(ev.data);
				} catch (err) {
					console.warn(TAG, "AudioWorklet 不可用,回退 ScriptProcessor", err);
					node = null;
				}
			}
			if (!node) {
				node = ctx.createScriptProcessor(4096, 1, 1);
				node.onaudioprocess = (ev) => {
					const ch = ev.inputBuffer.getChannelData(0);
					const copy = new Float32Array(ch.length);
					copy.set(ch);
					let sum = 0;
					for (let i = 0; i < copy.length; i++) sum += copy[i] * copy[i];
					onChunk({ samples: copy, rms: Math.sqrt(sum / copy.length) });
				};
			}

			source.connect(node);
			node.connect(sink);

			return {
				nativeRate: ctx.sampleRate,
				stop() {
					try {
						source.disconnect();
					} catch (err) {
						/* ignore */
					}
					try {
						node.disconnect();
					} catch (err) {
						/* ignore */
					}
					try {
						if (node.port) node.port.onmessage = null;
						node.onaudioprocess = null;
					} catch (err) {
						/* ignore */
					}
					try {
						sink.disconnect();
					} catch (err) {
						/* ignore */
					}
					for (const track of stream.getTracks()) {
						try {
							track.stop();
						} catch (err) {
							/* ignore */
						}
					}
				},
			};
		}

		/** 可增长的单声道缓冲(避免每个 tick 重新分配整段) */
		function createBuffer() {
			let data = new Float32Array(1 << 16);
			let length = 0;
			return {
				append(chunk) {
					if (length + chunk.length > data.length) {
						let cap = data.length;
						while (cap < length + chunk.length) cap *= 2;
						const next = new Float32Array(cap);
						next.set(data.subarray(0, length));
						data = next;
					}
					data.set(chunk, length);
					length += chunk.length;
				},
				view() {
					return data.subarray(0, length);
				},
				get length() {
					return length;
				},
			};
		}

		/**
		 * 线性重采样到 16k。
		 * 每次都从 0 号样本重算,保证各次增量能严丝合缝地拼接(只重采样尾部会错位)。
		 */
		function resampleTo16k(src, nativeRate) {
			if (!src || src.length === 0) return new Float32Array(0);
			if (nativeRate === TARGET_RATE) return src;
			const ratio = nativeRate / TARGET_RATE;
			const outLen = Math.max(0, Math.floor(src.length / ratio));
			const out = new Float32Array(outLen);
			for (let i = 0; i < outLen; i++) {
				const pos = i * ratio;
				const i0 = Math.floor(pos);
				const i1 = i0 + 1 < src.length ? i0 + 1 : i0;
				const frac = pos - i0;
				out[i] = src[i0] * (1 - frac) + src[i1] * frac;
			}
			return out;
		}

		/* ------------------------------------------------------------------ 网络 */

		async function postPcm(holdId, mode, samples, signal) {
			let res;
			try {
				// 自带超时：后端引擎加载/云端请求若卡住，20 秒内必须放弃，
				// 否则浮层会永远停在"识别中"，用户没有任何退路。
				let effSignal = signal;
				if (!effSignal && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
					effSignal = AbortSignal.timeout(20000);
				}
				res = await fetch(API + "/asr?mode=" + mode + "&hold=" + encodeURIComponent(holdId), {
					method: "POST",
					headers: { "content-type": "application/octet-stream" },
					body: samples,
					signal: effSignal,
				});
			} catch (err) {
				const name = (err && err.name) || "";
				if (name === "TimeoutError" || name === "AbortError") {
					return { ok: false, status: 0, data: { error: "识别超时，请重试" } };
				}
				return { ok: false, status: 0, data: { error: String((err && err.message) || err) } };
			}
			let data = null;
			try {
				data = await res.json();
			} catch (err) {
				data = null;
			}
			return { ok: res.ok, status: res.status, data: data || {} };
		}

		function postDrop(holdId) {
			try {
				fetch(API + "/asr?mode=drop&hold=" + encodeURIComponent(holdId), { method: "POST", keepalive: true }).catch(() => {});
			} catch (err) {
				/* ignore */
			}
		}

		function sleep(ms) {
			return new Promise((resolve) => setTimeout(resolve, ms));
		}

		function newHoldId() {
			return "h" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
		}

		function micErrorMessage(err) {
			const name = err && err.name;
			if (name === "NotAllowedError" || name === "SecurityError") return "麦克风权限被拒绝,请在地址栏允许后重试";
			if (name === "NotFoundError") return "没有找到麦克风设备";
			if (name === "NotReadableError") return "麦克风被其他程序占用";
			return String((err && err.message) || err || "无法开始录音");
		}

		/* ------------------------------------------------- 全局手势(单例,跨会话实例) */

		const EDITOR_SELECTOR = '[data-lexical-editor="true"], [contenteditable="true"]';

		// 整包热重载(HMR)后,上一份模块注册的文档级监听器还在。用一枚 token 让它自动
		// 失效,否则同一次 mousedown 会被新旧两份逻辑各接一次(可能开两条录音)。
		const MODULE_TOKEN = "htt-" + Math.random().toString(36).slice(2) + Date.now().toString(36);

		function isStaleModule() {
			return typeof window !== "undefined" && window.__dshHoldToTalkToken !== MODULE_TOKEN;
		}

		const registry = {
			bound: false,
			instances: [],
			owner: null,
			// 麦克风按钮 ↔ 最新的浮层实例，用于按钮点击/状态订阅
			latest: null,
			phaseListeners: [],
		};

		/** 通知所有订阅者当前阶段（按钮靠它显示录音中/识别中） */
		function broadcastPhase(p) {
			for (const fn of registry.phaseListeners.slice()) {
				try {
					fn(p);
				} catch {
					/* ignore */
				}
			}
		}

		/**
		 * 判断某个浮层实例是否"属于"这次按下的输入框:从输入框往上走,看哪一层祖先
		 * 同时包含浮层节点。
		 *
		 * 这里刻意**不看可见性**:浮层空闲时是隐藏的(甚至 display:none 的祖先),
		 * 用 offsetParent/getClientRects 判可见会让长按在第一次成功之后彻底失效
		 * ——真实的踩坑现场。DOM 包含关系与 CSS 无关,所以永远稳。
		 */
		function nodeOwnsEditor(node, editorEl) {
			if (!node || !editorEl) return false;
			let el = editorEl;
			while (el) {
				if (typeof el.contains === "function" && el.contains(node)) return true;
				el = el.parentElement;
			}
			return false;
		}

		/** 为这次按下挑实例:优先"同卡片"的那个;只有一个实例时兜底用它 */
		function pickInstanceFor(editorEl) {
			for (const inst of registry.instances) {
				try {
					if (inst.ownsEditor(editorEl)) return inst;
				} catch (err) {
					/* ignore */
				}
			}
			// 只有一个实例时(绝大多数情况)即使 DOM 结构出乎意料也别让功能瘫掉;
			// 多实例且都对不上时宁可不响应,避免把文字写进别的会话
			return registry.instances.length === 1 ? registry.instances[0] : null;
		}

		function bindGlobalOnce() {
			if (registry.bound || typeof document === "undefined") return;
			registry.bound = true;
			try {
				window.__dshHoldToTalkToken = MODULE_TOKEN;
			} catch (err) {
				/* ignore */
			}

			document.addEventListener(
				"mousedown",
				(e) => {
					if (isStaleModule()) return;
					const target = e.target;
					const editor = target && typeof target.closest === "function" ? target.closest(EDITOR_SELECTOR) : null;
					if (!editor) return;
					const inst = pickInstanceFor(editor);
					if (inst) inst.onMouseDown(e);
				},
				true,
			);
			document.addEventListener(
				"mousemove",
				(e) => {
					if (isStaleModule()) return;
					const inst = registry.owner;
					if (inst) inst.onMouseMove(e);
				},
				true,
			);
			document.addEventListener(
				"mouseup",
				(e) => {
					if (isStaleModule()) return;
					const inst = registry.owner;
					if (inst) inst.onMouseUp(e);
				},
				true,
			);
			document.addEventListener(
				"keydown",
				(e) => {
					if (isStaleModule()) return;
					const inst = registry.owner;
					if (inst) inst.onKeyDown(e);
				},
				true,
			);
			window.addEventListener("blur", () => {
				if (isStaleModule()) return;
				const inst = registry.owner;
				if (inst) inst.onBlur();
			});
		}

		/* ------------------------------------------------------------ 交互控制器 */

		function createController(ui) {
			const hold = { current: null };
			let epoch = 0;

			function setHoldingClass(on) {
				try {
					document.body.classList.toggle("dsh-htt-holding", !!on);
				} catch (err) {
					/* ignore */
				}
			}

			function clearTimers(item) {
				if (!item) return;
				if (item.judgeTimer) clearTimeout(item.judgeTimer);
				if (item.uiTimer) clearInterval(item.uiTimer);
				if (item.interimTimer) clearInterval(item.interimTimer);
				item.judgeTimer = null;
				item.uiTimer = null;
				item.interimTimer = null;
			}

			function release(item) {
				clearTimers(item);
				if (item.recorder) {
					try {
						item.recorder.stop();
					} catch (err) {
						/* ignore */
					}
					item.recorder = null;
				}
				if (hold.current === item) hold.current = null;
				if (registry.owner === ui.self) registry.owner = null;
				setHoldingClass(false);
			}

			function cancelBeforeStart(item) {
				item.cancelled = true;
				release(item);
			}

			async function begin(item) {
				if (item.cancelled || hold.current !== item) return;
				const cfg = ui.getConfig();
				if (!cfg.enabled) {
					release(item);
					return;
				}
				item.active = true;
				item.startedAt = Date.now();
				ui.setPhase("holding");
				ui.setInterim("");
				ui.setArmed(false);
				ui.setMessage("");
				ui.setMeter({ ms: 0, levels: [] });

				try {
					item.recorder = await startCapture((data) => {
						if (item.cancelled || !data || !data.samples) return;
						item.buffer.append(data.samples);
						item.rms = typeof data.rms === "number" ? data.rms : 0;
					});
				} catch (err) {
					release(item);
					ui.setPhase("error");
					ui.setMessage(micErrorMessage(err));
					console.warn(TAG, "录音启动失败", err);
					setTimeout(() => ui.clearIfIdle(), 4000);
					return;
				}

				if (item.cancelled || hold.current !== item) {
					release(item);
					return;
				}

				item.uiTimer = setInterval(() => {
					const cfgNow = ui.getConfig();
					const ms = Date.now() - item.startedAt;
					item.levels.push(item.rms || 0);
					if (item.levels.length > 18) item.levels.shift();
					ui.setMeter({ ms, levels: item.levels.slice() });
					if (ms >= cfgNow.maxHoldMs) finish(item, false);
				}, 100);

				item.interimTimer = setInterval(() => pumpInterim(item), Math.max(400, cfg.interimIntervalMs));
			}

			async function pumpInterim(item) {
				if (!item.active || item.cancelled || item.uploadBusy) return;
				if (hold.current !== item) return;
				const nativeRate = item.recorder ? item.recorder.nativeRate : TARGET_RATE;
				const pcm = resampleTo16k(item.buffer.view(), nativeRate);
				const needed = item.sent === 0 ? INTERIM_MIN_AUDIO_SEC : INTERIM_MIN_STEP_SEC;
				if (pcm.length - item.sent < TARGET_RATE * needed) return;
				if (pcm.length < TARGET_RATE * INTERIM_MIN_AUDIO_SEC) return;
				const increment = pcm.subarray(item.sent);
				const myEpoch = ++epoch;
				item.uploadBusy = true;
				try {
					const res = await postPcm(item.id, "interim", increment);
					if (item.cancelled || hold.current !== item || epoch !== myEpoch) return;
					if (res.status === 409) {
						ui.onModelPreparing(res.data);
						return;
					}
					if (!res.ok) return; // 预览失败不打扰用户
					item.sent = pcm.length;
					const text = res.data && typeof res.data.text === "string" ? res.data.text.trim() : "";
					if (text) ui.setInterim(text);
				} finally {
					item.uploadBusy = false;
				}
			}

			async function finish(item, cancelled) {
				if (item.finished) return;
				item.finished = true;
				item.cancelled = true; // 让在途的预览结果全部作废
				const cfg = ui.getConfig();
				const raw = item.buffer.view();
				const nativeRate = item.recorder ? item.recorder.nativeRate : TARGET_RATE;
				const durationMs = nativeRate > 0 ? (raw.length / nativeRate) * 1000 : 0;
				release(item);

				if (cancelled || durationMs < cfg.minHoldMs) {
					postDrop(item.id);
					ui.setPhase("idle");
					ui.setInterim("");
					ui.setArmed(false);
					ui.setMessage(cancelled && durationMs >= cfg.minHoldMs ? "已取消" : "");
					ui.clearMessageLater(1400);
					return;
				}

				ui.setPhase("working");
				ui.setMessage("识别中…");
				const pcm = resampleTo16k(raw, nativeRate);
				const from = Math.min(item.sent, pcm.length);
				const increment = pcm.subarray(from);

				try {
					let payload = null;
					for (let attempt = 0; attempt < 240; attempt++) {
						const res = await postPcm(item.id, "final", increment);
						if (res.status === 409) {
							ui.onModelPreparing(res.data);
							await sleep(1500);
							continue;
						}
						if (!res.ok) throw new Error((res.data && res.data.error) || "HTTP " + res.status);
						payload = res.data || {};
						break;
					}
					if (!payload) throw new Error("等待语音模型超时");
					const text = typeof payload.text === "string" ? payload.text.trim() : "";
					if (!text) {
						ui.setPhase("idle");
						ui.setInterim("");
						ui.setMessage("没听清,再说一次");
						ui.clearMessageLater(2000);
						return;
					}
					const wrote = ui.insertText(text);
					ui.setPhase("idle");
					ui.setInterim("");
					ui.setArmed(false);
					// 发生了回退（比如选了云端但云端失败）时，把原因显示出来。
					// 否则用户只会看到"字出来了"，完全不知道走的其实是别的通道。
					if (payload && payload.fallback && payload.fallbackReason) {
						ui.setMessage(payload.fallbackReason);
						ui.clearMessageLater(8000);
					} else {
						ui.setMessage(wrote ? "" : "无法写入输入框");
						ui.clearMessageLater(1600);
					}
				} catch (err) {
					console.warn(TAG, "识别失败", err);
					ui.setPhase("error");
					ui.setMessage(String((err && err.message) || err));
					ui.clearMessageLater(4500);
				}
			}

			return {
				/**
				 * 由输入框右侧的麦克风按钮触发：新建一个录音会话并立刻开录。
				 * 与手势入口的区别只是"怎么开始"，后续录音/预览/定稿完全共用。
				 */
				startRecordingByButton() {
					if (hold.current) return false;
					const item = {
						id: newHoldId(),
						active: false,
						finished: false,
						cancelled: false,
						armed: false,
						uploadBusy: false,
						sent: 0,
						rms: 0,
						levels: [],
						buffer: createBuffer(),
						recorder: null,
						startedAt: 0,
						startX: 0,
						startY: 0,
						judgeTimer: null,
						uiTimer: null,
						interimTimer: null,
						toggle: true,
						byButton: true,
					};
					hold.current = item;
					registry.owner = ui.self;
					begin(item);
					return true;
				},
				/** 按钮用：当前是否正在录音 */
				isRecording() {
					const item = hold.current;
					return Boolean(item && item.active && !item.finished);
				},

				/** 按钮用：结束当前录音并定稿 */
				stopByButton() {
					const item = hold.current;
					if (!item || !item.active) return false;
					finish(item, false);
					return true;
				},

				/**
				 * 取消当前操作：无论正在录音还是识别中，一律中止并复位。
				 * 浮层右上角的 ✕ 按钮靠它退出 —— 之前识别卡住时用户无路可退。
				 */
				cancel() {
					const item = hold.current;
					if (!item) {
						// 没有活动会话也要复位浮层，避免残留在 working 态
						ui.setPhase("idle");
						ui.setInterim("");
						ui.setMessage("");
						return true;
					}
					item.cancelled = true;
					release(item);
					ui.setPhase("idle");
					ui.setInterim("");
					ui.setArmed(false);
					ui.setMessage("已取消");
					ui.clearMessageLater(1500);
					return true;
				},

				onMouseDown(e) {
					if (e.button !== 0) return;
					// ---- 点按切换模式：按一下开始，再按一下结束 ----
					if (ui.getConfig().gestureMode === "toggle") {
						const current = hold.current;
						if (current && current.active) {
							// 已在录音：这一下当作"停止并定稿"
							finish(current, current.armed);
							return;
						}
						const target = e.target;
						const editor = target && typeof target.closest === "function" ? target.closest(EDITOR_SELECTOR) : null;
						if (!editor) return;
						warmAudioContext();
						const item = {
							id: newHoldId(),
							active: false,
							finished: false,
							cancelled: false,
							armed: false,
							uploadBusy: false,
							sent: 0,
							rms: 0,
							levels: [],
							buffer: createBuffer(),
							recorder: null,
							startedAt: 0,
							startX: e.clientX,
							startY: e.clientY,
							judgeTimer: null,
							uiTimer: null,
							interimTimer: null,
							toggle: true,
						};
						hold.current = item;
						registry.owner = ui.self;
						// 切换模式下不需要长按判定，立刻开录
						begin(item);
						return;
					}

					// ---- 默认：按住说话模式 ----
					if (hold.current) return;
					const target = e.target;
					const editor = target && typeof target.closest === "function" ? target.closest(EDITOR_SELECTOR) : null;
					if (!editor) return;
					// 真实用户手势里把 AudioContext 建起来/解挂,免得 400ms 后创建时被自动播放策略挂起
					warmAudioContext();

					const item = {
						id: newHoldId(),
						active: false,
						finished: false,
						cancelled: false,
						armed: false,
						uploadBusy: false,
						sent: 0,
						rms: 0,
						levels: [],
						buffer: createBuffer(),
						recorder: null,
						startedAt: 0,
						startX: e.clientX,
						startY: e.clientY,
						judgeTimer: null,
						uiTimer: null,
						interimTimer: null,
						toggle: false,
					};
					hold.current = item;
					registry.owner = ui.self;
					item.judgeTimer = setTimeout(() => begin(item), Math.max(120, ui.getConfig().holdThresholdMs));
				},

				onMouseMove(e) {
					const item = hold.current;
					if (!item) return;
					// 切换模式下，移动不取消（用户可能只是移开鼠标继续说话）
					if (item.toggle) return;
					if (!item.active) {
						const moved = Math.abs(e.clientX - item.startX) + Math.abs(e.clientY - item.startY);
						if (moved > MOVE_TOLERANCE_PX) cancelBeforeStart(item);
						return;
					}
					const dy = item.startY - e.clientY;
					const armed = dy > ui.getConfig().cancelSlidePx;
					if (armed !== item.armed) {
						item.armed = armed;
						ui.setArmed(armed);
					}
				},

				onMouseUp() {
					const item = hold.current;
					if (!item) return;
					// 切换模式下松手不结束，等下一次点击
					if (item.toggle) return;
					if (!item.active) {
						cancelBeforeStart(item); // 普通点击(未到长按阈值):放行,不影响光标与选区
						return;
					}
					finish(item, item.armed);
				},

				onKeyDown(e) {
					const item = hold.current;
					if (!item) return;
					if (e.key === "Escape") {
						if (e.preventDefault) e.preventDefault();
						if (item.active) finish(item, true);
						else cancelBeforeStart(item);
					}
				},

				onBlur() {
					const item = hold.current;
					if (!item) return;
					if (item.active) finish(item, true);
					else cancelBeforeStart(item);
				},

				abort() {
					const item = hold.current;
					if (!item) return;
					release(item);
					if (!item.active) return;
					postDrop(item.id);
				},
			};
		}

		/* ------------------------------------------------------------ 浮层组件 */

		function formatSeconds(ms) {
			const total = Math.max(0, Math.floor(ms / 1000));
			const m = Math.floor(total / 60);
			const s = total % 60;
			return m > 0 ? m + ":" + (s < 10 ? "0" + s : s) : s + "s";
		}

		// 归属判定锚点:零尺寸、脱离文档流、不接收指针事件——只为"我属于哪个 composer"
		// 提供 DOM 锚点,对布局零影响(package 无关:浮层卡片自己是 position:fixed)
		const MARKER_STYLE = { position: "absolute", left: 0, top: 0, width: 0, height: 0, pointerEvents: "none" };

		/** 把定稿文字追加到原草稿:中英文之间补一个空格,避免"hello世界"这种粘连 */
		function composeDraft(base, text) {
			const head = typeof base === "string" ? base : "";
			const sep = head !== "" && !/\s$/.test(head) ? " " : "";
			return head + sep + text;
		}

		function HoldToTalk(props) {
			const useInput = props.useInput;
			const inputActions = props.inputActions;
			const inputState = typeof useInput === "function" ? useInput((s) => s) : null;

			const rootRef = useRef(null);
			const cfgRef = useRef({ ...FALLBACK_CONFIG });
			const draftRef = useRef("");
			const healthRef = useRef({ status: "unknown", progress: 0 });
			const actionsRef = useRef({ setDraft: null, submit: null });

			const [phase, setPhase] = useState("idle");
			const [interim, setInterim] = useState("");
			const [armed, setArmed] = useState(false);
			const [message, setMessage] = useState("");
			const [meter, setMeter] = useState({ ms: 0, levels: [] });
			const [progress, setProgress] = useState(0);

			if (inputState && typeof inputState.draft === "string") draftRef.current = inputState.draft;
			actionsRef.current.setDraft = inputActions && typeof inputActions.setDraft === "function" ? inputActions.setDraft : null;
			actionsRef.current.submit = inputActions && typeof inputActions.submit === "function" ? inputActions.submit : null;

			useEffect(() => {
				ensureCss();
				bindGlobalOnce();

				let disposed = false;
				let healthTimer = null;
				let messageTimer = null;

				const clearMessageLater = (ms) => {
					if (messageTimer) clearTimeout(messageTimer);
					messageTimer = setTimeout(() => {
						if (!disposed) {
							setMessage("");
							setPhase((p) => (p === "error" ? "idle" : p));
						}
					}, ms);
				};

				const ui = {
					self: null,
					getConfig: () => cfgRef.current,
					setPhase: (p) => {
						setPhase(p);
						broadcastPhase(typeof p === "function" ? "idle" : p);
					},
					setInterim,
					setArmed,
					setMessage,
					setMeter,
					clearMessageLater,
					clearIfIdle: () => {
						setPhase((p) => (p === "error" ? "idle" : p));
					},
					insertText: (text) => {
						const setDraft = actionsRef.current.setDraft;
						if (!setDraft) return false;
						const base = draftRef.current || "";
						const next = composeDraft(base, text);
						try {
							setDraft(next);
						} catch (err) {
							console.warn(TAG, "写入草稿失败", err);
							return false;
						}
						draftRef.current = next;
						if (cfgRef.current.autoSend && actionsRef.current.submit) {
							setTimeout(() => {
								try {
									actionsRef.current.submit();
								} catch (err) {
									/* ignore */
								}
							}, 80);
						}
						return true;
					},
					onModelPreparing: (data) => {
						const ratio = data && typeof data.progress === "number" ? data.progress : 0;
						healthRef.current = { status: "downloading", progress: ratio };
						if (!disposed) setProgress(ratio);
					},
				};

				const controller = createController(ui);
				ui.self = controller;

				const instance = {
					controller,
					// 归属判定:不管浮层卡片当前是否可见,我的节点和这个输入框在同一个
					// composer 卡片里,就归我处理(见 nodeOwnsEditor 的注释)
					ownsEditor: (editorEl) => nodeOwnsEditor(rootRef.current, editorEl),
					onMouseDown: (e) => controller.onMouseDown(e),
					onMouseMove: (e) => controller.onMouseMove(e),
					onMouseUp: (e) => controller.onMouseUp(e),
					onKeyDown: (e) => controller.onKeyDown(e),
					onBlur: () => controller.onBlur(),
					// 麦克风按钮走这里：第一次点击开始录音，第二次点击结束并写入。
					// 与"按住输入框说话"共用同一个 controller，行为一致。
					toggleByButton: () => {
						if (typeof controller.isRecording === "function" && controller.isRecording()) {
							controller.stopByButton();
							return true;
						}
						const started = controller.startRecordingByButton();
						return started !== false;
					},
				};
				registry.instances.push(instance);
				registry.latest = instance;

				// 配置 + 预热模型(后台把 228MB 模型准备好,省得第一次长按干等)
				(async () => {
					try {
						const res = await fetch(API + "/config", { headers: { accept: "application/json" } });
						if (res.ok) {
							const data = await res.json();
							if (!disposed) cfgRef.current = { ...FALLBACK_CONFIG, ...data };
						}
					} catch (err) {
						/* 路由不可用时用默认值 */
					}
					try {
						await fetch(API + "/health?prepare=1", { headers: { accept: "application/json" } });
					} catch (err) {
						/* ignore */
					}
				})();

				healthTimer = setInterval(async () => {
					if (disposed) return;
					try {
						const res = await fetch(API + "/health", { headers: { accept: "application/json" } });
						if (!res.ok) return;
						const data = await res.json();
						const model = (data && data.model) || {};
						healthRef.current = { status: model.status || "unknown", progress: model.progress || 0 };
						if (model.status === "ready") {
							clearInterval(healthTimer);
							healthTimer = null;
						}
					} catch (err) {
						/* ignore */
					}
				}, 3000);

				return () => {
					disposed = true;
					if (healthTimer) clearInterval(healthTimer);
					if (messageTimer) clearTimeout(messageTimer);
					const index = registry.instances.indexOf(instance);
					if (index >= 0) registry.instances.splice(index, 1);
					controller.abort();
				};
			}, []);

			const showCard = phase !== "idle" || interim !== "" || message !== "";

			const levels = meter.levels && meter.levels.length ? meter.levels : [];
			const bars = [];
			for (let i = 0; i < 9; i++) {
				const sample = levels.length ? levels[Math.max(0, levels.length - 9 + i)] : 0;
				const height = Math.max(3, Math.min(18, Math.round(sample * 46)));
				bars.push(h("i", { key: i, style: { height: height + "px" } }));
			}

			let hint;
			if (armed) hint = "松开取消";
			else if (phase === "holding") hint = "松开发送 · 上滑取消";
			else if (phase === "working") hint = message || "识别中…";
			else if (message) hint = message;
			else hint = "";

			const modelHint =
				healthRef.current.status === "downloading"
					? "语音模型准备中 " + Math.round((healthRef.current.progress || 0) * 100) + "%(首次使用需下载 228MB,仅一次)"
					: healthRef.current.status === "error"
						? "语音模型准备失败,请查看宿主日志"
						: "";

			// 外层标记节点**永远渲染**(哪怕卡片隐藏):它是归属判定的锚点,也是
			// 长按在第一次成功之后还能继续工作的前提(见 nodeOwnsEditor 注释)。
			return h(
				"span",
				{ ref: rootRef, className: "dsh-htt-src", style: MARKER_STYLE },
				showCard
					? h(
							"div",
							{ className: "dsh-htt" },
							h(
								"div",
								{ className: "dsh-htt__card" + (armed ? " is-armed" : "") },
								h(
									"div",
									{ className: "dsh-htt__row" },
									h(
										"span",
										{ className: "dsh-htt__mic" + (phase === "holding" && !armed ? " is-live" : "") },
										armed ? "✕" : phase === "holding" ? "●" : phase === "working" ? "⋯" : "🎤",
									),
									h("span", { className: "dsh-htt__wave" }, bars),
									h("span", { className: "dsh-htt__time" }, formatSeconds(meter.ms || 0)),
									// 识别中/出错时给一个显式的 ✕，让用户随时能退出，不再"卡住无路可退"
									phase === "working" || phase === "error"
										? h(
												"button",
												{
													type: "button",
													className: "dsh-htt__close",
													title: "取消",
													"aria-label": "取消语音识别",
													onClick: () => {
														if (ui.self && typeof ui.self.cancel === "function") ui.self.cancel();
													},
												},
												"✕",
											)
										: null,
								),
								hint ? h("div", { className: "dsh-htt__hint" }, hint) : null,
								interim ? h("div", { className: "dsh-htt__text" }, interim) : null,
								!interim && phase === "working" ? h("div", { className: "dsh-htt__text dsh-htt__text--pending" }, "正在识别整段语音…") : null,
								modelHint ? h("div", { className: "dsh-htt__hint dsh-htt__text--warn" }, modelHint) : null,
								healthRef.current.status === "downloading" && progress > 0
									? h("div", { className: "dsh-htt__bar" }, h("span", { style: { width: Math.round(progress * 100) + "%" } }))
									: null,
							),
						)
					: null,
			);
		}

		/* ------------------------------------------------------------ 设置面板 */

		/** 本地可选模型（内置 SenseVoice；用户可自己添加其它） */
		const LOCAL_MODELS = [
			{ id: "sensevoice", label: "SenseVoice（内置，中英日韩粤）" },
		];

		/** 云端常见服务预置。DeepSeek 放第一位——它是官方 ASR，国内直连最省事。 */
		const CLOUD_PRESETS = [
			{
				// DeepSeek 官方 ASR：POST /v1/tools/asr，multipart 传 WAV，不收 model 参数
				id: "https://api.deepseek.com/v1/tools/asr",
				model: "",
				name: "DeepSeek",
				// 用户去这里申请自己的 API Key
				keyUrl: "https://platform.deepseek.com/api_keys",
			},
			{
				id: "https://api.siliconflow.cn/v1/audio/transcriptions",
				model: "FunAudioLLM/SenseVoiceSmall",
				name: "硅基流动",
				keyUrl: "https://cloud.siliconflow.cn/account/ak",
			},
			{
				id: "https://api.openai.com/v1/audio/transcriptions",
				model: "whisper-1",
				name: "OpenAI",
				keyUrl: "https://platform.openai.com/api-keys",
			},
			{
				id: "https://api.groq.com/openai/v1/audio/transcriptions",
				model: "whisper-large-v3",
				name: "Groq",
				keyUrl: "https://console.groq.com/keys",
			},
		];

		/**
		 * 插件设置卡。
		 *
		 * 设计要点（按用户反馈修正）：
		 *  1. 第一/第二选择各自内联自己的模型选择 —— 选本地就在那一项下面列本地模型，
		 *     选云端就在那一项下面填云端参数。不再把所有模型堆到页面底部。
		 *  2. 所有改动先落到本地草稿，最后统一「保存」提交。有未保存改动时按钮高亮，
		 *     给用户明确的确认感，也避免"改一下就发一次请求"。
		 */
		function SettingsCard() {
			const [loading, setLoading] = useState(true);
			const [saved, setSaved] = useState(null);   // 后端最后确认的值
			const [draft, setDraft] = useState(null);   // 界面上的草稿
			const [status, setStatus] = useState("");   // 保存反馈
			const [busy, setBusy] = useState(false);

			useEffect(() => {
				let alive = true;
				fetch(API + "/config", { headers: { accept: "application/json" } })
					.then((r) => r.json())
					.then((d) => {
						if (!alive) return;
						setSaved(d);
						setDraft(d);
						setLoading(false);
					})
					.catch((e) => {
						if (!alive) return;
						setStatus("读取配置失败：" + ((e && e.message) || e));
						setLoading(false);
					});
				return () => {
					alive = false;
				};
			}, []);

			const v = draft || {};
			const account = (saved && saved.account) || null;
			const dirty = Boolean(saved && draft && JSON.stringify(pickComparable(draft)) !== JSON.stringify(pickComparable(saved)));

			function set(key, val) {
				setDraft((prev) => ({ ...(prev || {}), [key]: val }));
			}

			async function save() {
				if (!dirty || busy) return;
				setBusy(true);
				setStatus("保存中…");
				const patch = {};
				const keys = [
					"gestureMode", "autoSend", "primaryProvider", "secondaryProvider",
					"primaryLocalModel", "secondaryLocalModel",
					"primaryLocalModelDir", "secondaryLocalModelDir",
					"primaryCloudEndpoint", "primaryCloudModel", "primaryCloudApiKey",
					"secondaryCloudEndpoint", "secondaryCloudModel", "secondaryCloudApiKey",
					"primaryCloudApiKeyClear", "secondaryCloudApiKeyClear",
				];
				for (const k of keys) {
					if (draft[k] !== undefined && draft[k] !== saved[k]) {
						// 密钥留空表示"不改"，不要用空串覆盖已存的值
						if (/CloudApiKey$/.test(k) && String(draft[k]).trim() === "") continue;
						patch[k] = draft[k];
					}
				}
				// 关键修复：如果本次填了非空 Key，就丢弃对应的"清除"标记。
				// 否则会同时提交 { key: "sk-xxx", clear: true }，后端先把 Key 写入、
				// 又立刻被 clear 清空 —— 表现成"明明填了 Key，保存后还是空的"。
				for (const slot of ["primary", "secondary"]) {
					const keyField = `${slot}CloudApiKey`;
					const clearField = `${slot}CloudApiKeyClear`;
					if (patch[keyField] && String(patch[keyField]).trim() !== "") {
						delete patch[clearField];
					}
				}
				if (Object.keys(patch).length === 0) {
					setBusy(false);
					setStatus("没有实际改动");
					return;
				}
				try {
					const res = await fetch(API + "/config", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(patch),
					});
					let data = null;
					try { data = await res.json(); } catch { data = null; }
					if (res.ok && data && data.ok) {
						setSaved(data.config);
						setDraft({ ...data.config });
						setStatus("已保存 ✓");
						setTimeout(() => setStatus(""), 2000);
					} else {
						setStatus("保存失败：" + ((data && data.error) || "HTTP " + res.status));
					}
				} catch (e) {
					setStatus("保存失败：" + ((e && e.message) || e));
				} finally {
					setBusy(false);
				}
			}

			/** 比较时忽略只读字段（cloudApiKeySet 之类由服务端算出来的） */
			/**
			 * 比较"有没有改动"。
			 *
			 * 只跳过服务端算出来的只读字段（xxxSet）。
			 * 密钥必须参与比较 —— 之前把它也跳过了，导致"只粘贴 Key、其它都不动"时
			 * dirty 永远是 false，保存按钮点不了，用户以为填了却没保存成功。
			 */
			function pickComparable(o) {
				const out = {};
				for (const k of Object.keys(o || {}).sort()) {
					if (/Set$/.test(k)) continue;   // 只读：服务端算的"是否已配置"
					if (k === "enabled") continue;
					out[k] = o[k] === undefined ? "" : o[k];
				}
				return out;
			}

			if (loading) {
				return h("div", { className: "dsh-htt-set" }, h("div", { className: "desc" }, "正在读取配置…"));
			}

			/** 一个"来源"选择块：下拉 + 选中的那一项自己的模型配置 */
			function ProviderBlock(kind) {
				const isPrimary = kind === "primary";
				const providerKey = isPrimary ? "primaryProvider" : "secondaryProvider";
				const current = v[providerKey] || (isPrimary ? "local" : "none");

				const curLocalModel = (isPrimary ? v.primaryLocalModel : v.secondaryLocalModel) || "sensevoice";
				const curCloudEndpoint = (isPrimary ? v.primaryCloudEndpoint : v.secondaryCloudEndpoint) || "";
				// 当前端点对应哪家服务 —— 用来决定"去申请 Key"的链接指向哪里
				const matchedPreset = CLOUD_PRESETS.find((p) => p.id === curCloudEndpoint) || null;
				// 名字不是内置的那几个就算自定义
				const isCustomLocal = !LOCAL_MODELS.some((m) => m.id === curLocalModel);
				// 是否展开自定义输入区，只看"当前模型名是不是内置的"这一个事实。
				// 不要引入额外的持久化标记 —— 之前用 primaryLocalCustom 标记，它被写进配置后
				// 就再也无法通过切回内置模型来收起，表现成"选了自定义就退不出去"。
				const customOpen = isCustomLocal;

				const options = isPrimary
					? [["local", "本地模型（离线免费）"], ["cloud", "云端模型"]]
					: [["none", "不设置"], ["local", "本地模型（离线免费）"], ["cloud", "云端模型"]];

				return h(
					"div",
					{ className: "prov" },
					h(
						"div",
						{ className: "row" },
						h(
							"div",
							null,
							h("div", { className: "label" }, isPrimary ? "第一选择" : "第二选择"),
							h(
								"div",
								{ className: "desc" },
								isPrimary
									? "优先用这个来源识别。"
									: "第一选择不可用时，自动改用这个来源。",
							),
						),
						h(
							"select",
							{ value: current, onChange: (e) => set(providerKey, e.target.value) },
							...options.map(([val, label]) => h("option", { key: val, value: val }, label)),
						),
					),
					// 选中本地 → 就地列本地模型（内置 + 用户自定义）
					current === "local"
						? h(
								"div",
								{ className: "inline-fields" },
								h(
									"div",
									{ className: "field" },
									h("div", { className: "field-label" }, "本地模型"),
									h(
										"div",
										{ className: "picker" },
										h(
											"select",
											{
												value: isCustomLocal ? "__custom__" : curLocalModel,
												onChange: (e) => {
													const val = e.target.value;
													// 选"自定义"：给一个非内置的临时名字，让 customOpen 自然成立
													if (val === "__custom__") {
														set(
															isPrimary ? "primaryLocalModel" : "secondaryLocalModel",
															"my-model",
														);
														return;
													}
													// 选回内置模型：名字变回内置，customOpen 自动为 false，目录清空
													set(isPrimary ? "primaryLocalModel" : "secondaryLocalModel", val);
													set(isPrimary ? "primaryLocalModelDir" : "secondaryLocalModelDir", "");
												},
											},
											...LOCAL_MODELS.map((m) => h("option", { key: m.id, value: m.id }, m.label)),
											isCustomLocal
												? h(
														"option",
														{ key: "cur", value: "__custom__" },
														`自定义：${curLocalModel}`,
													)
												: null,
											h("option", { key: "custom", value: "__custom__" }, "＋ 自定义模型…"),
										),
										customOpen
											? h(
													"button",
													{
														type: "button",
														className: "mini",
														title: "退回内置模型",
														onClick: () => {
															set(isPrimary ? "primaryLocalModel" : "secondaryLocalModel", "sensevoice");
															set(
																isPrimary ? "primaryLocalModelDir" : "secondaryLocalModelDir",
																"",
															);
														},
													},
													"退回内置",
												)
											: null,
									),
									// 自定义展开后：要同时给模型名和目录，缺一跑不了
									customOpen
										? h(
												"div",
												{ className: "custom-box" },
												h(
													"div",
													{ className: "field-desc" },
													"自定义模型需要一个文件夹，里面要有 model.onnx（或 model.int8.onnx）和 tokens.txt。",
												),
												h("input", {
													type: "text",
													placeholder: "模型名称（自己起，用于显示）",
													value: curLocalModel === "sensevoice" ? "" : curLocalModel,
													onChange: (e) =>
														set(
															isPrimary ? "primaryLocalModel" : "secondaryLocalModel",
															e.target.value,
														),
												}),
												h("input", {
													type: "text",
													placeholder: "模型文件夹绝对路径，例如 D:\\models\\my-sensevoice",
													value: v[isPrimary ? "primaryLocalModelDir" : "secondaryLocalModelDir"] || "",
													onChange: (e) =>
														set(
															isPrimary ? "primaryLocalModelDir" : "secondaryLocalModelDir",
															e.target.value,
														),
												}),
											)
										: null,
									h(
										"div",
										{ className: "field-desc" },
										"在本机跑，不联网、不花钱，音频不出这台电脑。",
									),
								),
							)
						: null,
					// 选中云端 → 就地填云端参数
					current === "cloud"
						? h(
								"div",
								{ className: "inline-fields" },
								h(
									"div",
									{ className: "field" },
									h("div", { className: "field-label" }, "云端服务"),
									h(
										"div",
										{ className: "presets" },
										...CLOUD_PRESETS.map((p) =>
											h(
												"button",
												{
													key: p.name,
													type: "button",
													className: "preset",
													onClick: () => {
														set(isPrimary ? "primaryCloudEndpoint" : "secondaryCloudEndpoint", p.id);
														set(isPrimary ? "primaryCloudModel" : "secondaryCloudModel", p.model);
													},
												},
												p.name,
											),
										),
									),
									// 消费提醒：必须在用户填云端之前就说清
									h(
										"div",
										{ className: "cost-warn" },
										"⚠ 使用云端识别会产生费用：每次说话都会把录音上传到该服务并按对方价格计费（按次或按音频时长，各家标准不同）。",
										h("br"),
										"本地模型完全免费、不联网；不确定时请保持「本地模型」。",
									),
									h("input", {
										type: "text",
										placeholder: "接口地址 https://…/v1/audio/transcriptions",
										value: v[isPrimary ? "primaryCloudEndpoint" : "secondaryCloudEndpoint"] || "",
										onChange: (e) =>
											set(isPrimary ? "primaryCloudEndpoint" : "secondaryCloudEndpoint", e.target.value),
									}),
								),
								h(
									"div",
									{ className: "field" },
									h("div", { className: "field-label" }, "云端模型名"),
									h("input", {
										type: "text",
										placeholder: "whisper-1 / FunAudioLLM/SenseVoiceSmall …",
										value: v[isPrimary ? "primaryCloudModel" : "secondaryCloudModel"] || "",
										onChange: (e) =>
											set(isPrimary ? "primaryCloudModel" : "secondaryCloudModel", e.target.value),
									}),
								),
								h(
									"div",
									{ className: "field" },
									h(
										"div",
										{ className: "field-label" },
										"API Key",
										// 旁边直接给申请入口，用户不用自己去找
										h(
											"a",
											{
												className: "key-link",
												href: matchedPreset ? matchedPreset.keyUrl : "https://platform.deepseek.com/api_keys",
												target: "_blank",
												rel: "noreferrer noopener",
												title: "在浏览器中打开，申请或复制 API Key",
											},
											matchedPreset ? `去 ${matchedPreset.name} 申请 Key ↗` : "去申请 API Key ↗",
										),
									),
									h(
										"div",
										{ className: "field-desc" },
										v[isPrimary ? "primaryCloudApiKeySet" : "secondaryCloudApiKeySet"]
											? "已保存，留空表示不修改"
											: "以 sk- 开头的那串才是 Key。列表里的 Tracking ID 不是 Key，复制它会认证失败。",
									),
									h("input", {
										type: "password",
										placeholder: "粘贴 API Key",
										value: v[isPrimary ? "primaryCloudApiKey" : "secondaryCloudApiKey"] || "",
										onChange: (e) =>
											set(isPrimary ? "primaryCloudApiKey" : "secondaryCloudApiKey", e.target.value),
									}),
									// 已存过 key 时给一个清除入口 —— 否则填错了没法处理
									v[isPrimary ? "primaryCloudApiKeySet" : "secondaryCloudApiKeySet"]
										? h(
												"button",
												{
													type: "button",
													className: "mini",
													onClick: () => {
														const clearField = isPrimary ? "primaryCloudApiKeyClear" : "secondaryCloudApiKeyClear";
														setDraft((prev) => ({ ...(prev || {}), [clearField]: true }));
														set(
															isPrimary ? "primaryCloudApiKey" : "secondaryCloudApiKey",
															"",
														);
													},
												},
												"清除已保存的 Key",
											)
										: null,
								),
							)
						: null,
				);
			}

			return h(
				"div",
				{ className: "dsh-htt-set" },
				h("h4", null, "语音输入"),

				// 账号状态：登录了也不等于云端可用，这里如实说明，避免误解
				account
					? h(
							"div",
							{ className: "account " + (account.signedIn ? "on" : "off") },
							account.signedIn
								? "已登录 DeepSeek 账号。注意：云端识别仍需要单独填 API Key，登录态不能直接用，且使用云端会产生费用。"
								: "未登录 DeepSeek 账号。云端识别需要填 API Key；本地识别不受影响。",
						)
					: null,

				// 识别来源：两项各自内联自己的模型配置
				ProviderBlock("primary"),
				ProviderBlock("secondary"),

				h("div", { className: "hint" }, ruleText(v)),

				h("div", { className: "divider" }),

				// 交互
				h(
					"div",
					{ className: "row" },
					h(
						"div",
						null,
						h("div", { className: "label" }, "说话方式"),
						h(
							"div",
							{ className: "desc" },
							v.gestureMode === "toggle"
								? "点一下输入框开始录音，再点一下结束并写入。"
								: "按住输入框说话，松手出字。",
						),
					),
					h(
						"select",
						{ value: v.gestureMode || "hold", onChange: (e) => set("gestureMode", e.target.value) },
						h("option", { value: "hold" }, "按住说（默认）"),
						h("option", { value: "toggle" }, "点一下开始/再点结束"),
					),
				),
				h(
					"div",
					{ className: "row" },
					h(
						"div",
						null,
						h("div", { className: "label" }, "说完自动发送"),
						h("div", { className: "desc" }, "识别完成后直接发送，不用再点发送键。"),
					),
					h("input", {
						type: "checkbox",
						checked: v.autoSend === true,
						onChange: (e) => set("autoSend", e.target.checked),
					}),
				),

				// 统一保存 / 取消
				h(
					"div",
					{ className: "savebar" },
					h(
						"button",
						{ type: "button", className: "save" + (dirty ? " is-dirty" : ""), onClick: save, disabled: busy || !dirty },
						busy ? "保存中…" : "保存",
					),
					h(
						"button",
						{
							type: "button",
							className: "cancel",
							onClick: () => {
								if (!saved) return;
								setDraft({ ...saved });
								setStatus("");
							},
							disabled: busy || !dirty,
						},
						"取消",
					),
					status ? h("span", { className: "status" }, status) : null,
					dirty && !status ? h("span", { className: "status" }, "有未保存的修改") : null,
				),
			);
		}

		/** 用一句话说清当前规则，避免用户对着两个下拉猜 */
		function ruleText(v) {
			const name = (p) => (p === "local" ? "本地" : p === "cloud" ? "云端" : "不设置");
			const p = v.primaryProvider || "local";
			const s = v.secondaryProvider || "none";
			if (s === "none" || s === p) {
				return `当前规则：只用${name(p)}识别；它不可用时直接报错。`;
			}
			return `当前规则：先试${name(p)}，不可用时自动改用${name(s)}，不会让你这一次白说。`;
		}

		/* ------------------------------------------------------- 麦克风按钮图标 */

		/**
		 * 输入框右侧的麦克风按钮。
		 *
		 * 图标用 Lucide 的 mic（ISC 协议，可商用），线条风格与 DSH 自带图标一致。
		 * 交互：点一下开始录音，再点一下停止并写入。与"按住输入框说话"并存，
		 * 两条路走同一套录音/识别/写入逻辑，避免两套实现行为不一致。
		 */
		function MicButton() {
			const [phase, setPhase] = useState("idle");

			// 订阅全局阶段广播：浮层控制器每次换阶段都会通知过来
			useEffect(() => {
				const fn = (p) => setPhase(p);
				registry.phaseListeners.push(fn);
				return () => {
					const i = registry.phaseListeners.indexOf(fn);
					if (i >= 0) registry.phaseListeners.splice(i, 1);
				};
			}, []);

			function toggle(e) {
				if (e) {
					e.preventDefault();
					e.stopPropagation();
				}
				const inst = registry.latest;
				if (!inst || typeof inst.toggleByButton !== "function") return;
				inst.toggleByButton();
			}

			const recording = phase === "holding";
			const busy = phase === "working";

			return h(
				"button",
				{
					type: "button",
					className:
						"dsh-htt-mic" +
						(recording ? " is-recording" : "") +
						(busy ? " is-busy" : ""),
					title: recording ? "点击停止并写入" : busy ? "正在识别…" : "点击说话（点一次开始，再点一次结束）",
					"aria-label": recording ? "停止录音" : "开始语音输入",
					onClick: toggle,
				},
				h(
					"svg",
					{
						viewBox: "0 0 24 24",
						width: 18,
						height: 18,
						fill: "none",
						stroke: "currentColor",
						strokeWidth: 2,
						strokeLinecap: "round",
						strokeLinejoin: "round",
					},
					// Lucide "mic"
					h("path", { d: "M12 19v3" }),
					h("path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }),
					h("rect", { x: 9, y: 2, width: 6, height: 13, rx: 3 }),
				),
			);
		}

		/* --------------------------------------------------- 全局语音浮层（任何页面） */

		/**
		 * 挂在 shell.overlay 上的全局录音入口。
		 *
		 * 为什么需要它：对话输入框的浮层只存在于对话页，人一旦进到设置页，
		 * 那里没有挂载点，说话就没反应。这个组件挂在 shell 层，任何页面都在。
		 *
		 * 触发方式：Alt+S 按住说话、松开出字（不与常见输入法快捷键冲突）。
		 * 落点：当前聚焦的可编辑元素；没有聚焦元素时放进剪贴板并提示。
		 */
		function GlobalVoiceOverlay() {
			const [visible, setVisible] = useState(false);
			const [phase, setPhase] = useState("idle");
			const [text, setText] = useState("");
			const [note, setNote] = useState("");

			useEffect(() => {
				let active = false;
				let holdId = null;
				let chunks = [];
				let sampleRate = 16000;
				let ctx = null;
				let stream = null;
				let node = null;

				function setPh(p) {
					setPhase(p);
					broadcastPhase(p);
				}

				async function start() {
					if (active) return;
					chunks = [];
					holdId = newHoldId();
					setText("");
					setNote("");
					setVisible(true);
					setPh("holding");
					try {
						stream = await navigator.mediaDevices.getUserMedia({ audio: true });
						const Ctor = window.AudioContext || window.webkitAudioContext;
						ctx = new Ctor();
						sampleRate = ctx.sampleRate;
						const src = ctx.createMediaStreamSource(stream);
						// 用 ScriptProcessor 而不是 AudioWorklet：这里只求稳，不追求最低延迟
						node = ctx.createScriptProcessor(4096, 1, 1);
						node.onaudioprocess = (ev) => {
							if (!active) return;
							const input = ev.inputBuffer.getChannelData(0);
							chunks.push(new Float32Array(input));
						};
						src.connect(node);
						node.connect(ctx.destination);
						active = true;
					} catch (err) {
						setPh("error");
						setNote(micErrorMessage(err));
						setTimeout(() => setVisible(false), 3000);
					}
				}

				async function stop(cancel) {
					if (!active) {
						setVisible(false);
						setPh("idle");
						return;
					}
					active = false;
					try {
						if (node) node.disconnect();
						if (stream) for (const t of stream.getTracks()) t.stop();
						if (ctx && ctx.state !== "closed") await ctx.close();
					} catch {
						/* ignore */
					}
					node = null;
					stream = null;
					ctx = null;

					if (cancel) {
						setVisible(false);
						setPh("idle");
						return;
					}

					setPh("working");
					// 合并 + 重采样到 16k
					let total = 0;
					for (const c of chunks) total += c.length;
					const merged = new Float32Array(total);
					let o = 0;
					for (const c of chunks) {
						merged.set(c, o);
						o += c.length;
					}
					const resampled = resampleTo16k(merged, sampleRate);
					if (resampled.length < 1600) {
						setNote("太短了，按住多说一会儿");
						setPh("idle");
						setTimeout(() => setVisible(false), 1800);
						return;
					}
					const pcm = new Float32Array(resampled.length);
					pcm.set(resampled);
					const body = new Uint8Array(pcm.buffer);
					try {
						const res = await fetch(`${API}/asr?mode=final&hold=${encodeURIComponent(holdId)}`, {
							method: "POST",
							headers: { "content-type": "application/octet-stream" },
							body,
						});
						const data = await res.json();
						const out = (data && data.text ? String(data.text) : "").trim();
						if (!out) {
							setNote("没听清，再说一次");
							setPh("idle");
							setTimeout(() => setVisible(false), 1800);
							return;
						}
						setText(out);
						// 落点：当前聚焦的可编辑元素；否则复制到剪贴板
						const el = document.activeElement;
						const editable =
							el && (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT");
						if (editable) {
							try {
								document.execCommand("insertText", false, out);
								setNote("已写入");
							} catch {
								setNote("写入失败，文字已复制");
								copyToClipboard(out);
							}
						} else {
							copyToClipboard(out);
							setNote("已复制到剪贴板，Ctrl+V 粘贴");
						}
						setPh("idle");
						setTimeout(() => setVisible(false), 2200);
					} catch (err) {
						setPh("error");
						setNote("识别失败：" + ((err && err.message) || err));
						setTimeout(() => setVisible(false), 3000);
					}
				}

				function copyToClipboard(t) {
					try {
						navigator.clipboard.writeText(t).catch(() => {});
					} catch {
						/* ignore */
					}
				}

				// Alt+S 按住说话。用 Alt 是为了不和输入法/浏览器快捷键打架。
				function onKeyDown(e) {
					if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "s" || e.key === "S")) {
						e.preventDefault();
						if (!e.repeat) start();
					}
					if (e.key === "Escape" && active) {
						e.preventDefault();
						stop(true);
					}
				}
				function onKeyUp(e) {
					if ((e.key === "s" || e.key === "S") && active) {
						e.preventDefault();
						stop(false);
					}
				}

				window.addEventListener("keydown", onKeyDown, true);
				window.addEventListener("keyup", onKeyUp, true);
				return () => {
					window.removeEventListener("keydown", onKeyDown, true);
					window.removeEventListener("keyup", onKeyUp, true);
					if (active) stop(true);
				};
			}, []);

			if (!visible) return null;
			return h(
				"div",
				{ className: "dsh-htt dsh-htt--global" },
				h(
					"div",
					{ className: "dsh-htt__card" },
					h(
						"div",
						{ className: "dsh-htt__head" },
						h("span", null, phase === "holding" ? "● 正在听…（松开结束）" : phase === "working" ? "⋯ 识别中" : "✓"),
					),
					text ? h("div", { className: "dsh-htt__text" }, text) : null,
					note ? h("div", { className: "dsh-htt__hint" }, note) : null,
				),
			);
		}

		/* --------------------------------------------------------------- 注册 */

		function apply(ctx) {
			ensureCss();
			const slots = ctx.get("slots");
			if (!slots) {
				console.warn(TAG, "slots 服务不可用,浮层未注册");
				return;
			}
			slots.inject("conversation.input.overlay", () =>
				slots.register(
					{
						name: "conversation.input.overlay",
						id: "hold-to-talk",
						order: 30,
					},
					HoldToTalk,
				),
			);

			// 设置面板：按官方的槽位契约注册 —— meta 里用 key 标识归属，
			// 用 inject 把 scope 等服务直接注入组件 props（而不是在外面包一层再传）。
			const configForms = typeof ctx.get === "function" ? ctx.get("configForms") : undefined;
			const scopeApi =
				configForms === undefined && typeof ctx.get === "function" ? ctx.get("settingsScope") : undefined;
			let scope = null;
			try {
				scope =
					(configForms && typeof configForms.get === "function" ? configForms.get("dsh-hold-to-talk") : null) ||
					(scopeApi && typeof scopeApi.bind === "function"
						? scopeApi.bind({ namespace: "dsh-hold-to-talk" })
						: null);
			} catch {
				scope = null;
			}

			const injectSettingsFace = () => ({ scope });

			const registerSettings = (slotName) => {
				try {
					slots.inject(slotName, () =>
						slots.register(
							{
								name: slotName,
								key: "dsh-hold-to-talk",
								order: 40,
								inject: injectSettingsFace,
							},
							SettingsCard,
						),
					);
				} catch (err) {
					console.warn(TAG, "设置槽位注册失败 " + slotName, err);
				}
			};

			for (const slotName of ["settings.plugin.item", "plugins.bundle.config"]) {
				registerSettings(slotName);
			}

			// 输入框右侧的麦克风按钮：与 DSH 工具行按钮同排，点一下开始、再点一下结束
			try {
				slots.inject("conversation.input.right", () =>
					slots.register(
						{
							name: "conversation.input.right",
							id: "hold-to-talk-mic",
							order: 20,
							inject: () => ({ ui: registry.latest }),
						},
						MicButton,
					),
				);
			} catch (err) {
				console.warn(TAG, "麦克风按钮槽位注册失败", err);
			}

			// 全局浮层：设置在设置页等其他界面也能录音。
			// 对话输入框有自己的浮层；这里补一个挂在 shell 层的，任何页面按快捷键都能用，
			// 识别结果写入当前聚焦的可编辑元素，没有就放进剪贴板。
			try {
				slots.inject("shell.overlay", () =>
					slots.register(
						{ name: "shell.overlay", id: "hold-to-talk-global" },
						GlobalVoiceOverlay,
					),
				);
			} catch (err) {
				console.warn(TAG, "全局浮层注册失败", err);
			}
		}

		module.exports = {
			name: "dsh-hold-to-talk",
			inject: ["slots"],
			apply,
			// 仅供 tools/ 下的离线测试驱动核心逻辑;DSH 运行时不会读这个字段
			__test: { createController, composeDraft, resampleTo16k, createBuffer, registry, nodeOwnsEditor, pickInstanceFor },
		};
		return module.exports;
	},
});
