# openDAW 音乐工作站

在浏览器的多轨时间线上编排音频，调节音量并混音导出 WAV。工程可以保存在本机，方便下次接着制作。

## 开始使用网页版

1. 选择 **New Project**，将 WAV 文件拖到时间线上建立音轨。再添加一段音频，就能一起试听。
2. 播放工程，拖动推子调节音量。用 **Save As** 给工程取名，之后可从首页重新打开。
3. 依次选择 **Export** 和 **Mixdown**。确认范围与音频参数，导出并保存 WAV。

## 数据与使用限制

无需登录即可编辑。浏览器需要支持跨源隔离、AudioWorklet 和 WebAssembly。音频延迟取决于设备和浏览器。依赖 Service Worker 的外部 WebCLAP 插件界面在此不可用。

本地工程和采样使用浏览器存储。清除站点数据前，请另存一份 .odb 工程包。WAV 只保留混音结果，无法还原独立音轨。在线音色库会访问外部服务，应用可能收集使用统计和崩溃诊断信息。可选的电脑归档和 AI 工具需要登录并连接 Nimi 电脑，模型操作还需配置兼容模型。

## 获取帮助

[反馈问题](https://github.com/nimiplatform/openDAW/issues) · [上游项目](https://github.com/andremichelle/openDAW)
