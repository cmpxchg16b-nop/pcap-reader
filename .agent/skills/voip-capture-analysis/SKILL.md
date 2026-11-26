---
name: voip-capture-analysis
description: Use when capturing or analyzing VoIP traffic on Windows with Wireshark/dumpcap — SIP and H.323 signaling, RTP/RTCP media, codec and capability negotiation, exporting RTP into playable per-direction media files, and diagnosing "signaling works but no media / no video / one-way audio". Covers filter construction that never drops RTP, reliable Wireshark launch on this machine, tshark extraction recipes, and a symptom-to-root-cause table.
whenToUse: The user asks to capture SIP/H.323 calls, inspect SDP or H.245 capability sets, check RTP quality (loss/jitter/codec), export call audio/video, or explain why a call has no picture or no sound.
---

# VoIP 抓包与媒体分析（SIP / H.323）

一条被反复验证过的经验：**这类任务 90% 的"没抓到/没画面"不是网络问题，而是抓包过滤器和解码关联的问题。** 先按本文件的过滤器开工，再谈分析。

## 一、环境基线（Windows + Wireshark 4.6.9 + Npcap 1.88）

这台机器的三个坑，换机后先各验一遍：

1. **Npcap 装的是非 WinPcap 兼容模式**。`wpcap.dll` / `Packet.dll` 在 `C:\Windows\System32\Npcap\`，而 Wireshark 只在自身目录和 System32 根找，所以 dumpcap 会报 `Unable to load Npcap (wpcap.dll)`。解决：启动前把该目录加进 PATH。
   ```powershell
   $env:PATH = "C:\Windows\System32\Npcap;" + $env:PATH
   & "C:\Program Files\Wireshark\dumpcap.exe" -D   # 能列出接口即成功
   ```
2. **进程可能以低完整性级别（Low IL）运行**。此时写不了 `%APPDATA%\Wireshark`，Wireshark 会弹"没有权限创建目录"。把配置/临时目录重定向到工作区：
   ```powershell
   $env:APPDATA="$ws\.ws-profile\appdata"; $env:LOCALAPPDATA="$ws\.ws-profile\localappdata"
   $env:TEMP="$ws\.ws-profile\temp"; $env:TMP=$env:TEMP; $env:USERPROFILE="$ws\.ws-profile\home"
   ```
   若会话是 full-access，可跳过重定向，用默认配置目录。
3. **GUI 进程会被回收**。PowerShell 对 GUI 程序不等待，`Start-Process` 起的 Wireshark 在启动它的 shell 退出后可能被杀。需要常驻时用后台任务持有：
   ```powershell
   $p = Start-Process -FilePath "C:\Program Files\Wireshark\Wireshark.exe" -ArgumentList $argstr -PassThru
   while (-not $p.HasExited) { Start-Sleep -Seconds 3 }
   ```

接口枚举必须用 `dumpcap -D` 取设备名（形如 `\Device\NPF_{GUID}`），不要硬编码 GUID——换机、换网卡都会变。

## 二、过滤器：全部事故的来源

### 抓包过滤（BPF）

```text
udp or (tcp and host <对端IP>) or tcp port 5060 or tcp port 5061
```

- **SIP / RTP / RTCP / H.225 RAS 全在 UDP**，一条 `udp` 收全，不要加端口范围。
- **H.323 呼叫信令 TCP 1720，H.245 在另一条动态 TCP 端口**。只放行 1720 会丢掉能力协商（TCS/OLC），必须放行到对端的全部 TCP。
- **反例（踩过）**：`udp portrange 10000-40000` 会漏掉 44103 / 56424 / 49984 / 55622 这类高位媒体端口。症状就是"信令全有、媒体一个没有"，看起来像对端不发流。

### 显示过滤

```text
sip or rtp or rtcp or h225 or h245
```

- `h225_ras` 在这个版本**不存在**（实测 0 匹配），RAS 用 `h225` 覆盖；`h245` 单独。
- 若 H.245 未自动关联，加 `tpkt` 兜底，至少能看到 TCP 上的 TPKT 原始帧。
- 校验显示过滤器要**看退出码**：`tshark -r f -Y "<expr>" -c 1`。报错文本是 `is not a valid`（没有撇号），用带撇号的正则会让非法过滤器蒙混过关。

## 三、标准流程

1. `dumpcap -D` 选接口 → 确认要有流量的那块网卡（对比全量抓 5 秒的包数，别对着安静的网卡抓）。
2. 启动抓包：GUI 走 `Start-Process` + `-f/-Y/-k`；无人值守走 `dumpcap -f ... -a duration:N -w file`（更稳，建议两者并行，文件是保底证据）。
3. 通话结束后按顺序出结论：`capinfos` → SIP/H.323 信令流程 → RTP 流统计 → 媒体通道与方向。
4. **PT 一致性核对（每通必做，不是只在出问题时）**：把信令层声明的负载类型与实际 RTP 头逐个方向比一遍。
   - SIP：SDP 的 `m=video ... <pt>` / `a=rtpmap:<pt>` ↔ `tshark -T fields -e rtp.p_type`
   - H.323：H.245 OLC 的 `dynamicRTPPayloadType` ↔ 实际 RTP 头 PT
   - 不一致即为对端 bug：严格实现（OPAL/Ekiga）按声明值丢弃 → 黑屏；宽容实现（Linphone）照解 → 正常。这会改变"是谁的问题"的结论，必须先核对再下判断。
5. **归档**：GUI 的实时抓包存在 `%TEMP%\wireshark_*.pcapng`，关窗前复制到工作区；成品用 `tshark -Y "<call filter>" -w call.pcapng` 抽一份小的。

## 四、现象 → 根因速查

| 现象 | 根因 | 处理 |
|---|---|---|
| 只有信令、RTP 为 0 | BPF 限制了媒体端口 | 抓包过滤改 `udp`，别锁 portrange |
| Wireshark 里媒体显示 `data` 而非 RTP | 动态 PT + 无 SDP/H.245 关联 | `tshark -d udp.port==X,rtp` 强制解码 |
| 应答 SDP 里 `m=video 0` + `a=inactive` | 本端拒绝视频（无共同编码/未启用） | 查本端是否启用了该编码器插件 |
| 应答 SDP 里完全没有 video m-line | 对端不支持本端 offer 的视频编码 | 对比两侧编码集，找交集 |
| 抓不到 H.245 / 无能力集 | 只抓了 TCP 1720 | 放行 `(tcp and host <对端>)` |
| 视频 RTP 在收、端口也绑了，但画面全黑 | **信令层（SDP / H.245 OLC）声明的 PT 与实际 RTP 头的 PT 不一致** | 对比 OLC 的 `dynamicRTPPayloadType`（或 SDP 的 `m=`/`rtpmap`）与 `-T fields -e rtp.p_type`；严格实现会按声明值丢弃，宽容实现照解 |
| 视频单通 | 一侧只 ack 了单方向 OLC | 查 H.245 OLC 两个方向 |
| 有图无声 / 有声无图 | 对应媒体流未建立或解码失败 | 分别看音频/视频 RTP 双向包数 |

## 五、详细配方

`references/recipes.md` 里有可直接复制的命令：SIP/SDP 提取与解码、H.323 RAS 注册状态、Q.931 呼叫流程、H.245 TCS/OLC 解读、RTP 强制解码与编码嗅探、最终报告模板。

## 六、导出成可播放的媒体文件

把抓包按"每通电话 × 每方向"还原成 MP4，`scripts/` 下两个脚本配合 ffmpeg 一条命令：

```powershell
& $py scripts\rtp_scan.py capture.pcap                    # 先看有哪些 RTP 流
& $py scripts\rtp_mux.py capture.pcap out_dir $ffmpeg $ffprobe
#  -> out_dir\call01\downlink.mp4 / uplink.mp4
```

默认本机 `192.168.1.147`、对端 `192.168.1.224`；换环境用环境变量 `VOIP_LOCAL` / `VOIP_PEER` 覆盖。

六个必须照做的点（每条都踩过）：

1. 抓包先 `editcap -F pcap in.pcapng out.pcap` 转经典 pcap，解析比 pcapng 简单得多。
2. H.264 必须去分片：单 NAL(1-23)、STAP-A(24)、FU-A(28)、FU-B(29)，重建后补 `00 00 00 01` 起始码。
3. 裸 H.264 的帧率只能用**输入侧 `-r <fps>`**；`-framerate` 对它无效（实测 93s 的视频会被压成 13s）。
4. 帧率 = **实际解码帧数 ÷ 抓包到达时间跨度**。别用 RTP 时间戳算——Ekiga 那路时间戳跨 130s，实际只跑了 93s。
5. 不要加 `-shortest`：上行视频帧数少、时长短，会把完整的音频截断。
6. 误判剔除：NAL 类型超过 6 种且分布均匀（0–31 全出现）= 不是 H.264，是别的 UDP 流被 RTP 启发式误识别。

细节与排错见 `references/media-export.md`。

## 七、本机已知拓扑（2026-11 实测，可能变化）

- `192.168.1.224`：SIP 服务器（UDP 5060）+ H.323 网关注册器 **OpenMCU-ru**（RAS UDP 1719、CS TCP 1720），同时是 MCU，媒体端点在它自己身上。
- `192.168.1.147`（本机）：Ekiga 4.0.2（H.323 终端）、Linphone（SIP 终端）。
- 承载网卡：`以太网 2`（192.168.1.147）。
- Ekiga 的 H.264 **编码**由 `h264_x264_ptplugin.dll`（x264 + `x264plugin_helper.exe` 子进程）承担；**解码**由同目录 `avcodec-53.dll` 承担，其构建串含 `--enable-decoder=h264 --enable-hwaccel=h264_dxva2`，即软解和 DXVA2 硬解都有。排查"Ekiga 看不到对端画面"时**不要**归因于缺解码器。
- 2026-11 实测根因：OpenMCU-ru 的 H.323 视频流 **H.245 OLC 声明 `dynamicRTPPayloadType: 96`，实际 RTP 头是 PT 111**（111 恰是 Ekiga 自己视频流声明的值），OPAL 按 96 收包、把 111 当未知负载丢弃，于是"包到了、端口绑了、解码器在，就是黑屏"。同一台 MCU 的 SIP 侧 SDP 与实际 PT 完全一致（106/106），所以 Linphone 正常。修复只能从 MCU 侧或换终端入手，客户端装任何解码器都无效。
- 系统级安装 VLC / FFmpeg **不会**给 Ekiga 增加任何解码能力：Ekiga 只加载自己目录下的 `avcodec-53.dll` 与 OPAL ptplugin，不读系统 PATH 里的编解码库。
