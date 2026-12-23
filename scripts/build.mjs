import { build } from 'esbuild'
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
const plugin = 'packages/plugin/lib',
  runtime = 'packages/runtime/lib'
await Promise.all([plugin, runtime].map((dir) => mkdir(dir, { recursive: true })))
const base = { bundle: true, format: 'esm', platform: 'node', target: 'node24', legalComments: 'inline' }
await build({
  ...base,
  entryPoints: ['packages/plugin/src/host/index.ts'],
  external: ['ws', 'yaml', '@deepseek-ai/*'],
  outfile: plugin + '/index.js',
})
await build({
  ...base,
  entryPoints: ['packages/runtime/src/main.ts'],
  external: ['playwright-core'],
  outfile: runtime + '/main.js',
})
await build({ ...base, entryPoints: ['tests/fixture-site/index.ts'], outfile: runtime + '/fixture.js' })
const pkg = JSON.parse(await readFile('packages/runtime/package.json', 'utf8'))
await writeFile(
  runtime + '/package.json',
  JSON.stringify(
    {
      name: 'dsh-remote-browser-linux',
      private: true,
      type: 'module',
      version: pkg.version,
      dependencies: { 'playwright-core': pkg.dependencies['playwright-core'] },
    },
    null,
    2,
  ),
)
const rfb = await build({
  stdin: { contents: "import RFB from '@novnc/novnc'; capture(RFB)", resolveDir: process.cwd() },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  legalComments: 'inline',
})
const lazyRfb =
  'let vendor;function loadRfb(){return vendor??=(async()=>{let C;const capture=x=>C=x;\n' +
  rfb.outputFiles[0].text +
  '\nreturn C})()}\n'
const client = await build({
  loader: { '.css': 'text' },
  bundle: true,
  entryPoints: ['packages/plugin/src/client/index.tsx'],
  format: 'cjs',
  jsx: 'automatic',
  write: false,
  platform: 'browser',
  target: 'es2022',
  external: ['react', 'react/jsx-runtime'],
  legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"' },
})
await writeFile(
  plugin + '/client.js',
  'window.__ModuleLoader__.load({id:"dsh-remote-browser",factory:(require)=>{var module={exports:{}};var exports=module.exports;\n' +
    lazyRfb +
    client.outputFiles[0].text +
    '\nreturn module.exports}});\n',
)
for (const f of ['LICENSE.MPL-2.0', 'LICENSE.BSD-2-Clause', 'LICENSE.BSD-3-Clause', 'LICENSE.OFL-1.1'])
  await copyFile('node_modules/@novnc/novnc/docs/' + f, plugin + '/' + f)
for (const f of ['LICENSE.txt', 'AUTHORS']) await copyFile('node_modules/@novnc/novnc/' + f, plugin + '/' + f)
for (const dir of [plugin, runtime]) await copyFile('node_modules/zod/LICENSE', dir + '/LICENSE.zod')
for (const f of ['lab.json', 'dsh-remote-browser-lab.service', 'dsh-remote-fixture.service'])
  await copyFile('deploy/linux/' + f, runtime + '/' + f)
const manifest = JSON.parse(await readFile(runtime + '/package.json', 'utf8'))
const playwright = JSON.parse(await readFile('package-lock.json', 'utf8')).packages[
  'node_modules/playwright-core'
]
if (playwright.version !== manifest.dependencies['playwright-core'] || playwright.dependencies)
  throw Error('Check runtime dependency lock')
await writeFile(
  runtime + '/package-lock.json',
  JSON.stringify(
    {
      name: manifest.name,
      version: manifest.version,
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: manifest.name, version: manifest.version, dependencies: manifest.dependencies },
        'node_modules/playwright-core': playwright,
      },
    },
    null,
    2,
  ),
)

// Ship the tested runtime with the plugin. The target never downloads executable code from a branch.
const units = ['dsh-rb.service', 'dsh-rb-site.service']
for (const f of units) await copyFile('deploy/linux/' + f, runtime + '/' + f)
for (const f of ['inspect.sh', 'install.sh']) await copyFile('deploy/linux/' + f, plugin + '/' + f)
await copyFile('node_modules/yaml/LICENSE', plugin + '/LICENSE.yaml')
const { execFileSync } = await import('node:child_process')
execFileSync(
  'tar',
  [
    '-czf',
    plugin + '/runtime.tar.gz',
    '-C',
    runtime,
    'main.js',
    'fixture.js',
    'package.json',
    'package-lock.json',
    'LICENSE.zod',
    ...units,
  ],
  { env: { ...process.env, COPYFILE_DISABLE: '1' } },
)
