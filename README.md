# pcap-reader

## 项目描述

pcap-reader 是一款用于分析和可视化 tcpdump / Wireshark 抓包数据的工具，支持 SIP 信令、H.323 信令及 RTP 媒体流。项目采用纯 Web 架构，基于 MSE（Media Source Extensions）API 实现媒体播放，使用 Next.js（App Router）和 React 构建页面。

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

技术栈：Next.js（App Router）、React、TypeScript、MUI。

```bash
npm install
npm run dev
```

`npm run dev` 与 `npm start` 等价，默认监听 `127.0.0.1:7100`，也支持 `--host` 和 `--port` 参数，例如 `npm run dev -- --host 0.0.0.0 --port 7100`。其他常用命令：`npm run typecheck` 执行类型检查，`npm test` 执行真实字节解析测试，`npm run build` 通过 Next.js 静态导出生成 `build/` 生产产物。

当前支持项目创建、多文件数据源和本地工作区恢复。普通项目可真实解析 pcap / pcapng（Ethernet + IPv4），展示 SIP over UDP / TCP 的 Call-ID、Headers、SDP、五元组，以及 RTP over UDP 的包数量、完整包大小、PT、SSRC 和 CSRC；真实结果标记 `synthetic: false`，初始演示项目仍明确使用模拟数据。界面支持中文和 English、深色与亮色。

真实分析在 Web Worker 中执行，模态浮窗实时显示文件、数据包和结果数量，完成结果保存前锁定工作区操作。localStorage 保存元数据和选择状态，真实分析结果保存到 IndexedDB 并在刷新后恢复。

## Next.js 架构边界

- `src/app/layout.tsx` 负责元数据、全局样式和初始主题；`src/app/client.tsx` 负责挂载原有 React 应用。
- 应用使用 `File`、Web Worker、localStorage 和 IndexedDB 等浏览器能力，因此主界面采用客户端渲染并禁用 SSR；pcap 字节不会上传到服务器。
- `next.config.ts` 使用 `output: 'export'` 和 `distDir: 'build'`，不依赖 Next.js 服务端 API。静态产物需通过 HTTP 服务访问，不能直接用 `file://` 打开，否则 Worker 和静态资源可能受浏览器安全策略限制。

运行 `npm test` 可从真实文件字节验证容器读取、UDP／TCP 协议解析、TCP 乱序与重传重组、跨文件聚合和负向边界；`npm run fixtures:generate` 可重建最小测试夹具。H.323、SIP over TLS / SCTP、IPv6、VLAN、IP 分片重组、信令媒体关联与媒体播放尚未实现。

## 参考链接

- [Media Source Extensions API](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API)
- [编解码器参数（codecs parameter）](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/codecs_parameter)
- [MediaSource.isTypeSupported() 静态方法](https://developer.mozilla.org/en-US/docs/Web/API/MediaSource/isTypeSupported_static)
