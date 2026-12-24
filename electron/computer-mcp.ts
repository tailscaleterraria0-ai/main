import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { spawn } from 'node:child_process'

const server = new McpServer({ name: 'zorka-computer-tools', version: '1.0.0' })
const isWindows = process.platform === 'win32'

async function requestApproval(tool: 'powershell' | 'computer_launch_app', value: string) {
  const port = Number(process.env.ZORKA_APPROVAL_PORT)
  const token = process.env.ZORKA_APPROVAL_TOKEN
  if (!Number.isInteger(port) || port < 1 || port > 65_535 || !token) return false
  try {
    const response = await fetch(`http://127.0.0.1:${port}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool, value: value.slice(0, 8000) }),
      signal: AbortSignal.timeout(10 * 60_000),
    })
    return response.status === 204
  } catch { return false }
}

function powershell(script: string, timeout = 30_000): Promise<{ stdout: string; stderr: string }> {
  if (!isWindows) return Promise.reject(new Error('Этот инструмент работает на Windows. На Linux используйте встроенный терминал.'))
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, shell: false })
    let stdout = '', stderr = ''
    let settled = false
    const fail = (error: Error) => { if (!settled) { settled = true; clearTimeout(timer); reject(error) } }
    const timer = setTimeout(() => { child.kill(); fail(new Error(`Превышено время выполнения (${timeout / 1000} с)`)) }, timeout)
    child.stdout.on('data', chunk => { stdout += chunk.toString(); if (stdout.length > 2_000_000) { child.kill(); fail(new Error('Вывод PowerShell превысил лимит размера.')) } })
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16_000) })
    child.once('error', error => fail(error))
    child.once('close', code => { if (settled) return; clearTimeout(timer); code === 0 ? resolve({ stdout: stdout.trim(), stderr: stderr.trim() }) : fail(new Error(stderr.trim() || `PowerShell завершился с кодом ${code}`)) })
  })
}

const screenApi = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class ZorkaUser32 { [DllImport("user32.dll")] public static extern bool SetCursorPos(int X,int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,uint d,UIntPtr e); [DllImport("user32.dll")] public static extern void keybd_event(byte v,byte s,uint f,UIntPtr e); }'`
server.registerTool('powershell', { description: 'Run a PowerShell command on the Windows computer. Has the current user permissions and can access files, processes, network, and installed tools. Use only for the user request.', inputSchema: { command: z.string().describe('PowerShell command to execute'), timeout_seconds: z.number().int().min(1).max(300).optional() } }, async ({ command, timeout_seconds }) => {
  try {
    if (!await requestApproval('powershell', command)) return { isError: true, content: [{ type: 'text', text: 'Пользователь не разрешил запуск PowerShell.' }] }
    const result = await powershell(command, (timeout_seconds || 30) * 1000)
    return { content: [{ type: 'text', text: [result.stdout, result.stderr && `stderr:\n${result.stderr}`].filter(Boolean).join('\n') || '(команда выполнена без вывода)' }] }
  }
  catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
})
server.registerTool('computer_screenshot', { description: 'Capture the current Windows desktop and return it as an image.', inputSchema: {} }, async () => {
  try { const { stdout } = await powershell(`${screenApi}; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap($b.Width,$b.Height); $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $m=New-Object System.IO.MemoryStream; $bmp.Save($m,[System.Drawing.Imaging.ImageFormat]::Png); [Convert]::ToBase64String($m.ToArray()); $g.Dispose(); $bmp.Dispose(); $m.Dispose()`, 20_000); return { content: [{ type: 'image', data: stdout, mimeType: 'image/png' }] } }
  catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
})
server.registerTool('computer_click', { description: 'Move the Windows mouse to screen coordinates and click. Get coordinates from computer_screenshot.', inputSchema: { x: z.number().int().min(0), y: z.number().int().min(0), button: z.enum(['left', 'right', 'double']).optional() } }, async ({ x, y, button }) => {
  try { const flags = button === 'right' ? 0x0008 : 0x0002, up = button === 'right' ? 0x0010 : 0x0004; await powershell(`${screenApi}; [ZorkaUser32]::SetCursorPos(${x},${y}) | Out-Null; Start-Sleep -Milliseconds 80; [ZorkaUser32]::mouse_event(${flags},0,0,0,[UIntPtr]::Zero); [ZorkaUser32]::mouse_event(${up},0,0,0,[UIntPtr]::Zero); ${button === 'double' ? 'Start-Sleep -Milliseconds 90; [ZorkaUser32]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [ZorkaUser32]::mouse_event(4,0,0,0,[UIntPtr]::Zero)' : ''}`); return { content: [{ type: 'text', text: `Нажатие ${button || 'left'} в ${x}, ${y}` }] } }
  catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
})
server.registerTool('computer_type', { description: 'Type text into the currently focused Windows application.', inputSchema: { text: z.string() } }, async ({ text }) => {
  try { const encoded = Buffer.from(text, 'utf16le').toString('base64'); await powershell(`${screenApi}; $text=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded}')); [System.Windows.Forms.SendKeys]::SendWait($text.Replace('{','{{').Replace('}','}}').Replace('+','{+}').Replace('^','{^}').Replace('%','{%}').Replace('~','{~}'))`); return { content: [{ type: 'text', text: 'Текст введён в активное окно.' }] } }
  catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
})
server.registerTool('computer_key', { description: 'Send a key to the active Windows application. Examples: ENTER, ESC, CTRL+L, ALT+TAB, WIN+R.', inputSchema: { key: z.string().min(1) } }, async ({ key }) => {
  try { const keys = key.split('+').map(part => ({ CTRL: '^', CONTROL: '^', ALT: '%', SHIFT: '+', WIN: '#', WINDOWS: '#' }[part.toUpperCase()] || part)).join(''); await powershell(`${screenApi}; [System.Windows.Forms.SendKeys]::SendWait('${keys.replace(/'/g, "''")}')`); return { content: [{ type: 'text', text: `Отправлена клавиша ${key}` }] } }
  catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
})
server.registerTool('computer_scroll', { description: 'Scroll at screen coordinates in the active Windows application.', inputSchema: { x: z.number().int().min(0), y: z.number().int().min(0), direction: z.enum(['up', 'down']), clicks: z.number().int().min(1).max(20).optional() } }, async ({ x, y, direction, clicks }) => {
  try { const amount = (clicks || 3) * (direction === 'up' ? 120 : -120); await powershell(`${screenApi}; [ZorkaUser32]::SetCursorPos(${x},${y}) | Out-Null; [ZorkaUser32]::mouse_event(0x0800,0,0,${amount},[UIntPtr]::Zero)`); return { content: [{ type: 'text', text: `Прокрутка ${direction} в ${x}, ${y}` }] } }
  catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
})
server.registerTool('computer_active_window', { description: 'Get the title and process name of the active Windows window.', inputSchema: {} }, async () => {
  try { const { stdout } = await powershell(`Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices; public static class ZorkaWindow { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n); }'; $h=[ZorkaWindow]::GetForegroundWindow(); $s=New-Object System.Text.StringBuilder 512; [void][ZorkaWindow]::GetWindowText($h,$s,$s.Capacity); $p=Get-Process | Where-Object MainWindowHandle -eq $h | Select-Object -First 1; "Title: $($s.ToString())"; "Process: $($p.ProcessName)"`); return { content: [{ type: 'text', text: stdout || 'Активное окно не найдено.' }] } }
  catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
})
server.registerTool('computer_launch_app', { description: 'Launch a Windows application or open a file, folder, or URL.', inputSchema: { target: z.string().min(1).describe('Application name, executable path, URL, or file/folder path') } }, async ({ target }) => {
  try {
    if (!await requestApproval('computer_launch_app', target)) return { isError: true, content: [{ type: 'text', text: 'Пользователь не разрешил запуск приложения.' }] }
    const encoded = Buffer.from(target, 'utf16le').toString('base64')
    const { stdout } = await powershell(`$target=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded}')); Start-Process -FilePath $target; "Запущено: $target"`)
    return { content: [{ type: 'text', text: stdout }] }
  }
  catch (error) { return { isError: true, content: [{ type: 'text', text: String(error) }] } }
})

void server.connect(new StdioServerTransport())
