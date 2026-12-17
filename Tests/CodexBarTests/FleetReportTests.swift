import CodexBarCore
import Foundation
import Testing
@testable import CodexBar

struct FleetReportTests {
    @Test
    func `Fleet totals feed the original menu and its native daily and session charts`() throws {
        let sample = """
        {"tokens":150,"usd":0.75,"count":1,"unpriced":0,"assumed":0,
         "input":120,"output":30,"cached":20}
        """
        let detail = """
        {"tokens":150,"usd":0.75,"count":1,"unpriced":0,"assumed":0,
         "input":120,"output":30,"cached":20,"id":"sample","label":"Example",
         "at":1767261600000,"models":{"test-model":\(sample)}}
        """
        let data = """
        {"device":"","devices":{"Mac":\(sample)},"peers":{"Mac":1767261600000},
         "days":30,"zone":"Asia/Singapore","conflicts":0,
         "status":{"scan":{"done":1,"total":1,"errors":0,"excluded":0},"syncError":""},
         "daily":{"2026-01-01":\(detail)},"total":\(sample),"projects":[\(detail)],
         "sessions":[\(detail)],"slices":[[1767261600000,150,0.75]]}
        """
        let report = try JSONDecoder().decode(FleetReport.self, from: Data(data.utf8))
        let now = Date(timeIntervalSince1970: 1_767_261_600)
        let snapshot = report.snapshot(now: now)
        #expect(snapshot.last30DaysTokens == 150)
        #expect(snapshot.sessionCostUSD == 0.75)
        #expect(snapshot.daily.first?.modelBreakdowns?.first?.totalTokens == 150)
        #expect(snapshot.projects.first?.name == "Example")
        #expect(snapshot.sessions.first?.cachedInputTokens == 20)
        #expect(snapshot.quotaSlices.first?.timestamp == now)
        #expect(snapshot.historyIsFullyScanned)
        #expect(snapshot.costProvenance == .listPriceEstimate)
    }
}
