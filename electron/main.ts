import { app, BrowserWindow, ipcMain, dialog, safeStorage, session } from 'electron'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, writeFile, mkdir, stat, realpath, rename, chmod } from 'node:fs/promises'
import { z } from 'zod'
import { OpenCodeBridge, validateProvider, validateRun } from './opencode-bridge'

let win: BrowserWindow | null = null
let server: ChildProcess | null = null
let terminal: ChildProcess | null = null
let approvalServer: Server | null = null
let approvalPort = 0
let approvalToken = ''
let selectedDirectory = ''
const bridge = new OpenCodeBridge()
const configFile = () => join(app.getPath('userData'), 'zorka.json')
let configWriteQueue: Promise<void> = Promise.resolve()

const defaultConfig = () => ({ provider: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' }, mode: 'build', reasoning: 'High', systemPrompt: '', maxSubagents: 4, subagentModel: '', folder: '', chats: [] })
const sealedConfig = z.object({ version: z.literal(1), data: z.string().max(2_000_000) })

function storageIsSecure() {
  if (!safeStorage.isEncryptionAvailable()) return false
  return process.platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend())
}

async function readConfig() {
  try {
    const parsed: unknown = JSON.parse(await readFile(configFile(), 'utf8'))
    const sealed = sealedConfig.safeParse(parsed)
    if (sealed.success && storageIsSecure()) {
      const data = JSON.parse(safeStorage.decryptString(Buffer.from(sealed.data.data, 'base64')))
      if (data && typeof data === 'object') {
        selectedDirectory = typeof data.folder === 'string' && data.folder ? await validateDirectory(data.folder) : ''
        data.folder = selectedDirectory
        return data
      }
    }
    // Migrate the previous plaintext settings file into OS-backed encryption.
    if (parsed && typeof parsed === 'object' && 'provider' in parsed) {
      const legacy = parsed as ReturnType<typeof defaultConfig>
      selectedDirectory = typeof legacy.folder === 'string' && legacy.folder ? await validateDirectory(legacy.folder) : ''
      legacy.folder = selectedDirectory
      if (legacy.provider?.apiKey && storageIsSecure()) await saveConfig(legacy)
      else if (legacy.provider?.apiKey) { legacy.provider.apiKey = ''; await saveConfig(legacy) }
      return legacy
    }
  } catch { /* missing or invalid config uses defaults */ }
  return defaultConfig()
}

async function saveConfig(input: unknown) {
  const configSchema = z.object({
    provider: z.object({ baseUrl: z.string().max(2048), apiKey: z.string().max(4096), model: z.string().min(1).max(256) }),
    mode: z.enum(['build', 'plan', 'persistent', 'fast']).default('build'),
    reasoning: z.enum(['Low', 'Medium', 'High', 'Extra high', 'Max']).default('High'),
    systemPrompt: z.string().max(12_000).default(''),
    maxSubagents: z.number().int().min(1).max(10).default(4),
    subagentModel: z.string().max(256).default(''),
    folder: z.string().max(4096).default(''),
    chats: z.array(z.unknown()).max(1000).default([]),
  }).strict()
  const config = configSchema.parse(input)
  validateProvider(config.provider)
  if (config.provider.apiKey && !storageIsSecure()) throw new Error('Безопасное системное хранилище недоступно. Настройте Keychain/Secret Service, чтобы сохранить API-ключ.')
  if (config.folder) {
    const canonical = await validateDirectory(config.folder)
    if (!selectedDirectory || canonical !== selectedDirectory) throw new Error('Сначала выберите рабочую папку через системный диалог.')
    config.folder = canonical
  }
  const data = JSON.stringify(config)
  const content = storageIsSecure()
    ? JSON.stringify({ version: 1, data: safeStorage.encryptString(data).toString('base64') })
    : JSON.stringify({ ...config, provider: { ...config.provider, apiKey: '' } })
  await mkdir(app.getPath('userData'), { recursive: true, mode: 0o700 })
  const write = configWriteQueue.catch(() => {}).then(async () => {
    const target = configFile()
    const temporary = `${target}.${process.pid}.tmp`
    await writeFile(temporary, content, { mode: 0o600 })
    if (process.platform !== 'win32') await chmod(temporary, 0o600)
    await rename(temporary, target)
  })
  configWriteQueue = write
  await write
  return true
}

async function validateDirectory(value: unknown) {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('Некорректная рабочая папка.')
  const canonical = await realpath(resolve(value))
  if (!(await stat(canonical)).isDirectory()) throw new Error('Рабочий путь должен быть папкой.')
  return canonical
}

function assertTrustedSender(event: Electron.IpcMainInvokeEvent) {
  if (event.sender !== win?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('IPC вызван из недоверенного окна.')
  const url = new URL(event.senderFrame.url)
  const devUrl = process.env.ELECTRON_RENDERER_URL
  const rendererFile = pathToFileURL(join(__dirname, '../renderer/index.html')).href
  const trusted = url.href === rendererFile || (devUrl && url.origin === new URL(devUrl).origin)
  if (!trusted) throw new Error('IPC вызван из недоверенного источника.')
}

async function startOpenCode() {
  await startApprovalServer()
  const computerTools = join(app.getPath('userData'), 'zorka-computer-tools.json')
  await writeFile(computerTools, JSON.stringify({ mcp: { servers: { 'zorka-computer': { type: 'local', command: [process.execPath, join(__dirname, 'computer-mcp.js')], environment: { ELECTRON_RUN_AS_NODE: '1', ZORKA_PROVIDER_API_KEY: '', ZORKA_APPROVAL_PORT: String(approvalPort), ZORKA_APPROVAL_TOKEN: approvalToken } } } } }, null, 2), { mode: 0o600 })
  if (process.platform !== 'win32') await chmod(computerTools, 0o600)
  bridge.configPath = computerTools
  if (server && server.exitCode === null) return { ready: true, port: bridge.port }
  const port = await bridge.findPort()
  server = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', String(port)], { stdio: 'ignore', windowsHide: true, shell: false })
  server.once('error', () => { server = null })
  bridge.port = port
  for (let i = 0; i < 40; i++) {
    try { const response = await fetch(`http://127.0.0.1:${port}/global/health`, { signal: AbortSignal.timeout(750) }); if (response.ok) return { ready: true, port } } catch { /* wait for startup */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250))
  }
  return { ready: false, port }
}

async function startApprovalServer() {
  if (approvalServer?.listening) return
  approvalToken = randomBytes(32).toString('hex')
  approvalServer = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/approve' || request.socket.remoteAddress !== '127.0.0.1' && request.socket.remoteAddress !== '::1') {
      response.writeHead(404).end()
      return
    }
    const supplied = request.headers.authorization?.replace(/^Bearer\s+/i, '') || ''
    const expected = Buffer.from(approvalToken)
    const actual = Buffer.from(supplied)
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      response.writeHead(403).end()
      return
    }
    let body = ''
    for await (const chunk of request) {
      body += chunk.toString()
      if (body.length > 8192) { response.writeHead(413).end(); request.destroy(); return }
    }
    let action: { tool?: string; value?: string }
    try { action = JSON.parse(body) } catch { response.writeHead(400).end(); return }
    if (!['powershell', 'computer_launch_app'].includes(action.tool || '') || typeof action.value !== 'string' || !action.value.trim()) {
      response.writeHead(400).end()
      return
    }
    if (!win || win.isDestroyed()) { response.writeHead(403).end(); return }
    const shownValue = action.value.length > 2200 ? `${action.value.slice(0, 2200)}\n… (обрезано)` : action.value
    try {
      const result = await dialog.showMessageBox(win, {
        type: 'warning', title: 'Подтвердите действие агента',
        message: action.tool === 'powershell' ? 'OpenCode запрашивает запуск команды PowerShell.' : 'OpenCode запрашивает запуск программы или открытие пути.',
        detail: shownValue,
        buttons: ['Отмена', 'Разрешить один раз'], defaultId: 0, cancelId: 0, noLink: true,
      })
      response.writeHead(result.response === 1 ? 204 : 403).end()
    } catch {
      if (!response.headersSent) response.writeHead(500).end()
    }
  })
  await new Promise<void>((resolveListen, rejectListen) => {
    approvalServer!.once('error', rejectListen)
    approvalServer!.listen(0, '127.0.0.1', () => {
      approvalServer!.off('error', rejectListen)
      approvalPort = (approvalServer!.address() as import('node:net').AddressInfo).port
      resolveListen()
    })
  })
}

