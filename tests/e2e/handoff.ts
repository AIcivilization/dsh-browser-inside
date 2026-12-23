import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cfg, origin, stats, remote, submitted } from '../../scripts/lab.ts'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { rfb } from './rfb.ts'
import { type Observation } from '@rb/protocol'
import { BrowserService } from '../../packages/plugin/src/host/service.ts'
import { tools } from '../../packages/plugin/src/host/tools.ts'

const svc = new BrowserService(cfg)
const chat = 'm1-lab',
  device = randomUUID(),
  other = randomUUID()
const defs = tools(svc)
const secret = randomUUID()
const url = origin + '/'
const before = stats()
const call = async (name: string, args: object = {}) => {
  const def = defs.find((d) => d.name === 'remote_browser_' + name)!
  const value = await def.execute(args, {
    agent: { session: { id: chat } },
    signal: new AbortController().signal,
    callId: randomUUID(),
  } as unknown as Parameters<typeof def.execute>[1])
  assert(!JSON.stringify(value).includes(secret), 'private text reached model')
  assert(
    !JSON.stringify(def.output.render(args, JSON.parse(JSON.stringify(value)))).includes(secret),
    'private text reached render',
  )
  return value as unknown as Observation & { error?: string }
}
const current = () => svc.info(chat, device).state!
try {
  await svc.connect(chat)
  if (current().mode === 'paused') {
    await svc.user(chat, { op: 'take', device })
    await svc.user(chat, { op: 'give', device })
  }
  const open = async (path = '') => {
    const result = await call('open', { envId: cfg.envId, url: url + path })
    assert(!result.error, result.error)
  }
  await open('fresh')
  const first = current()
  const firstView = await call('observe')
  assert.equal(firstView.title, '远端交接测试站')
  assert(!firstView.text.includes('LAB-SIGNED-IN'))
  const action = async (label: string, action: string, value?: string) => {
    const seen = await call('observe')
    const ref = seen.controls.find((c) => c.label === label)!.ref
    return call('act', { snapshotId: seen.snapshotId, ref, action, ...(value ? { value } : {}) })
  }
  assert.equal((await action('一次性测试值', 'fill', 'not-a-secret')).error, 'DENIED')
  assert(!(await action('便笺', 'fill', 'lab note')).error)
  assert(!(await action('查看', 'click')).error)
  assert((await call('observe')).text.includes('已查看'))
  await open()
  const old = await call('observe')
  const t = await svc.user(chat, { op: 'view', device: other })
  const watcher = svc.screen(t!)
  const view = await rfb(watcher)
  const gone = once(watcher, 'close')
  await call('handoff')
  await Promise.race([
    gone,
    sleep(3000).then(() => {
      if (!watcher.destroyed) throw Error('viewer retained')
    }),
  ])
  await svc.user(chat, { op: 'take', device })
  const hand = current()
  assert.equal(hand.mode, 'private')
  assert.equal((await call('observe')).error, 'PRIVATE')
  assert.equal((await call('open', { envId: cfg.envId, url })).error, 'PRIVATE')
  await assert.rejects(svc.user(chat, { op: 'view', device: other }), { code: 'PRIVATE' })
  await assert.rejects(svc.user(chat, { op: 'take', device: other }), { code: 'PRIVATE' })
  const input = svc.screen((await svc.user(chat, { op: 'view', device }))!)
  const keyboard = await rfb(input)
  await keyboard.focusLogin()
  await svc.user(chat, { op: 'insert', device, text: secret })
  keyboard.key(0xff0d)
  await submitted(before.count)
  await sleep(300)
  await svc.user(chat, { op: 'give', device })
  input.destroy()
  assert.equal(
    (await call('act', { snapshotId: old.snapshotId, ref: 'e1', action: 'click' })).error,
    'STALE_SNAPSHOT',
  )
  const after = await call('observe')
  assert(after.text.includes('LAB-SIGNED-IN'), 'login marker missing')
  const end = current()
  assert.equal(end.instanceId, first.instanceId)
  assert.equal(end.tabId, first.tabId)
  assert(first.epoch < hand.epoch && hand.epoch < end.epoch)
  const { count, sources } = stats()
  assert.equal(count, before.count + 1)
  assert.deepEqual(sources, ['127.0.0.1'])
  assert(!remote('cat lab.log').includes(secret), 'private text reached service log')
  console.log(
    JSON.stringify({
      sources,
      submissions: count - before.count,
      instanceId: end.instanceId,
      tabId: end.tabId,
      epochs: [first.epoch, hand.epoch, end.epoch],
      rfb: view.dimensions,
      result: 'LAB-SIGNED-IN',
    }),
  )
} finally {
  svc.close()
}
