# DSH 远程浏览器 · M1

在 DSH 的右栏显示指定 Linux 测试机上的 Chromium。由 DSH 提供模型和对话，插件提供远程页面操作、实时画面和人工接管。

需要同套构建生成的 Linux 运行服务、独立用户、已验证主机密钥的 OpenSSH 别名，以及 DSH 宿主的 `~/.config/dsh-remote-browser/config.json`。尚未配置时不启动浏览器。仅限单人、单对话、单个测试环境。查看[安装步骤和验收方法](https://github.com/AIcivilization/dsh-remote-browser/blob/v0.1.0/docs/lab.md)。

noVNC 1.7.0 的源码可从 [npm](https://www.npmjs.com/package/@novnc/novnc/v/1.7.0) 获取。随包附上相关许可。
