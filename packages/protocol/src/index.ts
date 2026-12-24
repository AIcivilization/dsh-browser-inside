import { z } from 'zod'

export const VERSION = 1
export const MAX_BYTES = 65536
export const codes = [
  'INVALID',
  'VERSION_MISMATCH',
  'UNCONFIGURED',
  'DENIED',
  'BUSY',
  'OFFLINE',
  'TIMEOUT',
  'PRIVATE',
  'STALE_TARGET',
  'STALE_SNAPSHOT',
  'NOT_READY',
  'RESULT_UNKNOWN',
  'UNSUPPORTED',
  'CANCELLED',
] as const
export type Code = (typeof codes)[number]
export class Fault extends Error {
  constructor(public code: Code) {
    super(code)
  }
}
export function fail(code: Code): never {
  throw new Fault(code)
}
export function codeOf(error: unknown): Code {
  return error instanceof Fault ? error.code : 'OFFLINE'
}
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
export function webUrl(raw: string) {
  try {
    const u = new URL(raw)
    if (['https:', 'http:'].includes(u.protocol) && !u.username && !u.password) return u
  } catch {
    return undefined
  }
  return undefined
}
export const url = z
  .string()
  .max(2048)
  .refine((raw) => !!webUrl(raw))
export const alias = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/)
export const address = z.union([
  z.ipv6(),
  z.ipv4(),
  z
    .hostname()
    .max(253)
    .regex(/^[A-Za-z0-9]/),
])
const port = z.int().min(1).max(65535)
export const config = z.strictObject({
  hostId: id,
  envId: id,
  name: z.string().trim().min(1).max(60),
  sshAlias: alias,
  managed: z
    .strictObject({
      web: z.literal(true).optional(),
      keyId: z.string().regex(/^[a-f0-9]{32}$/),
      direct: z.strictObject({ host: address, port }).optional(),
    })
    .optional(),
  sshConfig: z.string().min(1).optional(),
  allowAI: z.boolean().default(false),
})
export type Config = z.infer<typeof config>
export const linuxConfig = z.strictObject({
  hostId: id,
  envId: id,
  display: z.union([z.literal('auto'), z.number().int().min(10).max(999)]).default('auto'),
  // Use unrestricted HTTP(S) in the wizard. Legacy and lab configs keep their explicit policy.
  origins: z.union([
    z.literal('web'),
    z
      .array(url.refine((s) => new URL(s).origin === s))
      .min(1)
      .max(20),
  ]),
  allowAI: z.boolean().default(false),
  executablePath: z.string().startsWith('/').optional(),
})
export type LinuxConfig = z.infer<typeof linuxConfig>
export const binding = z.strictObject({
  instanceId: id,
  tabId: id,
  revision: z.int().nonnegative(),
  epoch: z.int().nonnegative(),
})
export const modes = ['idle', 'ai', 'waiting', 'taking', 'private', 'paused'] as const
export type Mode = (typeof modes)[number]
export const state = binding.extend({ hostId: id, envId: id, mode: z.enum(modes) })
export type State = z.infer<typeof state>
export const act = z
  .strictObject({
    snapshotId: id,
    ref: id,
    action: z.literal('click'),
  })
  .or(z.strictObject({ snapshotId: id, ref: id, action: z.literal('fill'), value: z.string().max(2048) }))
export type Act = z.infer<typeof act>
const device = { device: id }
export const operation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('hello'), hostId: id, envId: id }),
  z.strictObject({ op: z.literal('status') }),
  z.strictObject({ op: z.literal('open'), url }),
  z.strictObject({ op: z.literal('observe') }),
  z.strictObject({ op: z.literal('act'), target: binding, act }),
  z.strictObject({ op: z.literal('requestHuman') }),
  z.strictObject({ op: z.literal('take'), ...device }),
  z.strictObject({ op: z.literal('give'), ...device }),
  z.strictObject({ op: z.literal('detach'), ...device }),
  z.strictObject({ op: z.literal('insert'), ...device, text: z.string().min(1).max(2048) }),
  z.strictObject({ op: z.literal('view'), ...device }),
  z.strictObject({ op: z.literal('cancel'), cancelId: id }),
])
export type Op = z.infer<typeof operation>
export const command = z.strictObject({ version: z.literal(VERSION), requestId: id, body: operation })
export type Command = z.infer<typeof command>
export const observation = z.strictObject({
  snapshotId: id,
  title: z.string().max(256),
  origin: z.string().max(2048),
  text: z.string().max(5000),
  controls: z
    .array(z.strictObject({ ref: id, role: z.string().max(32), label: z.string().max(150) }))
    .max(50),
})
export type Observation = z.infer<typeof observation>
export const response = z.strictObject({
  version: z.literal(VERSION),
  requestId: id,
  state: state.optional(),
  error: z.enum(codes).optional(),
  observation: observation.optional(),
  ticket: id.optional(),
})
export type Response = z.infer<typeof response>
const secret = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\0\r\n]+$/)
export const selection = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('manager'), alias }),
  z.strictObject({ source: z.literal('ssh'), alias }),
  z.strictObject({
    source: z.literal('manual'),
    host: address,
    port,
    user: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/),
    identity: z
      .string()
      .max(220)
      .regex(/^[a-zA-Z0-9_.-]+$/)
      .refine((v) => !v.startsWith('.') && !v.endsWith('.pub'))
      .optional(),
  }),
])
export type Selection = z.infer<typeof selection>
export type Candidate = { alias: string; note: string; password: boolean }
export type Report = {
  platform: string
  arch: string
  memory: number
  space: number
  privilege: string
  existing: boolean
  incomplete: boolean
  appArmor: boolean
  device: 'first' | 'known' | 'additional'
  linkOnly: boolean
  missing: string[]
  target: string
  name: string
  allowAI: boolean
  reason?: string
}
export const setupRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('discover'), source: z.enum(['manager', 'ssh']) }),
  z.strictObject({
    op: z.literal('inspect'),
    selection,
    name: z.string().trim().min(1).max(60),
    password: secret.optional(),
    allowAI: z.boolean(),
  }),
  z.strictObject({ op: z.literal('trust'), fingerprint: z.string().regex(/^SHA256:[a-zA-Z0-9+/]{43}$/) }),
  z.strictObject({
    op: z.literal('deploy'),
    plan: z.uuid(),
    sudoPassword: secret.optional(),
    authorizeDevice: z.literal(true).optional(),
  }),
  z.strictObject({ op: z.literal('cancelSetup') }),
])
export type SetupRequest = z.infer<typeof setupRequest>
export const uiRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('connect') }),
  z.strictObject({ op: z.literal('take') }),
  z.strictObject({ op: z.literal('give') }),
  z.strictObject({ op: z.literal('view') }),
  z.strictObject({ op: z.literal('release') }),
  z.strictObject({ op: z.literal('insert'), text: z.string().min(1).max(2048) }),
])
export const paths = { control: '/remote-browser/v1/control', display: '/remote-browser/v1/display' }
export const wsProtocol = 'dsh-rb-v1'
export function target(s: State) {
  const { instanceId, tabId, epoch, revision } = s
  return { instanceId, tabId, epoch, revision }
}
export function checkTarget(s: State, t: z.infer<typeof binding>) {
  if (
    s.instanceId !== t.instanceId ||
    s.tabId !== t.tabId ||
    s.epoch !== t.epoch ||
    s.revision !== t.revision
  )
    fail('STALE_TARGET')
}
