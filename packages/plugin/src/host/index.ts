import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { BrowserService, loadConfig } from './service.ts'
import { tools } from './tools.ts'
import { routes, type WebServer } from './transport/routes.ts'
type Host = {
  tools: { register: (def: ToolDefinition) => unknown }
  effect: (factory: () => () => void, label: string) => unknown
  inject: (names: string[], fn: (ctx: Host & { webServer: WebServer }) => void) => unknown
}
export const name = 'dsh-remote-browser'
export const inject = ['tools']
export function apply(ctx: Host) {
  const service = new BrowserService(loadConfig())
  ctx.effect(() => () => service.close(), 'remote-browser: service')
  for (const def of tools(service)) ctx.tools.register(def)
  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => routes(scope.webServer, service), 'remote-browser: authenticated streams')
  })
}
export default { name, inject, apply }
