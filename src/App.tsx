import { useEffect, useRef, useState } from 'react'
import { Activity, ArrowUp, Check, ChevronDown, Command, Folder, FolderOpen, MessageSquareText, MoreHorizontal, PanelLeftClose, Plus, Search, Settings, SlidersHorizontal, Sparkles, Square, Terminal, Workflow, X } from 'lucide-react'
import PixelSparkleMatrix from './components/PixelSparkleMatrix'
import ReasoningSlider from './components/ReasoningSlider'
import ModelIcon from './components/ModelIcon'

type Mode = 'build' | 'plan' | 'persistent' | 'fast'
type Popover = 'model' | 'system' | null
type Message = { role: 'user' | 'assistant'; text: string }
const modes: { id: Mode; label: string; hint: string }[] = [
  { id: 'build', label: 'Build', hint: 'Редактирование и выполнение' },
  { id: 'plan', label: 'Plan', hint: 'Анализ и план действий' },
  { id: 'persistent', label: 'Persistent', hint: 'Цикл до 30 итераций' },
  { id: 'fast', label: 'Fast Swarm', hint: 'Параллельные воркеры' },
]

const redact = (value: unknown) => String(value).replace(/sk-[A-Za-z0-9_-]{6,}/g, '[ключ скрыт]')

export default function App() {
  const [cfg, setCfg] = useState<any>({ provider: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' }, mode: 'build', reasoning: 'High', systemPrompt: '', maxSubagents: 4, subagentModel: '', chats: [] })
  const [mode, setMode] = useState<Mode>('build')
  const [folder, setFolder] = useState('')
  const [text, setText] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('Idle · отдыхает')
  const [opStatus, setOpStatus] = useState('Проверяется')
  const [settings, setSettings] = useState(false)
  const [popover, setPopover] = useState<Popover>(null)
  const [models, setModels] = useState<string[]>([])
  const [progress, setProgress] = useState('')
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [terminalText, setTerminalText] = useState('')
  const [terminalInput, setTerminalInput] = useState('')
  const terminalEnd = useRef<HTMLDivElement>(null)
  const [search, setSearch] = useState('')
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    const connect = () => window.zorka.connectOpenCode().then((result) => {
      if (alive) setOpStatus(result.ready ? 'OpenCode Ready' : `OpenCode недоступен · порт ${result.port}`)
    }).catch(() => alive && setOpStatus('OpenCode недоступен'))
    window.zorka.getConfig().then((value) => { setCfg(value); setMode(value.mode || 'build'); setFolder(value.folder || '') })
    connect()
    const retry = setInterval(connect, 4000)
    const unsubscribe = window.zorka.onProgress((value) => {
      setProgress(value.detail || value.status || '')
      setStatus(value.status === 'Worker' ? `Fast Swarm · ${value.worker}/${value.total}` : value.status || 'Работает')
    })
    const unsubscribeTerminal = window.zorka.onTerminalData((value) => setTerminalText((current) => (current + value).slice(-50000)))
    return () => { alive = false; clearInterval(retry); unsubscribe(); unsubscribeTerminal() }
  }, [])

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, progress])
  useEffect(() => { terminalEnd.current?.scrollIntoView({ behavior: 'smooth' }) }, [terminalText])

  const update = (patch: any) => {
    const next = { ...cfg, ...patch }
    setCfg(next)
    window.zorka.saveConfig(next).catch((error) => setOpStatus(`Настройки не сохранены · ${redact(error)}`))
  }
  const updateProvider = (patch: any) => update({ provider: { ...cfg.provider, ...patch } })
  const chooseFolder = async () => { const selected = await window.zorka.pickFolder(); if (selected) { setFolder(selected); update({ folder: selected }) } }
  const selectMode = (next: Mode) => { setMode(next); update({ mode: next }); setPopover(null) }
  const loadModels = async () => { try { setModels(await window.zorka.models(cfg.provider)) } catch (error) { setModels([redact(error)]) } }
  const submit = async () => {
    if (!text.trim() || busy) return
    const prompt = text.trim()
    setText('')
    setMessages((current) => [...current, { role: 'user', text: prompt }])
    setBusy(true); setStatus('Работает'); setProgress('Запускаю агента')
    try {
      const answer = await window.zorka.run({ prompt, mode, provider: cfg.provider, subagentModel: cfg.subagentModel, maxSubagents: cfg.maxSubagents, reasoning: cfg.reasoning, systemPrompt: cfg.systemPrompt || '', directory: folder || cfg.folder })
      setMessages((current) => [...current, { role: 'assistant', text: answer }])
    } catch (error) {
      setMessages((current) => [...current, { role: 'assistant', text: `Ошибка: ${redact(error)}` }])
    } finally { setBusy(false); setStatus('Idle · отдыхает'); setProgress('') }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') { event.preventDefault(); setMessages([]); setMode('build') }
      if (event.shiftKey && event.key === 'Tab') { event.preventDefault(); const index = modes.findIndex((item) => item.id === mode); selectMode(modes[(index + 1) % modes.length].id) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode])

  const starter = messages.length === 0
  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><div className="brandMark">Z</div><span>Zorka</span><button className="iconBtn sideCollapse"><PanelLeftClose size={16} /></button></div>
      <button className="newChat" onClick={() => setMessages([])}><Plus size={16} /> Новый чат <kbd>⌘ N</kbd></button>
      <div className="searchBox"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Поиск чатов" /><kbd>⌘ K</kbd></div>
      <div className="chatLabel">РАБОЧЕЕ ПРОСТРАНСТВО</div><div className="emptyChats">{search ? 'Ничего не найдено' : 'Чаты появятся здесь'}</div>
      <div className="sideBottom">
        <div className="agentStatus"><div className="statusOrb"><Activity size={14} /></div><div><div className="ccTitle">Zorka Agent</div><div className="ccStatus">{status}</div></div><span className="statusPulse" /></div>
        <div className="modelFoot" onClick={() => setSettings(true)}><div className="modelGlyph"><ModelIcon model={cfg.provider.model} size={17} /></div><div className="modelFootText"><b>{cfg.provider.model}</b><small>{cfg.provider.baseUrl?.replace(/^https?:\/\//, '')}</small></div><Settings size={15} /></div>
      </div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="crumb">{folder ? <><Folder size={15} /><span>{folder.split('/').pop()}</span></> : 'Локальное рабочее пространство'}<button onClick={chooseFolder} className="iconBtn" title="Выбрать папку"><FolderOpen size={15} /></button></div><div className="topRight"><span className={`opDot ${opStatus.includes('Ready') ? 'online' : ''}`} /><span className="opStatus">{opStatus}</span><button className={`terminalToggle ${terminalOpen?'active':''}`} onClick={async()=>{const next=!terminalOpen;setTerminalOpen(next);if(next)await window.zorka.startTerminal(folder||cfg.folder)}}><Terminal size={14}/><span>Консоль</span></button><button className="iconBtn"><MoreHorizontal size={17} /></button></div></header>
      {starter ? <section className="welcome"><div className="welcomeCenter"><div className="heroSpark"><PixelSparkleMatrix size={104} /></div><h1>What are we building?</h1><p>Тихое пространство для больших изменений.</p><button className="folderInline" onClick={chooseFolder}><Folder size={14} />{folder || 'Выберите рабочую папку'}<ChevronDown size={14} /></button><div className="suggestions"><button onClick={() => setText('Объясни структуру этого проекта')}><Terminal size={17} /><span>Объяснить структуру проекта</span></button><button onClick={() => setText('Найди и исправь ошибку в проекте')}><Activity size={17} /><span>Найти и исправить ошибку</span></button><button onClick={() => setText('Добавь новую функцию в проект')}><Sparkles size={17} /><span>Добавить новую функцию</span></button><button onClick={() => setText('Проведи ревью текущих изменений')}><Workflow size={17} /><span>Провести ревью изменений</span></button></div></div><Composer {...{ text, setText, submit, busy, mode, selectMode, cfg, popover, setPopover, update, loadModels, models, setModels, setSettings }} /></section> : <><section className="conversation">{messages.map((message, index) => <div key={index} className={`message ${message.role}`}>{message.role === 'assistant' && <div className="runline"><PixelSparkleMatrix size={22} /><span>{busy ? `${status} · ${progress || 'Генерация ответа'}` : 'Готово'}</span></div>}<div className="bubble">{message.text}</div></div>)}{busy && <div className="loading"><PixelSparkleMatrix size={44} /><span>{progress || 'Генерация ответа…'}</span></div>}<div ref={endRef} /></section><div className="composerWrap"><Composer {...{ text, setText, submit, busy, mode, selectMode, cfg, popover, setPopover, update, loadModels, models, setModels, setSettings }} /></div></>}
    </main>
    {terminalOpen && <section className="terminalPanel"><header><div><Terminal size={14}/><b>{navigator.platform.toLowerCase().includes('win')?'PowerShell':'Shell'}</b><span>· доступ к рабочей папке и системе</span></div><button className="iconBtn" onClick={()=>setTerminalOpen(false)}><X size={15}/></button></header><pre className="terminalOutput">{terminalText || 'Консоль готова. Команды выполняются от имени пользователя ОС.\n'}<div ref={terminalEnd}/></pre><form className="terminalCommand" onSubmit={event=>{event.preventDefault();if(terminalInput){window.zorka.writeTerminal(terminalInput+'\n');setTerminalInput('')}}}><span>›</span><input aria-label="Команда терминала" autoFocus value={terminalInput} onChange={event=>setTerminalInput(event.target.value)} placeholder="Введите команду…" /></form></section>}
    {settings && <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSettings(false) }}><section className="settings"><header><div><span className="settingsEyebrow">ZORKA WORKSPACE</span><h2>Настройки</h2></div><button className="iconBtn" onClick={() => setSettings(false)}><X size={18} /></button></header><nav><div className="settingsNav active"><SlidersHorizontal size={15} /> Провайдеры</div><div className="settingsNav"><Workflow size={15} /> Режимы агента</div></nav><div className="settingsBody"><h3>OpenAI-compatible API</h3><p>Подключите OpenAI, OpenRouter, Ollama или собственный шлюз.</p><label>BASE URL<input value={cfg.provider.baseUrl} onChange={(event) => updateProvider({ baseUrl: event.target.value })} placeholder="https://api.example.com/v1" /></label><label>API KEY<input type="password" value={cfg.provider.apiKey} onChange={(event) => updateProvider({ apiKey: event.target.value })} placeholder="sk-…" /></label><label>Основная модель<div className="inlineInput modelInput"><ModelIcon model={cfg.provider.model} size={16} /><input value={cfg.provider.model} onChange={(event) => updateProvider({ model: event.target.value })} /><button onClick={loadModels}>Найти модели</button></div></label>{models.length > 0 && <div className="modelList">{models.map((model) => <button key={model} onClick={() => { updateProvider({ model }); setModels([]) }}>{model}</button>)}</div>}<h3 className="sectionGap">Режимы агента</h3><div className="modeList">{modes.map((item) => <button key={item.id} onClick={() => selectMode(item.id)} className={mode === item.id ? 'chosen' : ''}><span className={`modeDot ${item.id}`} /><span><b>{item.label}</b><small>{item.hint}</small></span>{mode === item.id && <Check size={15} />}</button>)}</div><ReasoningSlider value={cfg.reasoning || 'High'} onChange={(value) => update({ reasoning: value })} /><label>Модель субагентов<div className="inlineInput modelInput"><ModelIcon model={cfg.subagentModel || cfg.provider.model} size={16} /><input value={cfg.subagentModel || ''} onChange={(event) => update({ subagentModel: event.target.value })} placeholder={`Наследует ${cfg.provider.model}`} /><button onClick={loadModels}>Выбрать</button></div></label><label>Лимит Fast Swarm <span className="stepper"><button onClick={() => update({ maxSubagents: Math.max(1, (cfg.maxSubagents || 4) - 1) })}>−</button>{cfg.maxSubagents || 4}<button onClick={() => update({ maxSubagents: Math.min(10, (cfg.maxSubagents || 4) + 1) })}>+</button></span></label><div className="presets">{[2, 4, 6, 8, 10].map((number) => <button key={number} className={(cfg.maxSubagents || 4) === number ? 'active' : ''} onClick={() => update({ maxSubagents: number })}>{number}</button>)}</div><button className="settingsFolder" onClick={chooseFolder}><FolderOpen size={15} /> Рабочая папка <span>{folder || 'Выбрать'}</span></button></div></section></div>}
  </div>
}

