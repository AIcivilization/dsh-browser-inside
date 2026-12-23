import assert from 'node:assert/strict'
import { cfg, remote, origin, stats, submitted } from './lab.ts'
import { BrowserService } from '../packages/plugin/src/host/service.ts'
import { rfb } from '../tests/e2e/rfb.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Observation } from '@rb/protocol'

const unit = 'dsh-remote-browser-lab.service'
const before = remote(`
test "$(id -u)" -ne 0
test "$(cat service.pid)" = "$(systemctl --user show ${unit} -p MainPID --value)"
test "$(stat -c %a work)" = 700
for f in control.sock display.sock work/screen.sock; do
 test -S "$f"
 test "$(stat -c %a "$f")" = 600
done
p=$(pgrep -u "$USER" -f '^/usr/lib/chromium/chromium --type=renderer' | head -n 1 || true)
test -n "$p"
grep -q '^NoNewPrivs:[[:space:]]*1' /proc/$p/status
grep -q '^Seccomp:[[:space:]]*2' /proc/$p/status
listeners=$(ss -lntp)
if echo "$listeners" | grep -Eq 'Xvnc|chromium|:(5991|6091|9222) '; then exit 1; fi
if result=$(node ~/.local/lib/dsh-remote-browser/main.js serve 2>&1); then exit 1; fi
[[ "$result" = *BUSY* ]]
cat ready
`)
assert(before)
console.log('Non-root, sandbox, private display, socket permissions and singleton OK')
const chat = 'restart-test'
async function visit(path: string) {
  const svc = new BrowserService(cfg)
  try {
    await svc.connect(chat)
    const state = svc.info(chat, 'tester').state!
    if (state.mode === 'paused') {
      await svc.user(chat, { op: 'take', device: 'tester' })
      await svc.user(chat, { op: 'give', device: 'tester' })
    }
    await svc.tool(chat, { op: 'open', url: origin + path })
    const data = (await svc.tool(chat, { op: 'observe' })) as Observation
    return { state, data, svc }
  } catch (error) {
    svc.close()
    throw error
  }
}
const count = stats().count
const initial = await visit('/fresh')
try {
  assert.equal(initial.state.instanceId, before)
  await initial.svc.user(chat, { op: 'take', device: 'tester' })
  // The fixture has no API for writing browser cookies. Test persistence via the same login form.
  const ticket = await initial.svc.user(chat, { op: 'view', device: 'tester' })
  assert(ticket)
  const stream = initial.svc.screen(ticket)
  try {
    const screen = await rfb(stream)
    await screen.focusLogin()
    await initial.svc.user(chat, { op: 'insert', device: 'tester', text: 'demo' })
    screen.key(0xff0d)
    await submitted(count)
    await sleep(300)
  } finally {
    stream.destroy()
  }
  await initial.svc.user(chat, { op: 'give', device: 'tester' })
  assert(((await initial.svc.tool(chat, { op: 'observe' })) as Observation).text.includes('LAB-SIGNED-IN'))
} finally {
  initial.svc.close()
}
const after = remote(`
systemctl --user stop ${unit}
test ! -e ready
test ! -e service.pid
test ! -e control.sock
test ! -e display.sock
test ! -e work/screen.sock
if pgrep -u "$USER" -f '^Xvnc :91|^openbox --sm-disable'; then exit 1; fi
systemctl --user start ${unit}
for i in {1..120}; do
 if test -s ready; then cat ready; exit 0; fi
 sleep .2
done
exit 1
`)
assert(after && after !== before)
const fresh = await visit('/')
try {
  assert.equal(fresh.state.instanceId, after)
  assert(fresh.data.text.includes('LAB-SIGNED-IN'))
  console.log('Clean stop, new instance, persistent login OK', before, '->', after)
} finally {
  fresh.svc.close()
}
