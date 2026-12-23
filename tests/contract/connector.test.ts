import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Duplex } from 'node:stream'
import { config, command, type Command, type State, type Response } from '@rb/protocol'
import { encode } from '@rb/protocol/src/wire.ts'
import { BrowserService } from '../../packages/plugin/src/host/service.ts'
import type { Dial } from '../../packages/plugin/src/host/transport/ssh.ts'
const cfg = config.parse({ sshAlias: 'dedicated', hostId: 'lab', envId: 'work', name: '测试', allowAI: true })
const state: State = {
  hostId: 'lab',
  envId: 'work',
  instanceId: 'instance',
  tabId: 'tab',
  mode: 'ai',
  epoch: 1,
  revision: 1,
}
function fake(
  reply: (req: Command, respond: (body: Partial<Response>) => void, disconnect: () => void) => void,
): Dial {
  return (channel) => {
    assert.equal(channel, 'control')
    const stream = new Duplex({
      read() {},
      write(bytes, _, done) {
        const req = command.parse(JSON.parse(bytes.toString()))
        queueMicrotask(() =>
          reply(
            req,
            (body) => {
              const message = Buffer.from(encode({ version: 1, requestId: req.requestId, state, ...body }))
              stream.push(message.subarray(0, 7))
              stream.push(message.subarray(7))
            },
            () => stream.destroy(),
          ),
        )
        done()
      },
    })
    return stream
  }
}
test('one chat per connection, mismatched host and changed instance rejected', async () => {
  const wrong = new BrowserService(
    cfg,
    fake((_, respond) => respond({ state: { ...state, hostId: 'other' } })),
  )
  await assert.rejects(wrong.connect('first'), { code: 'STALE_TARGET' })
  const svc = new BrowserService(
    cfg,
    fake((req, respond) =>
      respond(req.body.op === 'hello' ? {} : { state: { ...state, instanceId: 'other' } }),
    ),
  )
  try {
    await svc.connect('one')
    assert.equal(svc.info('two', 'nobody').state, undefined)
    await assert.rejects(svc.connect('two'), { code: 'BUSY' })
    await assert.rejects(svc.tool('one', { op: 'observe' }), { code: 'STALE_TARGET' })
  } finally {
    svc.close()
  }
})
test('offline writes report unknown result and do not retry', async () => {
  let sends = 0
  const svc = new BrowserService(
    cfg,
    fake((req, respond, disconnect) => {
      if (req.body.op === 'hello') return respond({})
      sends++
      disconnect()
    }),
  )
  await svc.connect('chat')
  await assert.rejects(
    svc.tool('chat', { op: 'act', act: { snapshotId: 's', ref: 'e0', action: 'click' } }),
    { code: 'RESULT_UNKNOWN' },
  )
  assert.equal(sends, 1)
  assert.equal(svc.info('chat', 'window').state, undefined)
})
test('a late reply cannot deliver page data after a private takeover', async () => {
  let late: () => void = () => assert.fail()
  const svc = new BrowserService(
    cfg,
    fake((req, respond) => {
      if (req.body.op === 'observe')
        late = () =>
          respond({
            observation: {
              snapshotId: 's',
              controls: [],
              title: '',
              text: 'late',
              origin: 'https://example.org',
            },
          })
      else if (req.body.op === 'take') {
        respond({ state: { ...state, mode: 'private', epoch: 2 } })
        late()
      } else respond({})
    }),
  )
  try {
    await svc.connect('one')
    const result = svc.tool('one', { op: 'observe' })
    const cancelled = assert.rejects(result, { code: 'CANCELLED' })
    await svc.user('one', { op: 'take', device: 'me' })
    await cancelled
    await assert.rejects(svc.tool('one', { op: 'observe' }), { code: 'PRIVATE' })
    await assert.rejects(svc.user('one', { op: 'view', device: 'other' }), { code: 'PRIVATE' })
  } finally {
    svc.close()
  }
})
test('no default host, no implicit AI grant or connection after cancellation', async () => {
  const svc = new BrowserService({ ...cfg, allowAI: false }, () => assert.fail())
  await assert.rejects(svc.tool('one', { op: 'open', url: 'https://example.org' }), { code: 'DENIED' })
  await assert.rejects(new BrowserService().connect('one'), { code: 'UNCONFIGURED' })
  const aborted = new BrowserService(cfg, () => assert.fail())
  await assert.rejects(aborted.tool('one', { op: 'open', url: 'https://example.org' }, AbortSignal.abort()), {
    code: 'CANCELLED',
  })
})
