// Strict checks on everything a client sends. A request carries only an alias, messages, tool schemas and a few generation
// options; any other field (an upstream URL, a header, a model ID, a provider option) is refused, so a client can never steer
// where a request goes or what is added to it.
import type { ChatMessage, ToolCall, ToolSchema } from '../../src/types.ts'
import { refusal, type Refusal } from './limits.ts'
import type { Limits } from './routes.ts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

class Bad extends Error {}
const bad = (message: string): never => {
  throw new Bad(message)
}

function fields(where: string, value: unknown, allowed: string[], required: string[] = []): Obj {
  if (!isObj(value)) bad(`${where} has to be an object`)
  const v = value as Obj
  const extra = Object.keys(v).filter((key) => !allowed.includes(key))
  if (extra.length) bad(`${where} has fields this gateway doesn't accept: ${extra.slice(0, 5).join(', ')}`)
  const missing = required.filter((key) => v[key] === undefined)
  if (missing.length) bad(`${where} is missing ${missing.join(', ')}`)
  return v
}

const text = (where: string, value: unknown, max: number, pattern?: RegExp): string => {
  if (typeof value !== 'string') bad(`${where} has to be text`)
  const s = value as string
  if (s.length > max) bad(`${where} is longer than ${max} characters`)
  if (pattern && !pattern.test(s)) bad(`${where} is malformed`)
  return s
}

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/
const CALL_ID = /^[A-Za-z0-9_.:-]{1,100}$/
const MAX_CONTENT = 512 * 1024

function args(where: string, value: unknown): Record<string, unknown> {
  if (!isObj(value)) bad(`${where} has to be an object`)
  if (JSON.stringify(value).length > 64 * 1024) bad(`${where} is too large`)
  return value as Record<string, unknown>
}

function toolCall(where: string, value: unknown): ToolCall {
  const c = fields(where, value, ['id', 'name', 'arguments'], ['id', 'name', 'arguments'])
  return { id: text(`${where}.id`, c.id, 100, CALL_ID), name: text(`${where}.name`, c.name, 64, TOOL_NAME), arguments: args(`${where}.arguments`, c.arguments) }
}

function message(where: string, value: unknown): ChatMessage {
  if (!isObj(value)) return bad(`${where} has to be an object`)
  const role = value.role
  if (role === 'system' || role === 'user') {
    const m = fields(where, value, ['role', 'content'], ['role', 'content'])
    return { role, content: text(`${where}.content`, m.content, MAX_CONTENT) }
  }
  if (role === 'assistant') {
    const m = fields(where, value, ['role', 'content', 'tool_calls'], ['role', 'content'])
    const calls = m.tool_calls === undefined ? undefined : Array.isArray(m.tool_calls) ? m.tool_calls : bad(`${where}.tool_calls has to be a list`)
    if (calls && calls.length > 32) bad(`${where}.tool_calls has more than 32 calls`)
    return { role, content: text(`${where}.content`, m.content, MAX_CONTENT), ...(calls ? { tool_calls: calls.map((c, i) => toolCall(`${where}.tool_calls[${i}]`, c)) } : {}) }
  }
  if (role === 'tool') {
    const m = fields(where, value, ['role', 'content', 'tool_name', 'tool_call_id'], ['role', 'content', 'tool_name', 'tool_call_id'])
    return { role, content: text(`${where}.content`, m.content, MAX_CONTENT), tool_name: text(`${where}.tool_name`, m.tool_name, 64, TOOL_NAME), tool_call_id: text(`${where}.tool_call_id`, m.tool_call_id, 100, CALL_ID) }
  }
  return bad(`${where}.role has to be system, user, assistant or tool`)
}

function tool(where: string, value: unknown): ToolSchema {
  const t = fields(where, value, ['name', 'description', 'parameters'], ['name', 'description', 'parameters'])
  const p = fields(`${where}.parameters`, t.parameters, ['type', 'properties', 'required'], ['type', 'properties', 'required'])
  if (p.type !== 'object') bad(`${where}.parameters.type has to be "object"`)
  if (!isObj(p.properties)) bad(`${where}.parameters.properties has to be an object`)
  const entries = Object.entries(p.properties as Obj)
  if (entries.length > 32) bad(`${where} has more than 32 parameters`)
  const properties: ToolSchema['parameters']['properties'] = {}
  for (const [name, raw] of entries) {
    text(`${where} parameter name`, name, 64, TOOL_NAME)
    const prop = fields(`${where}.parameters.properties.${name}`, raw, ['type', 'description'], ['type', 'description'])
    if (prop.type !== 'string' && prop.type !== 'integer' && prop.type !== 'boolean') bad(`${where}.parameters.properties.${name}.type has to be string, integer or boolean`)
    properties[name] = { type: prop.type as 'string' | 'integer' | 'boolean', description: text(`${where}.parameters.properties.${name}.description`, prop.description, 2000) }
  }
  const required = Array.isArray(p.required) ? p.required.map((r, i) => text(`${where}.parameters.required[${i}]`, r, 64, TOOL_NAME)) : bad(`${where}.parameters.required has to be a list`)
  return { name: text(`${where}.name`, t.name, 64, TOOL_NAME), description: text(`${where}.description`, t.description, 4000), parameters: { type: 'object', properties, required } }
}

export interface ChatBody {
  model: string
  messages: ChatMessage[]
  tools: ToolSchema[]
  maxTokens: number
  temperature: number
  think: boolean
}

