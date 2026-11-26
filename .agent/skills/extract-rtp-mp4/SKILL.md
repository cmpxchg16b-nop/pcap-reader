---
name: extract-rtp-mp4
description: 从 SIP 或 H.323 视频会议的经典 pcap 抓包中提取 RTP 音视频，按 Windows 软终端到服务器的上行、服务器到 Windows 软终端的下行分别生成 uplink.mp4 和 downlink.mp4。适用于 Linphone、Ekiga、G.711A/PCMA、H.264、Ethernet/Linux cooked v1/v2 抓包，以及需要分析 RTP 五元组、处理 H.264 FU-A/STAP-A、按实际解码帧数估算帧率并验证 MP4 的任务。默认环境为服务器 192.168.1.224、Windows 客户端 192.168.1.147，Mac Web 终端 192.168.10.201 仅作旁路流量参考。
---

# RTP 抓包转上下行 MP4

## 固定约定

- 上行：`192.168.1.147 → 192.168.1.224`，输出 `uplink.mp4`。
- 下行：`192.168.1.224 → 192.168.1.147`，输出 `downlink.mp4`。
- 每份抓包只包含一通电话，并为每份抓包建立独立输出目录。
- 默认音频为 PCMA/PT 8（也支持 PCMU/PT 0），视频为动态 PT 的 H.264；只选择每个方向的主音频和主视频流。
- 输出使用 H.264 + AAC。每个方向独立从零开始，不补齐视频晚于音频开始的间隙，也不强制音视频等长。

## 执行流程

1. 将抓包复制到当前工作区后再操作，不修改原文件。确认 `ffmpeg`、`ffprobe` 可用；若输入是 pcapng，先用 `editcap -F pcap` 转成经典 pcap。
2. 先扫描并核对方向、五元组、SSRC、PT、包数和时间范围：

```bash
python3 <skill-dir>/scripts/rtp_to_mp4.py call.pcap --scan-only
```

若地址不同，显式传入 `--client-ip` 和 `--server-ip`。不要把 Mac Web 终端、服务器到服务器或 RTCP 流选为成品媒体流。若抓包含多通电话，先按时间或信令拆成每通一个 pcap。
3. 扫描确认后提取。每通抓包使用单独目录：

```bash
python3 <skill-dir>/scripts/rtp_to_mp4.py call.pcap output/01-sip-web-linphone
python3 <skill-dir>/scripts/rtp_to_mp4.py other.pcap output/02-h323-web-ekiga
```

脚本自动完成 RTP 筛选、H.264 去分片、PCMA/PCMU 裸流提取、帧率估算、MP4 封装、ffprobe 检查和 ffmpeg 完整解码验证。默认只保留 MP4；调试时加 `--keep-raw` 保留 `.h264`、`.alaw` 或 `.mulaw`。
4. 检查 stdout 中两个方向均已生成且验证通过。交付前确认每个目录都有 `uplink.mp4` 和 `downlink.mp4`，并报告时长、分辨率及异常低帧率。不要仅凭文件存在就宣称成功。

## 环境特定判断

- 本次 SIP 抓包使用音频 PT 8、视频 PT 106；H.323 抓包使用音频 PT 8、视频 PT 111。新抓包必须重新扫描，不要硬编码沿用。
- 上行帧率可能只有约 1–4 fps，下行通常约 15 fps。按“实际解码帧数 ÷ RTP 到达时间跨度”估算；不要用固定 15 fps 覆盖低帧率，也不要插帧伪装完整。
- 音视频时长可以不同；这反映对应方向实际媒体量，不一定是提取失败。若视频完全无法解码、方向缺失或包数明显异常，应先排查 SSRC/PT 变化、丢包、多通话混入或不支持的编解码。
- 自动视频 PT 识别失败时，可在扫描确认后使用 `--video-pt 106` 等参数限定。遇到 Opus、H.265、多路内容共享或非 IPv4/UDP RTP，不要套用当前脚本；先扩展格式支持。
