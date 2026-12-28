# DSH 远程浏览器 · dsh-browser-inside

0.2.5 · [npm 安装包](https://www.npmjs.com/package/dsh-browser-inside) · 支持 VPS Manager、SSH 和手动添加

在本机 DSH 里指定一台 Linux VPS。Chromium、页面请求、浏览器配置和登录态都留在 Linux 上。DSH 负责理解对话并调用工具，插件负责连接、操作、实时画面和控制权交接。没有独立 Agent，也没有本机浏览器回退。

![DSH Web 右栏中的添加向导](docs/setup.png)

[安装与自动部署](docs/setup.md) · [0.2.1 验收记录](docs/v0.2.1.md) · [旧版实验环境](docs/lab.md) · [M1 验收记录](docs/m1.md)

## 在 DSH Desktop 中安装或更新

首次使用先启动一次 DSH Desktop。完全退出应用，运行以下命令，再打开 DSH，在对话右栏选择「远程浏览器」。DSH Web 用户将 `desktop` 换成 `web`。

```sh
dsh plugin --profile desktop add dsh-browser-inside@latest
```

**0.2.5 变化**　画面质量与压缩档位按慢速链路调低，减少画面流量；SSH 控制与画面通道复用同一连接，减少每次切换画面/接管时的重复握手（高延迟 VPS 上每次约省 1–2 秒）。右栏明确显示「已绑定当前对话」，被其他对话占用时提示对应会话尾号和处理方式。

**DSH 0.4 兼容**　0.2.4 起支持 DSH 0.4.x（含 0.4.0-rc.1），同时保留对 0.3.x 的支持。若 DSH 提示 `incompatible` 或日志出现 `Plugin dsh-browser-inside@… is incompatible with dsh 0.4`，请更新插件到 0.2.4 或更新版本后完全退出并重启 DSH。已登记并部署的 VPS 不需要重新部署。

**从旧版迁移**　如果以前用本项目的 `.tgz` 安装过 0.1.0 至 0.2.1，首次迁移请在上面的命令成功后、重启 DSH 前，执行一次 `dsh plugin --profile desktop remove dsh-remote-browser`。npm 上的同名旧包属于另一个项目。详细步骤见[升级说明](docs/setup.md)。已正常部署 0.2.1 的 VPS 可以直接连接。

如果 0.2.0 卡在环境检测，更新后直接重新选择 VPS。若已用 0.2.0 部署成功，请先保存网页内容，再进入「断开」→「设置 VPS」，选择原主机并确认部署一次。更新会重启远端浏览器，保留资料目录。仅更新本机插件，旧远端服务仍会限制站点。

## 添加 VPS

1. 首次使用会显示向导，已有登记时先断开再点「设置 VPS」。可以从 VPS Manager 或 OpenSSH 配置导入别名，也可以手动填写主机、端口、用户名和认证方式。
2. 点击「检测环境」。首次连接请核对主机指纹。手动浏览无需授权 DSH。需要对话操作时，勾选「允许 DSH 读取和操作网页」。
3. 查看目标机和变更清单，点「确认并部署」。向导将安装依赖、创建专用账户、启动服务并验证实时画面。成功后立即连接。

支持的安装目标为带 systemd 和 APT 的 Debian 12/13 和 Ubuntu 22.04/24.04（x86_64、ARM64）。当前实测为 Debian 12 ARM64。部署需要 root 或 sudo 权限。具体要求、设备密钥和停止方法见[部署说明](docs/setup.md)。

## 开始浏览

在右栏点「我来接管」。看到「仅你操作」后，点击远端 Chromium 地址栏输入网址。无需逐个登记域名。网页跳转、第三方资源和 WebSocket 通过 VPS 加载。中文输入时，先聚焦网页输入框，再点底栏「中文输入」。

如果已配置模型并授权 DSH，可以让它在同一远端浏览器中完成操作。

> 用 remote_browser 工具在 work 环境打开 https://example.org/ ，读出页面标题，然后请求我接管。

点击「我来接管」后，DSH 的浏览器工具暂停。选中要共享的标签页，点一下网页正文，再点「交还 DSH」。

> 继续使用 remote_browser_observe 读取当前标签页，告诉我页面有哪些链接。

收起右栏会断开画面。DSH 控制时可以继续调用工具，私密操作时关闭面板会暂停。点「断开」会释放对话连接，远端浏览器继续运行，下一次连接需要人工恢复。

## 开发

使用支持的 Node.js 24 或 26 版本，具体范围见 [package.json](package.json)。宿主基线为 DSH 0.3.0-rc.4，已实测兼容 DSH 0.4.0-rc.1。工程独立于 dsh-vps-manager。

```sh
npm ci
npm run typecheck
npm test
npm run pack:lab
```

构建生成 `packages/plugin/lib/index.js`、`packages/plugin/lib/client.js` 和 `packages/runtime/lib/main.js`。安装包及 SHA-256 清单位于 `artifacts/`。构建与安装插件不会下载本机 Chromium。向导随插件携带 Linux 运行服务，部署时在目标机安装锁定版本的 playwright-core 和浏览器。

| 工具 | 用途 |
| --- | --- |
| `remote_browser_environments` | 列出宿主登记的环境和 AI 开关，不建立 SSH 连接 |
| `remote_browser_open` | 按环境 ID 打开 HTTP 或 HTTPS 网址，绑定当前对话 |
| `remote_browser_observe` | 返回标题、来源、可见正文摘要和短期控件引用 |
| `remote_browser_act` | 用最近的快照执行一次普通填写或点击，使用后重新观察 |
| `remote_browser_handoff` | 暂停自动操作并等待用户接管。交还只能由用户发起 |

## 代码结构

- [共享协议](packages/protocol/src/index.ts)定义版本、目标、动作、错误和配置。控制消息按行传输，单条最多 64 KiB。
- [DSH 宿主](packages/plugin/src/host/service.ts)按对话维护连接。控制和显示分别使用 SSH 通道。宿主要求已验证的 SSH 主机密钥，连接失败时停在原目标。
- [部署向导](packages/plugin/src/client/Setup.tsx)调用[宿主部署逻辑](packages/plugin/src/host/setup/provision.ts)，仅在确认后运行[安装脚本](deploy/linux/install.sh)。部署入口只在用户界面提供。
- [右栏](packages/plugin/src/client/index.tsx)通过 DSH 认证的 WebSocket 接收状态和画面。每次观看使用短时、一次性票据。noVNC 随包加载。
- [Linux 服务](packages/runtime/src/main.ts)管理 Xvnc、Openbox、启用沙盒的有头 Chromium 和独立用户目录。[控制权管理](packages/runtime/src/lease.ts)在接管时撤销旧票据、断开观看端、取消并等待在途任务，然后开启人工输入。
- [受控测试站](tests/fixture-site/index.ts)包含重置、模拟登录、延迟按钮、弹窗、重定向和下载测试入口。模拟登录只记录次数和请求来源，丢弃输入内容。

## 当前边界

当前支持一位可信用户、一台已登记的 Linux 主机和一个持久环境。每次只有一个对话占用连接。人工可切换标签页，DSH 一次操作一个标签页。如果链接打开新标签页，请接管并选中目标网页，再交还 DSH。文件下载、多个环境间切换和崩溃恢复尚未支持。

建议使用独立的 VPS。开启 DSH 操作后，模型可以请求打开 VPS 可访问的 HTTP 和 HTTPS 地址，包括内网地址。人工接管可以操作整个远端图形会话。私密期间会阻止本插件的工具和其他观看端，交还后网页上可见的信息又可被读取。请先用非敏感数据试用。项目未实现指纹伪装，第三方网站仍可能限制注册或访问。
