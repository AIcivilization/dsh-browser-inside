import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connect, type Socket } from 'node:net'
import { fail } from '@rb/protocol'
const exec = promisify(execFile)
export class Display {
  private viewers = new Map<string, { client: Socket; server: Socket }>()
  private children: ChildProcess[] = []
  private closing = false
  readonly env: NodeJS.ProcessEnv
  readonly socket: string
  constructor(
    private dir: string,
    private display: number | 'auto',
    private died: () => void,
  ) {
    this.socket = join(dir, 'screen.sock')
    this.env = {
      HOME: dir,
      PATH: process.env.PATH,
      LANG: 'C.UTF-8',
      DISPLAY: display === 'auto' ? ':0' : ':' + display,
      XAUTHORITY: join(dir, '.Xauthority'),
    }
  }
  private start(command: string, args: string[], readiness = false) {
    const child = spawn(command, args, {
      env: this.env,
      cwd: this.dir,
      stdio: readiness ? ['ignore', 'ignore', 'ignore', 'pipe'] : 'ignore',
    })
    child.on('error', () => {
      if (!this.closing) this.died()
    })
    child.on('exit', () => {
      if (!this.closing) this.died()
    })
    this.children.push(child)
    return child
  }
  async launch() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await rm(this.socket, { force: true })
    await writeFile(this.env.XAUTHORITY!, '', { mode: 0o600 })
    // Xvnc checks and reserves the free X display atomically. The first cookie
    // authorizes the X server before it binds. Clients need the assigned number.
    const cookie = randomBytes(16).toString('hex')
    const authorize = () => exec('xauth', ['add', this.env.DISPLAY!, '.', cookie], { env: this.env })
    await authorize()
    const x = this.start(
      'Xvnc',
      [
        ...(this.display === 'auto' ? [] : [this.env.DISPLAY!]),
        '-displayfd',
        '3',
        '-geometry',
        '1280x800',
        '-depth',
        '24',
        '-nolisten',
        'tcp',
        '-auth',
        this.env.XAUTHORITY!,
        '-rfbport',
        '-1',
        '-rfbunixpath',
        this.socket,
        '-SecurityTypes',
        'None',
        '-AcceptKeyEvents=0',
        '-AcceptPointerEvents=0',
        '-AcceptSetDesktopSize=0',
        '-SendCutText=0',
        '-AcceptCutText=0',
        '-AllowOverride',
        'AcceptKeyEvents,AcceptPointerEvents,AcceptSetDesktopSize',
        '-AlwaysShared=1',
      ],
      true,
    )
    const ready = x.stdio[3]
    if (!ready || !('read' in ready)) fail('NOT_READY')
    const number = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Xvnc startup timed out')), 10000)
      let result = ''
      ready.on('error', reject)
      ready.on('data', (buf) => {
        result += buf.toString('ascii')
        if (result.includes('\n')) {
          clearTimeout(timer)
          resolve(result.trim())
        }
      })
      ready.once('close', () => {
        clearTimeout(timer)
        reject(new Error('Xvnc closed its readiness pipe'))
      })
    })
    if (!/^\d{1,5}$/.test(number)) fail('NOT_READY')
    if (this.env.DISPLAY !== ':' + number) {
      this.env.DISPLAY = ':' + number
      await authorize()
    }
    this.start('openbox', ['--sm-disable'])
    await this.input(false)
  }
  async input(enabled: boolean) {
    for (const key of ['AcceptKeyEvents', 'AcceptPointerEvents', 'AcceptSetDesktopSize']) {
      const options = { env: this.env, timeout: 2500 }
      await exec('tigervncconfig', ['-set', key + '=' + Number(enabled)], options)
      const result = await exec('tigervncconfig', ['-get', key], options)
      if (result.stdout.trim() !== String(Number(enabled))) fail('NOT_READY')
    }
  }
  connect(client: Socket, device: string) {
    this.remove(device)
    const server = connect(this.socket)
    this.viewers.set(device, { client, server })
    const cleanup = () => {
      if (this.viewers.get(device)?.server === server) this.remove(device)
    }
    for (const s of [client, server]) {
      s.on('close', cleanup)
      s.on('error', cleanup)
    }
    server.pipe(client).pipe(server)
  }
  remove(device: string) {
    const pair = this.viewers.get(device)
    this.viewers.delete(device)
    pair?.client.destroy()
    pair?.server.destroy()
  }
  drop() {
    for (const key of this.viewers.keys()) this.remove(key)
  }
  async close() {
    this.closing = true
    this.drop()
    for (const child of this.children.reverse()) {
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL')
            resolve()
          }, 2000)
          child.once('exit', () => {
            clearTimeout(timer)
            resolve()
          })
          child.kill()
        })
      }
    }
    await rm(this.socket, { force: true })
  }
}
