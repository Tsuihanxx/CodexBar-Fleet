import AppKit
import CodexBarCore
import ServiceManagement

extension StatusItemController {
    /// Inspect the real menu tree without moving the pointer or exposing account and project names.
    func verifyFleetMenu() {
        Task { @MainActor [weak self] in
            guard let self else { return }
            for _ in 0..<40 {
                if self.store.tokenSnapshot(for: .codex) != nil, self.store.snapshot(for: .codex) != nil,
                   FleetClient.shared.report?.status.syncError != nil { break }
                try? await Task.sleep(for: .seconds(1))
            }
            let menu = self.makeMenu(for: .codex)
            self.populateMenu(menu, provider: .codex)
            let snapshot = self.store.tokenSnapshot(for: .codex)
            var result: [String: Any] = [
                "menu": String(describing: type(of: menu)),
                "items": menu.numberOfItems,
                "quota": self.store.snapshot(for: .codex) != nil,
                "days": snapshot?.daily.count ?? 0,
                "tokens": snapshot?.last30DaysTokens ?? 0,
                "projects": snapshot?.projects.count ?? 0,
                "sessions": snapshot?.sessions.count ?? 0,
                "devices": FleetClient.shared.report?.peers.count ?? 0,
                "login": SMAppService.mainApp.status == .enabled,
                "providers": self.store.enabledFirstPartyProvidersForDisplay().map(\.rawValue),
                "date": Date.now.timeIntervalSince1970,
            ]
            if let weeks = snapshot?.fleetQuotaWeeks {
                result["windows"] = weeks.map { week in
                    [
                        "start": week.start.timeIntervalSince1970 * 1000,
                        "reset": week.end.timeIntervalSince1970 * 1000,
                        "tokens": Double(week.totalTokens ?? 0),
                        "usd": week.totalCostUSD ?? 0,
                    ]
                }
            }
            for key in ["usageHistorySubmenu", "menuCardCost"] {
                guard let item = menu.items.first(where: { $0.representedObject as? String == key }),
                      let child = item.submenu else { continue }
                self.menuWillOpen(child)
                result[key] = [
                    "attached": child.supermenu === menu && item.menu === menu,
                    "row": menu.index(of: item),
                    "views": child.items.compactMap(\.view).count,
                ]
                self.menuDidClose(child)
            }
            let json = try JSONSerialization.data(withJSONObject: result)
            try json.write(to: FleetClient.directory.appendingPathComponent("native-ui-check.json"), options: .atomic)
        }
    }

