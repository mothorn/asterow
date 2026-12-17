import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diagnose, isFive, loadsHere, type Options, type Registry } from './doctor.ts'

const REPO = join(import.meta.dir, '..')
const registry: Registry = JSON.parse(readFileSync(join(REPO, 'models/asterow.json'), 'utf8'))
const dir = mkdtempSync(join(tmpdir(), 'asterow-doctor-'))
const lib = join(dir, 'libllama.dylib')
const oldLib = join(dir, 'old.dylib')
writeFileSync(lib, '\0llama\0gemma4\0qwen4exp\0qwen35moe\0granite\0')
writeFileSync(oldLib, '\0llama\0gemma4\0qwen35moe\0granite\0')

const TOOLS = '{% if tools %}<tools>{{ tools }}</tools>{% endif %}'
type Fake = { id: string; tags: string[]; config: Record<string, unknown>; mmproj?: boolean }
const chat = (over: Partial<Fake['config']> = {}, mmproj = true): Fake => ({
  id: 'sha256:aaa1',
  tags: ['asterow-chat:30b-bf16'],
  config: { format: 'gguf', architecture: 'granite', quantization: 'BF16', size: '58.55GB', context_size: 131072, gguf: { 'tokenizer.chat_template': TOOLS }, ...over },
  mmproj,
})
const code = (over: Partial<Fake['config']> = {}, mmproj = true): Fake => ({
  id: 'sha256:bbb2',
  tags: ['asterow-code:35b-a3b-bf16'],
  config: { format: 'gguf', architecture: 'qwen4exp', quantization: 'BF16', size: '111.04GB', context_size: 1048576, gguf: { 'tokenizer.chat_template': TOOLS }, ...over },
  mmproj,
})
const studywick = (over: Partial<Fake['config']> = {}, mmproj = true): Fake => ({
  id: 'sha256:eee5',
  tags: ['asterow-studywick:31b-bf16'],
  config: { format: 'gguf', architecture: 'gemma4', quantization: 'BF16', size: '61.41GB', context_size: 262144, gguf: { 'tokenizer.chat_template': TOOLS }, ...over },
  mmproj,
})
const all = () => [chat(), code(), studywick()]

let models: Fake[] = []
let reply: (body: any) => unknown = () => ({})
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/models') return Response.json(models.map(({ mmproj, ...m }) => m))
    if (path === '/version') return Response.json({ version: 'v1.2.10' })
    if (path === '/engines/v1/chat/completions') return Response.json(reply(await req.json()))
    return new Response('not found', { status: 404 })
  },
})
const host = `http://127.0.0.1:${server.port}`

function store(): string {
  const root = mkdtempSync(join(dir, 'store-'))
  mkdirSync(join(root, 'manifests/sha256'), { recursive: true })
  for (const m of models) {
    const layers = [{ mediaType: 'application/vnd.docker.ai.gguf.v3', digest: 'sha256:w', size: 1 }]
    if (m.mmproj) layers.push({ mediaType: 'application/vnd.docker.ai.mmproj', digest: 'sha256:p', size: 1 })
    writeFileSync(join(root, 'manifests/sha256', m.id.slice(7)), JSON.stringify({ layers }))
  }
  return root
}

const opts = (over: Partial<Options> = {}): Options => ({
  registry,
  host,
  local: true,
  live: false,
  libPath: lib,
  store: store(),
  totalMem: 512e9,
  wiredLimitMb: 0,
  freeDisk: 900e9,
  images: join(REPO, 'training/test-images'),
  timeoutMs: 2000,
  ...over,
})

const status = (lines: { status: string; name: string }[]) => Object.fromEntries(lines.map((l) => [l.name, l.status]))
const text = (lines: { name: string; text: string }[], name: string) => lines.find((l) => l.name === name)?.text ?? ''

afterAll(() => server.stop(true))

