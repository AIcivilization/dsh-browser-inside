import { createServer, connect, type Socket, type Server } from 'node:net'
import { homedir } from 'node:os'
import { mkdir, readFile, rm, chmod, open, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  command,
  linuxConfig,
  codeOf,
  fail,
  checkTarget,
  Fault,
  type Command,
  type Response,
  type State,
} from '@rb/protocol'
import { encode, lines } from '@rb/protocol/src/wire.ts'
import { launch } from './browser/launch.ts'
import { Display } from './browser/display.ts'
import { Lease } from './lease.ts'

const root = join(homedir(), '.local/share/dsh-remote-browser')
const ipc = join(root, 'control.sock'),
  rfb = join(root, 'display.sock')
function relay(path: string) {
  const socket = connect(path)
  process.stdout.on('error', () => socket.destroy())
  process.stdin.on('error', () => socket.destroy())
  socket.on('error', () => {
    process.exitCode = 1
  })
  socket.on('close', () => process.stdin.destroy())
  process.stdin.pipe(socket).pipe(process.stdout)
}
async function serve() {
  if (process.platform !== 'linux' || process.getuid?.() === 0) fail('DENIED')
  process.umask(0o077)
  const conf = linuxConfig.parse(
    JSON.parse(await readFile(process.env.DSH_RB_RUNTIME_CONFIG || join(root, 'config.json'), 'utf8')),
  )
  await mkdir(root, { recursive: true, mode: 0o700 })
  await chmod(root, 0o700)
  const dir = join(root, conf.envId)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  // Exclusive creation precedes socket cleanup, so duplicate launches leave the active server intact.
  const lock = join(root, 'service.pid')
  const file = await open(lock, 'wx', 0o600).catch(() => fail('BUSY'))
  await file.writeFile(String(process.pid))
  await file.close()
  const servers: Server[] = []
  const sockets = new Set<Socket>()
  let stopping = false
  let browser: Awaited<ReturnType<typeof launch>> | undefined
  const stop = async (code: number) => {
    if (stopping) return
    stopping = true
    for (const server of servers) server.close()
    for (const s of sockets) s.destroy()
    await browser?.close().catch(() => {})
    await screen.close().catch(() => {})
    await rm(join(root, 'ready'), { force: true })
    await rm(lock, { force: true })
    process.exit(code)
  }
  const screen = new Display(dir, conf.display, () => void stop(1))
  const lease = new Lease(screen)
  try {
    await screen.launch()
    const b = (browser = await launch(dir, conf, screen))
    if (process.env.DSH_RB_RUNTIME_CONFIG) await b.open('http://127.0.0.1:18321/')
    for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => void stop(0))
    b.context.on('close', () => void stop(1))
    const status = (): State => ({
      mode: lease.mode,
      epoch: lease.epoch,
      hostId: conf.hostId,
      envId: conf.envId,
      instanceId: b.instanceId,
      tabId: b.tabId,
      revision: b.revision,
    })
    let owner: Socket | undefined
    async function run(req: Command, socket: Socket): Promise<Partial<Response>> {
      const op = req.body
      if (op.op === 'hello') {
        if (op.hostId !== conf.hostId || op.envId !== conf.envId) fail('DENIED')
        if (owner && owner !== socket) fail('BUSY')
        owner = socket
        return {}
      }
      if (owner !== socket) fail('DENIED')
      switch (op.op) {
        case 'status':
          return {}
        case 'view':
          return { ticket: lease.ticket(op.device) }
        case 'cancel':
          lease.cancel(op.cancelId)
          return {}
        case 'detach':
          screen.remove(op.device)
          await lease.detach(op.device)
          return {}
        case 'take':
          await lease.switchTo('private', op.device)
          b.invalidate()
          return {}
        case 'insert':
          await lease.run(req.requestId, () => b.insert(op.text), op.device)
          return {}
      }
      if (!conf.allowAI) fail('DENIED')
      switch (op.op) {
        case 'give':
          lease.human(op.device)
          b.invalidate()
          await lease.switchTo('ai', op.device)
          return {}
        case 'requestHuman':
          await lease.switchTo('waiting')
          b.invalidate()
          return {}
        case 'open':
          if (!conf.origins.includes(new URL(op.url).origin)) fail('DENIED')
          if (lease.mode === 'idle') await lease.switchTo('ai')
          await lease.run(req.requestId, () => b.open(op.url))
          return {}
        case 'observe':
          return { observation: await lease.run(req.requestId, (signal) => b.observe(signal)) }
        case 'act':
          checkTarget(status(), op.target)
          await lease.run(req.requestId, (signal) => b.act(op.act, signal))
          return {}
      }
    }
    function control(socket: Socket) {
      socket.setTimeout(45000, () => socket.destroy())
      socket.once('close', () => {
        if (!stopping && socket === owner) {
          b.invalidate()
          void lease
            .disconnected()
            .catch(() => stop(1))
            .finally(() => {
              owner = undefined
            })
        }
      })
      const pending = new Set<string>()
      const receive = lines(command, (req) => {
        if (stopping || pending.size >= 24 || pending.has(req.requestId)) return socket.destroy()
        pending.add(req.requestId)
        const startEpoch = lease.epoch
        const send = (msg: Partial<Response>) => {
          if (!socket.destroyed) {
            const resp = {
              version: 1,
              requestId: req.requestId,
              ...msg,
              state: socket === owner ? status() : undefined,
            }
            if (socket.writableLength > 131072) socket.destroy()
            else socket.write(encode(resp))
          }
        }
        void run(req, socket)
          .then((result) => {
            if (result.observation && startEpoch !== lease.epoch) fail('CANCELLED')
            send(result)
          })
          .catch((err) =>
            send({
              error: err instanceof Fault ? err.code : req.body.op === 'act' ? 'RESULT_UNKNOWN' : 'NOT_READY',
            }),
          )
          .finally(() => pending.delete(req.requestId))
      })
      socket.on('data', (data) => {
        try {
          receive(data)
        } catch {
          socket.destroy()
        }
      })
    }
    function display(socket: Socket) {
      socket.setTimeout(5000, () => socket.destroy())
      let pending = ''
      function receive(chunk: Buffer) {
        pending += chunk.toString('ascii')
        if (pending.length > 100) return socket.destroy()
        if (!pending.includes('\n')) return
        socket.off('data', receive)
        socket.setTimeout(0)
        try {
          const device = lease.consume(pending.trim())
          screen.connect(socket, device)
        } catch {
          socket.destroy()
        }
      }
      socket.on('data', receive)
    }
    for (const [path, handler] of [
      [ipc, control],
      [rfb, display],
    ] as const) {
      await rm(path, { force: true })
      const server = createServer((socket) => {
        sockets.add(socket)
        socket.once('close', () => sockets.delete(socket))
        socket.on('error', () => socket.destroy())
        handler(socket)
      })
      servers.push(server)
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(path, resolve)
      })
      await chmod(path, 0o600)
    }
    await writeFile(join(root, 'ready'), b.instanceId, { mode: 0o600 })
    console.info('Remote browser ready', conf.envId, b.instanceId)
  } catch (e) {
    console.error('Startup failed:', e instanceof Error ? e.message.split('\n')[0] : 'unknown')
    await stop(1)
  }
}
switch (process.argv[2]) {
  case 'control':
    relay(ipc)
    break
  case 'display':
    relay(rfb)
    break
  case 'serve':
    await serve().catch((e) => {
      console.error('Remote runtime:', codeOf(e))
      process.exitCode = 1
    })
    break
  default:
    console.error('Expected serve, control or display')
    process.exitCode = 2
}
