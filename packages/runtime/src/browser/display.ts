import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connect, type Socket } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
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
    display: number,
    private died: () => void,
  ) {
    this.socket = join(dir, 'screen.sock')
    this.env = {
      HOME: dir,
      PATH: process.env.PATH,
      LANG: 'C.UTF-8',
      DISPLAY: ':' + display,
      XAUTHORITY: join(dir, '.Xauthority'),
    }
  }
  private start(command: string, args: string[]) {
    const child = spawn(command, args, { env: this.env, cwd: this.dir, stdio: 'ignore' })
    child.on('error', () => {
      if (!this.closing) this.died()
    })
    child.on('exit', () => {
      if (!this.closing) this.died()
    })
    this.children.push(child)
  }
  async launch() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await rm(this.socket, { force: true })
    await writeFile(this.env.XAUTHORITY!, '', { mode: 0o600 })
    await exec('xauth', ['add', this.env.DISPLAY!, '.', randomBytes(16).toString('hex')], { env: this.env })
    this.start('Xvnc', [
      this.env.DISPLAY!,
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
    ])
    for (let i = 0; i < 100 && !existsSync(this.socket); i++) await sleep(50)
    if (!existsSync(this.socket)) fail('NOT_READY')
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
