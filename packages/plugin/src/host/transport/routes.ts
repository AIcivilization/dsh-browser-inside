import { createWebSocketStream, WebSocketServer, WebSocket } from 'ws'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { Wizard } from '../setup/provision.ts'
import { setupRequest, uiRequest, paths, wsProtocol, codeOf, fail } from '@rb/protocol'
import type { BrowserService } from '../service.ts'
type Peer = { signal: AbortSignal }
type Route = {
  path: string
  auth: 'required'
  handler: (req: IncomingMessage, socket: Duplex, head: Buffer, peer?: Peer) => void
}
export interface WebServer {
  registerUpgrade: (route: Route) => () => void
}

export function routes(server: WebServer, service: BrowserService) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1 << 20,
    perMessageDeflate: false,
    handleProtocols: (ps) => (ps.has(wsProtocol) ? wsProtocol : false),
  })
  const tickets = new Map<string, { peer: Peer; client: WebSocket; until: number }>()
  const sockets = new Set<WebSocket>()
  function open(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    peer: Peer | undefined,
    type: 'control' | 'display',
  ) {
    const reject = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    // DSH's authenticated upgrade supplies the Peer and checks Host/Origin, including Desktop.
    if (!peer?.signal || peer.signal.aborted || !req.headers.origin) return void reject()
    const protocols = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((s) => s.trim())
    if (protocols[0] !== wsProtocol || protocols.length !== 2) return void reject()
    const token = protocols[1]!
    if (type === 'display') {
      const permit = tickets.get(token)
      if (
        !permit ||
        permit.peer !== peer ||
        permit.until < Date.now() ||
        permit.client.readyState !== WebSocket.OPEN
      )
        return void reject()
      tickets.delete(token)
    } else if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(token.replace(/^sid-/, '')) || !token.startsWith('sid-'))
      return void reject()
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws)
      const end = () => ws.terminate()
      peer.signal.addEventListener('abort', end, { once: true })
      ws.once('close', () => {
        sockets.delete(ws)
        peer.signal.removeEventListener('abort', end)
      })
      ws.on('error', end)
      if (type === 'display') {
        try {
          const remote = service.screen(token),
            local = createWebSocketStream(ws)
          local.on('error', () => remote.destroy())
          remote.on('error', () => local.destroy())
          remote.on('close', () => local.destroy())
          local.on('close', () => remote.destroy())
          remote.pipe(local).pipe(remote)
        } catch {
          end()
        }
        return
      }
      const sid = token.slice(4),
        device = randomUUID()
      const send = (msg: unknown) => {
        if (ws.bufferedAmount > 131072) return end()
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
      }
      const wizard = new Wizard(service, sid, send)
      ws.once('close', () => wizard.close())
      const update = () => send({ type: 'state', ...service.info(sid, device) })
      const clear = () => {
        for (const [id, v] of tickets) if (v.client === ws || v.until < Date.now()) tickets.delete(id)
      }
      service.on('change', update)
      ws.once('close', () => {
        clear()
        service.off('change', update)
        void service.detach(sid, device)
      })
      update()
      const timer = setInterval(() => {
        if (Date.now() - lastPong > 45000) return end()
        ws.ping()
      }, 15000)
      let lastPong = Date.now()
      ws.on('pong', () => {
        lastPong = Date.now()
      })
      ws.once('close', () => clearInterval(timer))
      let active = false
      ws.on('message', async (data, binary) => {
        // Binary echo is restricted to a fixed protocol probe, never a generic relay.
        if (binary) {
          if (ws.bufferedAmount > 131072) return end()
          if (
            Buffer.isBuffer(data) &&
            data.length === 4 &&
            Buffer.from(data as Buffer).equals(Buffer.from('RB01'))
          )
            ws.send(data)
          else end()
          return
        }
        if (active) {
          send({ error: 'BUSY' })
          return
        }
        active = true
        try {
          const body = JSON.parse(data.toString())
          const setup = setupRequest.safeParse(body)
          if (setup.success) {
            await wizard.run(setup.data)
            return
          }
          const parsed = uiRequest.safeParse(body)
          if (!parsed.success) fail('INVALID')
          const op = parsed.data
          if (op.op === 'connect') await service.connect(sid)
          else if (op.op === 'release') service.release(sid, device)
          else {
            const ticket = await service.user(sid, { ...op, device })
            if (ticket && ws.readyState === WebSocket.OPEN) {
              clear()
              tickets.set(ticket, { peer, client: ws, until: Date.now() + 15000 })
              send({ type: 'ticket', ticket })
            }
          }
          if (ws.readyState !== WebSocket.OPEN) await service.detach(sid, device)
          else send({ type: 'done', op: op.op, ...service.info(sid, device) })
        } catch (e) {
          send({ error: codeOf(e) })
        } finally {
          active = false
        }
      })
    })
  }
  const disposers: Array<() => void> = []
  try {
    for (const k of ['control', 'display'] as const)
      disposers.push(
        server.registerUpgrade({
          path: paths[k],
          auth: 'required',
          handler: (req, s, h, p) => open(req, s, h, p, k),
        }),
      )
  } catch (e) {
    for (const dispose of disposers) dispose()
    throw e
  }
  return () => {
    for (const dispose of disposers) dispose()
    for (const ws of sockets) ws.terminate()
    tickets.clear()
    wss.close()
  }
}
