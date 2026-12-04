---
name: tunnel-diagnostics
description: Диагностировать Secure MCP Tunnel, TerminalHub, Playwright Extension и AutoSend на macOS и Windows, различать локальную и внешнюю готовность и штатное восстановление.
---
# McpGo — диагностика туннелей

| Контур | macOS LaunchAgents | Windows Electron Runtime | Порты |
|---|---|---|---|
| TerminalHub | com.chatterminalhub.oneshot, com.chatterminalhub.tunnel | terminal, terminalTunnel | 12848 |
| PlaywrightHub | com.mcphub.playwright.browser, com.mcphub.playwright.proxy, com.mcphub.playwright.tunnel | browser, proxy, browserTunnel | backend 8931, Safe proxy 8940 |
| AutoSend | com.mcphub.autosend, com.mcphub.autosend.browser | autosend, autosendBrowser | 8972, backend 8932 |

AutoSend — отдельная группа расширения MCPGO AutoSend, не третий туннель. Внешний браузерный туннель направлен только на 127.0.0.1:8940/mcp. Не открывай raw browser MCP 8931 наружу, не подключайся к нему напрямую и не обходи Safe proxy.

## Диагностика

1. В McpGo → Обзор проверь оба канала отдельно: состояние, причину, свежесть, последнюю успешную проверку и следующую попытку. PID, порт, /healthz и /readyz сами по себе не подтверждают связь из ChatGPT.
2. Проверь нужный компьютер, слушателей и краткий отрезок профильного журнала. Для Chrome/Edge — выбранный профиль, официальное расширение и разрешение подключения. AutoSend — «Проверить без отправки».
3. При ошибке доступа проверь Tunnel ID, организацию OpenAI Platform, ассоциацию с ChatGPT workspace, Tunnels Read + Use, исходящий HTTPS к api.openai.com:443 и локальный MCP endpoint. Имена плагинов и tunnel_... — разные сущности. Не публикуй приватный терминальный endpoint и секреты.
4. Runtime-ключ вводит владелец локально через настройки. Проверяй наличие записи, не значение: macOS Keychain или защищённое хранилище Windows. При 401/403 устрани причину авторизации, не перезапускай исправный процесс. Учитывай Retry-After и штатные retries. Не запускай второй poller.
5. Подтверди связь безопасным terminal_exec либо mcpgo_workspace и browser_tabs(action: list) со своим workspace_id из ChatGPT. При потере Terminal-ответа сначала mcpgo_recover → job_status/job_watch → job_result. Не повторяй команду.

## macOS — команды чтения (zsh)

- launchctl print "gui/$(id -u)/com.chatterminalhub.tunnel" — статус; аналогично для com.mcphub.playwright.tunnel и proxy. Из вывода оставляй состояние/PID/ошибку, не публикуй окружение или секретные аргументы.
- /usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$HOME/Library/LaunchAgents/com.chatterminalhub.tunnel.plist" — сверка пути, если plist существует. Штатный скрипт: ~/Library/Application Support/ChatTerminalHub/run-tunnel.sh, не Desktop.
- lsof -nP -iTCP -sTCP:LISTEN | grep -E ':(12848|8931|8932|8940|8972) ' — слушатели.
- curl -fsS --max-time 5 http://127.0.0.1:8940/healthz — локальная проверка Safe proxy; аналогично /readyz. Фильтруй вывод.
- tunnel-client doctor --profile chat-terminal-hub --explain — только если клиент поддерживает команду (сверь help) и профиль существует. Очисти вывод от токенов.
- nc -z -w 5 api.openai.com 443 — доступность TCP, не авторизация.
- Browser Tunnel ID в новых установках: ~/Library/Application Support/McpGo/playwright/tunnel.id; проверяй наличие, не публикуй содержимое.

## Windows — команды чтения (PowerShell)

- Get-Process -Name 'McpGo','tunnel-client','node' -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,StartTime — наличие процессов. Сверяй имена с установкой, не считай любой node принадлежащим McpGo.
- Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in 12848,8931,8932,8940,8972 } | Select-Object LocalAddress,LocalPort,OwningProcess — слушатели.
- Invoke-RestMethod -Uri 'http://127.0.0.1:8940/healthz' -TimeoutSec 5 — локальная проверка Safe proxy; аналогично /readyz. Фильтруй вывод.
- Test-NetConnection api.openai.com -Port 443 — доступность TCP, не авторизация.
- Get-ScheduledTask | Where-Object { $_.TaskName -like '*McpGo*' } | Select-Object TaskName,State — диагностика автозапуска при включённой настройке в установленном приложении. В dev задача может отсутствовать. Не регистрируй её вручную.
- Используй фактический Electron userData и каталог ресурсов из диагностики приложения. Не угадывай путь и не читай файлы ключей/приватного MCP URL. Подтверди внешний доступ инструментом ChatGPT.

## Восстановление на обеих ОС

У штатного контроллера один владелец восстановления на канал. macOS: Dashboard координирует замены poller через launchd; Windows: Electron main process владеет Runtime, закрытие окна не означает остановку. Явный Stop сохраняется. Не создавай свой цикл рестартов и не останавливай неизвестный процесс. Переподключай только затронутый туннель по разрешению; учитывай риск потери Terminal-доступа. Не перезапускай Chrome, PTY, Jobs или AutoSend вслед за браузерной ошибкой.

После потери ответа Playwright не повторяет пользовательское действие. Ошибка до отправки не оставляет блокировку очереди. После доказанного завершения обработчика (даже при ошибке) прокси автоматически перепроверяет чтением с backoff до 30 секунд. Если доказательства нет, supervisor новой архитектуры после дополнительного ожидания заменяет только принадлежащий ему backend, дожидается фактического завершения старого процесса и запускает новый. Прокси снова проверяет соединение чтением. После замены создай новый workspace и подтверди владение вкладкой. Исход прежнего действия проверяй отдельно через mcpgo_action_status и чтение сайта. При отказе авторизации, повреждённом журнале или неизвестном владельце автоматическая замена не выполняется: сообщи причину владельцу. В старой сборке без supervisor используй штатные средства McpGo. Не редактируй pending-запись, не вызывай служебную изоляцию вручную и не форсируй доступ.

Если браузер снова просит разрешение подключения, проверь стабильность выбранного профиля, расширения, proxy и backend; подтверждение делает пользователь. Не отключай защиту и не возвращайся к CDP как обходному пути.

Контракты: docs/CONNECTION_RECOVERY.md, docs/BROWSER.md, docs/RELIABILITY.md, playwright/execution-fence.mjs. Наличие автоматической замены сверяй с фактической версией runtime.
