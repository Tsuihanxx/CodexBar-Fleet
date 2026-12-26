import AppKit
import CodexBarCore

@MainActor
final class FleetClient {
    nonisolated static let enabled = Bundle.main.bundleIdentifier == "local.codexbar.fleet"
    static let shared = FleetClient()
    static let directory = URL.applicationSupportDirectory.appendingPathComponent("CodexBarFleet")
    static let preferencesURL = directory.appendingPathComponent("settings.json")

    weak var store: UsageStore?
    private var process: Process?
    private var commands: FileHandle?
    private var generation = UUID()
    private(set) var report: FleetReport?
    private(set) var failure: String?
    private(set) var device = ""
    private var days = 30
    private var sentQuotaAt: Date?

    static func prepare() throws {
        let fm = FileManager.default
        try fm.createDirectory(
            at: self.directory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700])
        let url = self.directory.appendingPathComponent("native/config.json")
        setenv("CODEXBAR_CONFIG", url.path, 1)
        setenv("CODEXBAR_DISABLE_KEYCHAIN_ACCESS", "1", 1)
        let defaults = UserDefaults.standard
        if !fm.fileExists(atPath: url.path) {
            var config = CodexBarConfig.makeDefault()
            for index in config.providers.indices {
                let isCodex = config.providers[index].id == .codex
                config.providers[index].enabled = isCodex
                if isCodex {
                    config.providers[index].source = .oauth
                    config.providers[index].cookieSource = .off
                }
            }
            try CodexBarConfigStore(fileURL: url).save(config)
            // Only appearance preferences are imported. Accounts, scripts and secrets stay separate.
            let original = defaults.persistentDomain(forName: "com.steipete.codexbar") ?? [:]
            for key in [
                "appLanguage",
                "usageBarsShowUsed",
                "costSummaryDisplayStyle",
                "menuBarLayoutV8",
                "menuBarShowsBrandIconWithPercent",
                "menuBarHidesCritters",
                "menuBarMetricPreferences",
                "hidePersonalInfo",
                "tokenCostUsageBucketTimeZone",
                "showCredits",
                "mergeIcons",
            ] {
                if let value = original[key] { defaults.set(value, forKey: key) }
            }
            defaults.set(true, forKey: "tokenCostUsageEnabled")
            defaults.set(true, forKey: "codexLocalSessionCostLedgerEnabled")
            defaults.set(false, forKey: "openAIWebAccessEnabled")
            defaults.set(fm.fileExists(atPath: self.preferencesURL.path), forKey: "launchAtLogin")
        }
        if !fm.fileExists(atPath: self.preferencesURL.path) {
            let config: [String: Any] = [
                "device": "Mac " + String(UUID().uuidString.prefix(6)), "mode": "off",
                "zone": TimeZone.current.identifier, "trustHome": false,
            ]
            try self.savePreferences(config)
        }
    }

    static func savePreferences(_ config: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: config)
        try data.write(to: self.preferencesURL, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: self.preferencesURL.path)
    }

    func start(store: UsageStore) {
        self.stop()
        self.sentQuotaAt = nil
        self.store = store
        self.failure = nil
        self.days = min(store.settings.costUsageHistoryDays, 365)
        let job = Process()
        let input = Pipe()
        let output = Pipe()
        let resources = Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/Fleet")
        job.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/FleetNode")
        job.arguments = [
            resources.appendingPathComponent("native.cjs").path,
            Self.directory.path,
            self.device,
            String(self.days),
        ]
        job.standardInput = input
        job.standardOutput = output
        job.environment = ProcessInfo.processInfo.environment.filter {
            ["HOME", "PATH", "LANG", "TMPDIR", "CODEX_HOME"].contains($0.key)
        }
        let token = self.generation
        job.terminationHandler = { _ in
            Task { @MainActor in
                guard token == self.generation else { return }
                self.unavailable("统计进程已退出，正在重新连接")
                try? await Task.sleep(for: .seconds(10))
                if token == self.generation, let store = self.store { self.start(store: store) }
            }
        }
        do {
            try job.run()
        } catch {
            self.unavailable(error.localizedDescription)
            return
        }
        self.process = job
        self.commands = input.fileHandleForWriting
        DispatchQueue.global(qos: .utility).async {
            Self.read(output.fileHandleForReading, token: token)
        }
    }

    private nonisolated static func read(_ output: FileHandle, token: UUID) {
        var buffer = Data()
        while true {
            let chunk = output.availableData
            guard !chunk.isEmpty else { break }
            buffer.append(chunk)
            while let end = buffer.firstIndex(of: 10) {
                let line = buffer.prefix(upTo: end)
                defer { buffer.removeSubrange(...end) }
                do {
                    let report = try JSONDecoder().decode(FleetReport.self, from: line)
                    let snapshot = report.snapshot()
                    Task { @MainActor in
                        guard self.shared.generation == token else { return }
                        self.shared.apply(report, snapshot: snapshot)
                    }
                } catch {
                    let message = (try? JSONDecoder().decode([String: String].self, from: line))?["error"]
                    Task { @MainActor in
                        guard self.shared.generation == token else { return }
                        self.shared.unavailable(message ?? "无法读取统计结果")
                    }
                }
            }
        }
    }

    private func apply(_ report: FleetReport, snapshot: CostUsageTokenSnapshot) {
        guard let store, report.device == self.device, report.days == self.days else { return }
        guard store.settings.codexActiveSource == .liveSystem else {
            self.unavailable("请选择 System Account 查看同步统计")
            return
        }
        self.report = report
        self.failure = nil
        self.sendWeeklyObservation(from: store)
        if store.settings.costUsageBucketTimeZoneIdentifier != report.zone {
            store.settings.costUsageBucketTimeZoneIdentifier = report.zone
        }
        store.tokenErrors[.codex] = nil
        store.publishTokenSnapshot(snapshot, for: .codex)
    }

    private func sendWeeklyObservation(from store: UsageStore) {
        guard let commands, let usage = store.snapshot(for: .codex), usage.updatedAt != self.sentQuotaAt else { return }
        let presentation = ProviderDescriptorRegistry.descriptor(for: .codex).presentation
        guard let weekly = presentation.semanticWindows(snapshot: usage).weekly,
              let reset = CostUsageTokenSnapshot.quotaWeekReset(from: weekly) else { return }
        let weeklySample = [
            "at": (usage.updatedAt.timeIntervalSince1970 * 1000).rounded(),
            "reset": (reset.timeIntervalSince1970 * 1000).rounded(),
            "used": weekly.usedPercent,
        ]
        do {
            var payload = try JSONSerialization.data(withJSONObject: ["weekly": weeklySample])
            payload.append(10)
            try commands.write(contentsOf: payload)
            self.sentQuotaAt = usage.updatedAt
        } catch {
            self.failure = error.localizedDescription
        }
    }

    private func unavailable(_ reason: String) {
        self.failure = reason
        self.report = nil
        self.store?.clearTokenSnapshot(for: .codex)
        self.store?.tokenErrors[.codex] = reason
    }

    func stop() {
        self.generation = UUID()
        try? self.commands?.close()
        self.commands = nil
        self.process = nil
    }

    func select(_ device: String) {
        self.device = device
        self.store?.clearTokenSnapshot(for: .codex)
        self.refresh(force: true)
    }

    func refresh(force: Bool) {
        guard let store, let commands else { return }
        let days = min(365, store.settings.costUsageHistoryDays)
        guard force || self.days != days || self.report == nil || store.tokenSnapshot(for: .codex) == nil
        else { return }
        self.days = days
        do {
            var payload = try JSONSerialization.data(withJSONObject: ["device": self.device, "days": days])
            payload.append(10)
            try commands.write(contentsOf: payload)
        } catch {
            self.unavailable(error.localizedDescription)
        }
    }
}
