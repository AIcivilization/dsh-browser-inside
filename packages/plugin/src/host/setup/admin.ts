import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { Selection } from '@rb/protocol'
import { SetupError, sshFile } from './catalog.ts'
import { baseSSH } from '../transport/ssh.ts'

export class TrustNeeded extends Error {
  constructor(readonly fingerprint: string) {
    super('请核对 SSH 主机指纹')
  }
}
export function adminArgs(p: Selection) {
  if (p.source !== 'manual') return ['-F', sshFile(), '--', p.alias]
  const args = [
    '-F',
    'none',
    '-o',
    'UserKnownHostsFile="' + join(homedir(), '.ssh', 'known_hosts') + '"',
    '-l',
    p.user,
    '-p',
    String(p.port),
  ]
  if (p.identity) args.push('-o', 'IdentitiesOnly=yes', '-i', join(homedir(), '.ssh', p.identity))
  return [...args, '--', p.host]
}
export async function destination(p: Selection) {
  if (p.source === 'manual') return p.user + '@' + p.host + ':' + p.port
  try {
    const { stdout } = await promisify(execFile)('ssh', ['-G', ...adminArgs(p)], {
      timeout: 8000,
      maxBuffer: 256000,
    })
    const item = (k: string) =>
      stdout
        .split('\n')
        .find((l) => l.startsWith(k + ' '))
        ?.slice(k.length + 1)
    if (item('user') && item('hostname') && item('port'))
      return item('user') + '@' + item('hostname') + ':' + item('port')
  } catch {}
  throw new SetupError('无法解析 SSH 别名，请检查 OpenSSH 客户端和配置')
}