    func addFleetDevices(to menu: NSMenu) {
        let client = FleetClient.shared
        let report = client.report
        let title = client.device.isEmpty ? "全部设备" : client.device
        let disconnected = client.failure != nil || report?.status.syncError?.isEmpty == false
        let parent = NSMenuItem(title: disconnected ? title + " · 同步未完成" : title, action: nil, keyEquivalent: "")
        let devices = NSMenu(title: title)
        devices.autoenablesItems = false
        let names = Set(report?.peers.keys.map(\.self) ?? []).union(report?.devices.keys.map(\.self) ?? [])
        for name in [""] + names.sorted() {
            let total = name.isEmpty ? report?.total : report?.devices[name]
            let tokens = (total?.tokens ?? 0).formatted(.number.notation(.compactName))
            let amount = total?.cost.map { $0.formatted(.currency(code: "USD")) } ?? "—"
            let label = name.isEmpty ? "全部设备" : name
            let item = devices.addItem(
                withTitle: "\(label)    \(tokens) · \(amount)",
                action: #selector(self.chooseFleetDevice(_:)),
                keyEquivalent: "")
            item.target = self
            item.representedObject = name
            item.state = client.device == name ? .on : .off
        }
        devices.addItem(.separator())
        if let error = client.failure ?? report?.status.syncError, !error.isEmpty {
            devices.addItem(withTitle: error, action: nil, keyEquivalent: "").isEnabled = false
        } else if let report {
            for name in report.peers.keys.sorted() {
                guard let time = report.peers[name] else { continue }
                let stamp = Date(timeIntervalSince1970: time / 1000)
                let date = stamp.formatted(date: .abbreviated, time: .standard)
                devices.addItem(withTitle: "\(name) · \(date)", action: nil, keyEquivalent: "").isEnabled = false
            }
            if let scan = report.status.scan, scan.errors > 0 || scan.done < scan.total {
                let text = "索引 \(scan.done) / \(scan.total) · \(scan.errors) 个文件未读取"
                devices.addItem(withTitle: text, action: nil, keyEquivalent: "").isEnabled = false
            }
            let coverage = "按目录归属 \(report.total.assumed) · 冲突 \(report.conflicts) · 未定价 \(report.total.unpriced)"
            devices.addItem(withTitle: coverage, action: nil, keyEquivalent: "").isEnabled = false
        }
        devices.addItem(withTitle: "同步设置…", action: #selector(self.openFleetSettings), keyEquivalent: "")
            .target = self
        parent.submenu = devices
        if menu.items.last?.isSeparatorItem == true {
            menu.insertItem(parent, at: menu.numberOfItems - 1)
        } else {
            menu.addItem(parent)
            menu.addItem(.separator())
        }
    }

    @objc private func chooseFleetDevice(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String else { return }
        FleetClient.shared.select(name)
        self.invalidateMenus()
    }

    @objc private func openFleetSettings() {
        Task { @MainActor in
            await Task.yield()
            NSApp.activate(ignoringOtherApps: true)
            do {
                try FleetPreferences.show(store: self.store)
            } catch {
                NSAlert(error: error).runModal()
            }
        }
    }
}

@MainActor
private enum FleetPreferences {
    static func show(store: UsageStore) throws {
        let data = try Data(contentsOf: FleetClient.preferencesURL)
        guard var config = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let alert = NSAlert()
        alert.messageText = "跨设备同步"
        alert.informativeText = "使用同一个 ChatGPT 订阅。两台 Mac 可选择同一个 iCloud Drive 文件夹。"
        let modes = ["off", "hub", "cloud"]
        let mode = NSPopUpButton()
        mode.addItems(withTitles: ["仅本机", "个人中心", "iCloud Drive"])
        mode.selectItem(at: modes.firstIndex(of: config["mode"] as? String ?? "off") ?? 0)
        let address = NSTextField(string: config["url"] as? String ?? "")
        address.placeholderString = "个人中心地址"
        let key = NSSecureTextField()
        key.placeholderString = config["key"] == nil ? "配对密钥" : "已配对，留空保留原密钥"
        let extra = NSTextField(string: (config["extraHomes"] as? [String])?.first ?? "")
        extra.placeholderString = "额外的 Codex 目录（可选）"
        let trust = NSButton(checkboxWithTitle: "目录仅供此订阅使用，计入无账号标识的旧记录", target: nil, action: nil)
        trust.state = config["trustHome"] as? Bool == true ? .on : .off
        let name = NSTextField(labelWithString: "本机：\(config["device"] as? String ?? "")")
        let stack = NSStackView(views: [name, mode, address, key, extra, trust])
        stack.orientation = .vertical
        stack.alignment = .leading
        for field in [mode, address, key, extra] as [NSView] {
            field.widthAnchor.constraint(equalToConstant: 335).isActive = true
        }
        stack.frame.size = stack.fittingSize
        alert.accessoryView = stack
        alert.addButton(withTitle: "保存")
        alert.addButton(withTitle: "取消")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        config["mode"] = modes[mode.indexOfSelectedItem]
        config["trustHome"] = trust.state == .on
        config["extraHomes"] = extra.stringValue.isEmpty ? [] : [extra.stringValue]
        if mode.indexOfSelectedItem == 2 {
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.canCreateDirectories = true
            panel.directoryURL = (config["folder"] as? String).map { URL(fileURLWithPath: $0) }
            guard panel.runModal() == .OK, let folder = panel.url else { return }
            config["folder"] = folder.path
        } else if mode.indexOfSelectedItem == 1 {
            guard let url = URL(string: address.stringValue), ["https", "http"].contains(url.scheme),
                  url.host != nil else { throw URLError(.badURL) }
            config["url"] = address.stringValue
            if !key.stringValue.isEmpty { config["key"] = key.stringValue }
            guard let secret = config["key"] as? String, secret.range(
                of: "^[a-f0-9]{64}$",
                options: .regularExpression) != nil
            else { throw URLError(.userAuthenticationRequired) }
        }
        try FleetClient.savePreferences(config)
        FleetClient.shared.start(store: store)
        FleetClient.shared.select("")
    }
}
