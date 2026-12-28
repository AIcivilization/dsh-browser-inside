import { spawn } from 'node:child_process'
import { Duplex } from 'node:stream'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { config, command, response, fail, Fault, type Response, type Op, type Config } from '@rb/protocol'
import { lines, encode } from '@rb/protocol/src/wire.ts'

import { configFile, keyFile } from '../setup/paths.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
// Reuse one authenticated SSH transport across the control and display channels.
// Each fresh `ssh` costs a full handshake (about 2.4 s on a high-latency VPS),
// and every ticket or takeover opens a new display channel.
function muxSocket(c: Config) {
  if (process.platform === 'win32') return undefined
  try {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 'user'
    const dir = join(tmpdir(), 'dsh-rb-' + uid)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    const scope = JSON.stringify([
      configFile(),
      c.hostId,
      c.envId,
      c.sshAlias,
      c.managed?.keyId,
      c.managed?.direct,
      c.sshConfig,
    ])
    const path = join(dir, 'm-' + createHash('sha1').update(scope).digest('hex').slice(0, 16) + '.sock')
    // macOS caps unix socket paths at 104 bytes; fall back to a private channel.
    return path.length < 96 ? path : undefined
  } catch {
    return undefined
  }
}
export function baseSSH(mux?: string) {
  return [
    '-T',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'ClearAllForwardings=yes',
    ...(mux
      ? ['-o', 'ControlMaster=auto', '-o', 'ControlPath=' + mux, '-o', 'ControlPersist=120']
      : ['-o', 'ControlPath=none', '-o', 'ControlMaster=no']),
    '-o',
    'PermitLocalCommand=no',
    '-o',
    'ConnectTimeout=12',
    '-o',
    'ServerAliveInterval=10',
    '-o',
    'ServerAliveCountMax=2',
    '-o',
    'UpdateHostKeys=no',
  ]
}
export function channelArgs(c: Config, channel: 'display' | 'control') {
  const args = [...baseSSH(muxSocket(c)), '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes']
  if (c.managed) {
    const m = c.managed
    args.push('-o', 'IdentitiesOnly=yes', '-l', 'dsh-rb', '-i', keyFile(m.keyId))
    if (m.direct)
      args.push(
        '-F',
        'none',
        '-o',
        'UserKnownHostsFile="' + join(homedir(), '.ssh', 'known_hosts') + '"',
        '-p',
        String(m.direct.port),
      )
    else args.push('-F', join(homedir(), '.ssh', 'config'))
    return [...args, '--', m.direct?.host ?? c.sshAlias, channel]
  }
  if (c.sshConfig) args.push('-F', c.sshConfig)
  return [...args, '--', c.sshAlias, 'exec node "$HOME/.local/lib/dsh-remote-browser/main.js" ' + channel]
}
export type Dial = (channel: 'control' | 'display') => Duplex
export function sshDial(opts: Config): Dial {
  const c = config.parse(opts)
  return (channel) => {
    const args = channelArgs(c, channel)
    const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const stream = Duplex.from({ readable: child.stdout, writable: child.stdin })
    child.on('error', () => stream.destroy(new Fault('OFFLINE')))
    child.on('exit', () => stream.destroy())
    stream.once('close', () => {
      if (child.exitCode === null) child.kill()
    })
    return stream
  }
}
export class RPC {
  private stream: Duplex
  private waiting = new Map<string, { finish: (v: Response | Fault) => void; op: Op }>()
  private closed = false
  constructor(
    dial: Dial,
    private lost: () => void,
  ) {
    this.stream = dial('control')
    const receive = lines(response, (r) => this.waiting.get(r.requestId)?.finish(r))
    this.stream.on('data', (buf) => {
      try {
        receive(buf)
      } catch {
        this.close()
      }
    })
    for (const event of ['error', 'close', 'end']) this.stream.on(event, () => this.close())
  }
  async call(body: Op, signal?: AbortSignal): Promise<Response> {
    if (this.closed) fail('OFFLINE')
    if (signal?.aborted) fail('CANCELLED')
    if (this.waiting.size >= 20) fail('BUSY')
    const requestId = randomUUID()
    const req = command.safeParse({ version: 1, requestId, body })
    if (!req.success) fail('INVALID')
    const bytes = encode(req.data)
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => this.close(), 20000)
      const cancel = () => {
        if (!this.closed)
          this.stream.write(
            encode({ version: 1, requestId: randomUUID(), body: { op: 'cancel', cancelId: requestId } }),
          )
      }
      signal?.addEventListener('abort', cancel, { once: true })
      this.waiting.set(requestId, {
        op: body,
        finish: (value) => {
          this.waiting.delete(requestId)
          clearTimeout(timer)
          signal?.removeEventListener('abort', cancel)
          if (value instanceof Fault) reject(value)
          else if (value.error) reject(new Fault(value.error))
          else if (signal?.aborted) reject(new Fault('CANCELLED'))
          else resolve(value)
        },
      })
      this.stream.write(bytes)
    })
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.stream.destroy()
    for (const w of this.waiting.values())
      w.finish(new Fault(w.op.op === 'act' ? 'RESULT_UNKNOWN' : 'OFFLINE'))
    this.lost()
  }
}