function startTerminal(cwd?: string) {
  if (terminal && terminal.exitCode === null) return { ready: true, shell: process.platform === 'win32' ? 'PowerShell' : 'Shell' }
  const command = process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/bash'
  terminal = spawn(command, process.platform === 'win32' ? ['-NoLogo', '-NoProfile', '-NoExit'] : ['-i'], {
    cwd: cwd || app.getPath('home'), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false,
  })
  terminal.stdout?.on('data', (data) => win?.webContents.send('terminal:data', data.toString().slice(0, 16_384)))
  terminal.stderr?.on('data', (data) => win?.webContents.send('terminal:data', data.toString().slice(0, 16_384)))
  terminal.once('exit', () => { terminal = null; win?.webContents.send('terminal:data', '\n[Терминал завершён]\n') })
  return { ready: true, shell: process.platform === 'win32' ? 'PowerShell' : 'Shell' }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 920, minWidth: 980, minHeight: 680, backgroundColor: '#09090B', title: 'Zorka Workspace',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    const target = new URL(url)
    const rendererFile = pathToFileURL(join(__dirname, '../renderer/index.html')).href
    const devUrl = process.env.ELECTRON_RENDERER_URL
    const trusted = target.href === rendererFile || (devUrl && target.origin === new URL(devUrl).origin)
    if (!trusted) event.preventDefault()
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  if (!process.env.ELECTRON_RENDERER_URL) session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== 'mainFrame') return callback({})
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'"] } })
  })
  createWindow()
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow() })
})
app.on('before-quit', () => { if (server && server.exitCode === null) server.kill(); if (terminal && terminal.exitCode === null) terminal.kill(); approvalServer?.close(); approvalToken = '' })

