import { spawn } from 'node:child_process'
import { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { config, command, response, fail, Fault, type Response, type Op, type Config } from '@rb/protocol'
import { lines, encode } from '@rb/protocol/src/wire.ts'

export type Dial = (channel: 'control' | 'display') => Duplex
export function sshDial(opts: Config): Dial {
  const c = config.parse(opts)
  return (channel) => {
    const args = [
      '-T',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'BatchMode=yes',
      '-o',
      'ForwardAgent=no',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'ControlPath=none',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'ServerAliveInterval=10',
      '-o',
      'ServerAliveCountMax=2',
    ]
    if (c.sshConfig) args.push('-F', c.sshConfig)
    args.push('--', c.sshAlias, 'exec node "$HOME/.local/lib/dsh-remote-browser/main.js" ' + channel)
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
