# 架构与数据流

本文是开发视角的整体设计：组件职责、关键链路、端口与信任边界。部署操作见 [host-quickstart.md](host-quickstart.md)，接口契约见 [host-console-api.md](host-console-api.md)。

---

## 1. 设计取舍

- **自带账号服务，不手工配对**：两端登录同一套自建账号服务，主控从设备列表点选被控端即可发起会话。账号服务只做账号/设备/授权/信令，不承载媒体。
- **协议沿用 GameStream（moonlight 系）**：被控端基于 Sunshine fork，主控端基于 moonlight-android fork，协议与硬件编码/解码生态成熟。
- **直连优先，回退可控**：局域网直连 → 跨网 P2P 打洞 → 可选的会话级中继。TURN 默认关闭，运维需要时才开。
- **可信发布**：上游只以增量补丁形式维护，见 [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md)。

## 2. 组件职责

| 组件 | 目录 | 职责 |
|---|---|---|
| 账号服务 `pocad` | `server/` | 账号与设备目录、会话授权、WebSocket 信令、管理 API、SQLite 存储；可选 P2P 撮合端口、可选内嵌 TURN、可选会话级中继 |
| 被控端 Sunshine | `host/`（上游 fork + `poca-patches`） | 采集/编码/推流、输入注入、显示与虚拟屏管理 |
| 被控端账号代理 `pocahost-agent` | `host/pocahost-agent/` | 维持到账号服务的 WSS 连接、领取会话、把 Sunshine 端口集与主控打通 |
| 被控端控制台 `poca-console` | `host/poca-console/` | 本地 GUI（Node daemon + React SPA + 托盘）：上下线、登记设备、虚拟屏驱动管理、会话/链路/日志展示、服务端管理页 |
| 账号直连传输 `p2p` | `common/p2p/` | wire（会话票据/端口映射）与 bridge（TCP/UDP 车道穿越与 QUIC 传输），Android 侧经 JNI 复用 |
| 主控端 App | `client-android/`（上游 fork + `poca-patches`） | 登录、设备列表、发起会话、解码渲染、触控/键鼠输入、会话内设置 |
| CLI | `cli/pocactl`、`cli/pocatun` | 管理命令行与本地面板代理；早期打洞隧道原型 |
| 部署 | `deploy/` | systemd unit、Dockerfile/compose、nginx 反向代理、公网 IP 入口与证书维护脚本 |

## 3. 关键链路

### 3.1 登录与设备登记

1. 被控端控制台用账号登录账号服务，把本机登记为设备，拿到一次性 `device_token`（仅在登记时显示一次）。
2. 控制台用 DPAPI 加密后写入本地 `device.json`，之后只把令牌经环境变量交给子进程 `pocahost-agent`（不进命令行、不进日志、不进 API 响应）。
3. Android 主控端登录同账号服务，`/api/auth/login` + `/api/me` 校验角色与权限。

### 3.2 会话建立（授权与信令）

1. 主控从设备列表选择目标，向账号服务申请会话授权（会话 ID、有效期、端口映射、能力集合）。
2. 被控端 `pocahost-agent` 经 WSS `/api/ws` 收到会话请求，拉起/复用 Sunshine，并按授权参数开放对应端口。
3. 主控拿到授权后连接被控端的流端口，走 GameStream 握手；账号服务不转发媒体（除非启用中继）。

### 3.3 传输路径

| 路径 | 触发条件 | 说明 |
|---|---|---|
| 局域网直连 | 两端同网段且被控端可达 | 最低延迟，账号服务只参与信令 |
| 跨网 P2P | 账号服务撮合地址后双方打洞成功 | UDP 直连；对称 NAT 等场景可能失败 |
| 会话级中继 | 显式开启且直连失败 | 经账号服务转发数据报，有带宽成本；默认关闭 |
| TURN 中继 | 显式部署 | 内嵌 TURN，默认 `--turn-port 0` 关闭 |

### 3.4 会话内能力

