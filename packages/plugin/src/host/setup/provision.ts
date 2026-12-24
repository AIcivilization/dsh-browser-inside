import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config, linuxConfig, type Report, type SetupRequest } from '@rb/protocol'
import { admin, destination, quote, TrustNeeded } from './admin.ts'
import { discover, validateSource, SetupError } from './catalog.ts'
import { keyFile } from './paths.ts'
import type { BrowserService } from '../service.ts'

type Inspect = Extract<SetupRequest, { op: 'inspect' }>
type Plan = { id: string; request: Inspect; report: Report; machine: string; owner: string; expires: number }
const asset = (name: string) =>
  readFile(
    fileURLToPath(
      new URL((import.meta.url.endsWith('.ts') ? '../../../lib/' : './') + name, import.meta.url),
    ),
  )
export function reportFor(output: string, target: string, request: Inspect) {
  const fields = output
    .split('\n')
    .find((s) => s.startsWith('RB_INFO|'))
    ?.split('|')
  if (!fields || fields.length !== 11) throw new SetupError('无法读取环境检测结果')
  const [, os, version, arch, ram, disk, privilege, mode, init, machine, missing] = fields as string[]
  if (
    !machine ||
    !/^[0-9a-f]{32}$/.test(machine) ||
    !arch ||
    !privilege ||
    !Number.isFinite(Number(ram)) ||
    !Number.isFinite(Number(disk))
  )
    throw new SetupError('主机信息不完整')
  let reason: string | undefined
  if (
    !['debian:12', 'debian:13', 'ubuntu:22.04', 'ubuntu:24.04'].includes(os + ':' + version) ||
    !['x86_64', 'aarch64'].includes(arch) ||
    init !== 'yes'
  )
    reason = '需要带 systemd 和 APT 的 Debian 12/13 或 Ubuntu 22.04/24.04，支持 x86_64、ARM64'
  else if (!['sudo', 'root', 'password'].includes(privilege)) reason = '部署需要 root 或 sudo 权限'
  else if (mode === 'conflict') reason = '已有同名账户、目录或服务，安装已停止'
  else if (Number(disk) < 2048 || Number(ram) < 768) reason = '至少需要 2 GiB 空闲磁盘和 768 MiB 内存'
  const report: Report = {
    target,
    name: request.name,
    platform: os + ' ' + version,
    arch,
    memory: Number(ram),
    space: Number(disk),
    privilege,
    existing: mode === 'managed',
    incomplete: /^RB_INCOMPLETE$/m.test(output),
    appArmor: /^RB_APPARMOR$/m.test(output),
    device: 'first',
    linkOnly: false,
    missing: missing?.trim().split(/\s+/).filter(Boolean) ?? [],
    allowAI: request.allowAI,
    reason,
  }
  return { report, machine }
}
function keyId(machine: string) {
  return createHash('sha256')
    .update('dsh-rb:' + machine)
    .digest('hex')
    .slice(0, 32)
}
export async function checkDevice(output: string, machine: string, report: Report, configuredKey?: string) {
  const owner = output.match(/^RB_OWNER\|([0-9a-f]{64})$/m)?.[1]
  if (!owner) return 'none'
  let local: string | undefined
  try {
    const pub = await readFile(keyFile(keyId(machine)) + '.pub')
    local = createHash('sha256').update(pub).digest('hex')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new SetupError('无法读取当前 DSH 的设备公钥')
  }
  const registered = local && (local === owner || output.split('\n').includes('RB_DEVICE|' + local))
  report.device = registered ? 'known' : 'additional'
  const running = output.match(/^RB_RUNNING\|(manual|ai)$/m)?.[1]
  // A retry after a successful grant may have no saved local configuration yet.
  if (
    running &&
    (!registered || (configuredKey !== keyId(machine) && (running === 'ai' || !report.allowAI)))
  ) {
    report.linkOnly = true
    if (report.allowAI && running === 'manual' && !report.reason)
      report.reason = '已有浏览器未开启 DSH 操作。请返回取消勾选，或先在原设备上开启后再添加。'
  }
  return owner
}
async function deviceKey(machine: string) {
  const id = keyId(machine)
  const file = keyFile(id)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  try {
    await readFile(file + '.pub')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    await promisify(execFile)(
      'ssh-keygen',
      ['-q', '-t', 'ed25519', '-N', '', '-C', 'dsh-browser-inside', '-f', file],
      { timeout: 10000 },
    )
  }
  const pub = (await readFile(file + '.pub', 'utf8')).trim()
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+ dsh-(?:remote-browser|browser-inside)$/.test(pub))
    throw new SetupError('本地设备公钥异常')
  return { id, pub }
}
async function install(
  plan: Plan,
  signal: AbortSignal,
  progress: (stage: string) => void,
  sudoPassword?: string,
) {
  const { machine, report, request } = plan
  if (report.reason) throw new SetupError(report.reason)
  if (report.privilege === 'password' && !sudoPassword) throw new SetupError('需要 sudo 密码')
  await validateSource(request.selection)
  if ((await destination(request.selection)) !== report.target)
    throw new SetupError('SSH 目标发生变化，请重新检测')
  const key = await deviceKey(machine)
  const route = request.selection
  const ids = { hostId: 'vps-' + key.id.slice(0, 12), envId: 'work', allowAI: report.allowAI }
  const remote = linuxConfig.parse({ ...ids, origins: 'web' })
  const next = config.parse({
    ...ids,
    name: report.name,
    sshAlias: route.source === 'manual' ? ids.hostId : route.alias,
    managed: {
      web: true,
      keyId: key.id,
      direct: route.source === 'manual' ? { host: route.host, port: route.port } : undefined,
    },
  })
  const data = report.linkOnly ? Buffer.alloc(0) : await asset('runtime.tar.gz')
  const args = [
    machine,
    createHash('sha256').update(data).digest('hex'),
    key.pub,
    Buffer.from(JSON.stringify(remote)).toString('base64'),
    plan.owner,
    report.linkOnly
      ? report.device === 'additional'
        ? 'grant-link'
        : 'link'
      : report.device === 'additional'
        ? 'add'
        : 'deploy',
  ]
  const elevate =
    report.privilege === 'root' ? '' : report.privilege === 'sudo' ? 'sudo -n -- ' : "sudo -k -S -p '' -- "
  const command =
    elevate + 'bash -c ' + quote((await asset('install.sh')).toString()) + ' rb ' + args.map(quote).join(' ')
  const input =
    report.privilege === 'password' ? Buffer.concat([Buffer.from(sudoPassword + '\n'), data]) : data
  try {
    const out = await admin(request, command, signal, { input, progress })
    if (!out.split('\n').includes('RB_READY')) throw new SetupError('远端未返回就绪信号')
  } finally {
    if (input !== data) input.fill(0)
  }
  return next
}

