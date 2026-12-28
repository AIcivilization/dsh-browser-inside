# DSH 远程浏览器 · dsh-browser-inside 0.2.4

在本机 DSH 中查看和接管运行在 Linux VPS 上的 Chromium。网页请求和浏览器资料留在远端，DSH 在对话中调用浏览器工具。

## 安装或更新

先启动一次 DSH Desktop，完全退出后运行下列命令。DSH Web 用户将 `desktop` 换成 `web`。

```sh
dsh plugin --profile desktop add dsh-browser-inside@latest
```

0.2.4 起支持 DSH 0.4.x（含 0.4.0-rc.1）和 0.3.x。若 DSH 提示 `incompatible`，请更新到 0.2.4 或更新版本后重启 DSH。

仅当之前用本项目的本地安装包安装过 0.1.0 至 0.2.1 时，首次迁移请在新包安装成功后执行一次 `dsh plugin --profile desktop remove dsh-remote-browser`，然后重新打开 DSH。npm 上的旧同名包属于其他项目。

## 连接 VPS

打开对话右栏的「远程浏览器」，从 VPS Manager 或 SSH 配置选择主机，也可手动填写。点击「检测环境」，核对目标及待安装项，再点击「确认并部署」。服务随插件提供。完成后自动连接，支持实时查看、人工接管和交还 DSH。

需要带 systemd 的 Linux 测试机和有 root 或 sudo 权限的 SSH 账户。手动浏览 HTTP 和 HTTPS 网页无需登记域名。允许 DSH 读取和操作网页的开关默认关闭。虚拟屏幕自动分配，无需配置测试站端口。已部署 0.2.0 的用户请在「设置 VPS」里重新选择原主机，确认部署一次。详情见[安装与部署](https://github.com/AIcivilization/dsh-browser-inside/blob/v0.2.4/docs/setup.md)。

noVNC 1.7.0 的源码可从 [npm](https://www.npmjs.com/package/@novnc/novnc/v/1.7.0) 获取。随包附上相关许可。
