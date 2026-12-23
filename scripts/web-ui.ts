import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { build } from 'esbuild'
import { cfg, origin, stats } from './lab.ts'
import { BrowserService } from '../packages/plugin/src/host/service.ts'
import type { Observation } from '@rb/protocol'

async function drive(prepare: boolean) {
  const svc = new BrowserService(cfg)
  const sid = 'ui-lab'
  try {
    await svc.connect(sid)
    const state = svc.info(sid, 'setup').state!
    if (state.mode === 'paused') {
      await svc.user(sid, { op: 'take', device: 'setup' })
      await svc.user(sid, { op: 'give', device: 'setup' })
    }
    if (prepare) await svc.tool(sid, { op: 'open', url: origin + '/fresh' })
    else assert(((await svc.tool(sid, { op: 'observe' })) as Observation).text.includes('LAB-SIGNED-IN'))
    return [state.instanceId, state.tabId]
  } finally {
    svc.close()
  }
}

// The isolated test client also runs in the disposable guest. Never use a local browser profile.
export async function exercise(url: string) {
  const port = new URL(url).port
  const script = await build({
    entryPoints: ['tests/e2e/web-client.ts'],
    write: false,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['playwright-core'],
    define: { DSH_TEST_URL: JSON.stringify(url) },
  })
  const initial = stats().count
  const ids = await drive(true)
  const result = execFileSync(
    'ssh',
    [
      '-T',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'BatchMode=yes',
      '-o',
      'ForwardAgent=no',
      '-o',
      'ControlPath=none',
      '-o',
      'ExitOnForwardFailure=yes',
      ...(cfg.sshConfig ? ['-F', cfg.sshConfig] : []),
      '-R',
      '127.0.0.1:' + port + ':127.0.0.1:' + port,
      '--',
      cfg.sshAlias,
      'cd ~/.local/lib/dsh-remote-browser && exec node --input-type=module',
    ],
    { timeout: 65000, input: script.outputFiles[0]!.text, maxBuffer: 4 << 20 },
  )
  await sleep(500)
  assert.deepEqual(await drive(false), ids)
  assert.equal(stats().count, initial + 1)
  assert.equal(result.subarray(1, 4).toString(), 'PNG')
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/web-demo.png', result)
  console.log(
    'Web UI · same tab, input, login, scrolling, resize, release and zero client fixture requests OK',
  )
}
