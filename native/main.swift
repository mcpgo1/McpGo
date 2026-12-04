import AppKit
import SwiftUI
import Foundation

enum McpGoPaths {
    static let userHome = FileManager.default.homeDirectoryForCurrentUser
    /// Distributable builds copy their signed runtime into writable Application Support.
    /// Local developer bundles without RuntimeSeed keep their original source root.
    static let root: String = {
        let sourceRoot = Bundle.main.bundleURL.deletingLastPathComponent().standardizedFileURL.path
        OnboardingDiagnostics.record("mac.runtime.prepare.requested", ["sourceRoot": sourceRoot])
        guard let seed = Bundle.main.resourceURL?.appendingPathComponent("RuntimeSeed", isDirectory: true),
              FileManager.default.fileExists(atPath: seed.appendingPathComponent("onboarding/cli.py").path),
              FileManager.default.fileExists(atPath: seed.appendingPathComponent("release-manifest.json").path)
        else {
            OnboardingDiagnostics.record("mac.runtime.prepare.developmentMode")
            return sourceRoot
        }

        let fm = FileManager.default
        let support = userHome.appendingPathComponent("Library/Application Support/McpGo", isDirectory: true)
        let installed = support.appendingPathComponent("Runtime", isDirectory: true)
        // Upgrade only release-owned code inside a staged runtime tree. Keep
        // application data and existing tunnel credentials entirely intact.
        do {
            try fm.createDirectory(at: support, withIntermediateDirectories: true,
                                   attributes: [.posixPermissions: 0o700])
            let helper = seed.appendingPathComponent("scripts/upgrade_runtime.py")
            let python = seed.appendingPathComponent("vendor/python/bin/python3")
            guard fm.fileExists(atPath: helper.path),
                  fm.isExecutableFile(atPath: python.path) else {
                NSLog("McpGo release runtime upgrader or bundled Python missing")
                return installed.standardizedFileURL.path
            }
            let operation = Process()
            operation.executableURL = python
            operation.arguments = [helper.path, seed.path, support.path]
            operation.standardOutput = FileHandle.nullDevice
            operation.standardError = FileHandle.nullDevice
            OnboardingDiagnostics.record("mac.runtime.upgrader.spawn", [
                "helper": helper.path, "python": python.path
            ])
            try operation.run()
            operation.waitUntilExit()
            OnboardingDiagnostics.record("mac.runtime.upgrader.exit", [
                "exitCode": operation.terminationStatus
            ])
            if operation.terminationStatus != 0 {
                // The helper restores the previous runtime after an aborted
                // switch. A failed upgrade never reruns first-time onboarding.
                NSLog("McpGo runtime upgrade failed; previous installation retained")
            }
        } catch {
            OnboardingDiagnostics.record("mac.runtime.prepare.failure", [
                "errorType": String(describing: type(of: error))
            ])
            NSLog("McpGo runtime preparation failed: %@", error.localizedDescription)
        }
        return installed.standardizedFileURL.path
    }()
    static let agentDirectory = userHome.appendingPathComponent("Library/LaunchAgents").path
    // Installed version is sourced from this Mac's writable runtime. This
    // fallback also works while an older Dashboard process is still running;
    // it never claims to know the remote ChatGPT plugin record's version.
    static func installedMCPVersion(_ relativePath: String) -> String? {
        let file = URL(fileURLWithPath: root).appendingPathComponent(relativePath)
        guard let data = try? Data(contentsOf: file),
              let value = (try? JSONSerialization.jsonObject(with: data)) as? [String:Any],
              let version = value["version"] as? String,
              version.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$"#,
                            options:.regularExpression) != nil else { return nil }
        return version
    }
    static var shouldShowOnboarding: Bool {
        let file=userHome.appendingPathComponent(
            "Library/Application Support/McpGo/Onboarding/state.json")
        guard let data=try? Data(contentsOf:file),
              let json=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],
              let phase=json["phase"] as? String,
              !phase.isEmpty,
              let source=json["installationRoot"] as? String,
              URL(fileURLWithPath:source).standardizedFileURL.path==root
        else { return true }
        return json["wizardDismissed"] as? Bool != true
    }
}

enum Palette {
    static let background = Color(hex: 0x0D1016)
    static let sidebar = Color(hex: 0x11151D)
    static let panel = Color(hex: 0x191E28)
    static let inner = Color(hex: 0x131822)
    static let stroke = Color(hex: 0x303747)
    static let ink = Color(hex: 0xF1F3F9)
    static let muted = Color(hex: 0xA1AABA)
    static let quiet = Color(hex: 0x778196)
    static let accent = Color(hex: 0x8795FF)
    static let accentSoft = Color(hex: 0x252B48)
    static let online = Color(hex: 0x56D4C5)
    static let warning = Color(hex: 0xF0B771)
    static let red = Color(hex: 0xFF8A92)
}

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255, opacity: 1)
    }
}

