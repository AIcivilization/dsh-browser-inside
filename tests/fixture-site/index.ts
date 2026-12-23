import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

export function fixture() {
  let marker = randomUUID(),
    count = 0
  const sources = new Set<string>()
  return createServer((req, res) => {
    const path = req.url?.split('?')[0]
    res.setHeader('Cache-Control', 'no-store')
    if (path === '/reset' && req.method === 'POST') {
      count = 0
      marker = randomUUID()
      sources.clear()
      return res.end('ok')
    }
    if (path === '/stats') return res.end(JSON.stringify({ count, sources: [...sources] }))
    sources.add(req.socket.remoteAddress ?? 'unknown')
    if (path === '/fresh') {
      res.writeHead(302, { 'Set-Cookie': 'lab=; Path=/; Max-Age=0', Location: '/' })
      return res.end()
    }
    if (path === '/redirect') {
      res.writeHead(302, { Location: '/' })
      return res.end()
    }
    if (path === '/download') {
      res.setHeader('Content-Disposition', 'attachment; filename=example.txt')
      return res.end('fixture')
    }
    if (path === '/login' && req.method === 'POST') {
      // Discard the submitted value. Never echo, persist or log it.
      req.resume()
      count++
      res.writeHead(303, {
        'Set-Cookie': 'lab=' + marker + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600',
        Location: '/',
      })
      return res.end()
    }
    if (path === '/favicon.ico') {
      res.writeHead(204)
      return res.end()
    }
    const signed = req.headers.cookie?.split('; ').includes('lab=' + marker)
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(
      '<!doctype html><meta charset="utf-8"><title>远端交接测试站</title><style>body{font:20px system-ui;margin:10vh auto;width:75%;color:#213452}input,button{font:inherit;padding:10px;margin:6px}button{cursor:pointer}footer{margin-top:130vh}</style><h1>远端交接测试站</h1>' +
        (signed
          ? '<p>登录成功 · LAB-SIGNED-IN</p>'
          : '<form action="/login" method="post"><input autofocus required autocomplete="off" aria-label="一次性测试值" type=password name=secret><button>完成登录</button></form>') +
        '<label>便笺<input aria-label="便笺"></label><button onclick="this.textContent=\'已查看\'">查看</button><button id=delayed disabled onclick="this.textContent=\'已执行\'">延迟按钮</button><script>setTimeout(()=>document.getElementById("delayed").disabled=false,3500)</script><p><a target=_blank href="/popup">弹窗</a> · <a href="/redirect">重定向</a> · <a href="/download">下载</a></p><footer>页面底部</footer>',
    )
  })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  fixture().listen(18321, '127.0.0.1')
