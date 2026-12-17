// `asterow doctor`: one line for each thing Asterow Workbench needs. It reads the model list and the model's details, and loads nothing.
import { totalmem } from 'node:os'
import { sandboxStatus } from '../exec/sandbox.ts'
import { isLocalHost } from '../config.ts'
import { candidates, registryFor } from '../provider/registry.ts'
import { canonical, checkModelFits, checkOwnWindow, chooseModel, findModel, fitWindow, requireTools } from '../provider/models.ts'
import { ProviderError } from '../types.ts'
import type { Config } from '../types.ts'
import { checkBrave, WEB_TOOLS } from '../web/brave.ts'
import { startMcp } from '../mcp/stdio.ts'
import { credentialStore } from '../gateway/credentials.ts'
import { gatewayHost, gatewayJson } from '../gateway/http.ts'
import { findGatewayModel } from '../provider/gateway.ts'
import { gatewayProvider, makeProvider, providerMode } from './wire.ts'

const out = (text: string) => process.stdout.write(text)

async function command(args: string[]): Promise<string | null> {
  try {
    const run = Bun.spawn(args, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
    const text = await new Response(run.stdout).text()
    return (await run.exited) === 0 ? (text.split('\n')[0] ?? '').trim() : null
  } catch {
    return null
  }
}

export async function doctor(config: Config, env: Record<string, string | undefined> = process.env): Promise<number> {
  let problems = 0
  const line = (ok: boolean, name: string, text: string) => {
    if (!ok) problems++
    out(`${ok ? 'ok' : 'no'}  ${name.padEnd(9)} ${text}\n`)
  }

  line(true, 'Bun', Bun.version)
  const git = await command(['git', '--version'])
  line(git !== null, 'Git', git ?? "not found. Install Git, because the agent reads the repository's state through it.")
  const rg = Bun.which('rg')
  line(true, 'ripgrep', rg ?? 'not found, so grep scans files itself and is slower')

  const chosen = await providerMode(config, env).catch((error: unknown) => error as Error)
  if (chosen instanceof Error) {
    line(false, 'Account', chosen.message)
    return 1
  }
  if (chosen.mode === 'gateway') return gatewayDoctor(config, chosen.token, env, problems)

  const provider = makeProvider(config, env)
  const registry = registryFor(config, env)
  let installed
  try {
    installed = await provider.listModels()
    const version = provider.id === 'docker' ? await fetch(`${config.modelHost}/version`).then((r) => r.json() as Promise<{ version?: string }>).catch(() => null) : null
    line(true, 'Docker', provider.id === 'fixture' ? 'a scripted model stands in for Model Runner' : `Model Runner reachable at ${config.modelHost}${version?.version ? `, version ${version.version}` : ''}`)
  } catch (error) {
    line(false, 'Docker', `${error instanceof Error ? error.message : String(error)} ${error instanceof ProviderError ? error.hint : ''}`.trim())
  }

  if (installed) {
    try {
      const chosen = chooseModel({ requested: config.model, registry, installed, host: config.modelHost })
      const info = await provider.describeModel(chosen.name)
      requireTools(info)
      if (provider.id !== 'fixture' && isLocalHost(config.modelHost)) checkModelFits(info, totalmem(), config.memoryShare)
      const window = fitWindow(info, config.contextTokens, config.outputTokens)
      if (provider.id !== 'fixture') checkOwnWindow(info, config.contextTokens)
      line(true, 'Model', `${chosen.name}${chosen.entry ? ` (${chosen.entry.name})` : chosen.standIn ? ' (not one of Asterow\'s, picked by name)' : ''}, can call tools${provider.id === 'fixture' || !isLocalHost(config.modelHost) ? '' : ', fits in memory'}, ${window}-token window`)
    } catch (error) {
      line(false, 'Model', `${error instanceof Error ? error.message : String(error)} ${error instanceof ProviderError ? error.hint : ''}`.trim())
    }
  } else line(false, 'Model', "can't be checked until Docker Model Runner answers")

  // One line for each alias in the registry: what it maps to, and whether that is on the endpoint. A missing one is
  // pending, not a fault of this machine, unless it is the model this run would use (the Model line says so).
  for (const entry of registry?.models ?? []) {
    const label = entry.name.replace(/^Asterow /, '')
    if (!installed) {
      out(`--  ${label.padEnd(9)} ${entry.runtimeId}: can't be checked until Docker Model Runner answers\n`)
      continue
    }
    const found = candidates(entry).map((id) => findModel(installed, id)).find(Boolean)
    if (!found) {
      out(`--  ${label.padEnd(9)} pending: ${entry.runtimeId} isn't installed at ${config.modelHost}\n`)
      continue
    }
    try {
      const info = await provider.describeModel(found.name)
      const tools = info.capabilities.includes('tools')
      const vision = info.capabilities.includes('vision')
      const wantsVision = entry.capabilities.includes('vision')
      const ok = tools && (!wantsVision || vision)
      out(`${ok ? 'ok' : 'no'}  ${label.padEnd(9)} ${found.name}${canonical(found.name) === canonical(entry.runtimeId) ? '' : ` for ${entry.runtimeId}`}, ${tools ? 'can call tools' : "can't call tools"}${wantsVision ? (vision ? ', reads images' : ', no vision projector') : ''}\n`)
      if (!ok) problems++
    } catch (error) {
      out(`no  ${label.padEnd(9)} ${error instanceof Error ? error.message : String(error)}\n`)
      problems++
    }
  }

  if (!config.sandbox) line(true, 'Sandbox', 'turned off for this run')
  else {
    const status = await sandboxStatus()
    line(status.available, 'Sandbox', status.available ? 'on' : `${status.reason} Commands won't run until you start with --no-sandbox.`)
  }

  // Web search: each thing Brave's server needs, and whether it starts and offers its tools. No search is ever sent, so
  // this costs nothing. Its lines count as problems only when this run turns web search on.
  const brave = await checkBrave(env)
  const webLine = (ok: boolean, name: string, text: string) => (config.webSearch ? line(ok, name, text) : out(`${ok ? 'ok' : '--'}  ${name.padEnd(9)} ${text}\n`))
  if (!config.webSearch) out(`--  ${'Web'.padEnd(9)} off for this run: start with --web-search to let the model search with Brave\n`)
  for (const check of brave.lines) webLine(check.ok, check.name, check.text)
  if (brave.launch) {
    try {
      const client = await startMcp(brave.launch)
      try {
        const offered = (await client.listTools()).map((tool) => tool.name)
        const usable = WEB_TOOLS.filter((name) => offered.includes(name))
        webLine(usable.length > 0, 'Search', usable.length ? `${client.server.name} ${client.server.version} started and offers ${usable.join(' and ')} (no search was sent)` : `the server started but offers neither ${WEB_TOOLS.join(' nor ')}`)
      } finally {
        await client.close()
      }
    } catch (error) {
      webLine(false, 'Search', error instanceof Error ? error.message : String(error))
    }
  }
  return problems === 0 ? 0 : 1
}

// The gateway's half of the doctor: whether it answers, who this device is signed in as, today's usage against the limits,
// and the models it offers. It never prints the token, and it sends no model request and no search.
async function gatewayDoctor(config: Config, token: string | null, env: Record<string, string | undefined>, before: number): Promise<number> {
  let problems = before
  const count = (ok: boolean, name: string, text: string) => {
    if (!ok) problems++
    out(`${ok ? 'ok' : 'no'}  ${name.padEnd(9)} ${text}\n`)
  }
  const host = gatewayHost(config.gateway)
  const health = await gatewayJson<{ ok?: boolean; version?: string }>(config.gateway, '/v1/health', { timeoutMs: 10_000 }).catch((error: unknown) => error)
  const reachable = !(health instanceof Error)
  count(reachable, 'Gateway', reachable ? `${config.gateway} answers (asterow-gateway ${(health as { version?: string }).version ?? 'unknown'})` : `${(health as Error).message} ${health instanceof ProviderError ? health.hint : ''}`.trim())
  const where = credentialStore(config, env).where
  if (!token) {
    count(false, 'Account', `this device isn't signed in to ${host}: run asterow login with your invite, or use --local`)
    return problems === 0 ? 0 : 1
  }
  const provider = gatewayProvider(config, token)
  try {
    const me = await provider.me()
    const u = me.usage
    const l = me.limits
    count(true, 'Account', `signed in as ${me.user.name} on ${me.device.label} (token kept in ${where}, never shown)`)
    const of = (n: number | null, what: string) => (n === null ? ` ${what} (no limit)` : ` of ${n.toLocaleString('en-US')} ${what}`)
    count(true, 'Usage', `today ${u.requests}${of(l.requestsPerDay, 'requests')}, ${(u.promptTokens + u.outputTokens).toLocaleString('en-US')}${of(l.tokensPerDay, 'tokens')}, ${u.searches} of ${l.searchesPerDay} searches; resets ${me.resetsAt}`)
    const catalog = await provider.catalog()
    const chosen = findGatewayModel(catalog, config.model ?? catalog.default)
    count(Boolean(chosen?.available), 'Model', chosen ? `${chosen.alias} (${chosen.name})${chosen.available ? `, ${chosen.capabilities.includes('tools') ? 'can call tools' : "can't call tools"}, ${Math.min(chosen.contextTokens, config.contextTokens)}-token window` : ' is not available on the gateway right now'}` : `the gateway has no model named ${config.model ?? catalog.default}`)
    for (const m of catalog.models) if (m !== chosen) out(`${m.available ? 'ok' : '--'}  ${m.alias.padEnd(9)} ${m.name}${m.available ? '' : ': not available right now'}\n`)
    const tools = catalog.search ? await provider.searchTools().catch(() => []) : []
    const names = tools.map((t) => t.name).filter((n) => WEB_TOOLS.includes(n as (typeof WEB_TOOLS)[number]))
    const searchText = names.length ? `the gateway offers ${names.join(' and ')} (no search was sent; no Brave key is needed here)` : "the gateway doesn't offer web search"
    if (config.webSearch) count(names.length > 0, 'Search', searchText)
    else out(`${names.length ? 'ok' : '--'}  ${'Search'.padEnd(9)} ${searchText}\n`)
  } catch (error) {
    count(false, 'Account', `${error instanceof Error ? error.message : String(error)} ${error instanceof ProviderError ? error.hint : ''}`.trim())
  }
  if (!config.sandbox) count(true, 'Sandbox', 'turned off for this run')
  else {
    const status = await sandboxStatus()
    count(status.available, 'Sandbox', status.available ? 'on' : `${status.reason} Commands won't run until you start with --no-sandbox.`)
  }
  return problems === 0 ? 0 : 1
}
