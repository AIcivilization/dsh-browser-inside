import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readFile, writeFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { config, linuxConfig, setupRequest, selection, type SetupRequest } from '@rb/protocol'
import { channelArgs } from '../../packages/plugin/src/host/transport/ssh.ts'
import { adminArgs } from '../../packages/plugin/src/host/setup/admin.ts'
import { discover } from '../../packages/plugin/src/host/setup/catalog.ts'
import { defaultConfig, saveConfig } from '../../packages/plugin/src/host/setup/paths.ts'
import { checkDevice, reportFor, Wizard } from '../../packages/plugin/src/host/setup/provision.ts'
import { BrowserService, loadConfig } from '../../packages/plugin/src/host/service.ts'

const manual = { source: 'manual' as const, user: 'admin', host: '203.0.113.5', port: 2222 }
const prior = config.parse({ name: 'existing', sshAlias: 'old', hostId: 'lab', envId: 'work' })
async function temp(fn: (home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'rb-setup-'))
  try {
    await fn(home)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}
test('manager import exposes only aliases, notes and authentication mode', () =>
  temp(async (home) => {
    const dir = join(home, 'vps-manager')
    assert.deepEqual(await discover('manager', home, home), [])
    await mkdir(dir)
    await writeFile(
      join(dir, 'hosts.yml'),
      'hosts:\n  lab:\n    authMode: password\n    password: must-not-leak\n    note: My VPS\n  proxy:\n    jumpOnly: true\n  -invalid: {}\n',
    )
    assert.deepEqual(await discover('manager', home, home), [
      { alias: 'lab', note: 'My VPS', password: true },
    ])
    await writeFile(join(dir, 'hosts.yml'), 'hosts: [')
    await assert.rejects(discover('manager', home, home), /hosts.yml/)
  }))
test('OpenSSH import resolves Include cycles, skips wildcard and negative selectors', () =>
  temp(async (home) => {
    const dir = join(home, '.ssh')
    await mkdir(join(dir, 'config.d'), { recursive: true })
    await writeFile(
      join(dir, 'config'),
      'Host "hello" hello !ignore *.test # host\nHost *\nInclude config.d/*.conf\n',
    )
    await writeFile(
      join(dir, 'config.d', 'a.conf'),
      'Host=box other\nInclude config\n  IdentityFile ~/.ssh/topsecret\n',
    )
    assert.deepEqual(
      (await discover('ssh', home)).map((r) => r.alias),
      ['box', 'hello', 'other'],
    )
  }))