type ComposerProps = { text: string; setText: (value: string) => void; submit: () => void; busy: boolean; mode: Mode; selectMode: (value: Mode) => void; cfg: any; popover: Popover; setPopover: (value: Popover) => void; update: (value: any) => void; loadModels: () => void; models: string[]; setModels: (value: string[]) => void; setSettings: (value: boolean) => void }
function Composer({ text, setText, submit, busy, mode, selectMode, cfg, popover, setPopover, update, loadModels, models, setModels, setSettings }: ComposerProps) {
  return <div className="composer"><textarea value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit() } }} placeholder="Спросите что-нибудь о коде…" rows={2} /><div className="composerTools"><div className="composeLeft"><div className="modeSelect"><button onClick={() => { const index = modes.findIndex((item) => item.id === mode); selectMode(modes[(index + 1) % modes.length].id) }}><span className={`modeDot ${mode}`} />{modes.find((item) => item.id === mode)?.label}<ChevronDown size={13} /></button><kbd>⇧ Tab</kbd></div><button className={`modelSelect ${popover === 'model' ? 'active' : ''}`} onClick={() => setPopover(popover === 'model' ? null : 'model')}><ModelIcon model={cfg.provider.model} size={14} />{cfg.provider.model}<ChevronDown size={13} /></button><button className={`reasonQuick ${popover === 'model' ? 'active' : ''}`} onClick={() => setPopover(popover === 'model' ? null : 'model')}><span className="reasonIcon">R</span>{cfg.reasoning || 'High'}</button><button className={`systemPromptSelect ${popover === 'system' ? 'active' : ''} ${cfg.systemPrompt?.trim() ? 'configured' : ''}`} title="System prompt" onClick={() => setPopover(popover === 'system' ? null : 'system')}><MessageSquareText size={13}/><span>System prompt</span><i/></button></div><button className="sendBtn" disabled={!text.trim() || busy} onClick={submit}>{busy ? <Square size={14} fill="currentColor" /> : <ArrowUp size={18} />}</button></div>{popover === 'model' && <div className="modelPopover unifiedPopover"><div className="popoverHead"><div><span className="popoverEyebrow">ZORKA SELECTOR</span><b>Модель и Reasoning</b></div><button onClick={() => setSettings(true)}><Settings size={14} /> Настройки</button></div><div className="pickerSection"><div className="pickerLabel"><span>Основная модель</span><small>Оркестратор и Build</small></div><div className="popoverModel"><ModelIcon model={cfg.provider.model} size={15} /><input value={cfg.provider.model} onChange={(event) => update({ provider: { ...cfg.provider, model: event.target.value } })} /><button onClick={loadModels}>Поиск</button></div>{models.length > 0 && <div className="modelList">{models.map((model) => <button key={model} onClick={() => { update({ provider: { ...cfg.provider, model } }); setPopover(null); setModels([]) }}><ModelIcon model={model} size={14} />{model}<Check size={13} className={model === cfg.provider.model ? 'modelChosen' : 'modelUnchecked'} /></button>)}</div>}</div><div className="pickerDivider" /><div className="pickerSection"><ReasoningSlider value={cfg.reasoning || 'High'} onChange={(value) => update({ reasoning: value })} /></div>{mode === 'fast' && <div className="swarmInline">Воркеры <span className="stepper"><button onClick={() => update({ maxSubagents: Math.max(1, cfg.maxSubagents - 1) })}>−</button>{cfg.maxSubagents}<button onClick={() => update({ maxSubagents: Math.min(10, cfg.maxSubagents + 1) })}>+</button></span></div>}</div>}{popover === 'system' && <section className="systemPromptPopover"><header><div><span className="popoverEyebrow">AGENT CONTEXT</span><b>System prompt</b></div><span className="promptState">{cfg.systemPrompt?.trim() ? 'Активен' : 'Не задан'}</span></header><p>Инструкции применяются во всех режимах агента.</p><textarea aria-label="System prompt" maxLength={12000} value={cfg.systemPrompt || ''} onChange={(event) => update({ systemPrompt: event.target.value })} placeholder="Например: отвечай по-русски, сначала изучай существующий код, сохраняй текущий стиль проекта…" /><footer><span>{(cfg.systemPrompt || '').length} / 12 000</span>{cfg.systemPrompt?.length ? <button onClick={() => update({ systemPrompt: '' })}>Очистить</button> : <span>Сохраняется автоматически</span>}</footer></section>}</div>
}
