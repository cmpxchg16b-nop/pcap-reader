# voip-capture-analysis 技能包

Windows 上用 Wireshark/tshark 抓与分析 VoIP 流量（SIP / H.323），并把抓包里的 RTP
按"每通电话 × 每方向"还原成可播放的 MP4。

核心内容：

- 抓包过滤器怎么写才不丢 RTP（`udp` 全收，别锁 portrange）
- dumpcap / Wireshark 在本机的启动坑（Npcap 非兼容模式、Low IL、GUI 进程被回收）
- 信令（SDP、H.245 OLC/TCS）与实际 RTP 的 PT 一致性核对
- RTP 去分片重组成 H.264 Annex B，再与 G.711 A-law 音轨封装成 MP4
- "有信令没媒体 / 有媒体黑屏 / 单通 / 有图无声"的现象 → 根因速查表

## 安装

把整个 `voip-capture-analysis` 目录解到技能目录下：

```powershell
Expand-Archive .\voip-capture-analysis.zip -DestinationPath $env:USERPROFILE\.dsh\skills -Force
# 结果：%USERPROFILE%\.dsh\skills\voip-capture-analysis\SKILL.md
```

放好后新开一个会话即可被识别为技能（名称 `voip-capture-analysis`）。

## 依赖

| 依赖 | 用途 | 说明 |
|---|---|---|
| Python 3.9+ | `scripts/*.py` | 只用标准库，无需 pip 安装 |
| ffmpeg / ffprobe | 封装 MP4、数帧 | 需要支持 `libx264` 与 `aac` 的构建 |
| Wireshark 4.x | `tshark` / `editcap` / `dumpcap` | 抽取信令、pcapng→pcap 转换 |
| Npcap | 抓包驱动 | 非 WinPcap 兼容安装时，启动前把 `C:\Windows\System32\Npcap` 加进 PATH |

## 快速上手：抓包 → MP4

```powershell
# 0) 先转经典 pcap（脚本只吃经典 pcap，不认 pcapng）
& "C:\Program Files\Wireshark\editcap.exe" -F pcap capture.pcapng capture.pcap

# 1) 扫描：先看清有哪些 RTP 流（可选但强烈建议）
py -3 scripts\rtp_scan.py capture.pcap

# 2) 提取 + 封装（本机与对端 IP 用环境变量指定）
$env:VOIP_LOCAL = "192.168.1.147"     # 本机地址
$env:VOIP_PEER  = "192.168.1.224"     # 对端地址
py -3 scripts\rtp_mux.py capture.pcap .\out "C:\ffmpeg\bin\ffmpeg.exe" "C:\ffmpeg\bin\ffprobe.exe"
```

产出：

```
out\call01\downlink.mp4   # 对端 → 本机
out\call01\uplink.mp4     # 本机 → 对端
out\call01\downlink.h264  downlink.alaw   # 中间裸流，便于重新封装
```

`VOIP_LOCAL` / `VOIP_PEER` 默认是 `192.168.1.147` / `192.168.1.224`，换环境必须覆盖。

## 六个必须照做的点

1. 抓包先进 `editcap -F pcap` 转经典 pcap。
2. H.264 必须去分片：单 NAL(1–23)、STAP-A(24)、FU-A(28)、FU-B(29)，重建后补 `00 00 00 01`。
3. 裸 H.264 的帧率只能用输入侧 `-r <fps>`，`-framerate` 无效。
4. 帧率 = 实际解码帧数 ÷ 抓包到达时间跨度，别用 RTP 时间戳算。
5. 不要加 `-shortest`：上行视频短，会把完整音频截断。
6. NAL 类型超过 6 种且分布均匀 = 不是 H.264，是别的 UDP 流被误判，剔除。

## 包内结构

```
voip-capture-analysis\
  SKILL.md                 技能主文件（frontmatter + 全部要点）
  README.md                本文件
  references\
    recipes.md             可直接复制的命令：SIP/SDP 解码、H.323 RAS、Q.931、H.245 TCS/OLC、RTP 强制解码
    media-export.md        导出媒体的原理、帧率算法、ffmpeg 模板、排错表
  scripts\
    rtp_scan.py            扫描 pcap 里的 RTP 流（五元组、包数、PT、时长、fps 估算）
    rtp_mux.py             按通话×方向提取，H.264 去分片 + A-law 音轨，封装 MP4
```

`rtp_mux.py` 会 `import rtp_scan`，两个脚本必须放在同一目录。

## 已知限制

- 只解析**经典 pcap**（magic `a1b2c3d4`），pcapng 请先用 `editcap` 转。
- 只支持 Ethernet / VLAN + IPv4 + UDP；IPv6、Linux cooked capture、IP 分片不处理。
- 音频按 G.711 A-law 8 kHz 单声道处理；G.729/Opus/AMR 等需要自行改 `rtp_mux.py` 的音频路径。
- 视频只做了 H.264 去分片；H.263/H.265 需要另加 depacketizer。
- 通话切分依赖"同一流间隔 > 30 s 断开"，超长静音的通话可能被拆成多段。
