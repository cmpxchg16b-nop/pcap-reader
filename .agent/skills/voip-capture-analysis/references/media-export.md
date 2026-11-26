# 从抓包导出可播放媒体

配套脚本：`scripts/rtp_scan.py`（扫描）、`scripts/rtp_mux.py`（提取+封装）。两者必须放在同一目录（后者 import 前者）。

## 用法

```powershell
$py   = "<python.exe>"
$bin  = "<ffmpeg bin 目录>"
$ws   = "<工作目录>"

# 1) 转经典 pcap（pcapng 解析麻烦，editcap 一步搞定）
& "C:\Program Files\Wireshark\editcap.exe" -F pcap capture.pcapng capture.pcap

# 2) 先看清楚有哪些流（可选，但建议）
& $py scripts\rtp_scan.py capture.pcap

# 3) 提取并封装
& $py scripts\rtp_mux.py capture.pcap $ws\out $bin\ffmpeg.exe $bin\ffprobe.exe
```

产出结构：

```
out\
  call01\
    downlink.mp4  uplink.mp4      成品（H.264 + AAC）
    downlink.h264 downlink.alaw   裸流，便于重新封装
```

- `downlink` = 对端 → 本机；`uplink` = 本机 → 对端
- 地址默认 `192.168.1.147` / `192.168.1.224`，用 `VOIP_LOCAL` / `VOIP_PEER` 环境变量覆盖

## 提取原理

1. 逐包解析 Ethernet → IPv4 → UDP，跳过 VLAN 与 IP 选项。
2. RTP 判定：版本位 = 2，PT 属于已知集合（音频 0/8/9/18，视频 96–127）。
3. 按 5 元组分组，按到达时间切分：间隔 > 30s 视为不同会话。
4. 会话聚类：起始时间相差 30s 内的流归为同一通电话（音频 + 视频 + RTCP 同属一通）。
5. 每一通内按方向拆：`src` 是对端 → downlink；`dst` 是对端 → uplink。

## H.264 去分片

RTP 负载直接是 NAL 头 + 数据，需要重组成 Annex B：

| NAL 类型 | 处理 |
|---|---|
| 1–23（单 NAL） | `00 00 00 01` + 整个负载 |
| 24（STAP-A） | 逐个解出长度前缀的子 NAL，各加起始码 |
| 28（FU-A） | 首片：起始码 + 重建 NAL 头 `(b & 0xE0) \| (fu & 0x1F)`；后续片：只追加数据 |
| 29（FU-B） | 同 FU-A，头部 3 字节 |

SPS(7)/PPS(8) 通常在流开头，保持原顺序即可被解码器识别。

## 帧率是怎么定的

裸 H.264 没有时间戳，`-r` 决定一切。做法是**两遍**：

1. 先写 `.h264`，用 `ffprobe -count_frames` 数出实际解码帧数 N。
2. 跨度取**抓包到达时间**（`最后一包 - 第一包`），不是 RTP 时间戳。
3. `fps = N / 跨度`，再用 `-f h264 -r <fps> -i x.h264` 输入。

为什么不用 RTP 时间戳：对端重启编码或时钟跳变会让时间戳跨度远大于真实通话（实测 130s vs 93s），据此算 fps 会让视频被拉长或压扁。

## ffmpeg 命令模板

```powershell
# 音视频合装
ffmpeg -y -f h264 -r 15.02 -i downlink.h264 -f alaw -ar 8000 -ac 1 -i downlink.alaw `
       -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -c:a aac -b:a 48k out.mp4

# 只有音频
ffmpeg -y -f alaw -ar 8000 -ac 1 -i a.alaw -c:a aac -b:a 48k out.mp4

# 重新封装成更高画质
ffmpeg -y -f h264 -r 15 -i downlink.h264 -f alaw -ar 8000 -ac 1 -i downlink.alaw `
       -c:v libx264 -crf 18 -pix_fmt yuv420p -c:a aac -b:a 96k better.mp4
```

## 排错对照

| 现象 | 原因 | 修法 |
|---|---|---|
| 视频只有十几秒、音频完整 | 用了 `-framerate` 或 `-shortest` | 改输入侧 `-r`，去掉 `-shortest` |
| 视频时长对但画面卡 | fps 算小（用时间戳跨度算） | 用到达时间跨度重算 |
| 成品没有音频 | 只给了视频输入 | 检查 `.alaw` 是否生成、第二条 `-i` 是否传入 |
| 生成了一堆乱码视频 | 非 H.264 流被误判 | NAL 类型 > 6 种即剔除 |
| 一通话被拆成多段 | 中间静音 > 30s 触发切分 | 调大切分阈值 |

## 验收

```powershell
ffprobe -v error -show_entries stream=codec_type,codec_name,width,height,duration `
        -of default=noprint_wrappers=1 out\call01\downlink.mp4
```

正常应看到 `h264` 视频（含分辨率）与 `aac` 音频两条流，且时长与 RTP 抓包跨度基本一致（±2s 内）。