struct AgentState: Decodable { let loaded:Bool?; let running:Bool; let pid:Int? }
struct TerminalState: Decodable { let oneshot:AgentState; let tunnel:AgentState; let configured:Bool? }
struct BrowserState: Decodable { let browser:AgentState; let proxy:AgentState; let tunnel:AgentState; let backend:Bool; let proxyReady:Bool; let mcpReady:Bool?; let configured:Bool; struct ExtensionInfo:Decodable { let configured:Bool }; let extensionInfo:ExtensionInfo?
    private enum CodingKeys:String,CodingKey { case browser,proxy,tunnel,backend,proxyReady,mcpReady,configured; case extensionInfo="extension" }
    var channelConfigured:Bool { configured && extensionInfo?.configured != false }
}
struct MCPVersionState: Decodable { let terminal:String?; let playwright:String? }
struct RecoveryChannelState: Decodable { let desired:Bool; let status:String; let nextRetryAt:Double?; let intentSource:String?; let lastProblem:String? }
struct MCPRecoveryState: Decodable {
    let terminal:RecoveryChannelState?
    let playwright:RecoveryChannelState?
}
struct ConnectionChannel: Decodable {
    let state: String
    let reason: String?
    let checkedAt: Double?
    let expiresAt: Double?
    let lastSuccessAt: Double?
    let mcp: Bool
    let tunnel: String
    let browser: String?
    let browserReason: String?
    struct Queue: Decodable { let blocked: Bool?; let quarantined: Bool?; let nextRecoveryAt: Double? }
    let queue: Queue?
    let lastBrowserAt: Double?
    let lastCallAt: Double?
    let nextPollAt: Double?
    let lastTunnelPollAt: Double?
    let pollState: String?
    let tunnelReason: String?
    func fresh(_ now: Date = Date()) -> Bool {
        guard let checkedAt else { return false }
        let age = now.timeIntervalSince1970 - checkedAt / 1000
        return age >= 0 && now.timeIntervalSince1970 * 1000 <= (expiresAt ?? checkedAt + 30000)
    }
    var ready: Bool {
        guard fresh(), state == "ready" else { return false }
        if browser != nil {
            guard let lastBrowserAt else { return false }
            let age = Date().timeIntervalSince1970 - lastBrowserAt / 1000
            return age >= 0 && age <= 300
        }
        return true
    }
    var tunnelLabel: String {
        guard fresh() else { return "Не проверено" }
        switch tunnel {
        case "ready": return "Туннель готов"
        case "auth": return "Авторизация"
        case "throttled": return "Лимит запросов"
        case "starting": return "Подключается"
        case "down": return "Нет связи"
        default: return "Не подтверждён"
        }
    }
}
// MARK: - Connection presentation (parity fixtures in dashboard/tests)
struct ConnectionPresentation {
    let state: String
    let label: String
    let reason: String
    let lastSuccessAt: Double?
    let nextRetryAt: Double?
    let lastTunnelPollAt: Double?
    let retryInProgress: Bool
    let canRecover: Bool
    static let reasons = [
        "SERVICE_STOPPED": "Служба остановлена",
        "HEALTH_STALE": "Данные устарели",
        "LOCAL_MCP_UNAVAILABLE": "Локальный MCP не отвечает",
        "LOCAL_MCP_BACKEND_UNAVAILABLE": "Backend или прокси Playwright не отвечает",
        "BROWSER_QUEUE_QUARANTINED": "Ожидание подтверждения завершения операции Playwright",
        "BROWSER_RECOVERY_PENDING": "Автоматическое восстановление Playwright",
        "BROWSER_RECOVERY_AWAITING_COMPLETION": "Ожидание подтверждения завершения предыдущей операции",
        "BROWSER_RECOVERY_EVIDENCE_INVALID": "Не удалось проверить журнал выполнения Playwright",
        "BROWSER_QUEUE_BLOCKED": "Очередь Playwright заблокирована",
        "BROWSER_QUEUE_UNCONFIRMED": "Нет данных очереди Playwright",
        "TUNNEL_AUTH": "Требуется авторизация туннеля",
        "TUNNEL_AUTH_REQUIRED": "Требуется авторизация туннеля",
        "TUNNEL_REGION_RESTRICTED": "Провайдер ограничил подключение по региону",
        "TUNNEL_OWNER_ALREADY_RUNNING": "Обнаружен другой экземпляр туннеля; запуск заблокирован",
        "TUNNEL_OWNER_UNKNOWN": "Не удалось подтвердить отсутствие старого туннеля",
        "LAUNCHD_STATE_UNKNOWN": "Не удалось проверить состояние launchd",
        "RECOVERY_OWNER_NOT_EXCLUSIVE": "Для автовосстановления требуется безопасное переподключение старого агента",
        "RETRY_BUDGET_EXHAUSTED": "Пауза после повторных отказов",
        "POLL_NETWORK_ERROR": "Сетевая ошибка при связи с OpenAI",
        "POLL_TIMEOUT": "OpenAI не ответил вовремя",
        "POLL_PROVIDER_ERROR": "Временная ошибка сервера OpenAI",
        "POLL_BACKPRESSURE": "Polling приостановлен: очередь занята",
        "POLL_STOPPED": "Polling остановлен",
        "POLL_RETRYING": "Провайдер повторяет подключение",
        "POLL_NOT_CONFIRMED": "Нет свежего успешного polling",
        "POLL_EVIDENCE_UNAVAILABLE": "Нет данных о polling",
        "TUNNEL_DOWN": "Туннель не отвечает",
        "TUNNEL_STARTING": "Туннель не готов",
        "TUNNEL_THROTTLED": "Ограничение запросов",
        "TUNNEL_UNMONITORED": "Туннель не проверяется",
        "TUNNEL_UNKNOWN": "Туннель не проверяется",
        "BROWSER_CONNECTION_FAILED": "Нет связи с Chrome Extension",
        "BROWSER_NOT_RECENTLY_VERIFIED": "Доступ к вкладкам давно не проверялся",
        "BROWSER_TELEMETRY_UNAVAILABLE": "Нет телеметрии браузера",
        "NOT_CONFIGURED": "Канал ещё не настроен",
        "STOPPED_BY_USER": "Остановлено пользователем",
        "NO_SNAPSHOT": "Нет актуальной проверки",
        "RECOVERING": "Восстановление соединения",
    ]
    static let labels = [
        "ready": "Подключено",
        "stopped": "Остановлено",
        "unconfigured": "Не настроено",
        "stale": "Данные устарели",
        "auth": "Авторизация",
        "degraded": "Нарушена связь",
        "unknown": "Не подтверждён",
        "recovering": "Восстановление",
    ]
    static func project(_ c: ConnectionChannel?, _ rec: RecoveryChannelState?, _ configured: Bool?, now: Double, receivedAt: Double?) -> Self {
        let checked = c?.checkedAt
        let panelExpired = receivedAt.map { now < $0 || now - $0 > 30000 } ?? false
        let fresh = checked.map { $0 <= now && now <= (c?.expiresAt ?? $0 + 30000) } ?? false
        var state = c?.state ?? "unknown"
        var reason = c?.reason
        if panelExpired { state = "stale"; reason = "HEALTH_STALE" }
        else if configured == false { state = "unconfigured"; reason = "NOT_CONFIGURED" }
        else if rec?.desired == false && rec?.status == "STOPPED_BY_USER" && configured == true && rec?.intentSource != "new" && rec?.intentSource != "unconfigured" { state = "stopped"; reason = rec?.intentSource == "migrated" ? "SERVICE_STOPPED" : "STOPPED_BY_USER" }
        else if checked != nil && !fresh { state = "stale"; reason = "HEALTH_STALE" }
        else if !fresh { state = "unknown"; reason = "NO_SNAPSHOT" }
        else if state == "ready" && c?.browser != nil && !(c?.lastBrowserAt.map { $0 <= now && now - $0 <= 300000 } ?? false) {
            state = "unknown"; reason = "BROWSER_NOT_RECENTLY_VERIFIED"
        } else if state != "ready" && rec?.desired == true && rec?.status == "RECOVERING" && state != "auth" {
            state = "recovering"; reason = reason ?? "RECOVERING"
        }
        if labels[state] == nil { state = "unknown" }
        let visible = !["stale", "stopped", "unconfigured"].contains(state) && fresh
        var extraReasons: [String] = []
        if visible {
            for code in [c?.tunnelReason, c?.browserReason, rec?.lastProblem].compactMap({ $0 }) where code != reason && reasons[code] != nil && !extraReasons.contains(code) {
                extraReasons.append(code)
            }
        }
        let next = !["stale", "stopped", "unconfigured"].contains(state) ? (c?.queue?.nextRecoveryAt.flatMap { $0 >= now ? $0 : nil } ?? c?.nextPollAt.flatMap { $0 >= now ? $0 : nil } ?? (rec?.desired == true ? rec?.nextRetryAt : nil)) : nil
        return Self(state: state, label: labels[state] ?? "Не подтверждён",
                    reason: (reason.map { reasons[$0] ?? $0 } ?? (state == "ready" ? "Локальный MCP и связь с OpenAI подтверждены" : "Соединение не подтверждено")) + extraReasons.compactMap { reasons[$0] }.map { " · " + $0 }.joined(),
                    lastSuccessAt: c?.lastSuccessAt, nextRetryAt: next,
                    lastTunnelPollAt: visible ? c?.lastTunnelPollAt : nil, retryInProgress: visible && c?.pollState == "polling",
                    canRecover: fresh && !panelExpired && configured == true && (rec?.desired != false || rec?.intentSource == "new") && c?.mcp == true && c?.tunnel != "auth" && c?.tunnel != "throttled" && c?.queue?.blocked != true && c?.queue?.quarantined != true)
    }
    var detail: String {
        func time(_ stamp: Double?) -> String {
            stamp.map { Date(timeIntervalSince1970: $0 / 1000).formatted() } ?? "—"
        }
        return reason + " · Последняя успешная проверка: " + time(lastSuccessAt) + (lastTunnelPollAt.map { " · Последний успешный polling: " + time($0) } ?? "") + " · Следующая попытка: " + (nextRetryAt == nil && retryInProgress ? "Запрос уже выполняется" : time(nextRetryAt))
    }
}
// END Connection presentation