export function parseChat(raw: unknown, limits: Limits): ChatBody | Refusal {
  try {
    const b = fields('The request', raw, ['model', 'messages', 'tools', 'maxTokens', 'temperature', 'think'], ['model', 'messages'])
    const model = text('model', b.model, 64, /^[A-Za-z0-9._-]{1,64}$/)
    if (!Array.isArray(b.messages) || b.messages.length === 0) bad('messages has to be a list with at least one message')
    const list = b.messages as unknown[]
    if (list.length > limits.request.maxMessages) return refusal(413, 'bad-request', `The request has more than the gateway's ${limits.request.maxMessages} messages.`, 'Start a new session, or run /compact.')
    const tools = b.tools === undefined ? [] : Array.isArray(b.tools) ? b.tools : bad('tools has to be a list')
    if (tools.length > limits.request.maxTools) return refusal(413, 'bad-request', `The request offers more than the gateway's ${limits.request.maxTools} tools.`)
    const maxTokens = b.maxTokens === undefined ? 1024 : b.maxTokens
    if (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens < 1) bad('maxTokens has to be a whole number above 0')
    const temperature = b.temperature === undefined ? 0.2 : b.temperature
    if (typeof temperature !== 'number' || temperature < 0 || temperature > 2) bad('temperature has to be a number from 0 to 2')
    if (b.think !== undefined && typeof b.think !== 'boolean') bad('think has to be true or false')
    return { model, messages: list.map((m, i) => message(`messages[${i}]`, m)), tools: tools.map((t, i) => tool(`tools[${i}]`, t)), maxTokens: maxTokens as number, temperature: temperature as number, think: b.think === true }
  } catch (error) {
    if (error instanceof Bad) return refusal(400, 'bad-request', `The gateway refused the request: ${error.message}.`, 'Update Asterow Workbench, or report this to whoever runs the gateway.')
    throw error
  }
}

const FRESHNESS = /^(pd|pw|pm|py|\d{4}-\d{2}-\d{2}to\d{4}-\d{2}-\d{2})$/
// Shaped like a key or token: refused in a query, as the client already does, so nobody's secret reaches Brave through here.
const SECRET_SHAPED = /(-----BEGIN [A-Z ]*PRIVATE KEY|github_pat_|\bgh[pousr]_[A-Za-z0-9]{20}|\bhf_[A-Za-z0-9]{30}|\bsk-[A-Za-z0-9_-]{20}|AKIA[A-Z0-9]{16}|\bxox[a-z]-|\baw[1i]_[A-Za-z0-9_-]{20}|\bBSA[A-Za-z0-9_-]{20})/

// The arguments each Brave tool may get from a client. Brave's tools take more (some of them are HTTP headers); none of the others pass.
export const SEARCH_ARGUMENTS: Record<string, string[]> = {
  brave_llm_context: ['query', 'freshness', 'maximum_number_of_urls', 'maximum_number_of_tokens', 'context_threshold_mode'],
  brave_web_search: ['query', 'freshness', 'count', 'text_decorations'],
}

export interface SearchBody {
  tool: string
  arguments: Record<string, unknown>
}

// The exact arguments each Brave tool may get, with the bounds Workbench itself uses; anything else is refused.
export function parseSearch(raw: unknown, allowedTools: string[]): SearchBody | Refusal {
  try {
    const b = fields('The search', raw, ['tool', 'arguments'], ['tool', 'arguments'])
    const name = text('tool', b.tool, 64)
    if (!allowedTools.includes(name)) return refusal(400, 'bad-request', `This gateway doesn't offer the search tool ${name.slice(0, 64)}.`, `It offers ${allowedTools.join(' and ') || 'none'}.`)
    const keys = SEARCH_ARGUMENTS[name] ?? ['query']
    const a = fields('arguments', b.arguments, keys, ['query'])
    const query = text('query', a.query, 400).trim()
    if (!query) bad('query is empty')
    if (query.split(/\s+/).length > 50) bad('query has more than 50 words')
    if (SECRET_SHAPED.test(query)) bad('query holds text shaped like a key or token')
    const out: Record<string, unknown> = { query }
    if (a.freshness !== undefined) out.freshness = text('freshness', a.freshness, 30, FRESHNESS)
    const int = (key: string, min: number, max: number) => {
      const v = a[key]
      if (v === undefined) return
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) bad(`${key} has to be a whole number from ${min} to ${max}`)
      out[key] = v
    }
    int('count', 1, 10)
    int('maximum_number_of_urls', 1, 10)
    int('maximum_number_of_tokens', 256, 8192)
    if (a.context_threshold_mode !== undefined) out.context_threshold_mode = text('context_threshold_mode', a.context_threshold_mode, 20, /^(strict|balanced|lenient|disabled)$/)
    if (a.text_decorations !== undefined) {
      if (typeof a.text_decorations !== 'boolean') bad('text_decorations has to be true or false')
      out.text_decorations = a.text_decorations
    }
    return { tool: name, arguments: out }
  } catch (error) {
    if (error instanceof Bad) return refusal(400, 'bad-request', `The gateway refused the search: ${error.message}.`)
    throw error
  }
}

export function parseEnroll(raw: unknown): { code: string; device: string } | Refusal {
  try {
    const b = fields('The sign-in', raw, ['code', 'device'], ['code'])
    const code = text('code', b.code, 100).trim()
    const device = b.device === undefined ? 'device' : text('device', b.device, 60, /^[\p{L}\p{N} ._'()-]{1,60}$/u)
    return { code, device }
  } catch (error) {
    if (error instanceof Bad) return refusal(400, 'bad-request', `The gateway refused the sign-in: ${error.message}.`)
    throw error
  }
}

export const isRefusal = (value: unknown): value is Refusal => isObj(value) && typeof value.status === 'number' && typeof value.kind === 'string' && typeof value.message === 'string'
