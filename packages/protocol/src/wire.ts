import { MAX_BYTES, fail } from './index.ts'
import type { ZodType } from 'zod'
export function encode(value: unknown) {
  const line = JSON.stringify(value) + '\n'
  if (Buffer.byteLength(line) > MAX_BYTES) fail('INVALID')
  return line
}
// SSH 管道会拆包，也可能把多条消息拼到一起。先按字节限流再解析 JSON。
export function lines<T>(schema: ZodType<T>, receive: (v: T) => void) {
  let pending = Buffer.alloc(0)
  return (data: Buffer) => {
    let start = 0
    for (;;) {
      const end = data.indexOf(10, start)
      const part = data.subarray(start, end === -1 ? data.length : end)
      if (pending.length + part.length >= MAX_BYTES) fail('INVALID')
      pending = Buffer.concat([pending, part])
      if (end === -1) return
      let value
      try {
        value = JSON.parse(pending.toString('utf8'))
      } catch {
        fail('INVALID')
      }
      pending = Buffer.alloc(0)
      if (value?.version !== 1) fail('VERSION_MISMATCH')
      const parsed = schema.safeParse(value)
      if (!parsed.success) fail('INVALID')
      receive(parsed.data)
      start = end + 1
    }
  }
}