会话中可切换画质参数（码率/帧率热切，分辨率需短暂重连）、切换显示目标（物理屏/虚拟屏/隐私屏）、键鼠与触控输入、工具栏与键盘面板。控制台只负责被控端侧的开关与状态展示，具体参数协商走 Sunshine/协议扩展。本机音频默认由串流接管（默认播放设备切到虚拟声卡）；作为本地多屏使用时可在控制台关闭「音频接管」，Sunshine 会在下一次串流中改为从当前默认输出回采，本机扬声器保持发声。

## 4. 端口与地址

| 端口 | 协议 | 用途 |
|---|---|---|
| 8080（示例） | HTTP | 账号服务 API + 信令（默认只绑 `127.0.0.1`，线上建议 TLS 或反向代理） |
| 48080（示例） | HTTPS | 本部署给账号服务加的 TLS 控制面（反向代理回源） |
| 4120（示例） | UDP | 账号服务 P2P 撮合；`--p2p-relay` 时才转发媒体 |
| 41201–41202（示例） | UDP | NAT 映射探测的额外监听端口 |
| 47800 | HTTP | 被控端控制台本地 API（只绑回环） |
| 47984 / 47989 / 48010 | TCP | GameStream HTTPS / HTTP / RTSP（Sunshine 基准端口集） |
| 47998 / 47999 / 48000 | UDP | 视频 / 控制输入 / 音频 |

端口不是协议常量：流端口随会话授权下发，客户端不需要手填；账号服务与 TURN 端口是运维参数。

## 5. 代码地图

```
server/
  cmd/pocad/            启动参数与装配
  internal/api/         账号/设备/会话/管理 HTTP API
  internal/panel/       内置 Web 面板（静态页）
  internal/rendezvous/  P2P 撮合、NAT 探测、中继
  internal/store/       SQLite 持久化
  internal/token/       令牌签发与校验
  internal/turn/        内嵌 TURN（默认关闭）
  internal/ws/          WebSocket 信令

common/p2p/
  wire/                 票据与端口映射的线格式
  bridge/               TCP/UDP 车道穿越、QUIC 传输
  android/              Android JNI 桥

host/pocahost-agent/
  cmd/pocahost-agent/   被控端代理（WSS 连接、会话落地、隧道）
host/poca-console/
  daemon/               本地控制守护（:47800）
  web/                  React SPA（设计令牌与页面）
  tray.ps1 / *.ps1      托盘与启动器

client-android/         上游 moonlight-android fork（本地检出 + 补丁）
poca-patches/           对上游的全部修改
```

## 6. 信任边界与安全设计

- **账号服务是唯一身份源**：设备归属、会话授权、能力权限都由它决定；控制台与 App 不各自维护白名单。
- **TLS 是默认要求**：远程入口必须 HTTPS/WSS；开发期的 `-k`/`--insecure-tls` 只用于自签证书联调。
- **控制台不出本机**：只绑 `127.0.0.1`，动作接口校验 `Origin` 与 `Sec-Fetch-Site`，防止本机其它网页 CSRF。
- **令牌最小暴露**：设备令牌 DPAPI 保护、经环境变量传子进程；管理页密码不落盘（除非用户显式选择「记住登录」，此时用 DPAPI 加密存储）。主控端「记住密码」同理：密码用 AndroidKeyStore 里不可导出的 AES-256-GCM 密钥加密后才落盘，明文不进 SharedPreferences、不同步到账号服务；「退出」即清除。
- **驱动与安装工具来自上游官方 Release**：下载后校验 SHA-256 与 Authenticode 签名，不自写驱动、不分发厂商包。
- **中继默认关闭**：TURN 与会话级中继都要显式开启，避免默认把媒体带宽压到服务器。

## 7. 与上游的关系

三条链各自对应一个上游仓库与一个基线 commit（见 [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md)），全部修改以 `poca-patches/` 增量补丁承载，由 `tools/verify-patch-chain.ps1` 校验可重放。升级上游 = 换基线 + 重放/修正补丁 + 重新跑构建与自检。

## 8. 非目标

- 不做浏览器端控制端（控制台是本地应用；浏览器只做账号服务的必要 API 交互）。
- 不做多跳级联、无人值守公网暴露面板、或跨账号共享设备。
- 不追求与其它 GameStream/Sunshine 部署互通配对（账号模型不同）。
