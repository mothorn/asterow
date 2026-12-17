// Puts the parts together: the provider and model, the tools, and a session with everything that hangs off it.
import { totalmem } from 'node:os'
import type { LoopDeps } from '../agent/loop.ts'
import { createEstimator, makeBudget } from '../context/estimate.ts'
import { gatherEnv } from '../prompt/env.ts'
import { discoverInstructions } from '../prompt/instructions.ts'
import { buildSystemPrompt } from '../prompt/system.ts'
import { createDockerProvider } from '../provider/docker.ts'
import { createFixtureProvider, loadFixture } from '../provider/fixture.ts'
import { createGatewayProvider, findGatewayModel, type GatewayProvider } from '../provider/gateway.ts'
import { credentialStore } from '../gateway/credentials.ts'
import { ProviderError } from '../types.ts'
import { isLocalHost } from '../config.ts'
import { checkModelFits, chooseModel, fitWindow, requireTools } from '../provider/models.ts'
import { registryFor, type RegistryModel } from '../provider/registry.ts'
import { createCheckpointStore } from '../session/checkpoint.ts'
import { createLedger } from '../session/ledger.ts'
import { createSession, loadSession, pruneSessions } from '../session/store.ts'
import { buildTools } from '../tools/index.ts'
import { locate, statOrNull } from '../tools/paths.ts'
import { createFileTracker } from '../tools/tracker.ts'
import type { Approver, Config, Entry, FileTracker, LoopEvent, Provider, SessionStore, ToolDef, ToolSchema, Ui } from '../types.ts'
import { openGatewaySearch, openWebSearch, type WebSearch } from '../web/brave.ts'

export interface Connection {
  config: Config
  provider: Provider
  model: string
  standIn: boolean
  // The registry entry the model was chosen through (trace), if any.
  entry: RegistryModel | null
  tools: Map<string, ToolDef>
  schemas: ToolSchema[]
  // Brave web search, when this run turned it on. Its tools are offered on top of the session's and never saved with it.
  web: WebSearch | null
}

export function makeProvider(config: Config, env: Record<string, string | undefined> = process.env): Provider {
  const fixture = env.ASTEROW_FIXTURE || env.HYPERAL_FIXTURE
  return fixture
    ? createFixtureProvider(loadFixture(fixture), { logPath: env.ASTEROW_FIXTURE_LOG || env.HYPERAL_FIXTURE_LOG })
    : createDockerProvider({ host: config.modelHost, firstByteTimeoutMs: config.firstByteTimeoutMs, idleTimeoutMs: config.idleTimeoutMs })
}

export type ProviderMode = 'fixture' | 'gateway' | 'local'

// Which way this run goes, decided once before anything is sent: the scripted model in tests, the gateway when the config says
// so or this device is signed in to it, Docker Model Runner otherwise. Nothing switches later, so a gateway that is offline or
// refusing never leads to a direct call to anything else.
export async function providerMode(config: Config, env: Record<string, string | undefined> = process.env): Promise<{ mode: ProviderMode; token: string | null }> {
  if (env.ASTEROW_FIXTURE || env.HYPERAL_FIXTURE) return { mode: 'fixture', token: null }
  if (config.provider === 'local') return { mode: 'local', token: null }
  const token = await credentialStore(config, env).get()
  if (config.provider === 'gateway' || token) return { mode: 'gateway', token }
  return { mode: 'local', token: null }
}

export function gatewayProvider(config: Config, token: string | null): GatewayProvider {
  if (!token) throw new ProviderError('fatal', `This device isn't signed in to the Asterow gateway at ${new URL(config.gateway).host}.`, 'Run asterow login and paste your invite code, or use --local for Docker Model Runner on this machine.')
  return createGatewayProvider({ gateway: config.gateway, token, firstByteTimeoutMs: config.firstByteTimeoutMs, idleTimeoutMs: config.idleTimeoutMs })
}

export async function openProvider(config: Config, env: Record<string, string | undefined> = process.env): Promise<Provider> {
  const { mode, token } = await providerMode(config, env)
  return mode === 'gateway' ? gatewayProvider(config, token) : makeProvider(config, env)
}

async function connectGateway(config: Config, provider: GatewayProvider): Promise<Connection> {
  const catalog = await provider.catalog()
  const wanted = config.model ?? catalog.default
  const found = findGatewayModel(catalog, wanted)
  const offered = catalog.models.filter((m) => m.available).map((m) => m.alias)
  if (!found) throw new ProviderError('model-not-found', `The gateway has no model named ${wanted}.`, offered.length ? `It offers ${offered.join(', ')}; pick one with --model.` : 'It has no model running right now. Try again later.')
  if (!found.available) throw new ProviderError('model-not-found', `${found.name} isn't available on the gateway right now.`, offered.length ? `It offers ${offered.join(', ')}; pick one with --model.` : 'It has no model running right now. Try again later.')
  const info = { name: found.alias, sizeBytes: 0, contextLength: found.contextTokens, capabilities: found.capabilities }
  requireTools(info)
  const outputTokens = Math.min(config.outputTokens, found.maxOutputTokens)
  // One of Asterow's own models runs at the gateway's window for it unless --ctx or config.json asks for another.
  const contextTokens = fitWindow(info, found.own && !config.contextFromUser ? found.contextTokens : config.contextTokens, outputTokens)
  const fitted = { ...config, contextTokens, outputTokens, think: config.think && found.capabilities.includes('thinking') }
  const tools = buildTools(fitted)
  // An Asterow model is told its name, as through the registry; anything else is a stand-in and learns nothing about who made it.
  const entry: RegistryModel | null = found.own ? { alias: found.alias, name: found.name, runtimeId: found.alias, trainedId: null, aliases: found.aliases, legacyIds: [], capabilities: found.capabilities, contextSize: found.contextTokens } : null
  const web = fitted.webSearch ? await openGatewaySearch(fitted, provider) : null
  return { config: fitted, provider, model: found.alias, standIn: !found.own, entry, tools, schemas: [...tools.values()].map((tool) => tool.schema), web }
}

