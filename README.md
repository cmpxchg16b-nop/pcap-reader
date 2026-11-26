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

当前支持项目创建、多文件数据源和本地工作区恢复。普通项目可真实解析 pcap / pcapng（Ethernet + IPv4），展示 SIP over UDP / TCP 的 Call-ID、Headers、SDP、五元组，以及 RTP over UDP 的包数量、完整包大小、PT、SSRC 和 CSRC。H.323 同时提供四层分层统计与部分业务模型：RAS 配对、注册／续注册／解除注册、单段及可信多段呼叫、接通／释放状态、OLC／OLCAck 与 Fast Start 媒体证据均可下钻；证据不足时保持 `partial／unknown`。真实结果标记 `synthetic: false`，初始演示项目仍明确使用模拟数据。界面支持中文和 English、深色与亮色。

真实分析在 Web Worker 中执行，模态浮窗实时显示文件、数据包和结果数量，完成结果保存前锁定工作区操作。localStorage 保存元数据、选择状态和人工媒体映射，真实分析结果保存到 IndexedDB 并在刷新后恢复；原始 File、媒体 Blob 和 Object URL 不持久化。

## Next.js 架构边界

- `src/app/layout.tsx` 负责元数据、全局样式和初始主题；`src/app/client.tsx` 负责挂载原有 React 应用。
- 应用使用 `File`、Web Worker、localStorage 和 IndexedDB 等浏览器能力，因此主界面采用客户端渲染并禁用 SSR；pcap 字节不会上传到服务器。
- `next.config.ts` 使用 `output: 'export'` 和 `distDir: 'build'`，不依赖 Next.js 服务端 API。静态产物需通过 HTTP 服务访问，不能直接用 `file://` 打开，否则 Worker 和静态资源可能受浏览器安全策略限制。

运行 `npm test` 可从真实文件字节验证 **46 项**容器、SIP、H.323 业务、RTP／RTCP、真实媒体重组、容器导出、跨文件、负向和持久化测试；`npm run fixtures:generate` 可重建 **21 份**测试夹具。H.235 解密、SIP over TLS / SCTP、IPv6、VLAN、IP 分片重组、多 SSRC 主辅视频和复杂 NAT／连接复用仍未实现。

### 已验证的媒体能力

- 播放与导出共用按需二次读取原始文件的媒体 Worker，不读取有展示上限的 `media.packetEvents` 补齐字节。支持 64 包乱序窗口、回绕、去重、真实缺口诊断、H.264 单 NAL／STAP-A／FU-A 和同 SSRC 主音频＋telephone-event 分离。
- **全程只 remux，不 re-encode。** H.264 保留 NAL／SPS／PPS，PCMA／PCMU 保留原始编码采样，Opus 保留原生压缩包；不生成 AAC、PCM 或合成 DTMF 音。
- Chrome 150 已真实验证 `video/mp4; codecs="avc1.42C00A"` 的 MSE 播放、暂停、seek 与结束。`alaw` 及 `avc1…, alaw` 的 MSE 检测均为不支持，因此当前播放只开放 H.264 视频，存在 G.711 时页面明确标为仅视频。
- 导出独立于 MSE：MP4 支持 H.264、H.264＋PCMA／PCMU、PCMA／PCMU；Matroska 支持这些轨道及 H.264＋Opus／单 Opus；WAV 支持原始 PCMA／PCMU；Ogg 仅支持原生 Opus。视频默认尽力混入同方向唯一主音频，不兼容或不明时显式降级为仅视频。
- `npx tsx scripts/validate-exports.ts` 对 16 个实际开放组合执行独立探测和完整解码。GUI 本地播放器、Safari／Firefox、真实下载目录写入、超过 200,000 条事件的媒体及多 GiB 文件尚未验收；原始文件目前仍逐文件完整读取。详细证据见 `.ai/memories/9.md` 第 12 节。

## Docker 静态部署

`Dockerfile` 在 `BUILDPLATFORM` 上执行依赖准备、Next.js 构建和静态文件整理，最终运行镜像使用 `TARGETPLATFORM` 的 nginx 或 Caddy 基镜像。构建默认选择 nginx，也可通过 `--target caddy` 切换；运行时均不包含 Node.js 和 `node_modules`。

### nginx（默认）

```bash
docker build -t pcap-reader:nginx .
docker run --rm -p 8080:8080 pcap-reader:nginx
```

`docker/nginx/` 是完整的开箱即用配置目录，包含主配置、MIME 类型、站点配置和安全响应头。镜像已内置该目录，也可在运行时覆盖：

```bash
docker run --rm -p 8080:8080 \
  -v "$PWD/docker/nginx:/etc/nginx:ro" \
  pcap-reader:nginx
```

nginx 使用非特权镜像并监听 `8080`，静态资源缓存一年，HTML 使用 `no-cache`。

### Caddy（可选）

```bash
docker build --target caddy -t pcap-reader:caddy .
docker run --rm -p 8080:8080 pcap-reader:caddy
```

`docker/caddy/Caddyfile` 支持在解析前注入环境变量：

- `SITE_ROOT`：静态文件目录，默认 `/srv`。
- `CADDY_HOSTNAME`：站点地址，默认 `:8080`。设为公开主机名（例如 `pcap.example.com`）后，Caddy 会自动申请和续期 HTTPS 证书，并将 HTTP 重定向到 HTTPS。

自定义配置目录可在运行时挂载：

```bash
docker run --rm -p 8080:8080 \
  -v "$PWD/docker/caddy:/etc/caddy:ro" \
  pcap-reader:caddy
```

公开域名启用 Automatic HTTPS 时，需先让 DNS 指向服务器并放行 80／443 端口，同时持久化证书数据：

```bash
docker run --rm \
  -e CADDY_HOSTNAME=pcap.example.com \
  -p 80:80 -p 443:443 -p 443:443/udp \
  -v "$PWD/docker/caddy:/etc/caddy:ro" \
  -v caddy_data:/data \
  -v caddy_config:/config \
  pcap-reader:caddy
```

### 多平台镜像

```bash
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --target nginx \
  -t registry.example.com/team/pcap-reader:nginx \
  --push .
```

将 `--target` 改为 `caddy` 并调整标签即可构建 Caddy 多平台镜像。`registry.example.com/team` 需替换为实际镜像仓库。

## 参考链接

- [Media Source Extensions API](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API)
- [编解码器参数（codecs parameter）](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/codecs_parameter)
- [MediaSource.isTypeSupported() 静态方法](https://developer.mozilla.org/en-US/docs/Web/API/MediaSource/isTypeSupported_static)
