# pcap-reader

pcap-reader 是一款纯 Web 的 VoIP 抓包分析工具，用于检查 SIP、H.323 信令和 RTP／RTCP 媒体流。抓包只在本机浏览器中处理，不会上传到服务器。

## 界面预览

<p align="center">
  <img src="docs/assets/pcap-reader-light.png" alt="pcap-reader 中文首页" width="49%">
  <img src="docs/assets/pcap-reader-dark.png" alt="pcap-reader 中文首页" width="49%">
</p>

## Features

- **本地抓包分析**：解析 pcap／pcapng，支持 Ethernet 上的 IPv4、IPv6 及混合抓包。
- **SIP 与 H.323 信令**：按 Call-ID 查看 SIP over UDP／TCP；提供 H.323 分层统计、注册与呼叫业务视图及证据下钻。
- **RTP／RTCP 检查**：按五元组聚合流，查看 PT、SSRC／CSRC、包统计、控制报文和原始字节证据。
- **媒体自动关联**：根据 SDP、H.245／Fast Start 关联信令与媒体，支持人工修正 PT 映射。
- **无转码播放与导出**：仅 remux、不 re-encode；支持 H.264 MSE 播放，以及按编码导出 MP4／Matroska／WAV／Ogg。
- **项目工作区**：支持多文件项目、分析进度、结果本地恢复、项目／文件删除、中英文和明暗主题。

## 本地运行

技术栈：Next.js（App Router）、React、TypeScript、MUI。

```bash
npm install
npm run dev
```

`npm run dev` 与 `npm start` 等价，默认监听 `127.0.0.1:7100`，也支持 `--host` 和 `--port` 参数，例如 `npm run dev -- --host 0.0.0.0 --port 7100`。其他常用命令：`npm run typecheck` 执行类型检查，`npm test` 执行真实字节解析测试，`npm run build` 通过 Next.js 静态导出生成 `build/` 生产产物。

真实分析在 Web Worker 中执行，真实结果保存到 IndexedDB；项目元数据和界面状态保存到 localStorage。原始文件内容、媒体 Blob 和 Object URL 不会持久化。

## Next.js 架构边界

- `src/app/layout.tsx` 负责元数据、全局样式和初始主题；`src/app/client.tsx` 负责挂载原有 React 应用。
- 应用使用 `File`、Web Worker、localStorage 和 IndexedDB 等浏览器能力，因此主界面采用客户端渲染并禁用 SSR；pcap 字节不会上传到服务器。
- `next.config.ts` 使用 `output: 'export'` 和 `distDir: 'build'`，不依赖 Next.js 服务端 API。静态产物需通过 HTTP 服务访问，不能直接用 `file://` 打开，否则 Worker 和静态资源可能受浏览器安全策略限制。

`npm test` 覆盖真实字节解析、媒体重组和持久化；`npm run fixtures:generate` 可重建测试夹具，`npx tsx scripts/validate-exports.ts` 可独立验证媒体导出。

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
