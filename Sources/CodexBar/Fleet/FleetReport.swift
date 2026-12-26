import CodexBarCore
import Foundation

/// The native menu renders CodexBar's cost snapshot with the paired clients' window totals.
struct FleetReport: Decodable, Sendable {
    struct Window: Decodable, Sendable {
        let start: Double
        let reset: Double
        let tokens: Int
        let usd: Double
        let count: Int
        let unpriced: Int

        func week(offset: Int, partial: Bool) -> CostUsageQuotaWeek {
            CostUsageQuotaWeek(
                offset: offset,
                start: Date(timeIntervalSince1970: self.start / 1000),
                end: Date(timeIntervalSince1970: self.reset / 1000),
                totalTokens: self.tokens,
                totalCostUSD: self.unpriced > 0 && self.unpriced == self.count ? nil : self.usd,
                entryCount: self.count,
                tokensAreComplete: !partial,
                costIsComplete: !partial && self.unpriced == 0)
        }
    }

    let windows: [Window]?
    struct Totals: Decodable, Sendable {
        let tokens: Int
        let usd: Double
        let count: Int
        let unpriced: Int
        let assumed: Int
        let input: Int
        let output: Int
        let cached: Int
        let models: [String: Totals]?
        let label: String?
        let path: String?
        let id: String?
        let at: Double?
        let device: String?

        var cost: Double? {
            self.unpriced > 0 && self.unpriced == self.count ? nil : self.usd
        }

        var breakdown: [CostUsageDailyReport.ModelBreakdown] {
            (self.models ?? [:]).map { key, value in
                CostUsageDailyReport.ModelBreakdown(
                    modelName: key,
                    costUSD: value.cost,
                    totalTokens: value.tokens,
                    requestCount: value.count,
                    inputTokens: value.input,
                    outputTokens: value.output,
                    cacheReadTokens: value.cached,
                    incompleteRequestCount: value.unpriced)
            }.sorted { ($0.totalTokens ?? 0) > ($1.totalTokens ?? 0) }
        }

        func entry(day: String) -> CostUsageDailyReport.Entry {
            let models = self.breakdown
            return .init(
                date: day,
                inputTokens: self.input,
                outputTokens: self.output,
                cacheReadTokens: self.cached,
                totalTokens: self.tokens,
                requestCount: self.count,
                costUSD: self.cost,
                modelsUsed: models.map(\.modelName),
                modelBreakdowns: models,
                unpricedRequestCount: self.unpriced,
                estimatedRequestCount: self.count - self.unpriced)
        }
    }

    struct Status: Decodable, Sendable {
        struct Scan: Decodable, Sendable {
            let done: Int
            let total: Int
            let errors: Int
            let excluded: Int?
        }

        let scan: Scan?
        let syncError: String?
    }

    let device: String
    let devices: [String: Totals]
    let peers: [String: Double]
    let days: Int
    let zone: String
    let conflicts: Int
    let status: Status
    let daily: [String: Totals]
    let total: Totals
    let projects: [Totals]
    let sessions: [Totals]
    let slices: [[Double?]]

    func snapshot(now: Date = Date()) -> CostUsageTokenSnapshot {
        let entries = self.daily.map { $1.entry(day: $0) }.sorted { $0.date < $1.date }
        let projects = self.projects.map {
            CostUsageProjectBreakdown(
                name: $0.label ?? "",
                path: $0.path,
                totalTokens: $0.tokens,
                totalCostUSD: $0.cost,
                daily: [],
                modelBreakdowns: nil)
        }
        let sessions = self.sessions.compactMap { row -> CostUsageSessionBreakdown? in
            guard let id = row.id, let at = row.at else { return nil }
            return .init(
                sessionID: id,
                lastActivity: Date(timeIntervalSince1970: at / 1000),
                inputTokens: row.input,
                cachedInputTokens: row.cached,
                outputTokens: row.output,
                totalTokens: row.tokens,
                requestCount: row.count,
                costUSD: row.cost,
                modelBreakdowns: row.breakdown,
                projectName: row.label,
                title: row.label)
        }
        let events = self.slices.compactMap { row -> CostUsageTimedEntry? in
            guard row.count == 3, let at = row[0], let tokens = row[1], let count = Int(exactly: tokens)
            else { return nil }
            return .init(
                timestamp: Date(timeIntervalSince1970: at / 1000),
                totalTokens: count,
                costUSD: row[2])
        }
        let partial = self.conflicts > 0 || self.status.scan?.errors != 0 ||
            self.status.scan?.done != self.status.scan?.total || (self.status.scan?.excluded ?? 0) > 0 ||
            self.status.syncError?.isEmpty != true
        var snapshot = CostUsageTokenSnapshot(
            sessionTokens: entries.last?.totalTokens,
            sessionCostUSD: entries.last?.costUSD,
            sessionRequests: entries.last?.requestCount,
            last30DaysTokens: self.total.tokens,
            last30DaysCostUSD: self.total.cost,
            last30DaysRequests: self.total.count,
            historyDays: self.days,
            historyCoverageIsEstablished: true,
            historyScanIsPartial: partial,
            costProvenance: .listPriceEstimate,
            daily: entries,
            projects: projects,
            sessions: sessions,
            detailsAreComplete: true,
            quotaSlices: events,
            updatedAt: now)
        if let windows = self.windows, !windows.isEmpty {
            snapshot.fleetQuotaWeeks = windows.enumerated().map { $1.week(offset: $0, partial: partial) }
        }
        return snapshot
    }
}
