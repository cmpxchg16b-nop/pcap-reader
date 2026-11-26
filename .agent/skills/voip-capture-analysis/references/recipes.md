# tshark 配方集

以下命令均在 Windows + Wireshark 4.6.9 实测通过。约定：

```powershell
$ts = "C:\Program Files\Wireshark\tshark.exe"
$ci = "C:\Program Files\Wireshark\capinfos.exe"
$f  = "C:\path\to\capture.pcapng"
```

## 0. 抓包启动

```powershell
$env:PATH = "C:\Windows\System32\Npcap;" + $env:PATH
& "C:\Program Files\Wireshark\dumpcap.exe" -D          # 取 \Device\NPF_{GUID}

# 无人值守落盘（推荐同时开一份，作为保底证据）
& "C:\Program Files\Wireshark\dumpcap.exe" -i '\Device\NPF_{GUID}' `
  -f 'udp or (tcp and host 192.168.1.224) or tcp port 5060 or tcp port 5061' `
  -a duration:600 -w "$ws\captures\voip.pcapng"
```

GUI 版：

```powershell
$argstr = '-i "{0}" -f "{1}" -Y "{2}" -k' -f $if1,$flt,$disp
Start-Process -FilePath "C:\Program Files\Wireshark\Wireshark.exe" -ArgumentList $argstr
```

> `-f` 的值含空格，`-ArgumentList` 传数组会拆参数，必须拼成一个带引号的字符串。

## 1. 通用：先看全貌

```powershell
& $ci -c -u -a $f                                  # 包数、时长、首末包
& $ts -r $f -q -z io,phs                           # 协议层次（判断有没有 h245/rtp）
& $ts -r $f -q -z conv,udp | Select-String '192.168.1'   # 谁和谁在传，包数/字节
& $ts -r $f -q -z conv,tcp | Select-String '192.168.1'
```

判断媒体通道的技巧：H.323 的音频/视频各占一对端口，RTCP 通常是 RTP 端口 +1。

## 2. SIP 信令

```powershell
& $ts -r $f -Y "sip" -T fields -e frame.number -e frame.time_relative `
  -e ip.src -e ip.dst -e _ws.col.Info -E separator=" | "
```

### 2.1 提取 SDP 并解码

`-e sip.msg_body` 返回的是 **hex 字符串**，要自己转 ASCII：

```powershell
function Decode-Sdp($frame) {
  $hex = (& $ts -r $f -Y "frame.number==$frame" -T fields -e sip.msg_body 2>&1) -join ''
  $hex = $hex -replace '[^0-9A-Fa-f]',''
  if ($hex.Length -lt 4) { return "(无 SDP)" }
  $bytes = for ($i=0; $i -lt $hex.Length; $i+=2) { [Convert]::ToByte($hex.Substring($i,2),16) }
  [System.Text.Encoding]::ASCII.GetString($bytes)
}
```

快速版（不写函数）：

```powershell
& $ts -r $f -Y "frame.number==328" -V |
  Select-String 'Media Description|Media Attribute|Connection Information'
```

### 2.2 编码能力对照表

从 offer 的每条 `m=` + `a=rtpmap` 列全，再从 answer 看实际选中：

| 字段 | 含义 |
|---|---|
| `m=audio <port> RTP/AVP <pt...>` | 端口 0 = 拒绝该媒体 |
| `a=rtpmap:<pt> <name>/<clock>` | 编码名与时钟 |
| `a=fmtp:<pt> ...` | profile / packetization-mode / useinbandfec |
| `a=sendrecv/sendonly/recvonly/inactive` | 方向 |

`profile-level-id` 解读：`42` = Baseline，`64` = High，后两位是 Level（`1f`=3.1，`20`=3.2，`28`=4.0）。

## 3. H.323 信令

### 3.1 RAS 注册状态（网关注册）

```powershell
& $ts -r $f -Y "h225" -T fields -e frame.number -e frame.time_relative `
  -e ip.src -e ip.dst -e _ws.col.Info -E separator=" | "
```

取注册细节（TTL、端点标识、别名）：

```powershell
& $ts -r $f -Y "frame.number==48" -V |
  Select-String 'timeToLive|endpointIdentifier|terminalAlias|gatekeeperIdentifier|callSignalAddress|productId'
```

要点：TTL 由网关批准（常见 600 s），到期前必须重新 RRQ；`URQ/UCF` 表示注销。

### 3.2 Q.931 / H.225 呼叫流程

`setup → callProceeding → alerting → connect → releaseComplete`，跑在同一条 TCP 1720 上。用 `-Y "q931"` 过滤。

### 3.3 H.245 能力集与通道方向

**前提**：抓包必须包含 H.245 那条动态 TCP（见 SKILL.md 过滤器部分），否则 `-z io,phs` 里不会出现 `h245`。

```powershell
& $ts -r $f -Y "h245" -T fields -e frame.number -e frame.time_relative `
  -e ip.src -e tcp.srcport -e ip.dst -e tcp.dstport -e _ws.col.Info -E separator=" | "
