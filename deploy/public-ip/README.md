# PocaRemote 公网 IPv4 账号入口

本目录用于给已有域名入口的服务端再加一个「按公网 IPv4 直连」的账号/信令入口。它与域名入口共用账号、设备库和权限；该入口只处理账号与信令，媒体由串流链路直连或中继处理，不经该入口转发。客户端对 IP 身份使用系统 CA 验证，不需要安装根证书，不降级或切换失败请求的目标地址。下文中的 `<public-ipv4>`、`poca.example.org`、`poca-backend.example.org` 都是占位示例，部署时替换成自己的值。地址必须持续由该部署控制；是否长期保留该公网 IPv4，应在云账号内确认。

## 运维前提与部署

适用于 Ubuntu/Debian + Nginx + systemd 单机：已加载域名 vhost 的 `$poca_connection` map；后端为 `https://127.0.0.1:48080`，回源证书通过 `/etc/pocaremote/poca.crt` 和证书名称验证，**不对回源名称做 DNS 解析**。需要发行版提供的 `/usr/bin/acme.sh`（须支持 IP 标识与证书 profile）、Python 3、OpenSSL、curl、flock 和系统 CA；无需在服务器上安装构建链。要求公网 IPv4 上 80/443 可达且没有冲突的 `default_server`；新增的明文 80 只提供精确的 HTTP-01 验证文件，`/api/` 及其他路径返回 404，不代理账号请求。请勿在共享 Nginx 上未经审查替换默认 vhost。

`https.conf.in` 里的 `proxy_ssl_name` 是回源证书名示例，部署前改成实际后端证书的 DNS 名，否则回源 TLS 校验会失败。

将此目录的文件放在服务端的 root 控制目录，从该目录执行：

```sh
sudo sh ./install.sh http <public-ipv4>
sudo sh ./install.sh tools <public-ipv4>
sudo /usr/local/sbin/pocaremote-ip-cert staging    # 测试 CA 独立状态，不部署其证书
sudo /usr/local/sbin/pocaremote-ip-cert issue      # 正式 CA，检查系统信任、IP SAN 和密钥匹配
sudo env POCA_SITE_NAME=poca.example.org sh ./install.sh https <public-ipv4>
                                                   # 保留域名 vhost，检查配置、重载和双入口
sudo systemctl enable --now pocaremote-ip-cert.timer
sudo systemctl start pocaremote-ip-cert.service
sudo /usr/local/sbin/pocaremote-ip-cert check
```

`install.sh https` 在重载后会通过回环用 `POCA_SITE_NAME` 指定的域名访问 `/api/healthz`，确认新增的 IP vhost 没有影响原域名入口；缺省为 `poca.example.org`，部署时务必改成自己的域名。

挑战使用系统 acme.sh 的 HTTP-01 webroot 和 Let's Encrypt `shortlived` profile。正式 CA 和测试 CA 的订单、账号、私钥和日志在 `/var/lib/pocaremote-ip-acme/{production,staging}` 独立保存（root-only）。服务证书对保存在 `/etc/pocaremote/ip-entry/versions/`；只在验证完整链、IP 和私钥后原子切换 `current`。正常续期不重启账号服务；新一代启用后验证本机**实际提供的 IP 叶证书指纹、证书身份和 JSON 健康响应**，有先前版本时配置检查、重载或验证失败会恢复先前版本。不要把此目录或 ACME 日志打包到客户端。域名证书仍有自己的独立续期流程。

## 续期与告警

- 定时器每六小时运行一次（另加至多十分钟抖动），正式证书剩余不超过 72 小时时才向 CA 申请；不因每次调用都换证。到期时间以服务器当前证书为准。保留入站 80 供后续续期。
- `sudo systemctl list-timers pocaremote-ip-cert.timer`、`sudo journalctl -u pocaremote-ip-cert.service -n 30` 和 `sudo /usr/local/sbin/pocaremote-ip-cert check` 分别查看调度、执行和线上证书。失败触发本机 journal 告警并写 `/var/lib/pocaremote-ip-acme/ALERT`，下一次成功清除标记。可选 root 所有、不可被其他用户写入的 `/etc/pocaremote/ip-entry/alert-hook` 可接入运维通知；外部通知收件人需自行配置。整机宕机还需要站外监控。
- 回退到域名唯一入口：停用 `pocaremote-ip-cert.timer`，等待正在进行的 renew 完成，将本部署创建的 `/etc/nginx/conf.d/pocaremote-ip-{https,http}.conf` 移出 `*.conf` 加载范围，`nginx -t` 通过后 `systemctl reload nginx`。保留密钥、证书目录及原域名配置以供恢复；不需要改数据库、客户端配对记录或云安全策略。

## 部署后验收要点

- 通过外网读取一次性挑战文件；经同一 80 端口访问 `/api/healthz` 返回 404。
- 正式证书含 `IP Address:<public-ipv4>`，公信链与密钥匹配均通过；`pocaremote-ip-cert check` 返回成功。
- 用客户端直连公网 IP：登录、健康 JSON 正常；无凭据的 `/api/me/devices` 与 `/api/ws` 返回 401，`/panel/` 返回 404。
- 原域名入口的健康检查与证书指纹保持不变；不据此承诺原域名在公网的稳定性。
- 用户真机验收：主控端与被控端分别通过 IP 入口完成一次登录、上线、出画与重连。
- **未覆盖**：长时间连接稳定性、Wi-Fi 与蜂窝网络分别登录的结果、跨网串流。两端保留显式选址；不自动切源、不自动迁移凭据。
