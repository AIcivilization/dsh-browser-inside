import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { config, fail, target, type State, type Config, type Op, type Response } from '@rb/protocol'
import { RPC, sshDial, type Dial } from './transport/ssh.ts'

export function loadConfig() {
  try {
    return config.parse(
      JSON.parse(
        readFileSync(
          process.env.DSH_RB_CONFIG || join(homedir(), '.config/dsh-remote-browser/config.json'),
          'utf8',
        ),
      ),
    )
  } catch {
    return undefined
  }
}
export type UserOp = Extract<Op, { device: string }>
export type ToolOp =
  Extract<Op, { op: 'observe' | 'requestHuman' | 'open' }> | Omit<Extract<Op, { op: 'act' }>, 'target'>
export class BrowserService extends EventEmitter {
  private rpc?: RPC
  private sid?: string
  private device?: string
  private connecting?: Promise<void>
  private state?: State
  private heartbeat?: ReturnType<typeof setInterval>
  private revision = 0
  private readonly dial?: Dial
  constructor(
    readonly conf?: Config,
    dial?: Dial,
  ) {
    super()
    this.dial = dial ?? (conf ? sshDial(conf) : undefined)
  }
  info(sid: string, device: string) {
    const bound = this.sid === sid
    return {
      name: this.conf?.name,
      configured: !!this.conf,
      allowAI: this.conf?.allowAI ?? false,
      busy: !!this.sid && !bound,
      state: bound ? this.state : undefined,
      mine: bound && this.device === device,
    }
  }
  private update(resp: Response) {
    const s = resp.state
    if (!s || s.hostId !== this.conf?.hostId || s.envId !== this.conf?.envId) fail('STALE_TARGET')
    if (
      this.state &&
      (this.state.instanceId !== s.instanceId ||
        s.tabId !== this.state.tabId ||
        s.epoch < this.state.epoch ||
        s.revision < this.state.revision)
    )
      fail('STALE_TARGET')
    const changed = this.state?.epoch !== s.epoch || this.state.mode !== s.mode
    this.state = s
    if (changed) this.emit('change')
  }
  async connect(sid: string) {
    if (!sid) fail('INVALID')
    if (!this.dial || !this.conf) fail('UNCONFIGURED')
    if (this.sid && sid !== this.sid) fail('BUSY')
    if (this.connecting) return this.connecting
    if (this.rpc) return
    this.sid = sid
    let rpc: RPC
    try {
      rpc = this.rpc = new RPC(this.dial, () => {
        if (this.rpc !== rpc) return
        clearInterval(this.heartbeat)
        this.rpc = undefined
        this.sid = undefined
        this.device = undefined
        this.state = undefined
        this.revision++
        this.emit('change')
      })
    } catch {
      this.sid = undefined
      fail('OFFLINE')
    }
    this.connecting = rpc
      .call({ op: 'hello', hostId: this.conf.hostId, envId: this.conf.envId })
      .then((r) => {
        if (this.rpc !== rpc) fail('OFFLINE')
        this.update(r)
        this.heartbeat = setInterval(() => {
          void rpc
            .call({ op: 'status' })
            .then((r) => {
              if (this.rpc === rpc) this.update(r)
            })
            .catch(() => rpc.close())
        }, 12000)
        this.heartbeat.unref()
      })
      .catch((e) => {
        rpc.close()
        throw e
      })
      .finally(() => {
        this.connecting = undefined
      })
    return this.connecting
  }
  async tool(sid: string, op: ToolOp, signal?: AbortSignal) {
    if (!this.conf?.allowAI) fail('DENIED')
    if (signal?.aborted) fail('CANCELLED')
    if (op.op === 'open') await this.connect(sid)
    if (sid !== this.sid || !this.state || !this.rpc) fail('NOT_READY')
    if (this.device || ['private', 'paused', 'taking', 'waiting'].includes(this.state.mode)) fail('PRIVATE')
    if (op.op === 'requestHuman') this.revision++
    const rev = this.revision
    const body = op.op === 'act' ? { ...op, target: target(this.state) } : op
    const r = await this.rpc.call(body, signal)
    if (rev !== this.revision) fail('CANCELLED')
    this.update(r)
    return r.observation ?? { mode: r.state!.mode, envId: r.state!.envId, tabId: r.state!.tabId }
  }
  async user(sid: string, op: UserOp) {
    if (!this.rpc || this.sid !== sid || !this.state) fail('NOT_READY')
    const rpc = this.rpc
    if (this.device && this.device !== op.device) fail('PRIVATE')
    if (op.op === 'take') {
      if (this.state.mode === 'private') return
      this.device = op.device
      this.revision++
      this.emit('change')
    }
    if (op.op === 'give' && !this.conf?.allowAI) fail('DENIED')
    try {
      const r = await rpc.call(op)
      if (rpc !== this.rpc) fail('OFFLINE')
      if (op.op === 'give' || op.op === 'detach') this.device = undefined
      this.update(r)
      return r.ticket
    } catch (e) {
      if (op.op === 'take' || op.op === 'detach' || op.op === 'give') rpc.close()
      throw e
    }
  }
  async detach(sid: string, device: string) {
    if (this.sid !== sid || !this.rpc || !this.state) return
    if (this.device && device !== this.device) return
    if (this.device === device && this.state.mode !== 'private') {
      this.rpc.close()
      return
    }
    await this.user(sid, { op: 'detach', device }).catch(() => {})
  }
  screen(ticket: string) {
    if (!this.dial || !this.rpc) fail('OFFLINE')
    const s = this.dial('display')
    s.write(ticket + '\n')
    return s
  }
  release(sid: string, device: string) {
    if (this.sid !== sid || (this.device && this.device !== device)) fail('DENIED')
    this.close()
  }
  close() {
    this.rpc?.close()
  }
}
