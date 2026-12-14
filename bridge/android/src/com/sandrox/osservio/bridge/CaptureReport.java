package com.sandrox.osservio.bridge;

import com.sandrox.osservio.core.CaptureStatistics;
import com.sandrox.osservio.core.DiagnosticRecoveryReceipt;
import com.sandrox.osservio.core.SystemDiagnosticRecovery;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONObject;
import static com.sandrox.osservio.bridge.Command.*;

final class CaptureReport {
    private CaptureReport() { }
    static String counters(CaptureStatistics.Snapshot snapshot) {
        Map<String, Object> sources = new LinkedHashMap<>();
        for (CaptureStatistics.Source source : CaptureStatistics.Source.values()) {
            Map<String, String> row = new LinkedHashMap<>();
            for (CaptureStatistics.Outcome outcome : CaptureStatistics.Outcome.values()) {
                row.put(code(outcome), Long.toString(snapshot.count(source, outcome)));
            }
            sources.put(code(source), row);
        }
        return reply("ok", "counts", new JSONObject(sources), "startedAtMillis", Long.toString(snapshot.startedAtMillis),
            "incomplete", snapshot.isIncomplete);
    }
    static JSONObject recovery(DiagnosticRecoveryReceipt r, SystemDiagnosticRecovery.Error error) {
        Map<String, Object> values = new LinkedHashMap<>();
        if (error != null) {
            values.put("state", "failed");
            values.put("error", code(error.kind));
            if (error.sourceError != null) values.put("reason", code(error.sourceError));
            if (error.persistenceError != null) values.put("reason", code(error.persistenceError));
        } else {
            values.put("state", "complete");
            values.put("source", code(r.source));
            values.put("observedAtMillis", Long.toString(r.observedAtMillis));
            values.put("savedCount", r.savedCount);
            values.put("alreadyProcessedCount", r.alreadyProcessedCount);
            values.put("ignoredExitCount", r.ignoredExitCount);
            values.put("outsideWindowCount", r.outsideWindowCount);
            values.put("capacityExcludedCount", r.capacityExcludedCount);
            values.put("sourceRejectedCount", r.sourceRejectedCount);
            values.put("sourceExcludedCount", r.sourceExcludedCount);
            values.put("sourceLimitReached", r.sourceLimitReached);
        }
        return new JSONObject(values);
    }
}
