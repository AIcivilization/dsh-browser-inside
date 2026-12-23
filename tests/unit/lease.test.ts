import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Lease } from '../../packages/runtime/src/lease.ts'
function fixture() {
  let enabled = false,
    drops = 0
  const lease = new Lease({
    drop() {
      drops++
    },
    async input(on) {
      enabled = on
    },
  })
  return { lease, enabled: () => enabled, drops: () => drops }
}
test('no acknowledgement before in-flight observation settles, no late data', async () => {
  const { lease, enabled } = fixture()
  await lease.switchTo('ai')
  const job = Promise.withResolvers<string>()
  const pending = lease.run('snap', () => job.promise)
  const next = lease.switchTo('private', 'one')
  assert.equal(lease.mode, 'taking')
  assert.equal(enabled(), false)
  assert.throws(() => lease.ticket('two'), { code: 'PRIVATE' })
  job.resolve('private marker')
  await assert.rejects(pending, { code: 'CANCELLED' })
  await next
  assert.equal(enabled(), true)
  await assert.rejects(
    lease.run('new', async () => 42),
    { code: 'PRIVATE' },
  )
  await assert.rejects(lease.switchTo('ai', 'two'), { code: 'DENIED' })
  await lease.switchTo('ai', 'one')
  assert.equal(enabled(), false)
})
test('cancel delayed click, reject queue and invalidate display ticket', async () => {
  const { lease } = fixture()
  await lease.switchTo('ai')
  const ticket = lease.ticket('two')
  const delay = Promise.withResolvers<void>()
  let clicked = false
  const action = lease.run('delayed', async (signal) => {
    await delay.promise
    if (!signal.aborted) clicked = true
  })
  await assert.rejects(
    lease.run('second', async () => 1),
    { code: 'BUSY' },
  )
  const take = lease.switchTo('private', 'one')
  delay.resolve()
  await assert.rejects(action, { code: 'CANCELLED' })
  await take
  assert.equal(clicked, false)
  assert.throws(() => lease.consume(ticket), { code: 'DENIED' })
  const next = lease.ticket('one')
  assert.equal(lease.consume(next), 'one')
  assert.throws(() => lease.consume(next), { code: 'DENIED' })
  await lease.detach('one')
  assert.equal(lease.mode, 'paused')
  await assert.rejects(lease.switchTo('ai'), { code: 'DENIED' })
})
test('failed input gate never enters private state', async () => {
  const lease = new Lease({
    drop() {},
    input: async () => {
      throw Error('input failure')
    },
  })
  await assert.rejects(lease.switchTo('private', 'one'))
  assert.equal(lease.mode, 'paused')
  assert.throws(() => lease.ticket('one'))
})
test('disconnect stops a pending handoff and requires manual recovery', async () => {
  const { lease, enabled } = fixture()
  await lease.switchTo('ai')
  const job = Promise.withResolvers<void>()
  const op = lease.run('snap', () => job.promise)
  const take = lease.switchTo('private', 'one')
  await lease.disconnected()
  job.resolve()
  await assert.rejects(op)
  await assert.rejects(take)
  assert.equal(lease.mode, 'paused')
  assert.equal(enabled(), false)
})
test('disconnect while the input gate is opening always disables the display last', async () => {
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  const changes: boolean[] = []
  const l = new Lease({
    drop() {},
    input: async (enabled) => {
      if (enabled) {
        started.resolve()
        await release.promise
      }
      changes.push(enabled)
    },
  })
  const take = l.switchTo('private', 'human')
  await started.promise
  const lost = l.disconnected()
  release.resolve()
  await assert.rejects(take, { code: 'CANCELLED' })
  await lost
  assert.deepEqual(changes, [true, false])
  assert.equal(l.mode, 'paused')
})
test('handback binds the selected tab with input disabled and AI still paused', async () => {
  const { lease, enabled } = fixture()
  await lease.switchTo('private', 'one')
  await lease.switchTo('ai', 'one', async () => {
    assert(!enabled())
    assert.equal(lease.mode, 'taking')
    await assert.rejects(
      lease.run('observe', async () => 42),
      { code: 'PRIVATE' },
    )
  })
  assert.equal(lease.mode, 'ai')
  await lease.switchTo('private', 'one')
  await assert.rejects(
    lease.switchTo('ai', 'one', async () => {
      throw Error('ambiguous tab')
    }),
    /ambiguous tab/,
  )
  assert.equal(lease.mode, 'paused')
  assert(!enabled())
})
