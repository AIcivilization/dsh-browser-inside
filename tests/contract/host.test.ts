import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { wsProtocol, paths } from '@rb/protocol'
import { apply } from '../../packages/plugin/src/host/index.ts'
import type { WebServer } from '../../packages/plugin/src/host/transport/routes.ts'
type Route = Parameters<WebServer['registerUpgrade']>[0]
test(
  'peer revocation closes live socket, unload and reload release all routes and tools',
  { timeout: 6000 },
  async () => {
    process.env.DSH_RB_CONFIG = '/dev/null'
    const upgrades = new Map<string, Route>()
    const defs = new Set<string>()
    const cleanup: Array<() => void> = []
    const ctx: Parameters<typeof apply>[0] & { webServer: WebServer } = {
      tools: {
        register(def) {
          assert(!defs.has(def.name))
          defs.add(def.name)
          cleanup.push(() => defs.delete(def.name))
        },
      },
      webServer: {
        registerUpgrade(route) {
          assert.equal(route.auth, 'required')
          assert(!upgrades.has(route.path))
          upgrades.set(route.path, route)
          return () => upgrades.delete(route.path)
        },
      },
      effect(fn) {
        cleanup.push(fn())
      },
      inject(_, fn) {
        fn(ctx)
      },
    }
    const dispose = () => {
      for (const f of cleanup.splice(0).reverse()) f()
    }
    let peer = new AbortController()
    const http = createServer()
    http.on('upgrade', (req, socket, head) => upgrades.get(req.url!)!.handler(req, socket, head, peer))
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    const address = http.address()
    assert(address && typeof address !== 'string')
    const host = '127.0.0.1:' + address.port
    try {
      for (const revoke of [true, false]) {
        apply(ctx)
        assert.equal(upgrades.size, 2)
        assert.equal(defs.size, 5)
        const ws = new WebSocket('ws://' + host + paths.control, [wsProtocol, 'sid-chat'], {
          origin: 'http://' + host,
        })
        const [msg] = await once(ws, 'message')
        assert.equal(JSON.parse(msg.toString()).type, 'state')
        const closed = once(ws, 'close')
        if (revoke) peer.abort()
        else dispose()
        await closed
        dispose()
        assert.equal(defs.size, 0)
        assert.equal(upgrades.size, 0)
        peer = new AbortController()
      }
    } finally {
      dispose()
      http.close()
    }
  },
)