struct ConnectionHealthState: Decodable {
    let terminal: ConnectionChannel
    let browser: ConnectionChannel
}
struct ConnectionEvent: Decodable {
    let channel: String
    let state: String
    let reason: String?
    let at: Double
}
struct HubState: Decodable {
    let installationRoot:String?
    let busy:Bool
    let busyChannels:[String]?
    let terminal:TerminalState
    let playwright:BrowserState
    let mcpVersions:MCPVersionState?
    let recovery:MCPRecoveryState?
    let connectionHealth: ConnectionHealthState?
    let connectionHistory: [ConnectionEvent]?
}
struct ActionResult: Decodable { let ok:Bool?; let error:String? }

@MainActor final class HubModel: ObservableObject {
    @Published var state: HubState?
    @Published private var activeGroups = Set<String>()
    var busy:Bool { !activeGroups.isEmpty }
    private func slot(_ group:String)->String { group == "terminal-tunnel" ? "terminal" : group }
    func isBusy(_ group:String)->Bool {
        if activeGroups.contains(slot(group)) { return true }
        guard let state, let updated, healthClock.timeIntervalSince(updated) <= 30 else { return false }
        return state.busyChannels?.contains(slot(group)) ?? state.busy
    }
    @Published var error: String?
    @Published var notice: String?
    @Published var updated: Date?
    @Published var healthClock = Date()
    private var refreshing = false
    private let base=URL(string:"http://127.0.0.1:8969")!
    private let root=McpGoPaths.root
    private var poller:Timer?
    private var triedBootstrap=false
    init() {
        poller=Timer.scheduledTimer(withTimeInterval:4, repeats:true){ [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.healthClock = Date()
                await self.refresh()
            }
        }
        Task { await refresh() }
    }
    private func startDashboard() {
        let uid=String(getuid())
        let svc="gui/\(uid)/com.mcphub.dashboard"
        let plistPath=McpGoPaths.agentDirectory + "/com.mcphub.dashboard.plist"
        guard let raw=FileManager.default.contents(atPath:plistPath),
              let plist=(try? PropertyListSerialization.propertyList(from:raw,format:nil))
                    as? [String:Any],
              let arguments=plist["ProgramArguments"] as? [String],
              arguments.contains(where: {
                  URL(fileURLWithPath:$0).standardizedFileURL.path.hasPrefix(root + "/")
              }) else {
            // Never bootstrap an existing LaunchAgent from another McpGo copy.
            return
        }
        let p=Process(); p.executableURL=URL(fileURLWithPath:"/bin/launchctl")
        p.arguments=["bootstrap","gui/\(uid)",plistPath]
        p.standardOutput=FileHandle.nullDevice; p.standardError=FileHandle.nullDevice
        do { try p.run() } catch { print("Dashboard bootstrap: \(error)") }
        print("McpGo dashboard bootstrap checked: \(svc)")
    }
    func refresh() async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        do {
            var req=URLRequest(url:base.appendingPathComponent("api/status"))
            req.cachePolicy = .reloadIgnoringLocalCacheData; req.timeoutInterval=4
            let (bytes,res)=try await URLSession.shared.data(for:req)
            guard (res as? HTTPURLResponse)?.statusCode==200 else {throw URLError(.badServerResponse)}
            let incoming=try JSONDecoder().decode(HubState.self,from:bytes)
            guard let remoteRoot=incoming.installationRoot,
                  URL(fileURLWithPath: remoteRoot).standardizedFileURL.path==root else {
                state=nil
                self.error="Обнаружена другая установка McpGo. Откройте «Первое подключение», чтобы проверить конфликт и выбрать безопасное действие."
                return
            }
            state=incoming
            healthClock=Date(); updated=healthClock; error=nil; triedBootstrap=false
        } catch {
            healthClock=Date()
            self.error="Локальная служба не отвечает. Откройте «Первое подключение», чтобы завершить настройку и запустить службы."
            if !triedBootstrap && (updated.map { Date().timeIntervalSince($0) > 30 } ?? true) {
                triedBootstrap=true; startDashboard()
                // Retry on the next timer tick instead of recursive polling.
            }
        }
    }
    func perform(_ action:String, group:String) async {
        let actionSlot=slot(group)
        guard !activeGroups.contains(actionSlot) else { return }
        activeGroups.insert(actionSlot); notice=nil
        defer {activeGroups.remove(actionSlot)}
        // Refresh panel identity, not connection health, before acting on old data.
        if state?.installationRoot != root || (updated.map { Date().timeIntervalSince($0) > 30 } ?? true) {
            await refresh()
        }
        guard state?.installationRoot == root, let updated, Date().timeIntervalSince(updated) <= 30 else {
            self.error="Подключение к этой установке McpGo не подтверждено. Обновите панель и повторите команду."
            return
        }
        do {
            var req=URLRequest(url:base.appendingPathComponent("api/action"))
            req.httpMethod="POST"; req.timeoutInterval=300
            req.setValue("application/json",forHTTPHeaderField:"Content-Type")
            req.setValue("dashboard",forHTTPHeaderField:"X-MCP-Hub")
            req.setValue("http://127.0.0.1:8969",forHTTPHeaderField:"Origin")
            req.httpBody=try JSONSerialization.data(withJSONObject:["group":group,"action":action])
            let (bytes,res)=try await URLSession.shared.data(for:req)
            let output=try JSONDecoder().decode(ActionResult.self,from:bytes)
            guard (res as? HTTPURLResponse)?.statusCode==200 && output.ok==true else {
                throw NSError(domain:"MCPHub",code:1,userInfo:[NSLocalizedDescriptionKey:output.error ?? "Действие не выполнено"])
            }
            notice=action=="stop" ? "Службы остановлены" : "Команда выполнена"; error=nil
        } catch {self.error=error.localizedDescription}
        await refresh()
    }
    func openFolder(_ path:String) {
        openLocalURL(URL(fileURLWithPath:root).appendingPathComponent(path),
                     title:"Папка MCP")
    }

    func openLogs() {
        // Logs belong to ~/Library/Logs/McpGo, not Runtime/logs.
        let folder=McpGoPaths.userHome.appendingPathComponent(
            "Library/Logs/McpGo", isDirectory:true)
        do {
            try FileManager.default.createDirectory(
                at:folder, withIntermediateDirectories:true)
            openLocalURL(folder,title:"Журналы")
        } catch {
            self.error="Не удалось открыть журналы: " + error.localizedDescription
        }
    }

    func openDocumentation() {
        // Ship a readable offline HTML manual inside the signed app bundle.
        guard let page=Bundle.main.resourceURL?
            .appendingPathComponent("Documentation/index.html"),
              FileManager.default.isReadableFile(atPath:page.path) else {
            self.error="Не найдена локальная документация McpGo. " +
                       "Проверь установку приложения."
            return
        }
        openLocalURL(page,title:"Документация")
    }

    private func openLocalURL(_ url:URL,title:String) {
        guard FileManager.default.fileExists(atPath:url.path) else {
            self.error="Не найдена папка или файл «" + title + "»."
            return
        }
        guard NSWorkspace.shared.open(url) else {
            self.error="Не удалось открыть «" + title +
                       "». Проверь приложение по умолчанию для этого типа файла."
            return
        }
        self.error=nil
    }
}


