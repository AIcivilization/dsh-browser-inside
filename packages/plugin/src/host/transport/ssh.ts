import { spawn } from 'node:child_process'
import { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { config, command, response, fail, Fault, type Response, type Op, type Config } from '@rb/protocol'
import { lines, encode } from '@rb/protocol/src/wire.ts'

import { keyFile } from '../setup/paths.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
export function baseSSH() {
  return [
    '-T',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'ControlPath=none',
    '-o',
    'ControlMaster=no',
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
  const args = [...baseSSH(), '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes']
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
