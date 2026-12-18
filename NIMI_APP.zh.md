# openDAW 音乐工作站

openDAW Studio 是一款面向 Nimi Desktop 与 Hosted Web 的开源数字音频工作站（DAW）。内置多种合成器、鼓机、采样器、MIDI 效果器与音频效果器，支持多轨时间线编曲、混音、导出混音/分轨或 `.odb` 工程包，并集成 Nimi AI 音乐制作人助手、可选循环乐段生成、分轨分离与 Nimi PC 工程归档。

## 快速开始

1. 启动 openDAW 后，点击 **New Project** 新建空白工程（或点击 **Open Bundle** 打开本地 `.odb` 工程包）。
2. 在访客模式下即可直接编曲、演奏、混音并导出音频或工程包，无需预先登录。
3. 点击顶部工具栏的 **AI Studio** 打开可折叠的 **Nimi AI Producer Studio** 抽屉，按需连接 Nimi PC 使用编曲与混音建议（`producer`）、可选循环/伴奏音频生成（`compose`）、人声与乐器分轨分离（`separate`），或将工程归档至 Nimi PC。

## 模型与配置

所有 AI 模型路由与凭据均由你 Nimi PC 上的 Nimi Center 统一管理，openDAW 不会索取或保存任何第三方 API 密钥。

- **AI 音乐制作人助手（`producer`，AI 必选）：** 基于当前工程的曲名、BPM、拍号与音轨信息，流式输出和弦进行、编曲结构、合成器音色与混音建议。
- **AI 循环与伴奏生成（`compose`，可选）：** 调用 `music.generate` 能力生成音频循环或伴奏，并直接作为新的 Tape 音轨导入当前工程时间线。
- **AI 分轨分离（`separate`，可选）：** 调用 `audio.separate` 能力将音频文件拆分为人声、伴奏、鼓、贝斯及其他分轨并自动建立对应 Tape 音轨（也可通过菜单 **Import → Neural Demux...** 启动）。

## 数据与存储

- **本地访客工程：** 日常编曲的工程、采样与模板保存在浏览器私有文件存储（OPFS）中，连接 Nimi 账号时绝不会静默合并或上传。
- **Nimi PC 工程归档：** 在 AI 抽屉的 **Archive** 标签页中，你可以显式将当前工程打包为完整 `.odb` 文件存入 Nimi PC 受管存储（`assets`），随时重新打开或删除。
- **退出或撤销授权：** 断开连接、切换账号或撤销授权时，应用会立即中止进行中的 AI 生成与分轨任务，并清空内存中的账号归档列表与对话缓存。

## 已知限制

- **跨域隔离要求：** openDAW 的实时 WebAssembly 音频引擎与 AudioWorklet 依赖 `SharedArrayBuffer`（通过 `cross_origin_isolation: true` 启用）。
- **WebCLAP 插件界面：** 依赖 Service Worker 注册的外部 WebCLAP 插件 UI 帧在 Nimi 载体中已禁用。
- **可选音频模型：** 循环生成（`compose`）与分轨分离（`separate`）需在 Nimi Center 配置对应能力模型后方可使用；未配置时核心 DAW 与文本制作人助手仍可正常工作。
- **桌面与网页存储隔离：** Desktop（`managed-web`）与 Hosted Web（`web`）拥有独立的 Nimi Runtime 存储分区，可通过导出 `.odb` 工程包在两端间迁移。

## 帮助与源码

- 上游项目：https://github.com/andremichelle/openDAW
- Nimi 适配仓库：https://github.com/nimiplatform/openDAW
- 问题反馈与支持：https://github.com/nimiplatform/openDAW/issues