// One wizard per authenticated socket. Confirmation authorizes only its checked target.
export class Wizard {
  private plan?: Plan
  private pending?: { request: Inspect; target: string; fingerprint: string; expires: number }
  private timer?: NodeJS.Timeout
  private controller = new AbortController()
  constructor(
    private service: BrowserService,
    private sid: string,
    private send: (msg: object) => void,
  ) {}
  private reset() {
    clearTimeout(this.timer)
    this.pending = undefined
    this.plan = undefined
  }
  close() {
    this.reset()
    this.controller.abort()
  }
  private expire() {
    this.timer = setTimeout(() => this.reset(), 300000)
    this.timer.unref()
  }
  async run(op: SetupRequest) {
    const { signal } = this.controller
    try {
      if (op.op === 'cancelSetup') {
        this.reset()
        return
      }
      if (op.op === 'discover') {
        this.reset()
        this.send({ type: 'setup', step: 'list', source: op.source, items: await discover(op.source) })
        return
      }
      if (op.op === 'deploy') {
        const plan = this.plan
        this.reset()
        if (!plan || plan.id !== op.plan || plan.expires <= Date.now())
          throw new SetupError('检测结果已过期，请重新检测')
        if ((plan.report.device === 'additional') !== !!op.authorizeDevice)
          throw new SetupError('请重新检测并确认是否授权此 DSH 设备')
        const progress = (stage: string) => this.send({ type: 'setup', step: 'progress', stage })
        await this.service.provision(
          this.sid,
          async () => {
            progress('prepare')
            const next = await install(plan, signal, progress, op.sudoPassword)
            progress('verify')
            return next
          },
          signal,
        )
        this.send({ type: 'setup', step: 'complete' })
        return
      }
      const pending = this.pending
      this.reset()
      if (
        op.op === 'trust' &&
        (!pending || pending.expires <= Date.now() || pending.fingerprint !== op.fingerprint)
      )
        throw new SetupError('请重新检测主机指纹')
      const request = op.op === 'trust' ? pending!.request : op
      await validateSource(request.selection)
      const target = await destination(request.selection)
      try {
        const out = await admin(request, 'bash -c ' + quote((await asset('inspect.sh')).toString()), signal, {
          approval: op.op === 'trust' ? op.fingerprint : undefined,
        })
        const { report, machine } = reportFor(out, target, request)
        const owner = await checkDevice(out, machine, report, this.service.conf?.managed?.keyId)
        if (signal.aborted) return
        const id = randomUUID()
        if (!report.reason) {
          this.plan = { request, report, machine, owner, id, expires: Date.now() + 300000 }
          this.expire()
        }
        this.send({ type: 'setup', step: 'review', plan: id, report })
      } catch (e) {
        if (!(e instanceof TrustNeeded) || signal.aborted) throw e
        this.pending = { request, target, fingerprint: e.fingerprint, expires: Date.now() + 300000 }
        this.expire()
        this.send({ type: 'setup', step: 'trust', target, fingerprint: e.fingerprint })
      }
    } catch (e) {
      this.reset()
      this.send({
        type: 'setup',
        step: 'error',
        message:
          e instanceof SetupError ? e.message : '该操作未完成，请检查当前连接、文件权限和 SSH 配置后重试',
      })
    }
  }
}
