import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, symlink, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import type { apply as applyClient } from '../packages/plugin/src/client/index.tsx'
import { paths, wsProtocol } from '@rb/protocol'

const version = JSON.parse(readFileSync('packages/plugin/package.json', 'utf8')).version
const ui = process.argv.includes('--ui')
const packed = process.argv.includes('--pack')
const app = process.env.DSH_APP_CONTENTS ?? '/Applications/DeepSeek Harness.app/Contents'
const electron = join(app, 'MacOS/DeepSeek Harness')
const runtime = join(app, 'Resources/app.asar/dsh')
const desktopEntry = join(runtime, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js')
async function check(base: string, cookie: string) {
  const url = new URL(paths.control, base)
  url.protocol = 'ws:'
  const headers = { cookie }
  const connect = (allowed: boolean) =>
    new WebSocket(url, [wsProtocol, 'sid-fixture'], {
      origin: base,
      headers: allowed ? headers : {},
      handshakeTimeout: 5000,
    })
  const denied = connect(false)
  await new Promise<void>((ok, fail) => {
    denied.on('open', () => {
      denied.terminate()
      fail(new Error('anonymous socket accepted'))
    })
    denied.on('error', (e) => (/40[13]/.test(e.message) ? ok() : fail(e)))
  })
  const s = connect(true)
  try {
    await new Promise<void>((ok, fail) => {
      const timeout = setTimeout(() => fail(new Error('no binary reply')), 5000)
      s.on('error', fail)
      s.on('message', (b, binary) => {
        if (binary) {
          clearTimeout(timeout)
          assert.equal(b.toString(), 'RB01')
          ok()
        } else {
          const msg = JSON.parse(b.toString())
          if (msg.type === 'state') s.send(JSON.stringify({ op: 'discover', source: 'manager' }))
          else {
            assert.deepEqual(msg, { type: 'setup', step: 'list', source: 'manager', items: [] })
            s.send(Buffer.from('RB01'))
          }
        }
      })
    })
  } finally {
    s.close()
  }
}
async function smoke(desktop: boolean) {
  const home = await mkdtemp(join(tmpdir(), 'rb-host-'))
  const profileName = desktop ? 'desktop' : 'web'
  const dir = join(home, '.dsh', 'profiles', profileName)
  let child: ChildProcess | undefined
  const env = {
    ...process.env,
    HOME: home,
    DSH_HOME: join(home, '.dsh'),
    DSH_RB_CONFIG: ui ? resolve(process.env.RB_TEST_CONFIG!) : join(home, 'missing-config'),
    SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 22',
  }
  const bin = process.env.DSH_BIN
  const manage = (action: string, value: string) =>
    execFileSync(
      bin ? process.execPath : 'dsh',
      [...(bin ? [resolve(bin)] : []), 'plugin', '--profile', profileName, action, value],
      { env, cwd: home, timeout: 90000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
  try {
    // The Desktop CLI requires an initialized profile, even on a clean machine.
    // Supply an empty fixture in our temporary HOME without opening the user's app.
    if (!packed || desktop) {
      await mkdir(join(dir, 'node_modules'), { recursive: true })
      if (!packed)
        await symlink(resolve('packages/plugin'), join(dir, 'node_modules/dsh-browser-inside'), 'dir')
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name: 'dsh-profile-' + profileName,
          private: true,
          dependencies: packed ? {} : { 'dsh-browser-inside': version },
          dsh: {
            profile: {
              bundles: [
                '@deepseek-ai/dsh-base',
                '@deepseek-ai/dsh-web-app',
                ...(desktop ? ['@deepseek-ai/dsh-desktop-host'] : []),
                ...(packed ? [] : ['dsh-browser-inside']),
              ],
            },
          },
        }),
      )
      for (const file of ['cordis.yml', 'cordis.patch.yml']) await writeFile(join(dir, file), '[]\n')
    }
    if (packed) {
      manage('add', resolve('artifacts/dsh-browser-inside-' + version + '.tgz'))
      const manifest = join(dir, 'node_modules/dsh-browser-inside/package.json')
      assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).version, version)
      assert(existsSync(join(dir, 'node_modules/dsh-browser-inside/lib/index.js')))
    }
    const secret = randomBytes(32).toString('base64url')
    let log = '',
      url = '',
      fatal = ''
    if (desktop) {
      child = spawn(
        electron,
        ['--expose-internals', desktopEntry, runtime, dir, join(app, 'Resources/runtime/primary-runtime')],
        { cwd: dir, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
      )
      child.on('message', (msg: { type: string; url?: string; message?: string }) => {
        if (msg.type === 'starting') child!.send({ type: 'desktop-auth', secret })
        if (msg.type === 'ready') url = msg.url!
        if (msg.type === 'fatal') fatal = msg.message ?? 'boot failed'
      })
    } else {
      child = spawn(
        bin ? process.execPath : 'dsh',
        [...(bin ? [resolve(bin)] : []), 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'],
        { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] },
      )
    }
    child.on('error', (e) => {
      fatal = e.message
    })
    for (const stream of [child.stdout, child.stderr])
      stream!.on('data', (d) => {
        log += String(d)
      })
    for (let n = 0; n < 300 && child.exitCode === null && !fatal && !url; n++) {
      await sleep(150)
      if (!desktop) url = log.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/)?.[0] ?? ''
    }
    if (!url)
      throw new Error(
        'DSH failed to start ' + fatal + ' ' + log.slice(-550).replace(/token=[\w-]+/g, '[redacted]'),
      )
    if (ui) {
      const { exercise } = await import('./web-ui.ts')
      await exercise(url)
      return
    }
    const origin = new URL(url).origin
    let cookie = 'dsh-desktop-session=' + secret
    if (!desktop) {
      const page = await fetch(url, { redirect: 'manual' })
      cookie = page.headers
        .getSetCookie()
        .map((v) => v.split(';')[0])
        .join('; ')
      const index = await (await fetch(origin, { headers: { cookie } })).text()
      assert(index.includes('dsh-browser-inside/client.js'))
    }
    await check(origin, cookie)
    console.log(
      (desktop ? 'Desktop host (isolated IPC)' : 'Web host') +
        ' · rejected anonymous, authenticated setup + binary OK',
    )
  } finally {
    if (child?.pid && child.exitCode === null) {
      const ended = once(child, 'exit').catch(() => {})
      if (desktop && child.connected) child.send({ type: 'shutdown' })
      else child.kill()
      const timer = setTimeout(() => child?.kill('SIGKILL'), 4000)
      await ended
      clearTimeout(timer)
    }
    try {
      if (packed && existsSync(join(dir, 'node_modules/dsh-browser-inside/lib/index.js'))) {
        manage('remove', 'dsh-browser-inside')
        assert(!existsSync(join(dir, 'node_modules/dsh-browser-inside/lib/index.js')))
        const profile = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
        assert(!profile.dsh.profile.bundles.includes('dsh-browser-inside'))
        console.log(profileName + ' profile install + removal OK')
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
}
// Verify the generated client uses the expected DSH loader and releases all three UI registrations.
function clientReload() {
  const active = new Set<string>()
  const install = (id: string) => {
    assert(!active.has(id))
    active.add(id)
    return () => {
      active.delete(id)
    }
  }
  const dispose: Array<() => void> = []
  let apply: typeof applyClient | undefined
  const loader = {
    load(def: { id: string; factory: (r: NodeJS.Require) => { apply: typeof applyClient } }) {
      assert.equal(def.id, 'dsh-browser-inside')
      apply = def.factory(createRequire(import.meta.url)).apply
    },
  }
  runInNewContext(readFileSync('packages/plugin/lib/client.js', 'utf8'), {
    window: { __ModuleLoader__: loader },
    TextEncoder,
    TextDecoder,
    URL,
  })
  assert(apply)
  for (let i = 0; i < 2; i++) {
    apply({
      effect: (fn) => dispose.push(fn()),
      sidebarRight: { openTab() {} },
      sidebarRightTabs: { register: () => install('tab') },
      slots: {
        inject: (_, register) => register() as () => void,
        register: (def) => install((def as { name: string }).name),
      },
    })
    assert.equal(active.size, 3)
    for (const cleanup of dispose.splice(0).reverse()) cleanup()
    assert.equal(active.size, 0)
  }
  console.log('Client bundle · tab, viewer and header registration + disposal OK')
}
clientReload()
await smoke(false)
if (!ui && (!packed || existsSync(electron))) {
  if (existsSync(electron)) await smoke(true)
  else {
    console.error('Desktop host not installed, unverified')
    process.exitCode = 2
  }
}
