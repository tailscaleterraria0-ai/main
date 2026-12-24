# Zorka Desktop

Графитовый AI workspace для разработки. Electron + React + TypeScript, локальный OpenCode и OpenAI-совместимые API.

## Возможности

- OpenCode CLI с локальным сервером и MCP-инструментами PowerShell, скриншотом, кликами, клавиатурой, прокруткой и запуском приложений.
- OpenAI-совместимые провайдеры через BASE URL, API key и выбор модели.
- Режимы Build, Plan, Persistent и Fast Swarm.
- Отдельный системный промпт, выбор модели и reasoning effort.
- Встроенная консоль PowerShell на Windows и системная shell-консоль на Linux.

Ключи провайдеров сохраняются локально в каталоге данных приложения и не включаются в сборки или репозиторий.

## Разработка

Требуются Node.js 20+ и npm.

```bash
npm ci
npm run dev
```

## Проверки и сборка

```bash
npx tsc --noEmit
npm run build
npm run dist:linux
npm run dist:windows
```

Готовые установщики создаются в `dist/`. Linux-цели: AppImage и deb. Windows-цели: NSIS и portable.

OpenCode устанавливается отдельно и запускается приложением при старте.

## Безопасность

- Electron renderer работает с `contextIsolation`, sandbox, выключенным Node.js integration и ограниченным IPC. В production применяется Content Security Policy.
- API-ключи хранятся через системное защищённое хранилище Electron. На Linux требуется Secret Service или KDE Wallet. Если keyring недоступен, приложение не записывает ключ на диск.
- Удалённые API должны использовать HTTPS. HTTP разрешён только для loopback-адресов вроде `localhost`, что поддерживает локальные Ollama и прокси.
- Build, Persistent, Fast Swarm, PowerShell и computer-use инструменты выполняются от имени текущего пользователя ОС и могут читать и менять выбранную рабочую папку или взаимодействовать с компьютером. Запускайте задачи только в проектах и с промптами, которым доверяете.
- CI запускает тесты, сборку и `npm audit`. Зависимости с известными npm advisory блокируют проверку.
