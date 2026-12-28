import { useState, useEffect, useRef } from 'react'
import { paths, wsProtocol, type State } from '@rb/protocol'
import { Viewer, endpoint } from './Viewer.tsx'
import { Setup, type Reply } from './Setup.tsx'
import styles from './panel.css'

type Info = {
  configured: boolean
  needsUpdate?: boolean
  name?: string
  busy: boolean
  bound?: boolean
  owner?: string
  allowAI: boolean
  mine: boolean
  state?: State
}
type Props = { sessionId: string; useTabInfo?: () => { tab: { visible: boolean } } }
const titles = {
  idle: '等待操作',
  ai: 'DSH 操作中',
  waiting: '等待你接管',
  taking: '正在交接',
  private: '仅你操作',
  paused: '操作已暂停',
}
const messages: Record<string, string> = {
  PRIVATE: '当前由另一窗口操作',
  DENIED: '当前环境未授权此操作',
  OFFLINE: '连接已断开，请重连原 VPS',
  BUSY: '浏览器正忙，请稍后再试',
  STALE_TARGET: '请重新连接并接管，点选目标网页后再交还 DSH',
  NOT_READY: '远端尚未准备好',
  UNCONFIGURED: '请先配置 VPS',
  INVALID: '请求格式无效',
}
const kind = 'browser-inside'
const key = 'dsh-browser-inside/screen'
function Icon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="19"
      height="19"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.6"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.4" />
      <ellipse cx="12" cy="12" rx="4.2" ry="9.4" />
      <path d="M3 12h18M5 6.5q7 3 14 0M5 17.5q7-3 14 0" />
    </svg>
  )
}
export function Panel({ sessionId, useTabInfo }: Props) {
  const visible = useTabInfo?.().tab.visible ?? true
  const [editing, edit] = useState(false)
  const [reply, receive] = useState<Reply>()
  const [info, setInfo] = useState<Info>()
  const [error, setError] = useState('')
  const [ticket, setTicket] = useState('')
  const [pending, setPending] = useState('')
  const [reconnect, retry] = useState(0)
  const [offline, setOffline] = useState(false)
  const ws = useRef<WebSocket | null>(null)
  const [composing, compose] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const manual = info?.mine && info.state?.mode === 'private'
  const locked = info?.state?.mode === 'private' && !manual
  const send = (op: string, text?: string) => {
    const s = ws.current
    if (!s || s.readyState !== 1) return
    if (op !== 'view') setPending(op)
    setError('')
    s.send(JSON.stringify({ op, text }))
  }
  useEffect(() => {
    setInfo(undefined)
    edit(false)
    receive(undefined)
    setPending('')
    setError('')
    setOffline(false)
    setTicket('')
    if (!sessionId || !visible) return
    const socket = new WebSocket(endpoint(paths.control), [wsProtocol, 'sid-' + sessionId])
    ws.current = socket
    socket.onmessage = (e) => {
      if (ws.current !== socket) return
      const msg = JSON.parse(e.data)
      if (msg.type === 'setup') {
        if (msg.step === 'complete') {
          edit(false)
          receive(undefined)
          setError('')
        } else receive(msg)
        return
      }
      if (msg.error) {
        receive({ step: 'error', message: messages[msg.error] || msg.error })
        setError(messages[msg.error] || msg.error)
        setPending('')
        return
      }
      if (msg.type === 'ticket') {
        setTicket(msg.ticket)
        return
      }
      if (msg.type === 'done') {
        setPending('')
        setError('')
      }
      setInfo(msg)
    }
    socket.onclose = () => {
      if (ws.current === socket) {
        setTicket('')
        setOffline(true)
        setPending('')
        setInfo(undefined)
      }
    }
    return () => {
      ws.current = null
      socket.close()
    }
  }, [sessionId, visible, reconnect])
  const state = info?.state
  const setup = !!sessionId && !!info && !offline && (editing || (!info.configured && !info.busy))
  const transition = pending === 'take' || pending === 'give'
  const preparing = transition || pending === 'connect'
  useEffect(() => {
    setTicket('')
    compose(false)
    if (
      setup ||
      !visible ||
      !state ||
      locked ||
      state.mode === 'paused' ||
      state.mode === 'taking' ||
      preparing
    )
      return
    // Let the control response settle before requesting a single-use display ticket.
    const timer = setTimeout(() => send('view'), 30)
    return () => clearTimeout(timer)
  }, [state?.instanceId, state?.epoch, state?.mode, locked, visible, preparing, setup])
  return (
    <section className="rb-shell" aria-label="远程浏览器">
      <style>{styles}</style>
      <header>
        <Icon />
        <strong>{info?.name || '远程浏览器'}</strong>
        {state && (
          <small>
            已绑定当前对话 · {state.hostId} / {state.envId}
          </small>
        )}
        {info?.configured && !state && !info.busy && !setup && (
          <button
            disabled={!!pending}
            onClick={() => {
              receive(undefined)
              edit(true)
              setError('')
            }}
          >
            设置 VPS
          </button>
        )}
        {state && !locked && !setup && (
          <button disabled={!!pending} onClick={() => send('release')}>
            断开
          </button>
        )}
      </header>
      {error && !setup && <div role="alert">{error}</div>}
      {info?.bound && state && (
        <p className="rb-binding">此浏览器绑定当前对话：左侧对话中的 DSH 可读取和操作它，其他对话不能占用。</p>
      )}
      {setup ? (
        <Setup
          current={info?.name}
          reply={reply}
          dispatch={(op) => {
            edit(true)
            setError('')
            ws.current?.send(JSON.stringify(op))
          }}
          exit={() => {
            edit(false)
            receive(undefined)
          }}
        />
      ) : !sessionId || offline || !state || locked || state.mode === 'paused' ? (
        <div className="rb-center">
          <Icon />
          <strong>
            {!sessionId
              ? '请先打开对话'
              : offline
                ? 'DSH 连接已断开'
                : locked
                  ? '其他窗口正在私密操作'
                  : state
                    ? '浏览器已暂停'
                    : !info
                      ? '正在连接 DSH…'
                      : info.busy
                        ? info.owner
                          ? `浏览器已被另一个对话占用（…${info.owner}）`
                          : '其他对话正在使用'
                        : info.configured
                          ? '连接远程浏览器'
                          : '准备设置 VPS'}
          </strong>
          <small>
            {info?.needsUpdate && !state
              ? '旧版远端服务仍有站点限制。点击「设置 VPS」，重新选择原主机并部署新版即可解除。'
              : info?.busy && info.owner
                ? '浏览器同一时间只属于一个对话。请回到原对话右栏点「断开」，再回到这里连接。'
                : '连接后绑定当前对话：左侧对话中的 DSH 可读取和操作它，其他对话不能占用。网页只在指定的 Linux VPS 上运行。'}
          </small>
          {offline ? (
            <button onClick={() => retry((n) => n + 1)}>重连 DSH</button>
          ) : (
            info?.configured &&
            !info.busy &&
            !state && (
              <button className="rb-main" disabled={!!pending} onClick={() => send('connect')}>
                {pending ? '连接中…' : '连接 VPS'}
              </button>
            )
          )}
        </div>
      ) : ticket && !transition ? (
        <Viewer key={ticket} ticket={ticket} manual={!!manual} retry={() => send('view')} />
      ) : (
        <div className="rb-center">
          {transition ? (
            '正在切换控制权…'
          ) : error ? (
            <button onClick={() => send('view')}>重连画面</button>
          ) : (
            '准备远程画面…'
          )}
        </div>
      )}
      {manual && composing && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const el = input.current
            if (el?.value) {
              send('insert', el.value)
              el.value = ''
              compose(false)
            }
          }}
        >
          <input
            aria-label="中文输入"
            autoComplete="off"
            maxLength={2048}
            ref={input}
            autoFocus
            placeholder="发送到远端已聚焦的输入框"
          />
          <button>发送</button>
        </form>
      )}
      {state && !locked && !setup && (
        <footer>
          <div className="rb-mode" aria-live="polite">
            <i data-manual={manual} />
            {transition ? '正在交接' : titles[state.mode]}
          </div>
          {manual && (
            <button disabled={!!pending} onClick={() => compose(!composing)}>
              {composing ? '取消' : '中文输入'}
            </button>
          )}
          {manual ? (
            info.allowAI && (
              <button className="rb-main" disabled={!!pending} onClick={() => send('give')}>
                交还 DSH
              </button>
            )
          ) : (
            <button className="rb-main" disabled={!!pending} onClick={() => send('take')}>
              我来接管
            </button>
          )}
        </footer>
      )}
    </section>
  )
}
type Client = {
  sidebarRight: { openTab: (kind: string) => void }
  sidebarRightTabs: { register: (def: object) => () => void }
  slots: {
    inject: (name: string, cb: () => unknown) => () => void
    register: (def: object, view: React.ComponentType<Props>) => () => void
  }
  effect: (fn: () => () => void, label: string) => void
}
export const inject = ['slots', 'sidebarRight', 'sidebarRightTabs']
export const name = 'dsh-browser-inside'
export function apply(ctx: Client) {
  ctx.effect(
    () =>
      ctx.sidebarRightTabs.register({
        id: key,
        kind,
        priority: 'extension',
        keepMounted: true,
        title: () => '远程浏览器',
        guide: [
          {
            id: kind,
            title: () => '远程浏览器',
            description: () => '在指定 VPS 上打开 Chromium',
            order: 57,
            icon: Icon,
          },
        ],
      }),
    'browser-inside: tab',
  )
  const slot = 'sidebar.right.pane.tab'
  ctx.effect(
    () => ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key }, Panel)),
    'browser-inside: viewer',
  )
  const header = 'conversation.session.header.actions'
  ctx.effect(
    () =>
      ctx.slots.inject(header, () =>
        ctx.slots.register({ name: header, id: kind, order: 42 }, () => (
          <button
            type="button"
            aria-label="打开远程浏览器"
            title="远程浏览器"
            onClick={() => ctx.sidebarRight.openTab(kind)}
            style={{
              display: 'inline-flex',
              background: 'transparent',
              border: 0,
              color: 'inherit',
              cursor: 'pointer',
              padding: 5,
            }}
          >
            <Icon />
          </button>
        )),
      ),
    'browser-inside: shortcut',
  )
}
