import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { config, linuxConfig } from '@rb/protocol'
if (!process.env.RB_TEST_CONFIG || process.env.RB_TEST_LAB !== 'yes')
  throw Error('Requires an isolated RB_TEST_CONFIG and RB_TEST_LAB=yes')
export const cfg = config.parse(JSON.parse(readFileSync(process.env.RB_TEST_CONFIG, 'utf8')))
assert.equal(cfg.hostId, 'lab')
assert.equal(cfg.envId, 'work')
assert(cfg.allowAI)
export const origin = 'http://127.0.0.1:18321'
export function remote(script: string) {
  return execFileSync(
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
      'ClearAllForwardings=yes',
      '-o',
      'ControlPath=none',
      '-o',
      'ConnectTimeout=10',
      ...(cfg.sshConfig ? ['-F', cfg.sshConfig] : []),
      '--',
      cfg.sshAlias,
      'bash -se',
    ],
    {
      input: 'set -euo pipefail\ncd ~/.local/share/dsh-remote-browser\n' + script + '\n',
      encoding: 'utf8',
      timeout: 55000,
    },
  ).trim()
}
const actual = linuxConfig.parse(JSON.parse(remote('cat config.json')))
assert.deepEqual(
  actual,
  linuxConfig.parse(JSON.parse(readFileSync('deploy/linux/lab.json', 'utf8'))),
  'Not the dedicated M1 lab',
)
export function stats(): { count: number; sources: string[] } {
  return JSON.parse(remote('curl -fsS --max-time 4 ' + origin + '/stats'))
}

// Poll only the fixture counter. Never retry a click or submission.
export async function submitted(previous: number) {
  const end = Date.now() + 8000
  while (Date.now() < end) {
    const count = stats().count
    if (count > previous) {
      assert.equal(count, previous + 1)
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw Error('Test form was not submitted')
}