test('manual input rejects command flags, path traversal and invalid credentials', () => {
  for (const bad of [
    { host: '-oProxyCommand=x' },
    { host: 'a b' },
    { host: 'x;y' },
    { port: 0 },
    { port: 65536 },
    { identity: '../config' },
    { user: 'a\nb' },
  ])
    assert(!selection.safeParse({ ...manual, ...bad }).success)
  assert(selection.safeParse({ ...manual, host: '2001:db8::1' }).success)
  assert(
    !setupRequest.safeParse({
      op: 'inspect',
      selection: manual,
      allowAI: true,
      name: 'ok',
      password: 'x\ny',
    }).success,
  )
  assert(!setupRequest.safeParse({ op: 'deploy', plan: randomUUID(), selection: manual }).success)
  assert(!setupRequest.safeParse({ op: 'discover', source: 'ssh', path: '/tmp/not-allowed' }).success)
  assert.deepEqual(adminArgs(manual).slice(-6), ['-l', 'admin', '-p', '2222', '--', '203.0.113.5'])
})
test('preflight flags unsupported systems, insufficient space, conflicting services and missing sudo', () => {
  const request: Extract<SetupRequest, { op: 'inspect' }> = {
    op: 'inspect',
    name: 'example',
    selection: manual,
    allowAI: false,
    password: 'do-not-log',
  }
  assert(setupRequest.safeParse(request).success)
  const ok = 'RB_INFO|debian|12|aarch64|1024|4096|sudo|new|yes|' + 'f'.repeat(32) + '|Xvnc openbox'
  const check = (line: string) => reportFor(line, 'host', request).report
  const r = check(ok)
  assert(!r.reason)
  assert(!JSON.stringify(r).includes(request.password!))
  assert(!('origins' in r))
  assert(!check(ok.replace('|new|', '|occupied|')).reason)
  assert.equal(check(ok.replace('|new|', '|managed|')).existing, true)
  for (const [a, b] of [
    ['4096', '100'],
    ['debian', 'unknown'],
    ['sudo', 'none'],
    ['new', 'conflict'],
    ['yes', 'no'],
    ['aarch64', 'i386'],
  ] as const)
    assert(check(ok.replace(a, b)).reason)
  assert.throws(() => check('unknown'))
})
test('only the device key is used for managed channels, legacy connections are preserved', () => {
  const cfg = config.parse({
    ...prior,
    managed: { keyId: 'c'.repeat(32), direct: { host: manual.host, port: manual.port } },
  })
  for (const ch of ['control', 'display'] as const) {
    const args = channelArgs(cfg, ch)
    assert(args.includes('StrictHostKeyChecking=yes') && args.includes('BatchMode=yes'))
    assert(args.includes('dsh-rb') && args.includes('IdentitiesOnly=yes'))
    assert.deepEqual(args.slice(-3), ['--', manual.host, ch])
    assert(channelArgs(prior, ch).at(-1)?.includes('main.js'))
  }
})
test('deploy requires the current connection’s unexpired inspection result', async () => {
  const messages: object[] = []
  const wizard = new Wizard(new BrowserService(prior), 'test', (message) => messages.push(message))
  await wizard.run({ op: 'deploy', plan: randomUUID(), sudoPassword: 'secret' })
  await wizard.run({ op: 'trust', fingerprint: 'SHA256:' + 'A'.repeat(43) })
  assert.equal(messages.length, 2)
  assert(messages.every((m) => 'step' in m && m.step === 'error'))
  assert(!JSON.stringify(messages).includes('secret'))
  wizard.close()
})
test('failed deployment, concurrent access and atomic config replacement', () =>
  temp(async (home) => {
    const saved = process.env.DSH_RB_CONFIG
    const file = (process.env.DSH_RB_CONFIG = join(home, 'config.json'))
    try {
      await saveConfig(prior)
      const svc = new BrowserService(loadConfig())
      const gate = Promise.withResolvers<never>()
      const job = svc.provision('test', () => gate.promise, new AbortController().signal)
      await assert.rejects(svc.connect('other'), { code: 'BUSY' })
      await assert.rejects(svc.provision('test', async () => prior, new AbortController().signal))
      gate.reject(Error('interrupted'))
      await assert.rejects(job, /interrupted/)
      assert.deepEqual(svc.conf, prior)
      assert.deepEqual(loadConfig(), prior)
      await saveConfig({ ...prior, name: 'updated' })
      const backup = (await readdir(home)).find((n) => n.startsWith('config.json.bak.'))!
      assert.deepEqual(JSON.parse(await readFile(join(home, backup), 'utf8')), prior)
      assert.equal(loadConfig()?.name, 'updated')
      assert.equal((await stat(file)).mode & 0o777, 0o600)
    } finally {
      if (saved) process.env.DSH_RB_CONFIG = saved
      else delete process.env.DSH_RB_CONFIG
    }
  }))

test('new deployments auto-select a display and preserve explicit developer settings', () => {
  const base = { hostId: 'lab', envId: 'work' }
  const web = linuxConfig.parse({ ...base, origins: 'web' })
  assert.equal(web.display, 'auto')
  assert.equal(web.allowAI, false)
  const lab = { ...base, origins: ['https://example.org'], display: 91 }
  assert.deepEqual(linuxConfig.parse(lab), { ...lab, allowAI: false })
  assert(!linuxConfig.safeParse({ ...base, origins: [] }).success)
})

