// The provider for Aarav's gateway. It asks for an alias the gateway lists and sends only what the gateway accepts (the
// messages, the tool schemas and four generation options); the gateway alone decides which model runs, where, and with what
// context size. Replies arrive as a server-sent event stream on this request's own connection.
import { McpError, type McpResult, type McpTool } from '../mcp/stdio.ts'
import { ProviderError, ToolError } from '../types.ts'
import type { ChatRequest, ModelInfo, ModelSummary, Provider, ProviderEvent, StopReason } from '../types.ts'
import { gatewayError, gatewayFetch, gatewayHost, gatewayJson } from '../gateway/http.ts'
import { abortError, HINTS } from './retry.ts'

export interface GatewayModel {
  alias: string
  name: string
  own: boolean
  aliases: string[]
  contextTokens: number
  maxOutputTokens: number
  capabilities: string[]
  available: boolean
}

export interface Catalog {
  default: string
  models: GatewayModel[]
  search: boolean
}

export interface Me {
  user: { name: string }
  device: { id: string; label: string }
  usage: { requests: number; promptTokens: number; outputTokens: number; searches: number; usd: number; refused: number }
  limits: { requestsPerDay: number | null; tokensPerDay: number | null; searchesPerDay: number; usdPerDay: number; concurrent: number }
  resetsAt: string
}

