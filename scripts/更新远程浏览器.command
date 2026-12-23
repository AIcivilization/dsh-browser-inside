#!/bin/zsh
set -euo pipefail
cd -- "${0:A:h}"
if [[ ${PWD:t} == scripts ]]; then cd ../artifacts; fi
cli=$(command -v dsh || true)
if [[ -z "$cli" ]]; then
  cli='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
fi
if [[ ! -x "$cli" ]]; then
  echo '未找到 DSH Desktop 的命令行工具。'
  exit 1
fi
if [[ ! -r SHA256SUMS ]]; then
  echo '请将此文件放在远程浏览器的 artifacts 目录中。'
  exit 1
fi
entry=$(awk '$2 ~ /^dsh-browser-inside-[0-9]+[.][0-9]+[.][0-9]+[.]tgz$/ && NF==2 {print $1 "  " $2;exit}' SHA256SUMS)
if [[ -z "$entry" ]]; then
  echo '没有找到本地正式版安装包，请先检查版本。'
  exit 1
fi
pkg=${entry##* }
printf '%s\n' "$entry" | /usr/bin/shasum -a 256 -c -
echo "正在为 DSH Desktop 安装 $pkg"
if ! "$cli" plugin --profile desktop add "$PWD/$pkg"; then
  echo '更新未完成。请确认 DSH Desktop 已完全退出，再检查以上提示。'
  exit 1
fi
# Only remove our local pre-rename package. The registry has an unrelated
# package with the same old name. Do not touch its registration.
profile="${DSH_HOME:-$HOME/.dsh}/profiles/desktop"
current="$profile/node_modules/dsh-browser-inside/package.json"
previous="$profile/node_modules/dsh-remote-browser/package.json"
if [[ "$(/usr/bin/plutil -extract name raw "$current")" != dsh-browser-inside ||
      "dsh-browser-inside-$(/usr/bin/plutil -extract version raw "$current").tgz" != "$pkg" ]]; then
  echo '无法验证新版安装结果，已保留旧版。'
  exit 1
fi
if [[ -f "$previous" &&
      "$(/usr/bin/plutil -extract dependencies.dsh-remote-browser raw "$profile/package.json" 2>/dev/null || true)" == file:* &&
      "$(/usr/bin/plutil -extract repository.url raw "$previous" 2>/dev/null || true)" == 'git+https://github.com/AIcivilization/dsh-remote-browser.git' ]]; then
  echo '已确认新版安装成功，正在移除本项目的旧插件登记。'
  if ! "$cli" plugin --profile desktop remove dsh-remote-browser; then
    echo '旧版移除失败。请保持 DSH 退出，执行 dsh plugin --profile desktop remove dsh-remote-browser。'
    exit 1
  fi
fi
echo '本机插件安装完成，请重新打开 DSH Desktop。'
