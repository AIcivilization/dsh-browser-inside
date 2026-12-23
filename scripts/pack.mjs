import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile, copyFile, chmod } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
const out = resolve('artifacts')
await mkdir(out, { recursive: true })
const [pack] = JSON.parse(
  execFileSync('npm', ['pack', './packages/plugin', '--pack-destination', out, '--json'], {
    encoding: 'utf8',
  }),
)
for (const path of ['package.json', 'packages/runtime/lib/package.json', 'packages/protocol/package.json']) {
  assert.equal(JSON.parse(await readFile(path, 'utf8')).version, pack.version, 'Version mismatch in ' + path)
}
assert.equal(pack.name, 'dsh-browser-inside')
const patch = await readFile('packages/plugin/cordis.patch.yml', 'utf8')
assert(patch.includes('name: ' + pack.name))
const files = pack.files.map((f) => f.path)
for (const required of [
  'lib/index.js',
  'lib/client.js',
  'lib/runtime.tar.gz',
  'lib/inspect.sh',
  'lib/install.sh',
  'cordis.patch.yml',
  'package.json',
  'README.md',
])
  assert(files.includes(required))
assert(!files.some((f) => /node_modules|playwright|fixture|\.env|\.sock|config\.json/.test(f)))
const runtimeEntries = execFileSync('tar', ['-tzf', 'packages/plugin/lib/runtime.tar.gz'], {
  encoding: 'utf8',
})
  .trim()
  .split('\n')
assert(runtimeEntries.includes('dsh-rb.service') && !runtimeEntries.some((f) => /fixture|rb-site/.test(f)))
for (const file of ['inspect.sh', 'install.sh']) {
  const script = await readFile('packages/plugin/lib/' + file, 'utf8')
  assert.doesNotMatch(script, /18321|\.X91-lock/, 'Managed deployment must not need lab resources')
}
const linux = pack.name + '-linux-' + pack.version + '.tar.gz'
const entries = [
  'package.json',
  'package-lock.json',
  'main.js',
  'fixture.js',
  'LICENSE.zod',
  'dsh-remote-browser-lab.service',
  'dsh-remote-fixture.service',
  'lab.json',
]
execFileSync('tar', ['-czf', resolve(out, linux), '-C', 'packages/runtime/lib', ...entries], {
  env: { ...process.env, COPYFILE_DISABLE: '1' },
})
const checks = []
for (const file of [pack.filename, linux]) {
  const hash = createHash('sha256')
    .update(await readFile(resolve(out, file)))
    .digest('hex')
  checks.push(hash + '  ' + file)
}
await writeFile(resolve(out, 'SHA256SUMS'), checks.join('\n') + '\n')
const installer = '更新远程浏览器.command'
await copyFile(resolve('scripts', installer), resolve(out, installer))
await chmod(resolve(out, installer), 0o755)
console.log(checks.join('\n'))
