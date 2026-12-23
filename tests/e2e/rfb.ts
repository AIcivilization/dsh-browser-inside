import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Duplex } from 'node:stream'
export async function rfb(stream: Duplex) {
  stream.on('error', () => {})
  const read = async (n: number) => {
    const end = Date.now() + 5000
    while (stream.readableLength < n) {
      stream.read(0)
      if (stream.destroyed || Date.now() > end) throw Error('RFB channel closed or timed out')
      await sleep(10)
    }
    return stream.read(n) as Buffer
  }
  const version = await read(12)
  assert.equal(version.toString(), 'RFB 003.008\n')
  stream.write(version)
  const types = await read((await read(1))[0]!)
  assert(types.includes(1))
  stream.write(Buffer.of(1))
  assert.equal((await read(4)).readUInt32BE(), 0)
  stream.write(Buffer.of(1))
  const init = await read(24)
  const width = init.readUInt16BE(),
    height = init.readUInt16BE(2)
  assert(width > 0 && height > 0)
  await read(init.readUInt32BE(20))
  stream.write(Buffer.of(3, 0, 0, 0, 0, 0, 0, 8, 0, 8))
  assert.equal((await read(1))[0], 0)
  return {
    // Lab page input center, in Debian's remote desktop pixels (Chromium toolbar + 10vh margin).
    async focusLogin() {
      const x = Math.round(width / 8 + 100)
      const y = Math.round(height / 10 + 195)
      for (const mask of [0, 1, 0]) {
        const pointer = Buffer.of(5, mask, 0, 0, 0, 0)
        pointer.writeUInt16BE(x, 2)
        pointer.writeUInt16BE(y, 4)
        stream.write(pointer)
      }
      await sleep(250)
    },
    key: (key: number) => {
      for (const down of [1, 0]) {
        const msg = Buffer.of(4, down, 0, 0, 0, 0, 0, 0)
        msg.writeUInt32BE(key, 4)
        stream.write(msg)
      }
    },
    dimensions: [width, height],
  }
}
