import { useEffect, useState } from 'react'
import { setupRequest, type Candidate, type Report, type Selection, type SetupRequest } from '@rb/protocol'

type Source = Selection['source']
export type Reply =
  | { step: 'list'; source: Source; items: Candidate[] }
  | { step: 'review'; report: Report; plan: string }
  | { step: 'trust'; target: string; fingerprint: string }
  | { step: 'progress'; stage: string }
  | { step: 'error'; message: string }
const methods = [
  ['manager', '从 VPS Manager 导入', '选择已登记的服务器', 'M4 4h16v6H4zM4 14h16v6H4zM7 7h1m-1 10h1'],
  ['manual', '手动添加 VPS', '填写地址、端口和登录方式', 'M12 4v16M4 12h16'],
  ['ssh', '从 SSH 配置导入', '读取 DSH 宿主的 OpenSSH 别名', 'M3 5h18v14H3zM7 9l3 3-3 3m6 0h4'],
] as const
const stages: Record<string, string> = {
  prepare: '建立部署连接',
  upload: '传输并校验运行服务',
  packages: '安装系统依赖和字体',
  node: '准备独立 Node.js 环境',
  browser: '配置 Chromium 和沙盒',
  account: '配置专用账户和连接密钥',
  start: '启动服务与本机测试站',
  verify: '验证控制通道与实时画面',
}
export function Setup({
  current,
  reply,
  dispatch,
  exit,
}: {
  current?: string
  reply?: Reply
  dispatch: (op: SetupRequest) => void
  exit: () => void
}) {
  const [src, setSrc] = useState<Source>()
  const [pick, choose] = useState<Candidate>()
  const [mode, setMode] = useState<'key' | 'password'>('key')
  const [search, filter] = useState('')
  const [items, setItems] = useState<Candidate[]>([])
  const [name, label] = useState('')
  const [error, warn] = useState('')
  const [waiting, pending] = useState('')
  const [step, show] = useState<'start' | 'list' | 'edit' | 'review' | 'trust' | 'run'>('start')
  const [stage, setStage] = useState('')
  const [review, setReview] = useState<Extract<Reply, { step: 'review' }>>()
  const [trust, setTrust] = useState<Extract<Reply, { step: 'trust' }>>()
  const [draft, setDraft] = useState({
    host: '',
    user: 'root',
    port: '22',
    identity: '',
    origins: '',
    allowAI: false,
  })
  useEffect(() => {
    if (!reply) return
    pending('')
    if (reply.step === 'error') {
      warn(reply.message)
      show(src === 'manual' || pick ? 'edit' : 'list')
    }
    if (reply.step === 'list') {
      setItems(reply.items)
      show('list')
    }
    if (reply.step === 'trust') {
      setTrust(reply)
      show('trust')
    }
    if (reply.step === 'review') {
      setReview(reply)
      show('review')
    }
    if (reply.step === 'progress') {
      setStage(reply.stage)
      show('run')
    }
  }, [reply])
  const send = (op: SetupRequest) => {
    warn('')
    if (op.op !== 'cancelSetup') pending(op.op)
    dispatch(op)
  }
  function start(source: Source) {
    setSrc(source)
    choose(undefined)
    label('')
    setMode('key')
    filter('')
    setItems([])
    warn('')
    if (source === 'manual') show('edit')
    else {
      show('list')
      send({ op: 'discover', source })
    }
  }
  function back() {
    send({ op: 'cancelSetup' })
    if (step === 'review' || step === 'trust') show('edit')
    else if (step === 'edit' && src !== 'manual') {
      choose(undefined)
      show('list')
    } else show('start')
  }
  const r = review?.report
  const filtered = items.filter((v) =>
    (v.alias + ' ' + v.note).toLowerCase().includes(search.trim().toLowerCase()),
  )
  const title = {
    start: '添加远程浏览器',
    list: src === 'manager' ? '从 VPS Manager 导入' : '从 SSH 配置导入',
    edit: pick?.alias || '手动添加 VPS',
    review: '确认部署环境',
    trust: '确认 SSH 主机指纹',
    run: '部署远程浏览器',
  }[step]
  const level = step === 'run' ? 3 : step === 'review' ? 2 : 1
  const secure = window.isSecureContext || location.protocol === 'dsh:'
  return (
    <div className="rb-setup">
      <div className="rb-wrap">
        <div className="rb-steps">
          {['选择 VPS', '环境检测', '安装部署'].map((v, i) => (
            <span key={v} data-active={i + 1 <= level}>
              {i + 1}　{v}
            </span>
          ))}
        </div>
        <h2>{title}</h2>
        {error && <div role="alert">{error}</div>}
        {step === 'start' && (
          <>
            <p>选择一台 Linux 服务器。浏览器、登录状态和网页请求都留在这台 VPS 上。</p>
            {methods.map(([kind, title, hint, path]) => (
              <button className="rb-source" key={kind} onClick={() => start(kind)}>
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  width="21"
                  height="21"
                  aria-hidden="true"
                >
                  <path d={path} />
                </svg>
                <span>
                  <b>{title}</b>
                  <small>{hint}</small>
                </span>
                <span aria-hidden="true">›</span>
              </button>
            ))}
            <small>支持 Debian 12 / 13 和 Ubuntu 22.04 / 24.04。部署需要 root 或 sudo 权限。</small>
            {current && <button onClick={exit}>返回 {current}</button>}
          </>
        )}
        {step === 'list' && (
          <>
            {waiting ? (
              <p>正在读取主机清单…</p>
            ) : items.length ? (
              <>
                <input
                  aria-label="搜索主机"
                  placeholder="搜索别名或备注"
                  value={search}
                  onChange={(e) => filter(e.target.value)}
                />
                {filtered.map((item) => (
                  <button
                    className="rb-source"
                    key={item.alias}
                    onClick={() => {
                      choose(item)
                      setMode(item.password ? 'password' : 'key')
                      label(item.alias.slice(0, 60))
                      show('edit')
                    }}
                  >
                    <span>
                      <b>{item.alias}</b>
                      {item.note && <small>{item.note}</small>}
                    </span>
                    <small>{item.password ? '密码' : 'SSH'}</small>
                  </button>
                ))}
                {!filtered.length && <p>没有匹配的主机。</p>}
              </>
            ) : (
              <p>
                {src === 'manager'
                  ? '没有找到已登记的 VPS。可先在 VPS Manager 添加，或返回手动填写。'
                  : '未找到可导入的 Host 别名。请检查 ~/.ssh/config，或返回手动填写。'}
              </p>
            )}
          </>
        )}
        {step === 'edit' && (
          <form
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault()
              const password = e.currentTarget.querySelector<HTMLInputElement>('[name=password]')
              const origins = draft.origins
                .split(/[，,\\s]+/)
                .filter(Boolean)
                .map((v) => {
                  try {
                    const u = new URL(v)
                    if (!u.username && !u.password && u.pathname === '/' && !u.search && !u.hash)
                      return u.origin
                  } catch {}
                  return ''
                })
              const selection =
                src === 'manual'
                  ? {
                      source: src,
                      host: draft.host.trim(),
                      user: draft.user.trim(),
                      port: Number(draft.port),
                      identity: mode === 'key' ? draft.identity.trim() || undefined : undefined,
                    }
                  : { source: src, alias: pick?.alias }
              const req = setupRequest.safeParse({
                op: 'inspect',
                selection,
                name: name.trim() || draft.host.trim().slice(0, 60),
                password: password?.value || undefined,
                allowAI: draft.allowAI,
                origins,
              })
              if (!req.success) {
                warn('请检查地址、端口、用户名和允许的站点。私钥只填写 ~/.ssh/ 下的文件名。')
                return
              }
              if (password) password.value = ''
              send(req.data)
            }}
          >
            {src === 'manual' && (
              <>
                <label>
                  IP 地址或主机名
                  <input
                    required
                    value={draft.host}
                    placeholder="vps.example.com"
                    onChange={(e) => setDraft({ ...draft, host: e.target.value })}
                  />
                </label>
                <div className="rb-two">
                  <label>
                    SSH 用户名
                    <input
                      required
                      value={draft.user}
                      onChange={(e) => setDraft({ ...draft, user: e.target.value })}
                    />
                  </label>
                  <label>
                    端口
                    <input
                      type="number"
                      required
                      min={1}
                      max={65535}
                      value={draft.port}
                      onChange={(e) => setDraft({ ...draft, port: e.target.value })}
                    />
                  </label>
                </div>
              </>
            )}
            <label>
              浏览器名称
              <input
                maxLength={60}
                value={name}
                placeholder={draft.host || '我的远程浏览器'}
                onChange={(e) => label(e.target.value)}
              />
            </label>
            <label>
              SSH 登录方式
              <select value={mode} onChange={(e) => setMode(e.target.value as 'key' | 'password')}>
                <option value="key">SSH 密钥 / Agent</option>
                <option value="password">一次性输入密码</option>
              </select>
            </label>
            {mode === 'password' ? (
              <>
                <input
                  name="password"
                  aria-label="SSH 登录密码"
                  required
                  type="password"
                  autoComplete="new-password"
                  placeholder="SSH 登录密码"
                  disabled={!secure}
                />
                <small>
                  {secure
                    ? '密码仅用于本次检测与安装，不会写入配置。'
                    : '请使用本机 DSH 或 HTTPS 连接后输入密码。'}
                </small>
              </>
            ) : src === 'manual' ? (
              <label>
                私钥文件名（可选）
                <input
                  value={draft.identity}
                  placeholder="例：id_ed25519"
                  onChange={(e) => setDraft({ ...draft, identity: e.target.value })}
                />
                <small>从 ~/.ssh/ 读取。留空使用默认密钥或 SSH Agent。</small>
              </label>
            ) : (
              <small>使用已选别名的 SSH 配置。加密私钥请先加入 SSH Agent。</small>
            )}
            <label>
              额外允许访问的站点（可选）
              <input
                value={draft.origins}
                placeholder="https://example.com"
                onChange={(e) => setDraft({ ...draft, origins: e.target.value })}
              />
              <small>默认只开放远端测试站。填写完整来源，多个地址以逗号分隔。</small>
            </label>
            <label className="rb-check">
              <input
                type="checkbox"
                checked={draft.allowAI}
                onChange={(e) => setDraft({ ...draft, allowAI: e.target.checked })}
              />
              允许 DSH 读取和操作授权站点
            </label>
            <button className="rb-main" disabled={!!waiting || (!secure && mode === 'password')}>
              {waiting ? '正在检测…' : '检测环境'}
            </button>
          </form>
        )}
        {step === 'trust' && trust && (
          <>
            <p>首次连接 {trust.target}，请与 VPS 控制台上的 SSH 主机公钥指纹核对。</p>
            <code>{trust.fingerprint}</code>
            <button
              className="rb-main"
              disabled={!!waiting}
              onClick={() => send({ op: 'trust', fingerprint: trust.fingerprint })}
            >
              {waiting ? '正在检测…' : '指纹一致，信任并继续'}
            </button>
            <small>确认后由 OpenSSH 记录到 known_hosts。指纹不一致时请返回。</small>
          </>
        )}
        {step === 'review' && r && review && (
          <>
            <div className="rb-report">
              {[
                ['目标', r.target],
                ['系统', r.platform + ' · ' + r.arch],
                ['内存', r.memory + ' MiB'],
                ['可用磁盘', r.space + ' MiB'],
                ['权限', r.privilege],
                ['需要安装', r.missing.join('、') || '运行服务'],
                ['DSH 操作', r.allowAI ? '已允许' : '已关闭'],
                ['站点', r.origins.join('、')],
              ].map(([k, v]) => (
                <div key={k}>
                  <small>{k}</small>
                  <span>{v}</span>
                </div>
              ))}
            </div>
            {r.reason ? (
              <div role="alert">{r.reason}</div>
            ) : (
              <>
                <p>
                  {r.existing
                    ? '将更新目标 VPS 上的服务并重启浏览器，未保存的页面会关闭。'
                    : '将安装依赖和专用 Node.js，创建 dsh-rb 账户和受限 SSH 密钥。'}{' '}
                  启动两个开机服务，测试站仅监听 VPS 回环端口 18321。
                </p>
                {current && <small>成功后将替换「{current}」的本地登记并保留备份。</small>}
                <form
                  autoComplete="off"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const el = e.currentTarget.querySelector<HTMLInputElement>('input')
                    send({ op: 'deploy', plan: review.plan, sudoPassword: el?.value })
                    if (el) el.value = ''
                    show('run')
                    setStage('prepare')
                  }}
                >
                  {r.privilege === 'password' && (
                    <label>
                      sudo 密码
                      <input disabled={!secure} required type="password" autoComplete="new-password" />
                      {!secure && <small>请使用本机 DSH 或 HTTPS 后输入密码。</small>}
                    </label>
                  )}
                  <button className="rb-main" disabled={!!waiting || (!secure && r.privilege === 'password')}>
                    确认并部署
                  </button>
                </form>
              </>
            )}
          </>
        )}
        {step === 'run' && (
          <>
            <p aria-live="polite">{stages[stage] || '正在准备…'}</p>
            <progress max={Object.keys(stages).length} value={Object.keys(stages).indexOf(stage) + 1} />
            <small>安装可能需要几分钟。请保持面板打开，完成后将自动连接。</small>
          </>
        )}
        {step !== 'start' && step !== 'run' && (
          <button className="rb-back" disabled={!!waiting} onClick={back}>
            返回
          </button>
        )}
      </div>
    </div>
  )
}
