# 在一台独立 Linux 测试机复现 M1

本页仅用于开发者的独立测试环境。普通用户请使用[右栏向导](setup.md)，无需运行测试站或指定屏幕号。

先准备自己的空白实验机。使用专用、无 sudo 权限的普通用户运行 Chromium，不给这个账户存放其他数据。只让可信的单用户 DSH 连接。本阶段的两个 systemd 用户服务按需启动，退出最后一个 SSH 会话后是否继续运行取决于系统的用户会话设置。初次演示可保留一个 SSH 会话。

## 1. 在 DSH 所在机器构建

需要 Node.js（已测 26.15.0）、npm、OpenSSH 和 DSH 0.3.0-rc.4。在仓库根目录执行。

```sh
npm ci
npm run pack:lab
(cd artifacts && shasum -a 256 -c SHA256SUMS)
```

使用自己的 SSH 配置登记别名 `rb-lab`，核实目标服务器的主机公钥指纹后再连接。插件使用批处理模式，需能无交互登录。示例不接收私钥内容。专用别名应使用已核实的 known_hosts，不要设置跳过校验的选项。

```sh
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes rb-lab 'id -u; uname -sm; node -v'
scp artifacts/dsh-browser-inside-linux-0.2.2.tar.gz rb-lab:~/rb-linux.tar.gz
```

如果 Linux 还没有 Node.js，先完成下一节的准备工作。

## 2. 准备 Debian 12

在测试机上由管理员安装依赖。独立安装受支持的 Node.js 和 npm，已测 Node.js 24.22.3。确保非交互 SSH 和 systemd 用户服务均能执行 `node`，例如放在 `/usr/local/bin`。Debian 12 默认仓库的 Node.js 版本可能过低。

```sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends chromium chromium-sandbox \
  tigervnc-standalone-server tigervnc-tools openbox xauth fonts-noto-cjk \
  curl iproute2 procps
```

之后用 **专用普通用户** 登录，核对 `sha256sum ~/rb-linux.tar.gz` 与本机清单的 Linux 包摘要一致，再完成首次部署。以下命令只用于全新目录。

```sh
set -eu
umask 077
test "$(id -u)" -ne 0
base="$HOME/.local/lib/dsh-remote-browser"
data="$HOME/.local/share/dsh-remote-browser"
units="$HOME/.config/systemd/user"
test ! -e "$base" && test ! -e "$data" || exit 1
mkdir -p "$base" "$data" "$units"
cd "$base"
tar -xzf "$HOME/rb-linux.tar.gz"
npm ci --ignore-scripts --no-audit --no-fund
install -m 600 lab.json "$data/config.json"
install -m 644 dsh-remote-*.service "$units/"
systemctl --user daemon-reload
systemctl --user start dsh-remote-fixture dsh-remote-browser-lab
systemctl --user is-active dsh-remote-fixture dsh-remote-browser-lab
curl -fsS http://127.0.0.1:18321/stats
cat "$data/lab.log"
```

浏览器初始化需要几秒，`$data/ready` 中出现实例 ID 后再连接。测试站只监听 Linux 的回环地址。服务将控制和显示端点放在 `$data` 下的用户专属 Unix 套接字里。无需开放 VNC、调试端口或测试站端口。`lab.json` 中约定主机 `lab`、环境 `work` 和测试站来源。两端的 `allowAI` 默认关闭，实验配置显式打开。

## 3. 安装到 DSH

在 DSH 所在机器、仓库根目录下执行。若已有浏览器配置，请先检查内容，避免覆盖。

```sh
mkdir -p "$HOME/.config/dsh-browser-inside"
cfg="$HOME/.config/dsh-browser-inside/config.json"
if [ ! -e "$cfg" ]; then install -m 600 deploy/client.example.json "$cfg"; fi
dsh plugin --profile web add "$PWD/artifacts/dsh-browser-inside-0.2.2.tgz"
dsh web --host 127.0.0.1 --no-open
```