export async function connect(config: Config, env: Record<string, string | undefined> = process.env): Promise<Connection> {
  const { mode, token } = await providerMode(config, env)
  if (mode === 'gateway') return connectGateway(config, gatewayProvider(config, token))
  const provider = makeProvider(config, env)
  const chosen = chooseModel({ requested: config.model, registry: registryFor(config, env), installed: await provider.listModels(), host: config.modelHost })
  const info = await provider.describeModel(chosen.name)
  requireTools(info)
  // A model on another machine (the Mac Studio) is that machine's memory, not this one's.
  if (provider.id !== 'fixture' && isLocalHost(config.modelHost)) checkModelFits(info, totalmem(), config.memoryShare)
  // A registry model with its own window (each of Asterow's three) runs at it unless --ctx or config.json asks for another.
  const wanted = !config.contextFromUser && chosen.entry?.contextSize ? chosen.entry.contextSize : config.contextTokens
  const contextTokens = fitWindow(info, wanted, config.outputTokens)
  const fitted = contextTokens === config.contextTokens ? config : { ...config, contextTokens }
  const tools = buildTools(fitted)
  const web = fitted.webSearch ? await openWebSearch(fitted, env) : null
  return { config: fitted, provider, model: chosen.name, standIn: chosen.standIn, entry: chosen.entry, tools, schemas: [...tools.values()].map((tool) => tool.schema), web }
}

// A resumed session keeps what the agent read and wrote. The log holds no stamps, so a file counts as still read only
// when it hasn't changed since the log's last entry about it.
function restoreFiles(files: FileTracker, entries: readonly Entry[], workspace: string): void {
  const last = new Map<string, number>()
  for (const entry of entries) {
    if (entry.type === 'tool' && entry.ok && ['read', 'edit', 'write'].includes(entry.name)) last.set(entry.target, Date.parse(entry.at))
  }
  for (const [rel, at] of last) {
    try {
      const abs = locate(workspace, rel).abs
      const stat = statOrNull(abs)
      if (stat?.isFile() && Math.floor(stat.mtimeMs) <= at) files.noteRead(abs, { mtimeMs: stat.mtimeMs, size: stat.size })
    } catch {
      continue
    }
  }
}

export interface Opened {
  store: SessionStore
  deps: LoopDeps
  resumed: boolean
}

export async function openSession(conn: Connection, opts: { cwd: string; resume: string | null; interactive: boolean; ui: Ui; approver: Approver | null }): Promise<Opened> {
  const { config } = conn
  let store: SessionStore
  let saved: unknown
  const files = createFileTracker()
  if (opts.resume !== null) {
    store = loadSession(config.home, opts.cwd, opts.resume).store
    const head = store.entries()[0]
    if (head?.type === 'session' && head.model !== conn.model) {
      throw new Error(`Session ${store.id} was started on ${head.model}, and this run uses ${conn.model}. A session keeps the instructions it began with, so pass --model ${head.model} to continue it, or start a new session.`)
    }
    restoreFiles(files, store.entries(), opts.cwd)
    saved = [...store.entries()].reverse().find((entry) => entry.type === 'turn_end')?.ledger
  } else {
    const [env, instructions] = await Promise.all([gatherEnv(opts.cwd), discoverInstructions(opts.cwd, config.home)])
    store = createSession(config.home, opts.cwd, { model: conn.model, system: buildSystemPrompt({ model: conn.model, env, instructions, entry: conn.entry }), tools: conn.schemas })
    pruneSessions(config.home, opts.cwd, config.sessionsKept)
  }
  const webTools = conn.web?.tools ?? []
  const deps: LoopDeps = {
    provider: conn.provider,
    model: conn.model,
    tools: new Map([...conn.tools, ...webTools.map((tool) => [tool.schema.name, tool] as const)]),
    liveTools: webTools.map((tool) => tool.schema),
    config,
    workspace: opts.cwd,
    store,
    files,
    checkpoints: createCheckpointStore(store.dir, opts.cwd),
    ledger: createLedger(saved),
    policy: { mode: config.mode, interactive: opts.interactive, allow: config.permissions.allow, deny: config.permissions.deny, grants: new Set() },
    approver: opts.approver,
    ui: opts.ui,
    estimator: createEstimator(),
    budget: makeBudget(config),
  }
  return { store, deps, resumed: opts.resume !== null }
}

export function startEvent(conn: Connection, sessionId: string, workspace: string, resumed: boolean): Extract<LoopEvent, { type: 'start' }> {
  const { config } = conn
  return { type: 'start', sessionId, model: conn.model, workspace, mode: config.mode, sandbox: config.sandbox, network: config.network, resumed, standIn: conn.standIn, webSearch: conn.web !== null }
}
