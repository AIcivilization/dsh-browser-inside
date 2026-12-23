# DSH 远程浏览器

第一阶段 · 0.1.0 · 仅供隔离测试

在本机 DSH 里指定一台 Linux 测试机。Chromium、页面请求、浏览器配置和登录态都留在 Linux 上。DSH 负责理解对话并调用工具，插件负责连接、操作、实时画面和控制权交接。没有独立 Agent，也没有本机浏览器回退。

![DSH Web 中交还控制后的真实画面](docs/web-demo.png)

[安装与复现](docs/lab.md) · [M1 验收记录](docs/m1.md) · [DSH 配置示例](deploy/client.example.json) · [Linux 配置示例](deploy/linux/lab.json)

## 在本地 DSH Desktop 试装

在仓库根目录运行 `npm ci` 和 `npm run pack:lab` 生成安装包。已拿到安装包可跳过构建。先启动过一次 DSH Desktop，然后完全退出应用再执行安装命令。

```sh
dsh plugin --profile desktop add "$PWD/artifacts/dsh-remote-browser-0.1.0.tgz"
```

重启后，在对话右栏选择「远程浏览器」。首次连接前需要按[安装说明](docs/lab.md)在 Linux 上部署配套服务，并在 DSH 所在机器登记 SSH 别名及环境。项目根目录是工作区，请安装构建出的插件包。

## 第一次演示

先按[实验环境说明](docs/lab.md)启动测试站和运行服务，在 DSH 里打开一个对话。以下提示适用于已经配置模型的 DSH。

> 只使用 remote_browser 系列工具。选择 work，在远端打开 http://127.0.0.1:18321/fresh ，读出页面标题，然后请求我接管。登录由我完成，等我说继续。

1. 打开右栏的「远程浏览器」。如果对话已连接，会直接显示远端画面。也可以先点「连接 VPS」手动连接。
2. 点「我来接管」。看到「仅你操作」后，在测试页输入任意**虚构测试值**，点「完成登录」。中文可以先聚焦远端输入框，再点底栏「中文输入」发送。
3. 确认页面出现 `LAB-SIGNED-IN`，点「交还 DSH」。可收起右栏，在同一对话中继续。

> 继续使用 remote_browser_observe 读取当前标签页，告诉我登录标记。把「便笺」填成 hello，点击「查看」，重新观察后报告按钮文字。不要重新打开页面。

这里只在远端访问测试站。`127.0.0.1` 指的是运行 Chromium 的 Linux。手动开始时，在「仅你操作」下也可以直接把测试地址输入远端地址栏。收起右栏会断开画面，DSH 控制时可以继续调用工具。私密操作时关闭面板会暂停，需再次接管。点「断开」会释放整个对话连接，远端浏览器继续运行，下一次连接需要人工恢复。

## 开发

使用支持的 Node.js 24 或 26 版本，具体范围见 [package.json](package.json)。宿主基线为 DSH 0.3.0-rc.4。工程独立于 dsh-vps-manager。

```sh
npm ci
npm run typecheck
npm test
npm run pack:lab
```

构建生成 `packages/plugin/lib/index.js`、`packages/plugin/lib/client.js` 和 `packages/runtime/lib/main.js`。安装包及 SHA-256 清单位于 `artifacts/`。构建与安装插件不会下载本机 Chromium。Linux 包单独安装锁定版本的 playwright-core，使用系统 Chromium。

| 工具 | 用途 |
| --- | --- |
| `remote_browser_environments` | 列出宿主登记的环境和 AI 开关，不建立 SSH 连接 |
| `remote_browser_open` | 按环境 ID 打开允许的测试网址，绑定当前对话 |
| `remote_browser_observe` | 返回标题、来源、可见正文摘要和短期控件引用 |
| `remote_browser_act` | 用最近的快照执行一次普通填写或点击，使用后重新观察 |
| `remote_browser_handoff` | 暂停自动操作并等待用户接管。交还只能由用户发起 |

## 代码结构

- [共享协议](packages/protocol/src/index.ts)定义版本、目标、动作、错误和配置。控制消息按行传输，单条最多 64 KiB。
- [DSH 宿主](packages/plugin/src/host/service.ts)按对话维护连接。控制和显示分别使用 SSH 通道。宿主要求已验证的 SSH 主机密钥，连接失败时停在原目标。
- [右栏](packages/plugin/src/client/index.tsx)通过 DSH 认证的 WebSocket 接收状态和画面。每次观看使用短时、一次性票据。noVNC 随包加载。
- [Linux 服务](packages/runtime/src/main.ts)管理 Xvnc、Openbox、启用沙盒的有头 Chromium 和独立用户目录。[控制权管理](packages/runtime/src/lease.ts)在接管时撤销旧票据、断开观看端、取消并等待在途任务，然后开启人工输入。
- [受控测试站](tests/fixture-site/index.ts)包含重置、模拟登录、延迟按钮、弹窗、重定向和下载测试入口。模拟登录只记录次数和请求来源，丢弃输入内容。

## M1 的边界

仅支持一个可信用户、一台已登记的 Linux 主机、一个持久环境、一个标签页、一个占用连接的对话。测试站与服务需预先启动。多环境、跨机切换、DSH 与服务同机直连、任意文件和弹窗、崩溃恢复、插件授权接口与安装向导留给后续阶段。

M1 只使用受控测试页。人工接管可以操作整个远端图形会话，应使用没有个人数据的专用 Linux 账户。页面来源检查用于约束普通页面和工具操作，不能替代系统级网络、文件或多租户隔离。私密期间阻止本插件的工具和其他观看端，交还后页面上公开显示的文字又可被读取。不要用真实账号、密码或支付信息测试。项目未实现指纹伪装，也没有对第三方网站的注册或可用性作保证。
