# API 与技术说明

安装和日常操作请先看 [README](../README.md)。本文说明客户端可以发送什么，以及服务如何处理请求。

## 连接参数

- 默认 Base URL：`http://127.0.0.1:43119/v1`。
- 模型名：`fy-current`。它代表“使用当前 FY 专用卡的模型”，不是 FY 上某个模型的正式名称。
- 认证：请求头 `Authorization: Bearer <API 密钥>`，密钥从扩展设置页复制。
- 默认请求超时：180 秒；建议客户端等待至少 210 秒。

模型清单和生成接口分别为 `GET /v1/models`、`POST /v1/chat/completions`，两者也保留不带 `/v1` 的路径。预检接口为 `POST /v1/fy/preflight`。服务只绑定 `127.0.0.1`，不向普通网页开放 CORS。`/bridge/*` 供扩展内部使用，不作为客户端接入接口。

## 本地预检

连接扩展后，用相同的本地密钥和 Chat Completions 请求体调用 `POST /v1/fy/preflight`。它使用当前项目白名单、敏感内容检查和消息转换逻辑，不打开 FY 页面、不修改参数、不排队、不写入流量日志，也不会自动转为生成。即使请求中写了 `stream: true`，预检也只返回一次 JSON。

例如，把下方 JSON 保存到本机 `request.json`。在 PowerShell 7 中使用客户端已有的本机密钥环境变量 `FY_BRIDGE_KEY`。

```powershell
$headers = @{ Authorization = "Bearer $env:FY_BRIDGE_KEY" }
Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:43119/v1/fy/preflight' -Headers $headers -ContentType 'application/json' -InFile .\request.json -NoProxy -MaximumRedirection 0
```

成功时 `local_only` 为 true。返回值包含请求中的模型、编程模式、超时秒数、输入字节数、输出格式、过滤和完整日志开关。不会返回原文。请留意以下字段。

| 字段 | 如何使用 |
| --- | --- |
| `requested` | 仅列出客户端指定的数值。扩展内的预设和网页实际范围在正式请求时核对 |
| `minimum_context` | 编程模式下按合并后的输入字节数加 256 估算，普通模式为 null。若显式 context 不够，直接返回 413 |
| `model` | 固定组合必须在本地目录中。fy-current 要到正式生成时才能确定实际组合 |

预检通过不能保证网页可用、实际费用、上游模型身份或思考档位。只有把请求另行发送到 `/v1/chat/completions` 才会开始生成。响应不明时请先核实 FY 记录，避免重复扣费。

## 参数与验证范围

```json
{
  "model":"fy/hiagi_google_aistudio/gemini-4-neon",
  "fy_mode":"coding", "fy_project":"demo", "fy_timeout":540,
  "thinking_budget":16000,
  "messages":[{"role":"user","content":"Return a JSON object with the integer sum of 12 and 14."}],
  "response_format":{"type":"json_object"}
}
```

- 请求参数覆盖本机按模型及来源保存的预设。固定 ID 临时切换时先记录原组合参数。网页必须支持所选滑块，修改后重新打开面板核对，再生成并恢复。未核实恢复时保留恢复记录，按提示检查专用卡。手动「应用到专用卡」会长期改变当前选择。
- `fy_verification.requested` 为合并后的请求值，`parameters` 为面板读数，未操作面板时为 null。仅在 FY 提供时记录 `metrics.input/output/reasoning`。缺字段不计为零。耗时含网页操作，点数含其他费用，均不能证明思考 token 数。数值预算不能指定官方档位，拒绝 reasoning_effort 等不支持的选项。
- 编程模式由本地开关或单笔 fy_mode=coding 启用。拒绝未知顶层字段。输入按 UTF-8 字节数加 256 与网页 context 比较，可能提前拒绝中文输入，无法保证上游不会裁剪。超时后仍可能扣费。公开版常规模式同样只接受下表中的参数。
- response_format 支持 json_object 或 json_schema（含 name 和根类型为 object 的 schema）。校验支持 type、description、标量 enum、properties、required、布尔 additionalProperties 和数组 items。限制嵌套深度 10。输出须为完整 JSON 对象，不接受代码围栏。约束通过提示词和本地验证实现，不合格时不重试。
- 或提供 tools 数组（至多 32 项 type=function，function 提供 name、可选 description 和对象 parameters），tool_choice 只支持 auto / required。返回 fy_tool_proposal 或首个流式 delta 的同名建议，参数按声明检查。没有原生工具回合，不会自动执行。客户端必须另行审核工具权限及参数。
- 完整日志默认关闭，旧日志不变。敏感信息拦截是启发式检查。项目白名单只检查客户端声明，不能隔离文件或保证匿名。恢复备份会临时包含卡片配置。统计记录保留最近 60 笔的时间、组合、结果、数值参数和已知计量，不存题面或回复。独立行为抽检不套用业务预设。