使用 DSH 输出的本机登录链接打开工作区，按[首次演示](../README.md#第一次演示)操作。测试网址只输入远程浏览器或提供给远程工具。宿主启动时读取配置，支持用 `DSH_RB_CONFIG` 指向另一份 JSON。若使用独立 SSH 配置文件，在 JSON 中加 `"sshConfig": "/绝对路径/ssh_config"`。不要将私钥或口令写进项目。

**使用 Desktop** 时，先打开过一次 DeepSeek Harness 以初始化配置，再完全退出应用。在仓库根目录运行以下命令，完成后重新启动应用，在对话右栏选择「远程浏览器」。

```sh
dsh plugin --profile desktop add "$PWD/artifacts/dsh-browser-inside-0.2.2.tgz"
```

安装包已在隔离的 Desktop 配置和宿主进程中通过验证。真实窗口的交互测试覆盖 Web。若只安装了客户端，右栏会提示「尚未登记 VPS」。

## 4. 跑测试

宿主检查用临时 HOME 和临时 DSH 配置。`test:pack` 需要 DSH 的包管理器可访问依赖源。`test:dsh` 默认查找 macOS 的 DeepSeek Harness.app，可用 `DSH_APP_CONTENTS` 指定其 Contents 路径。缺少 Desktop 时该命令报告未验证并以非零状态退出。

```sh
npm test
npm run test:dsh
npm run test:pack
```

以下三项会修改测试页状态。先在各个日常 DSH 窗口点「断开」，不要与手动测试同时运行。仅指向专用测试机，脚本会检查主机、环境和远端测试配置。它们使用已部署的服务，修改服务源码后需重新打包并更新远端副本。

```sh
export RB_TEST_LAB=yes
export RB_TEST_CONFIG="$HOME/.config/dsh-browser-inside/config.json"
npm run test:linux
npm run test:e2e
npm run test:web
```

- `test:linux` 依赖上面的单元名，执行停止、启动与持久登录验证，不清空配置目录。
- `test:e2e` 使用真实工具定义及模拟的 DSH 会话，核对控制代次、已撤销的观察端、旧引用、模拟登录和日志。无需模型密钥。
- `test:web` 在隔离的 Linux 测试机上另起一个临时无头客户端来操作本机 DSH Web 的真实界面。测试期间通过临时 SSH 反向转发访问仅供测试的 DSH 实例，需允许回环地址上的端口转发。该测试机可接触临时 DSH 会话，只能在完全信任的实验机上运行。正常插件不需要端口转发。截图保存至 `artifacts/web-demo.png`。UI 自动化以本次受测的 DSH 版本、Debian 字体和 Chromium 布局为基准。

## 5. 停止与排查

- 显示「尚未登记 VPS」时检查 DSH 宿主读取的 JSON、别名和文件路径，重启 DSH。
- `OFFLINE` 时检查 SSH 主机密钥、非交互登录、远端 `node` 路径、服务状态和 `lab.log`。不会改走本机。
- `BUSY` 时先从占用中的对话断开。`PRIVATE` 或「浏览器已暂停」时，在原对话里人工接管并明确交还。`STALE_SNAPSHOT` 需重新观察。`RESULT_UNKNOWN` 要先核对页面，禁止自动重发。
- 若进程被强制杀死，可能残留 `service.pid`。确认服务已停止，核实 PID 对应进程和该环境的 Chromium、Xvnc 都已退出，再人工清理残留锁。正常停机无需此操作。

测试机停止服务并保留配置与持久目录。卸载 DSH 插件时在宿主上执行对应的最后一行。

```sh
# Linux 测试机
systemctl --user stop dsh-remote-browser-lab dsh-remote-fixture

# DSH 宿主，退出测试用 Web 进程后
dsh plugin --profile web remove dsh-browser-inside
```
