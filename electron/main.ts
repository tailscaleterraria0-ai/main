import { app, BrowserWindow, ipcMain, dialog } from 'electron'
import { join } from 'node:path'
import { spawn, ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { OpenCodeBridge } from './opencode-bridge'
let win: BrowserWindow | null = null
let server: ChildProcess | null = null
let bridge = new OpenCodeBridge()
let terminal: ChildProcess | null = null
const configFile = () => join(app.getPath('userData'), 'zorka.json')
let configWriteQueue:Promise<void>=Promise.resolve()
async function readConfig(){try{return JSON.parse(await readFile(configFile(),'utf8'))}catch{return {provider:{baseUrl:'https://api.openai.com/v1',apiKey:'',model:'gpt-4o-mini'},mode:'build',reasoning:'High',maxSubagents:4,chats:[]}}}
async function saveConfig(v:any){await mkdir(app.getPath('userData'),{recursive:true});const content=JSON.stringify(v,null,2);const write=configWriteQueue.catch(()=>{}).then(()=>writeFile(configFile(),content));configWriteQueue=write;await write;return true}
async function startOpenCode(){
 const computerTools=join(app.getPath('userData'),'zorka-computer-tools.json')
 await writeFile(computerTools,JSON.stringify({mcp:{servers:{'zorka-computer':{type:'local',command:[process.execPath,join(__dirname,'computer-mcp.js')],environment:{ELECTRON_RUN_AS_NODE:'1'}}}}},null,2))
 bridge.configPath=computerTools
 if(server && !server.killed)return {ready:true,port:bridge.port}
 const port=await bridge.findPort()
 server=spawn('opencode',['serve','--hostname','127.0.0.1','--port',String(port)],{stdio:'ignore',windowsHide:true})
 bridge.port=port
 for(let i=0;i<30;i++){try{const r=await fetch(`http://127.0.0.1:${port}/global/health`);if(r.ok)return {ready:true,port}}catch{} await new Promise(r=>setTimeout(r,250))}
 return {ready:false,port}
}
function createWindow(){win=new BrowserWindow({width:1400,height:920,minWidth:980,minHeight:680,backgroundColor:'#09090B',title:'Zorka Workspace',webPreferences:{preload:join(__dirname,'../preload/index.js'),contextIsolation:true,nodeIntegration:false}});if(process.env.ELECTRON_RENDERER_URL)win.loadURL(process.env.ELECTRON_RENDERER_URL);else win.loadFile(join(__dirname,'../renderer/index.html'))}
function startTerminal(cwd?:string){
 if(terminal&&!terminal.killed)return {ready:true,shell:process.platform==='win32'?'PowerShell':'Shell'}
 const command=process.platform==='win32'?'powershell.exe':process.env.SHELL||'/bin/bash'
 terminal=spawn(command,process.platform==='win32'?['-NoLogo','-NoProfile','-NoExit']:['-i'],{cwd:cwd||app.getPath('home'),stdio:['pipe','pipe','pipe'],windowsHide:true,env:process.env})
 terminal.stdout?.on('data',data=>win?.webContents.send('terminal:data',data.toString()))
 terminal.stderr?.on('data',data=>win?.webContents.send('terminal:data',data.toString()))
 terminal.once('exit',()=>{terminal=null;win?.webContents.send('terminal:data','\n[Терминал завершён]\n')})
 return {ready:true,shell:process.platform==='win32'?'PowerShell':'Shell'}
}
app.whenReady().then(()=>{createWindow();app.on('activate',()=>{if(!BrowserWindow.getAllWindows().length)createWindow()})})
app.on('before-quit',()=>{if(server&&!server.killed)server.kill();if(terminal&&!terminal.killed)terminal.kill()})
ipcMain.handle('config:get',readConfig);ipcMain.handle('config:save',(_,v)=>saveConfig(v));ipcMain.handle('folder:pick',async()=>{const r=await dialog.showOpenDialog({properties:['openDirectory']});return r.canceled?null:r.filePaths[0]})
ipcMain.handle('opencode:connect',startOpenCode)
ipcMain.handle('agent:run',async(event,payload)=>bridge.run(payload,(progress)=>event.sender.send('agent:progress',progress)))
ipcMain.handle('models:list',(_,provider)=>bridge.models(provider))
ipcMain.handle('terminal:start',(_,cwd)=>startTerminal(cwd))
ipcMain.handle('terminal:write',(_,value:string)=>{if(!terminal||terminal.killed)startTerminal();terminal?.stdin?.write(value);return true})
ipcMain.handle('terminal:close',()=>{terminal?.kill();terminal=null;return true})