## 行为抽检

仅在用户主动确认后，扩展通过本机鉴权接口 POST `/bridge/probe` 提交选中组合 target（id 和 price），GET 同一路径只返回进度与最近一轮概要。正在执行的抽检会拒绝并发请求，不能与业务队列交叉。三个独立数字题通过现有任务分发流程逐题生成，每笔均检查组合、预算、恢复状态与响应字段。没有自动重试。中途停止时已知点数只能反映取得结算的部分。

随包使用 [Dubias SDK](https://lm.ikale.io/docs/sdk/) 的 lmfpd-sdk 0.4.0 与 lmfpd-data 0.0.1798712267501（2026-12-30），代码和参考数据按 MIT 许可证存放在 vendor/dubias。使用本地 source 读取，不联网更新，不将凭证、业务聊天或样本交给检测站。数据版本固定，更新需替换匹配的 SDK 与参考数据。三题都完整且可评分时显示库内首位及置信度。低于 75%、样本不全、序列重复或无校准排名时不下结论。SDK 0.4.0 的 evidence.insufficient 对所有库内排名均为 true，它表明无法证明身份，不影响库内排序。行为检测针对抽检样本，不为普通请求提供身份保证。

## 模型与核验字段

连接后 `/v1/models` 从专用卡 Pro 菜单列出能唯一定位的组合。固定 ID 形如 `fy/<来源>/<模型>`，两段分别经 encodeURIComponent 编码。不要自行猜测 ID。官方聚合在 `fy-current` 下记录实际返回路线，不作为固定上游列出。刷新清单会更新服务端列表。旧 ID 不可用、同一组合系数变动或网页无法确认时停止，不改用其他模型。

成功结果及缓冲 SSE 分块含 `fy_verification`。拦截时查看 `error.fy_verification`。其中 `selected` 是网页组合，`reported` 是响应中的 model_id、model_provider、model_price 和可用的 version、system_fingerprint，`points` 来自 usage.total_points，缺失为 null。不会把余额或系数当成点数。状态 baseline、match、missing、change 分别表示首次、相符、缺回报和变化。routeConfirmed 记录结束时的网页核对，blocked 记录指纹拦截。HTTP 422 后不要自动重试。

每个组合独立保存基准。插件逐事件核对回报，直接矛盾不能采纳。基准中已有的字段消失也会拦截。动态聚合没有可独立核对的固定上游。FY 自报信息始终无法排除中转站伪造或替换模型。检查不会产生额外的模型请求。

## 消息与参数

示例请求体：

```json
{
  "model": "fy-current",
  "messages": [
    { "role": "system", "content": "请用简洁的中文回答。" },
    { "role": "user", "content": "你好。" }
  ],
  "stream": false
}
```

支持的顶层字段：

| 字段 | 说明 |
| --- | --- |
| `model` | 填写 `fy-current` 或目录中的固定组合 ID。保留旧名 `aifun-current` 仅用于兼容升级前的客户端配置 |
| `messages` | 1—2000 条消息，每条包含 `role` 与 `content`，可带发言者 `name`。正文可为字符串或一组 `type: "text"` 片段 |
| `stream` | 可选布尔值，默认 `false` |
| `n` | 可选，只允许 `1` |
| `stream_options` | 可选，只支持布尔字段 `include_usage` |
| `max_tokens` | 可选正安全整数；映射到 FY `model.completion_params.max_tokens`，受当前模型 `parameter_ranges.max_token` 的支持标记与范围约束 |
| `temperature` | 可选 0—2 数字；映射到对应 completion 参数，再按模型范围检查 |
| `thinking_budget`, `top_k`, `context` | 整数，最终以当前网页滑块可保存范围为准 |
| `presence_penalty`, `frequency_penalty` | -2 到 2，受当前模型范围和步长限制 |
| `fy_mode`, `fy_project`, `fy_timeout` | coding、项目标识、30 到 1800 整秒 |
| `response_format`, `tools`, `tool_choice` | 仅限编程模式，详见上文 |
| `top_p` | 可选 0—1 数字；映射到对应 completion 参数，再按模型范围检查 |

支持 `system`、`developer`、`user` 和 `assistant`。助手消息结尾可用于续写。已完成的工具调用及其结果按原顺序作为历史文本发送给 FY。缺少结果的调用、图片和音频会返回 400，并提示具体消息序号。

系统和开发者指令按出现顺序写入 FY 主提示词。对话中穿插的指令也会在历史中标出位置。单条无署名的用户输入直接发送，有历史或发言者名称时则以 JSON 文本传入，保留消息顺序和名称。

请求体最大 2 MiB。网站自身还可能有更小的长度限制，工具不会自动截断上下文。

## 返回结果与排队

非流式返回 Chat Completions JSON，内容位于 `choices[0].message.content`。流式请求在生成和配置恢复完成后发送 SSE，以 `[DONE]` 结束；不提供实时 token 流。`finish_reason` 支持 `stop`、`length` 和 `content_filter`。FY 的点数不是模型 token 数，因此 `usage` 为 `null`。

一次只在 FY 执行一个请求，最多另有 8 个请求排队。停止反代会取消当前请求，并让尚未发送的排队请求返回停止错误；不会自动重发这些请求。

| HTTP 状态 | 常见原因 |
| --- | --- |
| 400 | 模型名、消息格式或参数不受支持 |
| 401 | API 密钥不正确 |
| 403 | 项目标识未获允许，或请求来源不允许 |
| 409 | 尚未选择专用卡，或有其他连接占用 |
| 413 | 请求体过大或显式编程上下文不足 |
| 422 | 模型字段核验或服务端输出结构校验未通过。生成可能已经扣费，请查看 `error.fy_verification`，不要自动重发 |
| 423 | 上次任务的配置尚未恢复 |
| 429 | 等待队列已满 |
| 502 | FY 生成失败、回复格式变化或浏览器任务失联 |
| 503 | 反代未连接、正在停止，或排队请求被停止 |
| 504 | 请求超时或客户端已取消 |

## 配置、会话与恢复

每次任务会先备份专用卡配置，再临时写入系统指令，将记忆设为 0，并清空额外前后置词、世界书、正则、摘要和记忆宫殿，关闭自动生图。生成前会读取 FY 的提示词调试结果，确认系统提示词和记忆符合要求；不符合时不会开始生成。

固定组合请求会先备份原模型和网页参数，再切换到目标组合。数值按客户端、组合预设、目标网页原值的顺序取用。修改后重新打开面板核实。指定 max_tokens、temperature 或 top_p 时还会检查 FY 配置中的模型能力。普通模式下超出上限的 max_tokens 可按网页上限下调，编程模式要求精确匹配。结束时先核对网页是否被手动改动，再尝试恢复原组合和参数。遇到冲突时会保留恢复信息，等待人工处理。

通过 FY 当前选择的会话 ID 继续对话；在“新对话”状态下，首个请求创建会话并保存返回的 ID，后续复用。记忆始终为 0，完整上下文由客户端提供。任务期间不要手动切换会话。

超时、取消、网络断开和浏览器崩溃均不自动重发。本地取消无法保证网站已经开始的生成立即停止；重新提交前应先确认是否已有结果。

## 本地文件与浏览器后台

扩展的 `chrome.storage.local` 保存连接地址、密钥、专用卡、预设、隐私设置、核验基准、近期统计和未恢复的原配置。不会持久化待执行请求队列或回复正文，也不导出 FY Cookie。

扩展的 `chrome.storage.local` 保存连接地址、密钥、专用卡和未恢复的原配置，不保存待执行请求队列或回复，不同步到云端，也不导出 FY Cookie。

回复流中的空 `data:` 按空事件忽略。非空数据无法解析时仍返回失败，不将部分正文当作完整回复，也不重发。仅在开启完整日志时，扩展在 `chrome.storage.session` 的 `lastStreamFailure` 中额外保留最近一次解析失败的任务 ID、会话 ID、事件位置、正文字符数、最多 65536 字符的部分正文和最多 512 字符的异常数据。该摘要只保存在本次浏览器会话内，可在扩展后台开发者工具中读取，关闭浏览器后清除；完整原始数据另外写入下述后台文件日志。

`.local/fy-bridge/token.txt` 保存首次运行时用 32 字节安全随机数生成的密钥，后续复用；`connection.txt` 是本机连接信息副本，`native-start.log` 记录服务启动信息。`.local/native-messaging/` 保存安装器生成的启动程序和浏览器登记文件。请勿将 `.local/` 随源码分发。旧 `.local/aifun-bridge/` 的密钥会迁移到当前数据目录。

## FY 请求与响应日志

下述完整记录需主动开启。

后台默认把每次客户端请求以及反代发往 FY、从 FY 收到的数据追加到 `.local/fy-bridge/logs/fy-traffic-YYYY-MM-DD.log`，日期按北京时间划分。无需打开设置页，没有新增界面或按钮。更新后需停止旧服务、重新加载扩展并重新启动反代，服务和扩展必须一起更新。

日志是 UTF-8 JSON Lines（每行一条 JSON），保留完整业务正文，不以诊断摘要代替原始数据。记录聊天生成、提示词调试、配置读取、临时配置写入和原配置恢复。请求在发送前记录，响应按接收顺序、在任何 JSON/SSE 解析之前分段落盘，所以无法解析的数据和 HTTP 错误响应正文也会保留。认证请求头不会写入日志。主动放进正文的任何凭据仍会随正文保存；记录的请求头仅含反代主动设置的业务头，响应头仅含内容类型、长度、编码、日期及请求 ID。

| 记录 | 内容 |
| --- | --- |
| `client_request` | 客户端传入的完整消息对象，以及转换后的系统提示词和玩家输入 |
| `request` | FY 接口路径、方法、请求头和实际序列化的完整请求正文；表示一次发送尝试 |
| `response_headers` | FY 的 HTTP 状态与上述响应头 |
| `response_chunk` | 原始响应片段的 UTF-8 文本、原始字节的 Base64、字节偏移及分段序号 |
| `response_end` | 是否接收完整、接收字节数、解码尾部文本及读取错误 |
| `transport_error` | 网络错误、超时或取消信息 |
| `bridge_result` | 扩展交回的完整结果、错误和配置恢复状态 |

用 `jobId` 关联同一客户端任务，`captureId` 关联一次页面操作，`exchangeId` 关联一次 FY HTTP 请求。初次连接和手动配置恢复不属于生成任务，`jobId` 可以为空。按同一 `exchangeId` 的 `chunkNumber` 顺序拼接 `response_chunk.text`，再追加 `response_end.decoderTail`，可还原解析器收到的全文；逐段解码并拼接 `base64` 可还原浏览器交付的响应体字节（HTTP 解压后、文本解码前，不含 TLS 或 HTTP 分块封装）。

网络中断、超过现有 8 MiB 接收上限、关闭页面或进程崩溃时，只能保留已经收到并写入的部分；`complete: false` 或缺少 `response_end` 表示响应未确认完整。写盘或日志通道失败会在后台控制台记录，生成不会因此自动重发；该次页面操作停止继续写入，返回结果附带 `trafficLogIncomplete`。日志不自动删除、不自动上传、不随仓库提交，长期使用会占用磁盘空间，其中包含完整提示词、历史、回复和卡片配置，应按私人对话资料保管。

## 手动运行与开发

本项目使用 Node.js 内置模块，不需要 `npm install`。安装浏览器启动器后，可以通过 `手动启动服务.cmd` 运行服务，或直接执行：

```powershell
node .\server.mjs --port 43119 --timeout-seconds 180
```

可选 `--app-id` 指定初始卡片 UUID，扩展连接时仍会按所选专用卡配置。默认不设置 Windows 开机自启。手动服务在原终端按 Ctrl+C 结束；扩展只自动关闭由浏览器启动器管理的服务。

FY 网站接口与浏览器页面可能变化。出现不支持的配置、调试或回复结构时，工具会返回错误，避免使用未经确认的内容继续生成。


## 版本记录

- 1.3.1 增加本地请求预检，复查合并后的消息，严格检查输出约束。恢复期间保持连接，生成前再次检查超时和取消。
- 1.3.0 增加组合参数预设、历史统计、编程模式和隐私设置。
- 1.2.0 增加独立行为抽检与闲置旧服务接替。
- 1.1.0 增加来源和模型切换、固定组合 ID 与逐笔字段核对。