private struct ServiceLine: Identifiable {
    let id: String
    let name: String
    let up: Bool
    let status: String
    var caution = false
}

private struct StatusPill: View {
    let up: Bool
    let partial: Bool
    let label: String
    var body: some View {
        HStack(spacing: 7) {
            Circle()
                .fill(up ? Palette.online : partial ? Palette.warning : Palette.quiet)
                .frame(width: 7, height: 7)
                .shadow(color: up ? Palette.online.opacity(0.35) : .clear, radius: 5)
            Text(label)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(up ? Palette.online : partial ? Palette.warning : Palette.muted)
        }
        .padding(.horizontal, 12)
        .frame(height: 29)
        .background(up ? Palette.online.opacity(0.085) : partial ? Palette.warning.opacity(0.085) : Palette.inner,
                    in: Capsule())
        .overlay(Capsule().stroke(up ? Palette.online.opacity(0.20) : Palette.stroke.opacity(0.55), lineWidth: 1))
    }
}

private struct ComponentTile: View {
    let item: ServiceLine
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(item.name)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(Palette.muted)
                .lineLimit(1)
            HStack(spacing: 7) {
                Circle().fill(item.up ? Palette.online : item.caution ? Palette.warning : Palette.quiet)
                    .frame(width: 6, height: 6)
                Text(item.status)
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(item.up ? Palette.ink : item.caution ? Palette.warning : Palette.quiet)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.inner, in: RoundedRectangle(cornerRadius: 11))
        .overlay(RoundedRectangle(cornerRadius: 11).stroke(Palette.stroke.opacity(0.65), lineWidth: 1))
    }
}

private struct ActionButton: View {
    let title: String
    let symbol: String
    let kind: String
    let disabled: Bool
    let action: () -> Void
    var body: some View {
        let primary = kind == "primary"
        let foreground = disabled ? Palette.muted : primary ? Color(hex: 0x101426) : kind == "danger" ? Palette.red : Palette.ink
        let background = disabled ? Palette.inner : primary ? Palette.accent : kind == "danger" ? Palette.red.opacity(0.095) : Palette.inner
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(.system(size: 12, weight: .semibold))
                .padding(.horizontal, 13)
                .frame(height: 35)
                .foregroundStyle(foreground)
                .background(background, in: RoundedRectangle(cornerRadius: 9))
                .overlay(RoundedRectangle(cornerRadius: 9)
                    .stroke(disabled ? Palette.stroke : primary ? Palette.accent.opacity(0.2) : kind == "danger" ? Palette.red.opacity(0.27) : Palette.stroke, lineWidth: 1))
                .opacity(disabled ? 0.83 : 1)
        }
        .buttonStyle(HubInteractiveButtonStyle(accent: kind == "danger" ? Palette.red : Palette.accent))
        .disabled(disabled)
    }
}

