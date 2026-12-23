import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { Config } from '@rb/protocol'
// Keep a previous registration and its device keys together, including
// cases where the user interrupted the old installer before saving a config.
export function defaultConfig(home: string) {
  const base = join(home, '.config')
  const current = join(base, 'dsh-browser-inside')
  const previous = join(base, 'dsh-remote-browser')
  const used = (dir: string) => existsSync(join(dir, 'config.json')) || existsSync(join(dir, 'keys'))
  return join(!used(current) && used(previous) ? previous : current, 'config.json')
}
export const configFile = () =>
  process.env.DSH_RB_CONFIG ? resolve(process.env.DSH_RB_CONFIG) : defaultConfig(homedir())
export const keyFile = (id: string) => join(dirname(configFile()), 'keys', id)
export async function saveConfig(c: Config) {
  const path = configFile()
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = path + '.' + randomUUID()
  try {
    const previous = await readFile(path).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (previous) await writeFile(path + '.bak.' + randomUUID(), previous, { flag: 'wx', mode: 0o600 })
    await writeFile(tmp, JSON.stringify(c, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true })
  }
}
