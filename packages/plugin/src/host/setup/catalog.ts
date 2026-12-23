import { homedir } from 'node:os'
import { glob, readFile, stat, realpath } from 'node:fs/promises'
import { join, resolve, isAbsolute } from 'node:path'
import { parse } from 'yaml'
import { alias, type Candidate, type Selection } from '@rb/protocol'

export class SetupError extends Error {}
async function smallFile(file: string) {
  const meta = await stat(file)
  if (!meta.isFile() || meta.size > 1024 * 1024) throw new SetupError('主机配置过大或类型不正确')
  return readFile(file, 'utf8')
}
export function sshFile() {
  return join(homedir(), '.ssh', 'config')
}
export async function discover(
  source: 'manager' | 'ssh',
  home = homedir(),
  dsh = process.env.DSH_HOME?.trim() || join(home, '.dsh'),
): Promise<Candidate[]> {
  const out = new Map<string, Candidate>()
  if (source === 'manager') {
    const file = join(dsh, 'vps-manager', 'hosts.yml')
    try {
      const doc = parse(await smallFile(file), { schema: 'core', maxAliasCount: 0 })
      for (const [name, raw] of Object.entries(doc?.hosts ?? {})) {
        if (!alias.safeParse(name).success || out.size >= 500) continue
        const h = raw as { note?: unknown; authMode?: string; jumpOnly?: boolean }
        if (h?.jumpOnly) continue
        out.set(name, {
          alias: name,
          note: typeof h?.note === 'string' ? h.note.slice(0, 120) : '',
          password: h?.authMode === 'password',
        })
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new SetupError('无法读取 VPS Manager 的 hosts.yml，请检查文件格式与权限')
    }
  } else {
    const base = join(home, '.ssh')
    const seen = new Set<string>()
    async function scan(file: string, depth = 0) {
      if (depth > 12 || seen.size >= 100 || out.size >= 500) return
      let content: string
      try {
        const key = await realpath(file)
        if (seen.has(key)) return
        seen.add(key)
        content = await smallFile(key)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
        throw new SetupError('无法读取 SSH 配置，请检查文件权限')
      }
      for (const line of content.split('\n')) {
        const match = line.match(/^\s*(Host|Include)(?:\s*=\s*|\s+)(.*)$/i)
        if (!match) continue
        const tokens = match[2]!.match(/"[^"]*"|[^\s#"]+|#.*$/g) ?? []
        for (const item of tokens) {
          if (item.startsWith('#')) break
          const name = item.replace(/^"|"$/g, '')
          if (match[1]!.toLowerCase() === 'host') {
            if (alias.safeParse(name).success && out.size < 500)
              out.set(name, { alias: name, note: '', password: false })
          } else {
            if (!name || name.includes('**') || name.includes('{') || name.includes('(')) continue
            const pattern = name.startsWith('~/')
              ? join(home, name.slice(2))
              : isAbsolute(name)
                ? name
                : resolve(base, name)
            if (seen.size >= 100) break
            for await (const child of glob(pattern)) {
              await scan(child, depth + 1)
              if (seen.size >= 100) break
            }
          }
        }
      }
    }
    await scan(join(base, 'config'))
  }
  return [...out.values()].sort((a, b) => a.alias.localeCompare(b.alias))
}

export async function validateSource(pick: Selection) {
  if (pick.source === 'manual') {
    if (pick.identity) {
      const file = join(homedir(), '.ssh', pick.identity)
      if (
        !(await stat(file)
          .then((s) => s.isFile())
          .catch(() => false))
      )
        throw new SetupError('找不到所选私钥，请填写 ~/.ssh/ 下的文件名')
    }
    return
  }
  if (!(await discover(pick.source)).some((row) => row.alias === pick.alias))
    throw new SetupError('此主机已不在清单中，请重新选择')
  if (pick.source === 'manager' && !(await discover('ssh')).some((row) => row.alias === pick.alias))
    throw new SetupError('VPS Manager 中的别名缺少 SSH 配置，请先在 VPS Manager 中修复连接')
}