private struct ServicePanel: View {
    @EnvironmentObject private var model: HubModel
    let name: String
    let sub: String
    let symbol: String
    let group: String
    let components: [ServiceLine]
    let up: Bool
    let partial: Bool
    let footnote: String
    let summaryLabel: String
    let mcpVersion: String?
    let recoveryStatus: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 13) {
                Image(systemName: symbol)
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(Palette.accent)
                    .frame(width: 44, height: 44)
                    .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Palette.accent.opacity(0.18)))
                VStack(alignment: .leading, spacing: 4) {
                    Text(name).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.ink)
                    Text(sub).font(.system(size: 12)).foregroundStyle(Palette.muted)
                    if let version = mcpVersion {
                        Text("Установленный MCP: v" + version)
                            .font(.system(size: 10, weight: .medium, design: .monospaced))
                            .foregroundStyle(Palette.quiet)
                            .accessibilityLabel("Установленная версия локального MCP-сервера " + version)
                    }
                    if let status = recoveryStatus {
                        Text("Автовосстановление: " + status)
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(Palette.quiet)
                            .accessibilityHint("Локальная проверка, не гарантия связи до ChatGPT")
                    }
                }
                Spacer(minLength: 12)
                StatusPill(up: up, partial: partial, label: summaryLabel)
            }
            HStack(spacing: 9) {
                ForEach(components) { item in ComponentTile(item: item) }
            }
            HStack(alignment: .center, spacing: 12) {
                Text(footnote)
                    .font(.system(size: 11.5))
                    .foregroundStyle(Palette.quiet)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                ActionButton(title: "Запустить", symbol: "play.fill", kind: "primary", disabled: model.isBusy(group)) {
                    Task { await model.perform("start", group: group) }
                }
                ActionButton(title: "Стоп", symbol: "stop.fill", kind: "danger", disabled: model.isBusy(group)) {
                    Task { await model.perform("stop", group: group) }
                }
                ActionButton(title: "Рестарт", symbol: "arrow.clockwise", kind: "normal", disabled: model.isBusy(group)) {
                    Task { await model.perform("restart", group: group) }
                }
            }
        }
        .padding(19)
        .background(Palette.panel, in: RoundedRectangle(cornerRadius: 17))
        .overlay(RoundedRectangle(cornerRadius: 17).stroke(Palette.stroke.opacity(0.85), lineWidth: 1))
    }
}

private struct SidebarLink: View {
    let name: String
    let symbol: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 13) {
                Image(systemName: symbol).font(.system(size: 15, weight: .medium)).frame(width: 18)
                Text(name).font(.system(size: 13, weight: .medium))
                Spacer()
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 9, weight: .medium)).foregroundStyle(Palette.quiet)
            }
            .foregroundStyle(Palette.muted)
            .padding(.horizontal, 14)
            .frame(height: 42)
            .contentShape(Rectangle())
        }
        .buttonStyle(HubInteractiveButtonStyle(treatment: .navigation))
    }
}

