# DSH 远程浏览器 0.2.1

打开对话右栏的「远程浏览器」，从 VPS Manager 或 SSH 配置选择主机，也可手动填写。点击「检测环境」，核对目标及待安装项，再点击「确认并部署」。服务随插件提供。完成后自动连接，支持实时查看、人工接管和交还 DSH。

需要带 systemd 的 Linux 测试机和有 root 或 sudo 权限的 SSH 账户。手动浏览 HTTP 和 HTTPS 网页无需登记域名。允许 DSH 读取和操作网页的开关默认关闭。虚拟屏幕自动分配，无需配置测试站端口。已部署 0.2.0 的用户请在「设置 VPS」里重新选择原主机，确认部署一次。详情见[安装与部署](https://github.com/AIcivilization/dsh-remote-browser/blob/v0.2.1/docs/setup.md)。

noVNC 1.7.0 的源码可从 [npm](https://www.npmjs.com/package/@novnc/novnc/v/1.7.0) 获取。随包附上相关许可。
