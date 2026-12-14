import Foundation
import OsservioCore

enum CaptureReport {
    static func counters(_ snapshot: CaptureStatistics.Snapshot) -> String {
        var sources: [String: [String: String]] = [:]
        for source in CaptureStatistics.Source.allCases {
            var row: [String: String] = [:]
            for outcome in CaptureStatistics.Outcome.allCases {
                row[String(describing: outcome)] = String(snapshot.count(source, outcome))
            }
            sources[String(describing: source)] = row
        }
        return reply("ok", ["counts": sources, "startedAtMillis": String(snapshot.startedAtMillis), "incomplete": snapshot.isIncomplete])
    }
    static func recovery(_ result: Result<DiagnosticRecoveryReceipt, DiagnosticRecoveryError>) -> [String: Any] {
        switch result {
        case .success(let r):
            return ["state": "complete", "source": r.source.rawValue, "observedAtMillis": String(r.observedAtMillis),
                "savedCount": r.savedCount, "alreadyProcessedCount": r.alreadyProcessedCount, "ignoredExitCount": r.ignoredExitCount,
                "outsideWindowCount": r.outsideWindowCount, "capacityExcludedCount": r.capacityExcludedCount,
                "sourceRejectedCount": r.sourceRejectedCount, "sourceExcludedCount": r.sourceExcludedCount,
                "sourceLimitReached": r.sourceLimitReached]
        case .failure(.source(let error)): return ["state": "failed", "error": "source", "reason": String(describing: error)]
        case .failure(.persistence(let error)): return ["state": "failed", "error": "persistence", "reason": String(describing: error)]
        case .failure(let error): return ["state": "failed", "error": String(describing: error)]
        }
    }
}