```

- `terminalCapabilitySet` = 各自声明的接收能力（`receiveVideoCapability` / `receiveAudioCapability`），这是判断"对端支持哪些编码"的**权威依据**（H.323 没有 SDP）。
- `openLogicalChannel` = 某方要**发送**某路媒体；`openLogicalChannelAck` = 对端接受并给出接收端口。**成对出现才算该方向建立**。
- 看 OLC 里 `dataType: videoData → h264 genericVideoCapability` 之类，确认选中的编码。

能力集细节：

```powershell
& $ts -r $f -Y "frame.number==61" -V |
  Select-String 'receiveVideoCapability|h26[134]|genericVideo|standard:'
```

## 4. RTP / RTCP 媒体

```powershell
& $ts -r $f -q -z rtp,streams
```

输出含 SSRC、payload、包数、丢包率、抖动（min/mean/max）、是否检测到问题（`Problems?` 列）。

### 4.1 动态 PT 强制解码

H.323/SIP 的 PT 常是 96-127 动态值，Wireshark 没拿到 SDP/H.245 关联时会把媒体当 `data`。用 `-d` 强制：

```powershell
& $ts -r $f -d udp.port==5068,rtp -d udp.port==40873,rtp -q -z rtp,streams
```

端口从 `conv,udp` 里找：包量大、成对、相差 1 的就是 RTP/RTCP。

### 4.2 编码嗅探（没有 SDP/H.245 时）

取一个包的前 60 字节：

```powershell
& $ts -r $f -Y "frame.number==649" -x
```

RTP 负载从偏移 **54** 开始（Ethernet 14 + IP 20 + UDP 8 + RTP 12，无 VLAN/无 IP 选项）。首字节：

| 首字节 | 编码 |
|---|---|
| `0x67` / `0x68` / `0x65` / `0x41` / `0x7C` | H.264（SPS / PPS / IDR / 非 IDR / FU-A） |
| `0x00 0x00 0x80` | H.263 PSC |
| `0x00 0x01` | H.261 |
| `0x47` (payload 内) | MPEG-2 TS |
| `0x55` / `0xD5` 填充 | G.711 静音（A-law） |

H.264 SPS 里的 `42 c0 20` = profile 0x42 Baseline、constraints 0xC0、level 0x20 (3.2)。

### 4.3 NAL 类型分布（判断有没有关键帧）

```powershell
$raw = & $ts -r $f -Y "udp.srcport==40873 && frame.number<1200" -x
$blocks = New-Object System.Collections.ArrayList; $cur = $null
foreach ($line in $raw) {
  if ($line -match '^0000\s') {
    if ($null -ne $cur) { [void]$blocks.Add($cur) }
    $cur = New-Object System.Collections.Generic.List[byte]
  }
  if (($null -ne $cur) -and ($line -match '^[0-9a-f]{4}\s+(.*)$')) {
    foreach ($tok in ($Matches[1] -split '\s+')) {
      if ($tok -match '^[0-9a-f]{2}$') { $cur.Add([Convert]::ToByte($tok,16)) }
    }
  }
}
if ($null -ne $cur) { [void]$blocks.Add($cur) }
$blocks | Where-Object { $_.Count -gt 55 } | ForEach-Object { $_.Item(54) -band 0x1F } |
  Group-Object | Sort-Object Count -Descending | Select-Object Count,Name
```

类型 5 = IDR、1 = 非 IDR、7 = SPS、8 = PPS。全是 1 没有 5/7/8 → 解码器拿不到关键帧，画面会黑。

### 4.4 话务量换算

- 包率：`-T fields -e frame.time_relative` 取整后分组计数，正常 G.711 为 50 pps。
- 码率：`-T fields -e frame.len` 求平均，乘以 pps 再乘 8。
- 帧率：数 `rtp.marker==1` 的包数，除以时长。
- G.711 单方向经验值：20 ms 打包 ≈ 85.6 kbps（214 B/包）。

### 4.5 RTCP 质量

RTCP 端口一般是 RTP+1。看 `Sender Report` / `Receiver Report` / `FIR` / `PLI` / XR：

```powershell
& $ts -r $f -Y "rtcp && udp.srcport==5069" -T fields `
  -e frame.number -e rtcp.ssrc.identifier -e rtcp.ssrc.jitter -e rtcp.ssrc.fraction -E separator=" | "
```

`rtcp.ssrc.identifier` 会出现多个值（本端发送流 + 接收流的 SSRC），能据此确认"对端确实在跟踪我发的流"。`FIR/PLI` 出现说明有端点请求关键帧。

## 5. 报告模板

```markdown
## 通话时间线
SETUP/INVITE → ... → BYE/RELEASE，含建立耗时与通话时长

## 媒体通道
| 媒体 | A 侧端口 | B 侧端口 |

## 协商结果
| 媒体 | 编码 | 依据 | 方向 |
（SIP 看 SDP，H.323 看 H.245 TCS + OLC）

## 实测质量
包数 / 码率 / 帧率 / 丢包 / 抖动，分方向列

## 结论
协商是否有交集、媒体是否双向、瓶颈在传输还是在终端解码
```
