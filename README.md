# dsh-hold-to-talk（增强版）

**DSH 输入框的「长按说话」语音输入 —— 在本机识别，说完整段文字直接进输入框。**

> **原始项目来源**
> 本项目基于 [wangzhanchao883/dsh-hold-to-talk](https://github.com/wangzhanchao883/dsh-hold-to-talk)（作者 wangzhanchao883，MIT 协议）修改而来。
> 原始版本使用本地 SenseVoice + sherpa-onnx 离线识别，交互为微信电脑版同款长按手势。
> 本增强版在其基础上增加了**说完自动发送**、**云端/本地识别源可切换**与**可视化设置面板**。
> 本仓库发布的是本地增强版源码，保留原始项目的 [MIT 许可及版权声明](LICENSE)。原始识别逻辑与交互设计归原作者所有；本地增强的改动见下文。

---

## 和原版的区别

| 能力 | 原版 | 本增强版 |
|---|---|---|
| 长按说话、浮层出字 | ✅ | ✅（未改动） |
| 本地 SenseVoice 离线识别 | ✅ | ✅（未改动） |
| **说完自动发送** | 需手改配置，默认关 | ✅ **默认开启** |
| **云端识别源** | 无 | ✅ **可切换 local / cloud / auto** |
| **云端未配置时的处理** | — | ✅ **自动回退本地，不报错** |
| **可视化设置面板** | 无（只能改 YAML） | ✅ **设置里直接改** |

## 识别来源的三种模式

在「设置 → 插件 → dsh-hold-to-talk」里切换，不需要手改配置文件。

| 模式 | 行为 | 适用场景 |
|---|---|---|
| **本地**（默认） | 本机 SenseVoice 推理，不联网、不花钱、音频不出本机 | 日常使用，隐私和成本最优 |
| **云端** | 走你配置的云端 API | 想要更快/更准，且不介意音频上传 |
| **自动** | 先本地，本地不可用时才走云端 | 两边都想留一手 |

**回退保证**：选了云端但没填完参数、或云端请求失败（超时/断网/额度用尽）时，插件会**自动回退第二选择**（若设置了），不会让你这一次白说。回退时浮层会**显示具体原因**，不会让你误以为是云端成功了。

> **云端会产生费用**（官方标价，以 DeepSeek 平台实际为准）：
> 云端识别按**音频时长**计费，DeepSeek 官方文档标价每小时 $0.116（限时五折 $0.058），
> 不足一秒按一秒计。也就是说，说得越多花得越多。
> **本地模型完全免费**、不联网、音频不出本机 —— 不确定时请保持「本地模型」。

> 安全说明：云端 API Key 只保存在宿主侧，**不会发送到浏览器**，界面上只会看到「已配置/未配置」状态。

> 关于账号：DSH 登录了 DeepSeek 账号**不等于**云端识别可用。官方 ASR 接口要求
> `Authorization: Bearer <API Key>`，需要单独申请 Key；登录态（会话凭据）不能直接调用该接口。
> 插件会在设置页如实显示登录状态，并提示这一点。

## 安装

从本仓库安装（DSH 桌面版）：

```bash
dsh plugin --profile desktop add github:Goudan37/dsh-hold-to-talk
```

请在 DSH 桌面端执行安装；**通过源码发布时无需先安装模型或下载额外源码包**。若安装时提示未找到同名包，请确认使用的是支持 GitHub 源的 DSH 版本。安装后重启 DSH，再强制刷新页面（Ctrl+Shift+R）；插件不生效时不修改系统环境。

## 首次使用

页面加载时插件会在后台下载 SenseVoice 模型（`model.int8.onnx`，约 228 MB，来自 `hf-mirror.com`，支持断点续传）。
下载期间长按输入框会显示「语音模型准备中 x%」。

模型缓存在 `~/.dsh/hold-to-talk/models/`，可用配置项 `modelDir` 改位置。

## 使用

在输入框上**按住鼠标不动**约 0.4 秒开始录音，浮层出现后说话，**松手**文字进输入框。
开启「说完自动发送」后，松手识别完成的瞬间直接发送。

| 手势 | 行为 |
|---|---|
| 按住输入框不动 ≥400ms | 开始录音 |
| 移动 >8px / 选中文字 / 提前松手 | 视为普通编辑，不录音 |
| 说话时 | 每 1.5 秒刷新一次浮层预览 |
| 松手 | 解码完整音频，文字写入输入框 |
| 按住上滑 >60px | 浮层变红，松手取消 |
| 按住时按 Esc | 立即取消 |
| 按住超过 60 秒 | 自动结束 |

## 配置项

全部可在设置面板修改；也可以直接写进 profile 的 `cordis.patch.yml`。

```yaml
- id: dsh-hold-to-talk
  name: dsh-hold-to-talk
  config:
    # 交互
    holdThresholdMs: 400      # 长按判定阈值
    cancelSlidePx: 60         # 上滑取消距离
    interimIntervalMs: 1500   # 边说出字刷新间隔
    maxWindowSec: 6           # 预览解码窗口
    minHoldMs: 250            # 短于此丢弃（防误触）
    maxHoldMs: 60000          # 单次上限
    autoSend: true            # 说完自动发送

    # 识别来源（从高到低）
    primaryProvider: local    # local | cloud | none
    secondaryProvider: none   # local | cloud | none
    language: auto            # auto / zh / en / ja / ko / yue
    useItn: true              # 「二零二六」→「2026」
    numThreads: 2

    # 本地模型
    mirror: https://hf-mirror.com
    modelDir: ""

    # 云端仅在选择 cloud 时使用，以下为两个来源各自的配置
    primaryCloudEndpoint: ""   # 例如 https://api.example.com/v1/audio/transcriptions
    primaryCloudApiKey: ""     # 只存宿主侧，请勿写入仓库
    primaryCloudModel: sensevoice
    primaryCloudTimeoutMs: 20000
    secondaryCloudEndpoint: ""
    secondaryCloudApiKey: ""
    secondaryCloudModel: ""
    secondaryCloudTimeoutMs: 20000
```

云端协议对齐 OpenAI 兼容的 `/audio/transcriptions`（multipart 上传 WAV）。也可从界面的预设选择服务，再填写对应的接口、模型和密钥；实际可用字段以安装版本的设置面板为准。

## 运行要求

- DeepSeek Harness（web 或 desktop profile）
- Node.js `>=22.19` 或 `>=24`
- Chromium 内核浏览器（Chrome / Edge），需麦克风权限
- 磁盘约 230 MB（本地模型）
- 依赖 `sherpa-onnx-node`（原生，速度快）与 `sherpa-onnx`（WASM，兜底）

## 常见问题

**长按没反应？** 确认鼠标按住后没有移动超过 8px，且时长超过 400ms。

**浮层显示「语音模型准备中」？** 模型还在下载，等进度跑完；或手动预取：`npm run model:fetch`。

**选了云端但感觉没变快？** 检查设置面板的「云端参数」是否显示「已配置」。未配置时会自动走本地。

**识别不准？** 本地 SenseVoice 对安静环境和普通话效果最好；嘈杂环境可考虑切云端。

## 协议与致谢

本增强版沿用原始项目的 **MIT** 许可，原始许可正文和版权声明见 [LICENSE](LICENSE)。本分支发布内容未替换或去除原作者署名。

### 参考的官方文档

本项目的**云端语音识别**部分，接口规格直接参考了 DeepSeek 官方文档，特此标明：

- **DeepSeek 官方 Speech to Text 指南** — <https://api-docs.deepseek.com/guides/asr/>
- **DeepSeek 官方 Speech to Text API 参考** — <https://api-docs.deepseek.com/api/asr/>

具体借用的内容：

| 项目 | 借用的规格 | 出处 |
|---|---|---|
| 接口地址 | `POST https://api.deepseek.com/v1/tools/asr` | API 参考 |
| 请求格式 | `multipart/form-data`，音频放在 `file` 字段 | API 参考 |
| 音频要求 | 16-bit PCM WAV 或 Ogg Opus；采样率须为 8000/16000/22050/24000/32000/44100/48000 Hz；单声道或立体声（立体声只取左声道）；最大 8 MiB、最长 120 秒 | 使用指南 |
| 语言参数 | **不传** language —— DeepSeek 由音频自动判别语言 | 使用指南 |
| 响应结构 | `{ request_id, text, duration_ms }` | API 参考 |
| 错误码 | 400 / 408 / 413 / 429 / 503 / 504 的含义与处理建议 | 使用指南 |
| 计费方式 | 按音频时长计费（官方标价每小时 $0.116，限时五折 $0.058），不足一秒按一秒计 | 使用指南 |

以上接口约定来自官方文档，不表示 DeepSeek 官方认可或维护本插件。不要将文档示例、或插件预置的第三方服务名称与地址，视为插件的合作或背书声明。

云端部分**只是可选能力**：默认使用本地 SenseVoice 离线识别，不涉及任何官方文档中的接口。

### 其他来源

- 原始项目：[wangzhanchao883/dsh-hold-to-talk](https://github.com/wangzhanchao883/dsh-hold-to-talk)（MIT）
- 识别引擎：[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)
- 识别模型：SenseVoice（[k2-fsa 官方导出](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17)）
- 图标：麦克风图形取自 [Lucide](https://lucide.dev/icons/)（ISC 协议）

以上列出的原项目、识别引擎、模型和图标仅作为来源说明；相关名称和素材的权利归各自作者或组织。
