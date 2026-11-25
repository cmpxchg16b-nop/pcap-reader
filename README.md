# pcap-reader

## 项目描述

pcap-reader 是一款用于分析和可视化 tcpdump / Wireshark 抓包数据的工具，支持 SIP 信令、H.323 信令及 RTP 媒体流。项目采用纯 Web 架构，基于 MSE（Media Source Extensions）API 实现媒体播放，使用 React 构建页面。

## 目标拆分

### 阶段 1：信令解析与 RTP 流识别

**信令层面**

- 识别抓包文件中包含的通话数量。
- 提取每通电话的主叫与被叫信息，明确谁打给谁。
- 提取通话对应的五元组：`(protocol, SA, SPORT, DA, DPORT)`。
- 解析 Payload Type（PT）映射。

**媒体层面**

- 按五元组聚合，识别抓包文件中的所有 RTP flow。

### 阶段 2：信令与媒体关联及 Web 播放

- 将信令解析得到的 PT 映射与提取出的 RTP flow 建立关联。
- 利用浏览器 MSE API 和二进制数据处理接口，将 RTP 媒体流重新封装（remux）为可在 Web 界面直接播放的流。
- 仅适配最新版本的浏览器。
- 当信令中的 PT 映射与 RTP 包头中的实际 PT 不一致时，允许用户手动建立或修正两者的关联。

### 后续阶段

待定。

## 本地运行

技术栈：Create React App、TypeScript、MUI。

```bash
npm install
npm run dev
```

`npm run dev` 与 `npm start` 等价，默认监听 `127.0.0.1:7100`，也支持 `--host` 和 `--port` 参数。其他常用命令：`npm run typecheck` 执行类型检查，`npm run build` 生成 `build/` 生产产物。

当前提供项目创建、打开与关闭、文件元数据管理、SIP Call-ID 与 RTP 五元组详情的演示 UI，并使用 localStorage 持久化工作区。界面支持中文和 English，默认根据浏览器语言选择，可通过右上角语言菜单切换并保存选择。真实抓包解析、H.323 信令与媒体播放尚未实现。

## 参考链接

- [Media Source Extensions API](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API)
- [编解码器参数（codecs parameter）](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/codecs_parameter)
- [MediaSource.isTypeSupported() 静态方法](https://developer.mozilla.org/en-US/docs/Web/API/MediaSource/isTypeSupported_static)