export interface GatewayProvider extends Provider {
  readonly gateway: string
  catalog(signal?: AbortSignal): Promise<Catalog>
  me(signal?: AbortSignal): Promise<Me>
  searchTools(signal?: AbortSignal): Promise<McpTool[]>
  search(name: string, args: Record<string, unknown>, opts: { signal: AbortSignal; timeoutMs: number }): Promise<McpResult>
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function findGatewayModel(catalog: Catalog, name: string): GatewayModel | undefined {
  const wanted = name.trim().toLowerCase()
  return catalog.models.find((m) => m.alias === wanted || m.aliases.includes(wanted))
}

export function createGatewayProvider(opts: { gateway: string; token: string; firstByteTimeoutMs: number; idleTimeoutMs: number }): GatewayProvider {
  const { gateway, token } = opts
  let cached: Catalog | null = null

  async function catalog(signal?: AbortSignal): Promise<Catalog> {
    const body = await gatewayJson<Catalog>(gateway, '/v1/models', { token, signal })
    if (!isRecord(body) || !Array.isArray(body.models) || typeof body.default !== 'string') throw new ProviderError('fatal', `The gateway at ${gatewayHost(gateway)} sent a model list Workbench can't read.`, 'Update Asterow Workbench.')
    cached = body
    return body
  }

  async function* chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    if (signal.aborted) throw abortError()
    const ctl = new AbortController()
    let late: ProviderError | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => ctl.abort()
    const arm = (ms: number, message: string) => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        late = new ProviderError('transient', message, HINTS.transient)
        stop()
      }, ms)
    }
    signal.addEventListener('abort', stop, { once: true })
    arm(opts.firstByteTimeoutMs, `The gateway didn't start answering within ${Math.round(opts.firstByteTimeoutMs / 1000)} s.`)
    try {
      const body = { model: req.model, messages: req.messages, tools: req.tools, maxTokens: req.numPredict, temperature: req.temperature, think: req.think }
      const res = await gatewayFetch(gateway, '/v1/chat', { token, body, signal: ctl.signal }).catch((error: unknown) => {
        throw signal.aborted ? abortError() : (late ?? error)
      })
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/event-stream')) {
        const text = await res.text().catch(() => '')
        let parsed: unknown = null
        try {
          parsed = JSON.parse(text)
        } catch {}
        throw gatewayError(res.ok ? 502 : res.status, parsed, gateway)
      }
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let rest = ''
      for (;;) {
        const part = await reader.read().catch(() => {
          throw signal.aborted ? abortError() : (late ?? new ProviderError('transient', 'The connection to the gateway dropped before the reply was finished.', HINTS.transient))
        })
        if (part.done) break
        arm(opts.idleTimeoutMs, `The gateway went quiet for ${Math.round(opts.idleTimeoutMs / 1000)} s in the middle of a reply.`)
        const lines = (rest + decoder.decode(part.value, { stream: true })).split('\n')
        rest = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data:')) continue
          let event: Record<string, unknown>
          try {
            event = JSON.parse(line.slice(5).trim())
          } catch {
            continue
          }
          if (event.type === 'text' && typeof event.delta === 'string') yield { type: 'text', delta: event.delta }
          else if (event.type === 'thinking' && typeof event.delta === 'string') yield { type: 'thinking', delta: event.delta }
          else if (event.type === 'tool_call' && isRecord(event.call) && typeof event.call.name === 'string') {
            const call = event.call
            yield { type: 'tool_call', call: { id: typeof call.id === 'string' ? call.id : '', name: call.name as string, arguments: isRecord(call.arguments) ? call.arguments : {} } }
          } else if (event.type === 'done') {
            const count = (v: unknown) => (typeof v === 'number' ? v : null)
            yield { type: 'done', reason: (event.reason === 'length' ? 'length' : 'stop') as StopReason, promptTokens: count(event.promptTokens), outputTokens: count(event.outputTokens) }
            return
          } else if (event.type === 'error') {
            throw gatewayError(200, { error: event }, gateway)
          }
        }
      }
      throw signal.aborted ? abortError() : (late ?? new ProviderError('transient', 'The reply from the gateway broke off before it was finished.', HINTS.transient))
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      stop()
    }
  }

  async function listModels(signal?: AbortSignal): Promise<ModelSummary[]> {
    return (await catalog(signal)).models.filter((m) => m.available).map((m) => ({ name: m.alias, sizeBytes: 0, parameterSize: '' }))
  }

  async function describeModel(name: string, signal?: AbortSignal): Promise<ModelInfo> {
    const found = findGatewayModel(cached ?? (await catalog(signal)), name)
    if (!found) throw new ProviderError('model-not-found', `The gateway has no model named ${name}.`, 'Run asterow models to see what it offers.')
    return { name: found.alias, sizeBytes: 0, contextLength: found.contextTokens, capabilities: found.capabilities }
  }

  async function search(name: string, args: Record<string, unknown>, call: { signal: AbortSignal; timeoutMs: number }): Promise<McpResult> {
    let res: Response
    try {
      res = await gatewayFetch(gateway, '/v1/search', { token, body: { tool: name, arguments: args }, signal: call.signal, timeoutMs: call.timeoutMs + 5000 })
    } catch (error) {
      if (call.signal.aborted) throw new McpError('cancelled', 'Cancelled by the user.')
      throw new ToolError(`${error instanceof Error ? error.message : String(error)} Answer from what you have.`)
    }
    const text = await res.text().catch(() => '')
    let body: unknown = null
    try {
      body = JSON.parse(text)
    } catch {}
    if (res.status === 504) throw new McpError('timeout', 'The gateway timed out the search.')
    if (!res.ok || !isRecord(body)) throw new ToolError(`${gatewayError(res.status, body, gateway).message} Answer from what you have.`)
    const content = Array.isArray(body.content) ? body.content.filter((c): c is { type: string; text: string } => isRecord(c) && c.type === 'text' && typeof c.text === 'string') : []
    return { isError: body.isError === true, content }
  }

  return {
    id: 'gateway',
    gateway,
    chat,
    listModels,
    describeModel,
    catalog,
    me: (signal) => gatewayJson<Me>(gateway, '/v1/me', { token, signal }),
    async searchTools(signal) {
      const body = await gatewayJson<{ tools?: { name?: unknown; inputSchema?: { properties?: unknown } }[] }>(gateway, '/v1/search/tools', { token, signal })
      return (body.tools ?? []).flatMap((tool) => (typeof tool.name === 'string' ? [{ name: tool.name, description: '', inputSchema: { properties: isRecord(tool.inputSchema?.properties) ? tool.inputSchema.properties : {} } }] : []))
    },
    search,
  }
}