test('renamed plugin keeps the old config next to its device keys and prefers an existing new profile', () =>
  temp(async (home) => {
    const dir = join(home, '.config')
    const old = join(dir, 'dsh-remote-browser')
    const current = join(dir, 'dsh-browser-inside')
    assert.equal(defaultConfig(home), join(current, 'config.json'))
    await mkdir(join(old, 'keys'), { recursive: true })
    assert.equal(defaultConfig(home), join(old, 'config.json'))
    await writeFile(join(old, 'config.json'), JSON.stringify(prior))
    assert.equal(defaultConfig(home), join(old, 'config.json'))
    await mkdir(current)
    await writeFile(join(current, 'config.json'), JSON.stringify({ ...prior, name: 'new' }))
    assert.equal(defaultConfig(home), join(current, 'config.json'))
    assert.equal(JSON.parse(await readFile(join(old, 'config.json'), 'utf8')).name, prior.name)
  }))

const probe = (details: string, allowAI = true) => {
  const request: Extract<SetupRequest, { op: 'inspect' }> = {
    op: 'inspect',
    selection: manual,
    name: 'test',
    allowAI,
  }
  const output =
    'RB_INFO|ubuntu|24.04|x86_64|4096|9000|sudo|managed|yes|' + 'c'.repeat(32) + '|Chromium\n' + details
  return { ...reportFor(output, 'host', request), output }
}
test('failed Ubuntu installation advertises the scoped browser rule and recovery', async () => {
  const { machine, report, output } = probe('RB_APPARMOR\nRB_INCOMPLETE\n')
  assert.equal(report.appArmor, true)
  assert.equal(report.incomplete, true)
  assert.equal(await checkDevice(output, machine, report), 'none')
  assert.equal(report.device, 'first')
  assert(!report.linkOnly)
  assert(!report.reason)
})
test('missing device key needs explicit approval, known hosts keep their original key', () =>
  temp(async (home) => {
    const saved = process.env.DSH_RB_CONFIG
    process.env.DSH_RB_CONFIG = join(home, 'config.json')
    try {
      const pub = 'ssh-ed25519 TESTKEY dsh-browser-inside\n'
      const hash = (s: string) => createHash('sha256').update(s).digest('hex')
      const primary = hash(pub)
      const inspect = async (details: string, allow = true, configured?: string) => {
        const { machine, report, output } = probe(details, allow)
        const owner = await checkDevice(output, machine, report, configured)
        return { machine, report, owner }
      }
      const failed = await inspect('RB_OWNER|' + primary + '\nRB_INCOMPLETE')
      assert.equal(failed.report.device, 'additional')
      assert(!failed.report.linkOnly)
      assert.equal(failed.owner, primary)
      assert(!JSON.stringify(failed.report).includes(primary))
      const running = 'RB_OWNER|' + primary + '\nRB_RUNNING|ai'
      const extra = await inspect(running)
      assert.equal(extra.report.device, 'additional')
      assert(extra.report.linkOnly)
      assert.deepEqual(await readdir(home), [])
      const manualOnly = running.replace('|ai', '|manual')
      assert((await inspect(manualOnly)).report.reason)
      assert(!(await inspect(manualOnly, false)).report.reason)
      const keyId = hash('dsh-rb:' + extra.machine).slice(0, 32)
      await mkdir(join(home, 'keys'))
      await writeFile(join(home, 'keys', keyId + '.pub'), pub)
      const primaryHost = await inspect(running, true, keyId)
      assert.equal(primaryHost.report.device, 'known')
      assert(!primaryHost.report.linkOnly)
      const returning = await inspect(
        'RB_OWNER|' + '8'.repeat(64) + '\nRB_DEVICE|' + primary + '\nRB_RUNNING|ai',
      )
      assert.equal(returning.report.device, 'known')
      assert(returning.report.linkOnly)
    } finally {
      if (saved) process.env.DSH_RB_CONFIG = saved
      else delete process.env.DSH_RB_CONFIG
    }
  }))
test('registration never accepts key data or a replacement flag from the panel', () => {
  const op = { op: 'deploy', plan: randomUUID(), authorizeDevice: true }
  assert(setupRequest.safeParse(op).success)
  assert(!setupRequest.safeParse({ ...op, deviceKey: 'extra' }).success)
  assert(!setupRequest.safeParse({ ...op, replace: true }).success)
  assert(!setupRequest.safeParse({ ...op, authorizeDevice: 'yes' }).success)
})
