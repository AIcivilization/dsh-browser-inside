import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { BrowserService, loadConfig } from './service.ts'
import { tools } from './tools.ts'
import { routes, type WebServer } from './transport/routes.ts'
type Host = {
  tools: { register: (def: ToolDefinition) => unknown }
  effect: (factory: () => () => void, label: string) => unknown
  inject: (names: string[], fn: (ctx: Host & { webServer: WebServer }) => void) => unknown
}
export const name = 'dsh-browser-inside'
export const inject = ['tools']
export function apply(ctx: Host) {
  const service = new BrowserService(loadConfig())
  ctx.effect(() => () => service.close(), 'browser-inside: service')
  for (const def of tools(service)) ctx.tools.register(def)
  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => routes(scope.webServer, service), 'browser-inside: authenticated streams')
  })
}
export default { name, inject, apply }
