import assert from 'node:assert/strict'
import { test } from 'node:test'
import { config, command, MAX_BYTES, checkTarget, uiRequest, type State } from '@rb/protocol'
import { encode, lines } from '@rb/protocol/src/wire.ts'
import { fixture } from '../fixture-site/index.ts'
import { once } from 'node:events'
const msg = { version: 1, requestId: 'one', body: { op: 'insert', device: 'test', text: '中文' } }
test('fragmented UTF-8 and combined lines', () => {
  const result: unknown[] = []
  const parse = lines(command, (m) => result.push(m))
  const bytes = Buffer.from(encode(msg).repeat(2))
  const i = bytes.indexOf('中') + 1
  parse(bytes.subarray(0, i))
  parse(bytes.subarray(i))
  assert.deepEqual(result, [msg, msg])
})
test('reject unknown versions, malformed data, extra fields and oversized frames', () => {
  for (const line of [
    'invalid',
    '{}',
    JSON.stringify({ ...msg, version: 2 }),
    JSON.stringify({ ...msg, body: { op: 'eval' } }),
    JSON.stringify({ ...msg, secret: 'x' }),
  ]) {
    assert.throws(() => lines(command, () => assert.fail())(Buffer.from(line + '\n')))
  }
  assert.throws(() => lines(command, () => assert.fail())(Buffer.alloc(MAX_BYTES)))
  assert(!uiRequest.safeParse({ op: 'give', device: 'injected' }).success)
})
test('no system links or credentialled URLs, reject unsafe host IDs', () => {
  for (const url of ['file:///tmp/x', 'javascript:void(0)', 'https://u:p@example.org'])
    assert(!command.safeParse({ ...msg, body: { op: 'open', url } }).success)
  assert(!config.safeParse({ hostId: 'lab', envId: '..', name: 'x', sshAlias: 'test' }).success)
  for (const sshAlias of ['-F', 'x; run', 'a b'])
    assert(!config.safeParse({ hostId: 'lab', envId: 'work', name: 'x', sshAlias }).success)
})
test('page revision, tab, lease epoch and browser identity must match', () => {
  const s: State = {
    hostId: 'lab',
    envId: 'one',
    instanceId: 'i',
    tabId: 'one',
    epoch: 4,
    revision: 2,
    mode: 'ai',
  }
  checkTarget(s, s)
  for (const patch of [{ epoch: 2 }, { revision: 1 }, { tabId: 'two' }, { instanceId: 'b' }])
    assert.throws(() => checkTarget(s, { ...s, ...patch }), { code: 'STALE_TARGET' })
})
test('controlled fixture login is resettable, does not echo input', async () => {
  const server = fixture().listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const addr = server.address()
    assert(addr && typeof addr === 'object')
    const base = 'http://127.0.0.1:' + addr.port
    const r = await fetch(base + '/login', { method: 'POST', body: 'sensitive-test', redirect: 'manual' })
    const headers = { cookie: r.headers.get('set-cookie')!.split(';')[0]! }
    const page = await (await fetch(base, { headers })).text()
    assert(page.includes('LAB-SIGNED-IN') && !page.includes('sensitive-test'))
    await fetch(base + '/reset', { method: 'POST' })
    assert(!(await (await fetch(base, { headers })).text()).includes('LAB-SIGNED-IN'))
  } finally {
    server.close()
  }
})
