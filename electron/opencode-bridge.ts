import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { readFile, writeFile, chmod } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'

export type Provider = { baseUrl: string; apiKey: string; model: string }
export type Run = { prompt: string; mode: 'build' | 'plan' | 'persistent' | 'fast'; provider: Provider; subagentModel?: string; maxSubagents: number; reasoning: 'Low' | 'Medium' | 'High' | 'Extra high' | 'Max'; systemPrompt?: string; directory?: string }

const modelSchema = z.string().min(1).max(256).regex(/^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]*$/u, 'Некорректный идентификатор модели.')
const providerSchema = z.object({ baseUrl: z.string().min(1).max(2048), apiKey: z.string().max(4096), model: modelSchema }).strict()
const runSchema = z.object({
  prompt: z.string().trim().min(1).max(100_000),
  mode: z.enum(['build', 'plan', 'persistent', 'fast']),
  provider: providerSchema,
  subagentModel: modelSchema.optional().or(z.literal('')),
  maxSubagents: z.number().int().min(1).max(10),
  reasoning: z.enum(['Low', 'Medium', 'High', 'Extra high', 'Max']),
  systemPrompt: z.string().max(12_000).optional(),
  directory: z.string().max(4096).optional(),
}).strict()

export function validateProvider(input: unknown): Provider {
  const provider = providerSchema.parse(input)
  const url = new URL(provider.baseUrl)
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost')
  if (!['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !isLoopback)) throw new Error('API-адрес должен использовать HTTPS. HTTP разрешён только для localhost.')
  if (url.username || url.password || url.search || url.hash) throw new Error('BASE URL не должен содержать логин, пароль, query или fragment.')
  return { ...provider, baseUrl: url.toString().replace(/\/+$/, '') }
}

export function validateRun(input: unknown): Run {
  const run = runSchema.parse(input)
  return { ...run, provider: validateProvider(run.provider) }
}

const timeoutSignal = (ms: number) => AbortSignal.timeout(ms)
const redactSecrets = (value: string, apiKey = '') => {
  let safe = apiKey ? value.split(apiKey).join('[API key скрыт]') : value
  return safe.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[ключ скрыт]').replace(/\bBearer\s+[A-Za-z0-9._~+/-]{16,}/gi, 'Bearer [ключ скрыт]')
}

export class OpenCodeBridge {
  port = 0
  configPath = ''

  async configureProvider(provider: Provider, models: string[] = [], systemPrompt = '') {
    if (!this.configPath) return
    let config: Record<string, any> = {}
    try { config = JSON.parse(await readFile(this.configPath, 'utf8')) } catch { /* first run */ }
    const names = [...new Set([provider.model, ...models].filter(Boolean).map((name) => name.includes('/') ? name.split('/').slice(1).join('/') : name))]
    config.provider = { ...(config.provider || {}), zorka_api: { name: 'Zorka API', npm: '@ai-sdk/openai-compatible', options: { baseURL: provider.baseUrl, apiKey: '{env:ZORKA_PROVIDER_API_KEY}' }, models: Object.fromEntries(names.map((id) => [id, { name: id }])) } }
    if (systemPrompt.trim()) {
      const promptFile = join(dirname(this.configPath), 'system-prompt.md')
      await writeFile(promptFile, `${systemPrompt.trim()}\n`, { mode: 0o600 })
      if (process.platform !== 'win32') await chmod(promptFile, 0o600)
      config.instructions = [promptFile]
    } else delete config.instructions
    await writeFile(this.configPath, JSON.stringify(config, null, 2), { mode: 0o600 })
  }

  async findPort() {
    return new Promise<number>((resolve, reject) => {
      const server = createServer()
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        const port = typeof address === 'object' && address ? address.port : 0
        server.close(() => resolve(port))
      })
    })
  }

  async models(input: Provider) {
    const provider = validateProvider(input)
    const response = await fetch(`${provider.baseUrl}/models`, { headers: provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}, signal: timeoutSignal(15_000), redirect: 'error' })
    if (!response.ok) throw new Error(`Запрос моделей завершился с HTTP ${response.status}.`)
    const body = await response.text()
    if (body.length > 2_000_000) throw new Error('Ответ со списком моделей слишком большой.')
    const json: unknown = JSON.parse(body)
    const parsed = z.object({ data: z.array(z.object({ id: z.string().max(256) }).passthrough()).max(5000) }).passthrough().safeParse(json)
    if (!parsed.success) throw new Error('Провайдер вернул некорректный список моделей.')
    return parsed.data.data.map((model) => model.id)
  }

  async completion(providerInput: Provider, messages: Array<{ role: string; content: string }>, reasoning: Run['reasoning'], signal?: AbortSignal) {
    const provider = validateProvider(providerInput)
    const response = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST', redirect: 'error', signal: signal || timeoutSignal(120_000),
      headers: { 'Content-Type': 'application/json', ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}) },
      body: JSON.stringify({ model: provider.model, messages, stream: false, reasoning_effort: reasoning.toLowerCase().replace('extra high', 'xhigh') }),
    })
    if (!response.ok) throw new Error(`Запрос к провайдеру завершился с HTTP ${response.status}.`)
    const body = await response.text()
    if (body.length > 8_000_000) throw new Error('Ответ модели слишком большой.')
    const parsed = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().or(z.array(z.unknown())).optional() }).passthrough() }).passthrough()).min(1) }).passthrough().parse(JSON.parse(body))
    const content = parsed.choices[0].message.content
    return typeof content === 'string' ? content : JSON.stringify(content || '')
  }

  runCli(prompt: string, directory: string, model: string | undefined, onChunk: (text: string) => void, readOnly = false, apiKey = '') {
    return new Promise<string>((resolve, reject) => {
      const args = ['run', '--dir', directory]
      if (readOnly) args.push('--agent', 'plan')
      else args.push('--auto')
      if (model) args.push('--model', model.includes('/') ? model : `zorka_api/${model}`)
      args.push(prompt)
      const env = { ...process.env, ...(this.configPath ? { OPENCODE_CONFIG: this.configPath } : {}), ...(apiKey ? { ZORKA_PROVIDER_API_KEY: apiKey } : {}) }
      const child = spawn('opencode', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env, shell: false })
      let output = ''
      let errorTail = ''
      let settled = false
      const finishError = (error: Error) => { if (!settled) { settled = true; clearTimeout(timer); reject(error) } }
      const timer = setTimeout(() => { child.kill(); finishError(new Error('OpenCode превысил лимит времени выполнения.')) }, 15 * 60_000)
      child.stdout.on('data', (chunk: Buffer) => {
        const text = chunk.toString()
        output += text
        if (output.length > 4_000_000) { child.kill(); finishError(new Error('Вывод OpenCode превысил лимит размера.')); return }
        onChunk(text.slice(-16_384))
      })
      child.stderr.on('data', (chunk: Buffer) => { errorTail = redactSecrets(errorTail + chunk.toString(), apiKey).slice(-2000) })
      child.once('error', (error) => finishError(new Error(`Не удалось запустить OpenCode: ${error.message}`)))
      child.once('close', (code) => {
        if (settled) return
        clearTimeout(timer)
        if (code === 0) { settled = true; resolve(redactSecrets(output.trim(), apiKey)) }
        else finishError(new Error(errorTail.trim() || `OpenCode завершился с кодом ${code}.`))
      })
    })
  }

  async work(prompt: string, run: Run, onProgress: (value: any) => void, model?: string) {
    if (!run.directory) throw new Error('Выберите рабочую папку, чтобы OpenCode мог читать и изменять проект.')
    if (!this.port) throw new Error('Локальный сервер OpenCode не подключён.')
    await this.configureProvider(run.provider, [model || run.provider.model], run.systemPrompt)
    onProgress({ status: 'OpenCode', detail: 'Выполняю задачу в рабочей папке' })
    return this.runCli(prompt, run.directory, model || run.provider.model, (text) => onProgress({ status: 'OpenCode', detail: redactSecrets(text, run.provider.apiKey).slice(-180) }), false, run.provider.apiKey)
  }

  async run(run: Run, onProgress: (value: any) => void) {
    if (run.mode === 'plan') {
      onProgress({ status: 'Planning', detail: 'Анализирую проект в read-only режиме' })
      if (run.directory && this.port) {
        await this.configureProvider(run.provider, [], run.systemPrompt)
        return this.runCli(`Проведи read-only анализ проекта и составь пошаговый план. Не изменяй файлы.\n\nЗадача: ${run.prompt}`, run.directory, run.provider.model, () => {}, true, run.provider.apiKey)
      }
      return this.completion(run.provider, [{ role: 'system', content: ['Ты планировщик разработки. Составь пошаговый план и не утверждай, что менял файлы.', run.systemPrompt?.trim()].filter(Boolean).join('\n\n') }, { role: 'user', content: run.prompt }], run.reasoning)
    }
    if (run.mode === 'persistent') {
      let answer = ''
      for (let step = 1; step <= 30; step++) {
        onProgress({ status: 'Persistent', step, detail: `Проверка и итерация ${step} из 30` })
        answer = await this.work(`${run.prompt}\n\nШаг Persistent ${step}/30. После изменений запусти подходящие проверки и исправь обнаруженные ошибки. Контекст предыдущих шагов: ${answer.slice(-5000)}. После полного выполнения и успешных проверок закончи отдельной строкой <done>true</done>.`, run, onProgress)
        if (/<done>\s*true\s*<\/done>/i.test(answer)) return answer
      }
      return `Достигнут лимит Persistent в 30 шагов. Последний вывод OpenCode:\n${answer}`
    }
    if (run.mode === 'fast') {
      if (!run.directory || !this.port) throw new Error('Fast Swarm требует подключённый OpenCode и выбранную рабочую папку.')
      await this.configureProvider(run.provider, [run.provider.model, run.subagentModel || run.provider.model], run.systemPrompt)
      const count = Math.min(10, Math.max(1, run.maxSubagents || 4))
      onProgress({ status: 'Orchestrating', detail: `Разбиваю задачу для ${count} воркеров` })
      const plan = await this.runCli(`Разбей цель на ровно ${count} независимых задач. Верни только JSON-массив строк. Цель: ${run.prompt}`, run.directory, run.provider.model, () => {}, true, run.provider.apiKey)
      let tasks: string[] = []
      try {
        const clean = plan.slice(plan.indexOf('['), plan.lastIndexOf(']') + 1)
        const parsed = z.array(z.string().min(1).max(20_000)).max(count).parse(JSON.parse(clean))
        tasks = parsed
      } catch { tasks = [run.prompt] }
      tasks = tasks.slice(0, count)
      onProgress({ status: 'Workers', total: tasks.length, detail: `Запущено ${tasks.length} воркеров` })
      const results = await Promise.all(tasks.map(async (task, index) => {
        onProgress({ status: 'Worker', worker: index + 1, total: tasks.length, detail: 'Работает' })
        try {
          const output = await this.runCli(`Выполни подзадачу в проекте. Не изменяй файлы, не относящиеся к подзадаче.\n\nПодзадача: ${task}`, run.directory!, run.subagentModel || run.provider.model, () => {}, false, run.provider.apiKey)
          onProgress({ status: 'Worker', worker: index + 1, total: tasks.length, detail: 'Готов' })
          return `Worker ${String(index + 1).padStart(2, '0')}: ${output}`
        } catch (error) { return `Worker ${String(index + 1).padStart(2, '0')} error: ${String(error)}` }
      }))
      onProgress({ status: 'Merge', detail: 'Проверяю общий результат' })
      return this.runCli(`Проведи интеграционную проверку по исходной задаче: ${run.prompt}. Найди конфликты, исправь их и запусти проверки.\n\nОтчёты воркеров:\n${results.join('\n\n')}`, run.directory, run.provider.model, () => {}, false, run.provider.apiKey)
    }
    if (this.port && run.directory) return this.work(run.prompt, run, onProgress)
    onProgress({ status: 'Build', detail: 'Отправляю запрос провайдеру' })
    return this.completion(run.provider, [{ role: 'system', content: ['Ты AI-помощник по разработке. API не имеет доступа к локальной файловой системе, поэтому не утверждай, что изменил файлы.', run.systemPrompt?.trim()].filter(Boolean).join('\n\n') }, { role: 'user', content: run.prompt }], run.reasoning)
  }
}