private struct SidebarView: View {
    @EnvironmentObject private var model: HubModel
    let activeCount: Int
    @Binding var section: String
    let unreadCount: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                if let markURL = Bundle.main.url(forResource: "McpGoMark", withExtension: "png"),
                   let mark = NSImage(contentsOf: markURL) {
                    Image(nsImage: mark)
                        .resizable()
                        .interpolation(.high)
                        .frame(width: 43, height: 43)
                        .accessibilityLabel("McpGo")
                } else {
                    Image(systemName: "infinity")
                        .font(.system(size: 21, weight: .semibold))
                        .foregroundStyle(Palette.accent)
                        .frame(width: 43, height: 43)
                        .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: 12))
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text("McpGo")
                        .font(.system(size: 17, weight: .bold, design: .rounded))
                        .foregroundStyle(Palette.ink)
                    if Bundle.main.bundleIdentifier == "local.mcphub.native.dev" {
                        Text("DEV v" + (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "—") + " · НЕ РЕЛИЗ")
                            .font(.system(size: 9, weight: .bold, design: .monospaced))
                            .foregroundStyle(Palette.warning)
                    } else {
                        Text("DESKTOP CONTROL")
                            .font(.system(size: 9, weight: .semibold, design: .monospaced))
                            .tracking(0.6)
                            .foregroundStyle(Palette.quiet)
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 31)
            .padding(.bottom, 45)

            Text("ПРОСТРАНСТВО")
                .font(.system(size: 10, weight: .bold))
                .tracking(1.4)
                .foregroundStyle(Palette.quiet)
                .padding(.leading, 22)
                .padding(.bottom, 13)

            Button { section = "overview" } label: {
                HStack(spacing: 13) {
                    Image(systemName: "square.grid.2x2.fill").font(.system(size: 14)).frame(width: 18)
                    Text("Обзор").font(.system(size: 13, weight: .semibold))
                    Spacer()
                    if section == "overview" { Circle().fill(Palette.accent).frame(width: 5, height: 5) }
                }
                .foregroundStyle(section == "overview" ? Palette.accent : Palette.muted)
                .padding(.horizontal, 14).frame(height: 42)
                .background(section == "overview" ? Palette.accent.opacity(0.105) : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                .contentShape(Rectangle())
            }
            .buttonStyle(HubInteractiveButtonStyle(treatment: .navigation))
            .padding(.horizontal, 11)

            Button { section = "onboarding" } label: {
                HStack(spacing: 13) {
                    Image(systemName: "point.3.connected.trianglepath.dotted")
                        .font(.system(size: 14)).frame(width: 18)
                    Text("Первое подключение").font(.system(size: 13, weight: .semibold))
                    Spacer()
                }
                .foregroundStyle(section == "onboarding" ? Palette.accent : Palette.muted)
                .padding(.horizontal, 14).frame(height: 42)
                .background(section == "onboarding" ? Palette.accent.opacity(0.105) : Color.clear,
                            in: RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(HubInteractiveButtonStyle(treatment: .navigation))
            .padding(.horizontal, 11)

            Button { section = "messages" } label: {
                HStack(spacing: 13) {
                    Image(systemName: "bubble.left.and.bubble.right.fill").font(.system(size: 14)).frame(width: 18)
                    Text("Связь агентов").font(.system(size: 13, weight: .semibold))
                    Spacer()
                    if unreadCount > 0 {
                        Text(String(unreadCount)).font(.system(size: 10, weight: .bold)).padding(.horizontal, 7)
                            .frame(height: 20).background(Palette.accentSoft, in: Capsule())
                    }
                }
                .foregroundStyle(section == "messages" ? Palette.accent : Palette.muted)
                .padding(.horizontal, 14).frame(height: 42)
                .background(section == "messages" ? Palette.accent.opacity(0.105) : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                .contentShape(Rectangle())
            }
            .buttonStyle(HubInteractiveButtonStyle(treatment: .navigation))
            .padding(.horizontal, 11)

            Button { section = "settings" } label: {
                HStack(spacing:13) {
                    Image(systemName:"gearshape.fill").font(.system(size:14)).frame(width:18)
                    Text("Настройки туннелей").font(.system(size:13,weight:.semibold))
                    Spacer()
                    if section=="settings" { Circle().fill(Palette.accent).frame(width:5,height:5) }
                }
                .foregroundStyle(section=="settings" ? Palette.accent : Palette.muted)
                .padding(.horizontal,14).frame(height:42)
                .background(section=="settings" ? Palette.accent.opacity(0.105) : Color.clear,
                            in:RoundedRectangle(cornerRadius:10))
                .contentShape(Rectangle())
            }
            .buttonStyle(HubInteractiveButtonStyle(treatment: .navigation)).padding(.horizontal,11)

            Button { section = "skills" } label: {
                HStack(spacing: 13) {
                    Image(systemName: "sparkles.rectangle.stack.fill")
                        .font(.system(size: 14)).frame(width: 18)
                    Text("Навыки").font(.system(size: 13, weight: .semibold))
                    Spacer()
                    if section == "skills" { Circle().fill(Palette.accent).frame(width: 5, height: 5) }
                }
                .foregroundStyle(section == "skills" ? Palette.accent : Palette.muted)
                .padding(.horizontal, 14).frame(height: 42)
                .background(section == "skills" ? Palette.accent.opacity(0.105) : Color.clear,
                            in: RoundedRectangle(cornerRadius: 10))
                .contentShape(Rectangle())
            }
            .buttonStyle(HubInteractiveButtonStyle(treatment: .navigation))
            .padding(.horizontal, 11)

            Button { section = "autosend" } label: {
                HStack(spacing:13) {
                    Image(systemName:"clock.badge.checkmark").font(.system(size:14)).frame(width:18)
                    Text("Сообщения по таймеру").font(.system(size:12.5,weight:.semibold))
                    Spacer()
                    if section=="autosend" { Circle().fill(Palette.accent).frame(width:5,height:5) }
                }
                .foregroundStyle(section=="autosend" ? Palette.accent : Palette.muted)
                .padding(.horizontal,14).frame(height:42)
                .background(section=="autosend" ? Palette.accent.opacity(0.105) : Color.clear,
                            in:RoundedRectangle(cornerRadius:10))
                .contentShape(Rectangle())
            }
            .buttonStyle(HubInteractiveButtonStyle(treatment:.navigation))
            .padding(.horizontal,11)

            Text("ИНСТРУМЕНТЫ")
                .font(.system(size: 10, weight: .bold))
                .tracking(1.4)
                .foregroundStyle(Palette.quiet)
                .padding(.leading, 22)
                .padding(.top, 36)
                .padding(.bottom, 10)

            SidebarLink(name: "Папка MCP", symbol: "folder") { model.openFolder("") }
            SidebarLink(name: "Журналы", symbol: "text.alignleft") { model.openLogs() }
            SidebarLink(name: "Документация", symbol: "book.closed") { model.openDocumentation() }

            Spacer(minLength: 20)

            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    Circle().fill(activeCount > 0 ? Palette.online : Palette.quiet)
                        .frame(width: 7, height: 7)
                    Text("СОСТОЯНИЕ MCP")
                        .font(.system(size: 10, weight: .bold))
                        .tracking(1.0).foregroundStyle(Palette.muted)
                }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("\(activeCount)")
                        .font(.system(size: 30, weight: .semibold, design: .rounded))
                        .foregroundStyle(Palette.ink)
                    Text("/ 2 системы активны")
                        .font(.system(size: 11)).foregroundStyle(Palette.quiet)
                }
                Rectangle().fill(Palette.stroke).frame(height: 1)
                HStack(spacing: 7) {
                    Image(systemName: "lock.shield")
                    Text("Локальное соединение")
                }
                .font(.system(size: 10.5)).foregroundStyle(Palette.quiet)
            }
            .padding(15)
            .background(Palette.inner, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Palette.stroke.opacity(0.70)))
            .padding(.horizontal, 12)
            .padding(.bottom, 21)
        }
        .frame(width: 220)
        .background(Palette.sidebar)
        .overlay(alignment: .trailing) { Rectangle().fill(Palette.stroke.opacity(0.70)).frame(width: 1) }
    }
}

private struct DashboardView: View {
    @EnvironmentObject private var model: HubModel
    @StateObject private var bus = AgentBus()
    @State private var section = McpGoPaths.shouldShowOnboarding ? "onboarding" : "overview"

