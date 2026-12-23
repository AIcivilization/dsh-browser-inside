import { randomUUID } from 'node:crypto'
import { fail, type Mode } from '@rb/protocol'

// The daemon owns the lease. A control socket represents exactly one DSH chat.
export class Lease {
  mode: Mode = 'idle'
  epoch = 0
  private device?: string
  private job?: { id: string; abort: AbortController; done: Promise<void> }
  private transition = false
  // A disconnect may race with enabling input. Always finish with the newest decision.
  private inputQueue = Promise.resolve()
  private setInput(enabled: boolean) {
    const job = this.inputQueue.then(() => this.screens.input(enabled))
    this.inputQueue = job.catch(() => {})
    return job
  }
  private tickets = new Map<string, { device: string; epoch: number; until: number }>()
  constructor(private screens: { drop: () => void; input: (enabled: boolean) => Promise<void> }) {}
  canView(device: string) {
    return (
      this.mode !== 'taking' && this.mode !== 'paused' && (this.mode !== 'private' || device === this.device)
    )
  }
  human(device: string) {
    if (this.mode !== 'private' || this.device !== device) fail('DENIED')
  }
  ticket(device: string) {
    if (!this.canView(device)) fail('PRIVATE')
    for (const [k, v] of this.tickets)
      if (v.until <= Date.now() || v.device === device) this.tickets.delete(k)
    if (this.tickets.size >= 16) fail('BUSY')
    const ticket = randomUUID()
    this.tickets.set(ticket, { device, epoch: this.epoch, until: Date.now() + 15000 })
    return ticket
  }
  consume(ticket: string) {
    const permit = this.tickets.get(ticket)
    this.tickets.delete(ticket)
    if (!permit || permit.epoch !== this.epoch || permit.until <= Date.now() || !this.canView(permit.device))
      fail('DENIED')
    return permit.device
  }
  cancel(id: string) {
    if (this.job?.id === id) this.job.abort.abort()
  }
  private invalidate() {
    this.epoch++
    this.tickets.clear()
    this.screens.drop()
    this.job?.abort.abort()
  }
  async switchTo(
    mode: 'ai' | 'waiting' | 'private' | 'paused',
    device?: string,
    handback?: () => Promise<void>,
  ) {
    if (this.transition) fail('BUSY')
    if (mode === 'private' && this.mode === 'private') return this.human(device!)
    if (mode === 'ai' && this.mode !== 'idle') this.human(device!)
    if (mode === 'waiting' && this.mode !== 'ai') fail('PRIVATE')
    this.transition = true
    this.mode = 'taking'
    this.invalidate()
    const epoch = this.epoch
    try {
      // Never acknowledge a private takeover until the old input action has settled.
      await this.job?.done
      if (epoch !== this.epoch) fail('CANCELLED')
      await this.setInput(mode === 'private')
      if (epoch !== this.epoch) fail('CANCELLED')
      if (handback) {
        await handback()
        if (epoch !== this.epoch) fail('CANCELLED')
      }
      this.device = mode === 'private' ? device : undefined
      this.mode = mode
    } catch (err) {
      this.mode = 'paused'
      throw err
    } finally {
      this.transition = false
    }
  }
  async disconnected() {
    this.invalidate()
    this.mode = 'paused'
    this.device = undefined
    await this.setInput(false)
  }
  async detach(device: string) {
    if (this.mode === 'private' && device === this.device) await this.switchTo('paused')
  }
  async run<T>(id: string, fn: (signal: AbortSignal) => Promise<T>, manualDevice?: string): Promise<T> {
    if (manualDevice) this.human(manualDevice)
    else if (this.mode !== 'ai') fail('PRIVATE')
    if (this.job) fail('BUSY')
    const epoch = this.epoch
    const abort = new AbortController()
    let finish!: () => void
    this.job = {
      id,
      abort,
      done: new Promise((resolve) => {
        finish = resolve
      }),
    }
    try {
      const result = await fn(abort.signal)
      if (epoch !== this.epoch || abort.signal.aborted) fail('CANCELLED')
      return result
    } finally {
      this.job = undefined
      finish()
    }
  }
}