function register(channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) {
  ipcMain.handle(channel, (event, ...args) => { assertTrustedSender(event); return handler(event, ...args) })
}
register('config:get', readConfig)
register('config:save', (_, value) => saveConfig(value))
register('folder:pick', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
  if (result.canceled || !result.filePaths[0]) return null
  selectedDirectory = await validateDirectory(result.filePaths[0])
  return selectedDirectory
})
register('opencode:connect', startOpenCode)
register('agent:run', async (event, input) => {
  const payload = validateRun(input)
  if (payload.directory) {
    payload.directory = await validateDirectory(payload.directory)
    if (payload.directory !== selectedDirectory) throw new Error('Рабочую папку нужно выбрать через системный диалог приложения.')
  }
  return bridge.run(payload, (progress) => { if (!event.sender.isDestroyed()) event.sender.send('agent:progress', progress) })
})
register('models:list', async (_, provider) => bridge.models(validateProvider(provider)))
register('terminal:start', async (_, cwd) => startTerminal(cwd ? await validateDirectory(cwd) : selectedDirectory || app.getPath('home')))
register('terminal:write', (_, value) => {
  if (typeof value !== 'string' || value.length > 16_384) throw new Error('Слишком длинная команда терминала.')
  if (!terminal || terminal.exitCode !== null) startTerminal(selectedDirectory || app.getPath('home'))
  if (!terminal?.stdin?.write(value)) return false
  return true
})
register('terminal:close', () => { terminal?.kill(); terminal = null; return true })