    private var terminalView: ConnectionPresentation {
        ConnectionPresentation.project(model.state?.connectionHealth?.terminal, model.state?.recovery?.terminal,
            model.state?.terminal.configured, now: model.healthClock.timeIntervalSince1970 * 1000, receivedAt: model.updated.map { $0.timeIntervalSince1970 * 1000 })
    }
    private var browserView: ConnectionPresentation {
        ConnectionPresentation.project(model.state?.connectionHealth?.browser, model.state?.recovery?.playwright,
            model.state?.playwright.channelConfigured, now: model.healthClock.timeIntervalSince1970 * 1000, receivedAt: model.updated.map { $0.timeIntervalSince1970 * 1000 })
    }
    private var terminalOn: Bool { terminalView.state == "ready" }
    private var browserOn: Bool { browserView.state == "ready" }
    private var activeCount: Int { (terminalOn ? 1 : 0) + (browserOn ? 1 : 0) }
    private func recoveryTitle(_ channel: RecoveryChannelState?) -> String? {
        guard let channel else { return nil }
        if !channel.desired { return "выключено" }
        switch channel.status {
        case "CONNECTED": return "локальный туннель готов"
        case "RECOVERING": return "переподключение"
        case "DEGRADED": return "проверка соединения"
        case "AUTH_REQUIRED": return "требуется авторизация"
        case "NEEDS_ATTENTION": return "требуется проверка"
        case "UNMONITORED": return "нужен перезапуск туннеля"
        case "OFFLINE": return "локальная служба недоступна"
        default: return "проверка"
        }
    }
    private var terminalParts: [ServiceLine] {
        guard let t=model.state?.terminal else {
            return ["Terminal MCP · PTY / Jobs", "Secure MCP tunnel"].enumerated().map {
                ServiceLine(id:"t\($0.offset)",name:$0.element,up:false,status:"Ожидание")
            }
        }
        let h=model.state?.connectionHealth?.terminal
        let mcp = terminalView.state != "stale" && h?.fresh(model.healthClock) == true && h?.mcp == true
        let tunnel = terminalView.state != "stale" && h?.fresh(model.healthClock) == true && h?.tunnel == "ready"
        return [
            ServiceLine(id:"oneshot", name:"Terminal MCP · PTY / Jobs", up:t.oneshot.running && mcp, status:!t.oneshot.running ? "Остановлен" : mcp ? "MCP готов" : "Не подтверждён", caution:t.oneshot.running && !mcp),
            ServiceLine(id:"terminal-tunnel", name:"Secure MCP tunnel", up:t.tunnel.running && tunnel, status:t.tunnel.running ? h?.tunnelLabel ?? "Не проверено" : "Остановлен", caution:t.tunnel.running && !tunnel)
        ]
    }
    private var browserParts: [ServiceLine] {
        guard let p=model.state?.playwright else {
            return ["Chrome Extension · 8931", "Safe proxy · 8940", "Secure MCP tunnel"].enumerated().map {
                ServiceLine(id:"p\($0.offset)",name:$0.element,up:false,status:"Ожидание")
            }
        }
        let h=model.state?.connectionHealth?.browser
        let recent = browserView.state != "stale" && h?.fresh(model.healthClock) == true
        let age = h?.lastBrowserAt.map { Date().timeIntervalSince1970 - $0/1000 }
        let browser = recent && h?.browser == "ready" && (age.map { $0 >= 0 && $0 <= 300 } ?? false)
        let mcp = recent && h?.mcp == true
        let tunnel = recent && h?.tunnel == "ready"
        return [
            ServiceLine(id:"browser", name:"Chrome Extension · 8931", up:p.browser.running && browser,
                        status:!p.browser.running ? "Остановлен" : browser ? "Подключено" : h?.browser == "failed" ? "Нет связи" : "Не подтверждено", caution:p.browser.running && !browser),
            ServiceLine(id:"proxy", name:"Safe proxy · 8940", up:p.proxy.running && mcp,
                        status:!p.proxy.running ? "Остановлен" : mcp ? "MCP готов" : "Не подтверждён", caution:p.proxy.running && !mcp),
            ServiceLine(id:"browser-tunnel", name:"Secure MCP tunnel", up:p.tunnel.running && tunnel,
                        status:!p.configured ? "Не настроен" : p.tunnel.running ? h?.tunnelLabel ?? "Не проверено" : "Остановлен", caution:!p.configured || (p.tunnel.running && !tunnel))
        ]
    }

