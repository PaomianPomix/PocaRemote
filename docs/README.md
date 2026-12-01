# PocaRemote 文档索引

更新：2026-12-01。本目录只收录**可公开发布**的产品文档：控制台与主控端的设计规范、接口契约与运维说明。开发过程记录、逆向分析、实测证据、构建环境笔记等内部材料不随仓库发布。

## 使用与部署

| 文档 | 内容 |
|---|---|
| [host-quickstart.md](host-quickstart.md) | 快速开始：自部署账号服务 → 启动 Windows 被控端 → Android 主控接入 → 常见问题（随被控端发布包附带的用户文档） |

## 开发与发布

| 文档 | 内容 |
|---|---|
| [architecture.md](architecture.md) | 架构与数据流：组件职责、会话建立、传输路径、端口表、代码地图与信任边界 |
| [release-process.md](release-process.md) | 发布方案：版本策略、发布门禁、公开仓库的由来、产物与 GPL 源码义务、凭据卫生、回滚与检查清单 |

仓库根目录另有：[CONTRIBUTING.md](../CONTRIBUTING.md)（开发方案：环境、构建、补丁工作流、测试与提交规范）、[SECURITY.md](../SECURITY.md)（安全问题报告渠道、部署者责任与仓库卫生政策）、[THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md)（上游与第三方声明）。

## 被控端控制台（Windows 本地 GUI）

| 文档 | 内容 |
|---|---|
| [host-console-design.md](host-console-design.md) | 设计规范：定位、信息架构、设计令牌、组件规范、文案规则、托盘形态与界面截图 |
| [host-console-api.md](host-console-api.md) | 本地 API 契约：读/写接口、`state.driver` 字段、错误码、安全边界与配置目录 |
| [host-console-driver.md](host-console-driver.md) | 虚拟屏驱动管理（MttVDD）：固定版本与哈希、下载源与校验、安装/启用/禁用流程、缓存与日志位置、故障排查 |
| [host-console-server-admin.md](host-console-server-admin.md) | 控制台「服务管理」：管理员登录与凭据存储、用户/设备/分组/能力权限/审计/活跃会话、边界与排障 |

配套的使用说明与实现说明在代码树内：

| 文档 | 内容 |
|---|---|
| [host/poca-console/README.md](../host/poca-console/README.md) | 控制台目录结构、启动方式、能力边界与安全边界 |
| [host/poca-console/daemon/README.md](../host/poca-console/daemon/README.md) | 本地控制守护：启动参数、端点表、日志解码、自测与故障排查 |
| [host/poca-console/web/README.md](../host/poca-console/web/README.md) | 控制台 SPA：开发、构建、界面审计与截图脚本 |
| [assets/branding/README.md](../assets/branding/README.md) | 品牌图标：源图约束、生成器用法与各端消费副本 |

## 维护约定

1. 新增或改名文档时，同时更新本索引与根 [README](../README.md) 的入口列表。
2. 文档只写产品范围内的事实：已实现的接口与行为、明确的边界与未覆盖项；不写开发过程、内部版本计划、实测日志与人员信息。
3. 公开文档不出现真实服务器地址/域名、账号口令、设备名、本机绝对路径或线上环境细节；示例统一用 `example.org`、`DESKTOP-EXAMPLE` 之类的占位值。
4. 接口字段只增不改；破坏性变更需升 `version` 并在文档里注明。
5. 改完文档跑一次 `python tools/check-docs.py`（检查相对链接与锚点，0 断链才算过）。
