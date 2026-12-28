import { useEffect, useRef, useState } from 'react'
import { paths, wsProtocol } from '@rb/protocol'

interface Screen {
  viewOnly: boolean
  scaleViewport: boolean
  resizeSession: boolean
  qualityLevel: number
  compressionLevel: number
  addEventListener: (type: string, cb: () => void) => void
  disconnect(): void
}
// Built as an asynchronous closure so noVNC can probe browser codecs on first use.
declare function loadRfb(): Promise<
  new (el: HTMLElement, url: string, options: { wsProtocols: string[] }) => Screen
>
export function endpoint(path: string) {
  const base =
    (globalThis as { __DSH_TRANSPORT__?: { streamBaseUrl?: string } }).__DSH_TRANSPORT__?.streamBaseUrl ||
    location.origin
  const url = new URL(path, base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}
export function Viewer({ ticket, manual, retry }: { ticket: string; manual: boolean; retry: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState('connecting')
  useEffect(() => {
    let screen: Screen | undefined
    let active = true
    setPhase('connecting')
    const fail = () => {
      if (active) setPhase('failed')
    }
    void loadRfb()
      .then((RFB) => {
        if (!active || !host.current) return
        screen = new RFB(host.current, endpoint(paths.display), { wsProtocols: [wsProtocol, ticket] })
        screen.viewOnly = !manual
        screen.scaleViewport = true
        screen.resizeSession = manual
        // Slow SSH links: trade a little image fidelity for much smaller frames.
        screen.qualityLevel = 4
        screen.compressionLevel = 3
        screen.addEventListener('connect', () => {
          if (active) setPhase('live')
        })
        screen.addEventListener('disconnect', () => {
          screen = undefined
          fail()
        })
      })
      .catch(fail)
    return () => {
      active = false
      screen?.disconnect()
      host.current?.replaceChildren()
    }
  }, [ticket, manual])
  return (
    <div className="rb-viewport">
      <div ref={host} style={{ width: '100%', height: '100%' }} />
      {phase !== 'live' && (
        <div className="rb-shade">
          {phase === 'failed' ? <button onClick={retry}>重新连接画面</button> : '正在连接远程画面…'}
        </div>
      )}
    </div>
  )
}