    var body: some View {
        HStack(spacing: 0) {
            SidebarView(activeCount: activeCount, section: $section, unreadCount: bus.unreadCount)
            if section == "onboarding" {
                OnboardingView()
            } else if section == "messages" {
                MessagingView().environmentObject(bus)
            } else if section == "settings" {
                TunnelSettingsView().environmentObject(model)
            } else if section == "skills" {
                SkillsView()
            } else if section == "autosend" {
                ScheduledMessagesView()
            } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    HStack(alignment: .center) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("CONTROL CENTER")
                                .font(.system(size: 10, weight: .bold, design: .monospaced))
                                .tracking(2).foregroundStyle(Palette.accent)
                            Text("Сервисы MCP")
                                .font(.system(size: 29, weight: .bold, design: .rounded))
                                .foregroundStyle(Palette.ink)
                            Text("Управление подключениями ChatGPT на этом Mac")
                                .font(.system(size: 12.5)).foregroundStyle(Palette.muted)
                            Text("McpGo v" + (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "—") +
                                 (Bundle.main.bundleIdentifier == "local.mcphub.native.dev" ? " · Dev-сборка" : ""))
                                .font(.system(size: 11, weight: .medium, design: .monospaced))
                                .foregroundStyle(Palette.quiet)
                        }
                        Spacer()
                        Button {
                            Task { await model.refresh() }
                        } label: {
                            Label("Обновить", systemImage: "arrow.clockwise")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(Palette.muted)
                                .padding(.horizontal, 15)
                                .frame(height: 36)
                                .background(Palette.panel, in: RoundedRectangle(cornerRadius: 10))
                                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Palette.stroke))
                        }
                        .buttonStyle(HubInteractiveButtonStyle())
                        .help("Обновить статусы подключений")
                    }
                    .padding(.bottom, 3)

                    HStack(spacing: 13) {
                        Image(systemName: "waveform.path")
                            .font(.system(size: 17, weight: .medium))
                            .foregroundStyle(Palette.accent)
                            .frame(width: 40, height: 40)
                            .background(Palette.accentSoft, in: RoundedRectangle(cornerRadius: 10))
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Локальные подключения")
                                .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Palette.ink)
                            Text(activeCount == 2 ? "Локальный MCP и связь с OpenAI подтверждены" : activeCount == 1 ? "Одна система готова" : "Нет подтверждённых подключений")
                                .font(.system(size: 11.5)).foregroundStyle(Palette.muted)
                        }
                        Spacer(minLength: 8)
                        Text("\(activeCount) / 2")
                            .font(.system(size: 23, weight: .semibold, design: .rounded))
                            .monospacedDigit().foregroundStyle(Palette.ink)
                        Rectangle().fill(Palette.stroke).frame(width: 1, height: 30).padding(.horizontal, 4)
                        Label("127.0.0.1", systemImage: "lock.fill")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(Palette.quiet)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .background(Palette.panel, in: RoundedRectangle(cornerRadius: 14))
                    .overlay(RoundedRectangle(cornerRadius: 14).stroke(Palette.stroke.opacity(0.75)))

                    HStack(spacing: 8) {
                        Text("ПОДКЛЮЧЕНИЯ")
                            .font(.system(size: 10, weight: .bold))
                            .tracking(1.5).foregroundStyle(Palette.quiet)
                        Rectangle().fill(Palette.stroke.opacity(0.70)).frame(height: 1)
                    }
                    .padding(.top, 3)

                    ServicePanel(name:"Терминал", sub:"Локальный MCP  ·  Команды и задачи Mac", symbol:"terminal", group:"terminal",
                                 components:terminalParts, up:terminalOn,
                                 partial:!["ready","stopped","unconfigured"].contains(terminalView.state),
                                 footnote:terminalView.detail, summaryLabel:terminalView.label,
                                 mcpVersion:model.state?.mcpVersions?.terminal ??
                                     McpGoPaths.installedMCPVersion("terminal/mcp-version.json"),
                                 recoveryStatus:recoveryTitle(model.state?.recovery?.terminal))

                    ServicePanel(name:"Playwright", sub:"Личный Google Chrome · Extension", symbol:"globe", group:"playwright",
                                 components:browserParts, up:browserOn,
                                 partial:!["ready","stopped","unconfigured"].contains(browserView.state),
                                 footnote:browserView.detail, summaryLabel:browserView.label,
                                 mcpVersion:model.state?.mcpVersions?.playwright ??
                                     McpGoPaths.installedMCPVersion("playwright/node_modules/@playwright/mcp/package.json"),
                                 recoveryStatus:recoveryTitle(model.state?.recovery?.playwright))

                    VStack(alignment:.leading,spacing:8) {
                        Text("Доступность в конкретном чате подтверждается только вызовом инструмента из этого чата.")
                            .font(.system(size:11)).foregroundStyle(Palette.muted)
                        HStack {
                            ActionButton(title:"Проверить локально",symbol:"checkmark.shield",kind:"normal",disabled:model.isBusy("system")) {
                                Task { await model.perform("verify-connection",group:"system") }
                            }
                            ActionButton(title:"Terminal Tunnel",symbol:"arrow.clockwise",kind:"normal",disabled:model.isBusy("terminal") || !terminalView.canRecover) {
                                Task { await model.perform("recover-tunnel",group:"terminal") }
                            }
                            ActionButton(title:"Browser Tunnel",symbol:"arrow.clockwise",kind:"normal",disabled:model.isBusy("playwright") || !browserView.canRecover) {
                                Task { await model.perform("recover-tunnel",group:"playwright") }
                            }
                        }
                        Button("Скопировать тест для ChatGPT") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString("Проверь McpGo именно из этого чата: вызови Terminal с безвредной командой echo MCPGO_OK и Playwright: сначала mcpgo_workspace, затем browser_tabs(action=list) с возвращённым workspace_id. Не открывай и не закрывай вкладки. Сообщи отдельно, какие вызовы реально прошли, какие отсутствуют или завершились ошибкой. Не заменяй проверку предположением.",forType:.string)
                            model.notice = "Вставь скопированный тест в нужный чат ChatGPT."
                        }
                        .font(.system(size:12))
                        if let h=model.state?.connectionHealth {
                            if let stamp=h.terminal.checkedAt {
                                Text("Последняя локальная проверка: " + Date(timeIntervalSince1970:stamp/1000).formatted())
                                    .font(.system(size:11)).foregroundStyle(Palette.muted)
                            }
                            if let stamp=h.terminal.lastCallAt {
                                Text("Последний успешный Terminal MCP-вызов: " + Date(timeIntervalSince1970:stamp/1000).formatted())
                                    .font(.system(size:11)).foregroundStyle(Palette.muted)
                            }
                            if let stamp=h.browser.lastBrowserAt {
                                Text("Последний успешный браузерный вызов: " + Date(timeIntervalSince1970:stamp/1000).formatted())
                                    .font(.system(size:11)).foregroundStyle(Palette.muted)
                            }
                        }
                        DisclosureGroup("История состояния подключений") {
                            ForEach(Array((model.state?.connectionHistory ?? []).suffix(8).reversed().enumerated()),id:\.offset) { _, event in
                                Text(Date(timeIntervalSince1970:event.at/1000).formatted() + " · " + (event.channel=="terminal" ? "Terminal" : "Playwright") + " · " + (event.reason ?? event.state))
                                    .font(.system(size:11)).foregroundStyle(Palette.muted)
                                    .frame(maxWidth:.infinity,alignment:.leading)
                            }
                        }
                        .font(.system(size:12))
                    }
                    .padding(14)
                    .background(Palette.panel,in:RoundedRectangle(cornerRadius:12))

                    HStack(spacing: 8) {
                        if model.busy {
                            ProgressView().controlSize(.small).tint(Palette.accent)
                            Text("Выполняется действие…")
                        } else if let error=model.error {
                            Image(systemName:"exclamationmark.triangle.fill").foregroundStyle(Palette.red)
                            VStack(alignment:.leading,spacing:7) {
                                Text(error).foregroundStyle(Palette.red)
                                    .fixedSize(horizontal:false,vertical:true)
                                Button {
                                    section = "onboarding"
                                } label: {
                                    Label("Открыть «Первое подключение»",systemImage:"arrow.up.right")
                                        .font(.system(size:12,weight:.semibold))
                                        .foregroundStyle(Palette.accent)
                                }
                                .buttonStyle(.plain)
                                .accessibilityHint("Перейти к мастеру настройки McpGo")
                            }
                        } else if let notice=model.notice {
                            Image(systemName:"checkmark.circle.fill").foregroundStyle(Palette.online)
                            Text(notice).foregroundStyle(Palette.muted)
                        } else {
                            Image(systemName:"checkmark.shield").foregroundStyle(Palette.quiet)
                            Text("Все команды выполняются только на этом Mac")
                        }
                        Spacer()
                        if let date=model.updated {
                            Text("Обновлено \(date.formatted(date:.omitted,time:.standard))")
                                .monospacedDigit()
                        }
                    }
                    .font(.system(size: 11))
                    .foregroundStyle(Palette.quiet)
                    .padding(.top, 2)
                }
                .padding(.horizontal, 27)
                .padding(.top, 31)
                .padding(.bottom, 27)
            }
            .scrollIndicators(.hidden)
            .background(Palette.background)
            }
        }
        .background(Palette.background)
        .task { await bus.refresh() }
    }
}

@main struct McpGo: App {
    @StateObject private var model = HubModel()
    var body: some Scene {
        WindowGroup("McpGo") {
            DashboardView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
                .frame(minWidth: 990, minHeight: 690)
                .onAppear { NSApp.appearance = NSAppearance(named: .darkAqua) }
        }
        .windowStyle(.titleBar)
        .defaultSize(width: 1100, height: 800)
        .commands {
            CommandGroup(after: .appInfo) {
                Button("Обновить состояние") { Task { await model.refresh() } }
                    .keyboardShortcut("r", modifiers:[.command])
            }
        }
    }
}