describe('doctor', () => {
  test('a down endpoint is a clear error, and nothing else passes', async () => {
    models = []
    const r = await diagnose(opts({ host: 'http://127.0.0.1:1' }))
    expect(r.code).toBe(1)
    expect(status(r.lines)).toMatchObject({ Endpoint: 'no', chat: 'no', code: 'no', studywick: 'no' })
    expect(text(r.lines, 'Endpoint')).toContain('docker desktop enable model-runner --tcp=12434')
  })

  test('a remote endpoint that is down points at MODEL_RUNNER_HOST', async () => {
    const r = await diagnose(opts({ host: 'http://192.0.2.1:12434', local: false, timeoutMs: 300 }))
    expect(text(r.lines, 'Endpoint')).toContain('MODEL_RUNNER_HOST')
    expect(status(r.lines)['llama.cpp']).toBe('pending')
  })

  test('every model built as the registry says: every line ok, exit 0', async () => {
    models = all()
    const r = await diagnose(opts())
    expect(r.lines.filter((l) => l.status !== 'ok')).toEqual([])
    expect(r.code).toBe(0)
    expect(text(r.lines, 'llama.cpp')).toContain('granite, qwen4exp and gemma4')
    expect(text(r.lines, 'Memory')).toContain('installed models take 231.0 GB')
  })

  test('a missing model is pending, names the runbook, and is never swapped', async () => {
    models = [code(), { id: 'sha256:ccc3', tags: ['huggingface.co/unsloth/qwen3.5-9b-gguf:Q4_K_M'], config: { format: 'gguf', size: '5.28GiB' } }]
    const r = await diagnose(opts())
    expect(r.code).toBe(1)
    expect(status(r.lines).chat).toBe('pending')
    expect(status(r.lines).studywick).toBe('pending')
    expect(text(r.lines, 'chat')).toContain('models/SERVING.md')
    expect(r.lines.some((l) => l.text.includes('qwen3.5'))).toBe(false)
  })

  test('an installed legacy hyperal- model is named, not used in its place', async () => {
    models = [chat(), { ...code(), id: 'sha256:ddd4', tags: ['hyperal-titan-1.0:135b'] }, studywick()]
    const r = await diagnose(opts())
    expect(status(r.lines).code).toBe('pending')
    expect(text(r.lines, 'code')).toContain('hyperal-titan-1.0:135b is installed and still works by that name')
    models = [chat(), { ...code(), id: 'sha256:fff6', tags: ['asterow-trace:35b-a3b-bf16'] }, studywick()]
    expect(text((await diagnose(opts())).lines, 'code')).toContain('asterow-trace:35b-a3b-bf16 is installed and still works by that name')
  })

  test('no projector means image input is blocked, with the missing piece named', async () => {
    models = [chat({}, false), code(), studywick()]
    const r = await diagnose(opts())
    expect(status(r.lines)['chat vision']).toBe('no')
    expect(text(r.lines, 'chat vision')).toContain('mmproj')
  })

  test('a model with no baked context or the wrong precision fails with the fix', async () => {
    models = [chat({ context_size: undefined }), code({ quantization: 'Q8_0' })]
    const r = await diagnose(opts())
    expect(text(r.lines, 'chat')).toContain('docker model package --from asterow-chat:30b-bf16 --context-size 131072')
    expect(text(r.lines, 'code')).toContain('not BF16')
  })

  test('a model with a window of its own is checked against that window, with the fix for it', async () => {
    models = [chat(), code(), studywick({ context_size: 16384 })]
    const r = await diagnose(opts())
    expect(status(r.lines).studywick).toBe('no')
    expect(text(r.lines, 'studywick')).toContain('its baked context is 16384 tokens, not 262144')
    expect(text(r.lines, 'studywick')).toContain('docker model package --from asterow-studywick:31b-bf16 --context-size 262144')
    expect(status(r.lines).chat).toBe('ok')
  })

  test('a registry window shorter than the window a model was trained for fails, with the fix', async () => {
    models = [chat({ gguf: { 'tokenizer.chat_template': TOOLS, 'granite.context_length': '131072' } }), code(), studywick({ gguf: { 'tokenizer.chat_template': TOOLS, 'gemma4.context_length': '262144' } })]
    expect((await diagnose(opts())).lines.filter((l) => l.status !== 'ok')).toEqual([])
    models = [chat(), code({ gguf: { 'tokenizer.chat_template': TOOLS, 'qwen4exp.context_length': '1048576' } }), studywick()]
    const r = await diagnose(opts({ registry: { ...registry, models: { ...registry.models, code: { ...registry.models.code, contextSize: 16384 } } } }))
    expect(status(r.lines)['code window']).toBe('no')
    expect(text(r.lines, 'code window')).toContain('trained for 1048576 tokens and the registry runs it at 16384')
  })

  test('a chat template without tools fails the tools line', async () => {
    models = [chat(), code({ gguf: { 'tokenizer.chat_template': '{{ messages }}' } })]
    const r = await diagnose(opts())
    expect(status(r.lines)['code tools']).toBe('no')
  })

  test("an older Docker build that doesn't know qwen4exp says so", async () => {
    models = all()
    const r = await diagnose(opts({ libPath: oldLib }))
    expect(text(r.lines, 'llama.cpp')).toContain("doesn't know qwen4exp")
  })

  test('memory over the GPU limit says how to raise it', async () => {
    models = all()
    const r = await diagnose(opts({ totalMem: 192e9 }))
    expect(status(r.lines).Memory).toBe('no')
    expect(text(r.lines, 'Memory')).toContain('iogpu.wired_limit_mb')
  })

  test('disk too small for the models still to build fails, with the size each takes', async () => {
    models = []
    const r = await diagnose(opts({ freeDisk: 26.5e9 }))
    expect(status(r.lines).Disk).toBe('no')
    expect(text(r.lines, 'Disk')).toContain('building Asterow Chat, Asterow Code and Studywick takes about 711.5 GB')
    expect(text(r.lines, 'Disk')).toContain('Free up space first')
  })

  test('disk counts only the models still to build', async () => {
    models = [chat(), studywick()]
    expect(status((await diagnose(opts({ freeDisk: 300e9 }))).lines).Disk).toBe('no')
    const r = await diagnose(opts({ freeDisk: 400e9 }))
    expect(status(r.lines).Disk).toBe('ok')
    expect(text(r.lines, 'Disk')).toContain('building Asterow Code takes about 337.5 GB')
  })

  test('disk with every model installed needs no build room', async () => {
    models = all()
    const r = await diagnose(opts({ freeDisk: 50e9 }))
    expect(status(r.lines).Disk).toBe('ok')
    expect(text(r.lines, 'Disk')).toContain('every model is installed')
  })

  test('disk with Model Runner down assumes every model still needs building', async () => {
    models = []
    const r = await diagnose(opts({ host: 'http://127.0.0.1:1', freeDisk: 500e9 }))
    expect(status(r.lines).Disk).toBe('no')
  })

  test('through a tunnel, memory, disk and llama.cpp wait for a run on the Studio', async () => {
    models = all()
    const r = await diagnose(opts({ local: false, totalMem: 16e9, freeDisk: 1e9 }))
    expect(status(r.lines)).toMatchObject({ Endpoint: 'ok', chat: 'ok', code: 'ok', studywick: 'ok', 'llama.cpp': 'pending' })
    expect(r.lines.some((l) => l.name === 'Memory' || l.name === 'Disk')).toBe(false)
    models = [chat(), code({ gguf: { 'tokenizer.chat_template': '{{ messages }}' } }), studywick()]
    const far = await diagnose(opts({ local: false, store: mkdtempSync(join(dir, 'empty-')) }))
    expect(status(far.lines)).toMatchObject({ 'chat tools': 'ok', 'code tools': 'pending', 'code vision': 'pending' })
  })

  test('an endpoint counts as this Mac unless it is another host or an ssh tunnel', async () => {
    expect(await loadsHere('http://127.0.0.1:12434', () => 'p1\nccom.docker.backend\n')).toBe(true)
    expect(await loadsHere('http://127.0.0.1:12435', () => 'p2\ncssh\n')).toBe(false)
    expect(await loadsHere('http://localhost:12434', () => '')).toBe(true)
    expect(await loadsHere('http://192.0.2.1:12434', () => 'p1\nccom.docker.backend\n')).toBe(false)
    expect(await loadsHere('not a url', () => 'cssh\n')).toBe(true)
  })

  test('the algebra check takes 5 and only 5', () => {
    for (const ok of ['5', 'x = 5', '5.0', '**5**', '5.']) expect(isFive(ok)).toBe(true)
    for (const no of ['-5', '−5', '15', '5.5', 'x = 5 or 6', '', null]) expect(isFive(no)).toBe(false)
  })

  test('--live records algebra, image and tool-call results per model', async () => {
    models = all()
    const seen: string[] = []
    reply = (body) => {
      seen.push(body.model)
      const msg = body.messages[0]
      if (body.tools) return { choices: [{ message: { tool_calls: [{ function: { name: 'get_weather', arguments: '{"city":"Paris"}' } }] } }], usage: { completion_tokens: 12 } }
      if (Array.isArray(msg.content)) return { choices: [{ message: { content: 'Ada Lovelace' } }], usage: { completion_tokens: 4 } }
      return { choices: [{ message: { content: '5' } }], usage: { completion_tokens: 1 } }
    }
    const r = await diagnose(opts({ live: true }))
    expect(r.code).toBe(0)
    expect(new Set(seen)).toEqual(new Set(['asterow-chat:30b-bf16', 'asterow-code:35b-a3b-bf16', 'asterow-studywick:31b-bf16']))
    expect(Object.keys((r.results as any).models)).toEqual(['chat', 'code', 'studywick'])
    expect((r.results as any).models.code.probes.map((p: any) => p.check)).toEqual(['algebra', 'image', 'tool call'])
  })

  test('--live fails a tool call that comes back as plain text', async () => {
    models = all()
    reply = (body) => ({ choices: [{ message: { content: body.tools ? 'It is sunny in Paris.' : body.messages[0].content instanceof Array ? 'Ada Lovelace' : 'x = 5' } }] })
    const r = await diagnose(opts({ live: true }))
    expect(status(r.lines)['code tool call']).toBe('no')
    expect(status(r.lines)['chat algebra']).toBe('ok')
  })
})