// Passwords stay out of argv, env, disk, logs and tool results. Only a private,
// per-invocation Unix socket answers OpenSSH's own prompt.
async function askpass(password?: string, approved?: string) {
  const dir = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'rb-'))
  const script = join(dir, 'ask'),
    socket = join(dir, 's')
  let offered: string | undefined,
    used = false
  const server = createServer((conn) => {
    conn.on('error', () => {}).setTimeout(4000, () => conn.destroy())
    conn.once('data', (b) => {
      const prompt = b.toString()
      const fp = prompt.match(/SHA256:[A-Za-z0-9+/]{43}/)?.[0]
      if (fp && /authenticity|continue connecting/i.test(prompt)) {
        offered = fp
        conn.end(fp === approved ? 'yes\n' : 'no\n')
      } else if (password && !used && /password:\s*$/i.test(prompt)) {
        used = true
        conn.end(password + '\n')
      } else conn.end()
    })
  })
  const close = async () => {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
  try {
    await writeFile(script, '#!/bin/sh\nexec "$RB_NODE" "$RB_HELPER" "$1"\n', { mode: 0o700 })
    const helper = join(dir, 'prompt.cjs')
    await writeFile(
      helper,
      "const s=require('node:net').connect(process.env.RB_PIPE,()=>s.write(process.argv[2]||'?'));s.pipe(process.stdout);s.on('error',()=>process.exit(1))",
      { mode: 0o600 },
    )
    await new Promise<void>((ok, bad) => {
      server.once('error', bad)
      server.listen(socket, ok)
    })
    return {
      env: {
        ...process.env,
        LC_ALL: 'C',
        SSH_ASKPASS: script,
        SSH_ASKPASS_REQUIRE: 'force',
        ELECTRON_RUN_AS_NODE: '1',
        RB_PIPE: socket,
        RB_HELPER: helper,
        RB_NODE: process.execPath,
      },
      close,
      challenge: () => (offered !== approved ? offered : undefined),
    }
  } catch (e) {
    await close()
    throw e
  }
}
export const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
export type Login = { selection: Selection; password?: string }
export async function admin(
  login: Login,
  command: string,
  signal: AbortSignal,
  opts: { approval?: string; input?: Buffer; progress?: (stage: string) => void } = {},
) {
  const { password, selection } = login
  if (opts.approval && selection.source === 'manual')
    await mkdir(join(homedir(), '.ssh'), { recursive: true, mode: 0o700 })
  const helper = await askpass(password, opts.approval)
  try {
    const args = [
      ...baseSSH(),
      '-o',
      'StrictHostKeyChecking=' + (opts.input ? 'yes' : 'ask'),
      '-o',
      'BatchMode=no',
      '-o',
      'NumberOfPasswordPrompts=1',
      '-o',
      'KbdInteractiveAuthentication=no',
      '-o',
      'PreferredAuthentications=' + (password ? 'password' : 'publickey'),
      ...adminArgs(selection),
      command,
    ]
    const child = spawn('ssh', args, {
      env: helper.env,
      stdio: 'pipe',
      signal,
      timeout: opts.input ? 900000 : 45000,
    })
    let out = '',
      err = '',
      line = '',
      stage = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      out = (out + chunk).slice(-16000)
      const parts = (line + chunk).split('\n')
      line = parts.pop()!.slice(-200)
      for (const p of parts)
        if (/^RB_STAGE [a-z]+$/.test(p)) {
          stage = p.slice(9)
          opts.progress?.(stage)
        }
    })
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      err = (err + chunk).slice(-6000)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(opts.input)
    const code = await new Promise<number | null>((ok, bad) => {
      child.on('error', () => bad(new SetupError('SSH 进程已停止，请检查 OpenSSH 客户端')))
      child.on('close', ok)
    })
    const fp = helper.challenge()
    if (fp) throw new TrustNeeded(fp)
    if (code === 0) return out
    if (/HOST IDENTIFICATION HAS CHANGED|Host key verification failed|Failed to add the host/.test(err))
      throw new SetupError('主机密钥不匹配或无法验证。请核对服务器指纹及 known_hosts')
    if (/Permission denied|Too many authentication failures/.test(err))
      throw new SetupError('SSH 认证失败，请检查用户名、密钥或登录密码')
    if (/sudo:|incorrect password/.test(err)) throw new SetupError('sudo 授权失败，请检查管理员权限和密码')
    if (code === 255 || code === null) throw new SetupError('SSH 连接失败或已超时，请检查地址、端口和网络')
    const failure = out.match(/RB_FAIL ([a-z]+)/)?.[1]
    if (failure === 'changed') throw new SetupError('目标主机与检测结果不一致，已停止部署')
    if (failure === 'conflict') throw new SetupError('检测到同名系统资源或其他安装任务，已停止部署')
    if (failure === 'account') throw new SetupError('设备授权与检测结果不符，请重新检测并核对原设备授权')
    if (failure === 'sandbox')
      throw new SetupError(
        '无法加载 Chromium 专用的 AppArmor 规则。请检查 VPS 的 apparmor 服务及 apparmor_parser 权限，保留系统沙盒设置。',
      )
    if (failure === 'ready')
      throw new SetupError('浏览器未就绪，已尝试恢复原服务。请检查远端 systemd 日志和 Chromium 沙盒')
    if (failure === 'memory') throw new SetupError('远端内存或存储空间不足')
    const failures: Record<string, string> = {
      upload: '运行服务传输或校验失败，请重新部署',
      packages: '系统依赖安装失败，请检查 VPS 软件源及 APT 锁',
      node: 'Node.js 或 Playwright 安装失败，请检查 VPS 到 nodejs.org 和 npm 的连接',
      browser: 'Chromium 安装失败，请检查软件源及浏览器下载网络',
      account: '无法创建专用账户，请检查用户管理权限',
      sandbox: '配置 Chromium 专用的 AppArmor 规则失败，请检查系统日志',
      start: '启动失败，请查看远端 dsh-rb 的 systemd 日志',
    }
    if (failures[stage]) throw new SetupError(failures[stage])
    throw new SetupError(
      opts.input
        ? '该步骤失败，请检查远端软件源、网络与可用空间后重新检测'
        : '环境检测失败，需要可通过 SSH 运行 bash 的 Linux VPS',
    )
  } finally {
    await helper.close()
  }
}
