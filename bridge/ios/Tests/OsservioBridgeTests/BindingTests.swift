import XCTest
@testable import OsservioBridge

final class BindingTests: XCTestCase {
    private func command(_ fields: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: fields), as: UTF8.self)
    }
    private func parse(_ frame: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(frame.utf8)) as? [String: Any])
    }

    @MainActor private func waitForDisposal(lease: String, reactNative: Bool, expected: String) async throws {
        let input = try command(["v": "1", "op": "dispose", "lease": lease])
        for _ in 0..<200 {
            try await Task.sleep(nanoseconds: 10_000_000)
            let output = reactNative ? OsservioBinding.exchangeReactNative(input) : OsservioBinding.exchange(input)
            let result = try parse(output)["code"] as? String
            if result == "closing" || result == "busy" { continue }
            XCTAssertEqual(result, expected)
            return
        }
        XCTFail("The old owner still holds resources")
    }

    @MainActor func testOccupiedArchiveDoesNotReportSuccessfulDisposal() async throws {
        let owner = UUID().uuidString
        let files = FileManager.default
        let support = try XCTUnwrap(files.urls(for: .applicationSupportDirectory, in: .userDomainMask).first)
        let account = support.appendingPathComponent("Osservio/Uni/" + owner)
        let directory = account.appendingPathComponent("Incidents")
        try files.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { XCTAssertNoThrow(try files.removeItem(at: account)) }
        let descriptor = Darwin.open(directory.appendingPathComponent("incidents.owner").path, O_CREAT | O_RDWR, 0o600)
        guard descriptor >= 0 else { return XCTFail("Unable to open the fixture lease") }
        defer { Darwin.close(descriptor) }
        XCTAssertEqual(flock(descriptor, LOCK_EX | LOCK_NB), 0)
        let start = try command(["v": "1", "op": "init", "lease": "", "mode": "uts", "owner": owner,
                                 "baseline": true, "debug": true, "storageKeys": [], "durationMillis": 0])
        let lease = try XCTUnwrap(parse(OsservioBinding.exchange(start))["lease"] as? String)
        let dispose = try command(["v": "1", "op": "dispose", "lease": lease])
        XCTAssertEqual(try parse(OsservioBinding.exchange(dispose))["code"] as? String, "closing")
        try await waitForDisposal(lease: lease, reactNative: false, expected: "closeFailed")
    }

    // Start each binding and its first request in one turn before runtime observers start.
    @MainActor func testLeaseDeadlineAndTransportOwnership() async throws {
        let owner = "13EDCE5A-B847-40B7-BF83-63F376B53494"
        for mode in ["legacy", "uts", "x", "react-native"] {
            let rn = mode == "react-native"
            var lease = ""
            @discardableResult
            func send(_ op: String, _ code: String, _ data: [String: Any] = [:], wrongPort: Bool = false,
                      line: UInt = #line) throws -> [String: Any] {
                var fields = data
                fields["v"] = "1"
                fields["lease"] = lease
                fields["op"] = op
                let input = try command(fields)
                let output = rn != wrongPort ? OsservioBinding.exchangeReactNative(input) : OsservioBinding.exchange(input)
                let reply = try parse(output)
                XCTAssertEqual(reply["code"] as? String, code, "\(mode) \(op)", line: line)
                return reply
            }
            func dispose() async throws {
                try send("dispose", "closing")
                try send("status", "stale")
                let previous = lease
                lease = ""
                try send("init", "busy", ["mode": mode, "owner": owner, "baseline": true, "debug": true,
                                          "storageKeys": ["key"], "durationMillis": 1600])
                lease = previous
                try await waitForDisposal(lease: lease, reactNative: rn, expected: "ok")
            }
            var config: [String: Any] = ["mode": mode, "owner": owner, "baseline": true, "debug": true,
                                         "storageKeys": ["key"], "durationMillis": 1600]
            try send("init", "invalid", config, wrongPort: true)
            lease = try XCTUnwrap(send("init", "ok", config)["lease"] as? String)
            try send("diagnostics", "applicationOwnerRequired")
            try send("metricKit", "applicationOwnerRequired", ["enabled": true])
            try send("recoverSignals", "applicationOwnerRequired")
            try send("installSignals", "applicationOwnerRequired")
            let old = lease
            let started = try send("status", "ok")
            let session = try XCTUnwrap(started["session"] as? String)
            let remaining = try XCTUnwrap(started["remainingMillis"] as? Int)
            let request = try send("http", "recorded", ["session": session, "method": "GET",
                "url": "https://fixture.invalid/pending", "headers": []])
            let token = try XCTUnwrap(request["token"] as? String)
            try send("body", "invalid", ["session": session, "token": token, "direction": "request",
                                         "text": "x", "processedFromBytes": 24577])
            try send("body", "recorded", ["session": session, "token": token, "direction": "request",
                                          "text": "x", "processedFromBytes": 13])
            try send("dispose", "stale", wrongPort: true)
            try await Task.sleep(nanoseconds: 250_000_000)
            lease = ""
            let other = "159E4D74-73D8-4C34-AA42-11A3DE3B1757"
            config["owner"] = other
            try send("init", "ownerConflict", config)
            config["owner"] = owner
            config["appWideDiagnostics"] = true
            try send("init", "configurationConflict", config)
            config["appWideDiagnostics"] = false
            config["durationMillis"] = 1601
            try send("init", "configurationConflict", config)
            config["durationMillis"] = 1600
            let active = try XCTUnwrap(send("init", "ok", config)["lease"] as? String)
            lease = old
            try send("dispose", "stale")
            lease = active
            try send("abandon", "stale", ["session": session, "token": token])
            let rebound = try send("status", "ok")
            let left = try XCTUnwrap(rebound["remainingMillis"] as? Int)
            XCTAssertEqual(rebound["session"] as? String, session)
            XCTAssertGreaterThanOrEqual(remaining - left, 190)
            try send("status", "invalid", ["extra": true])
            try await Task.sleep(nanoseconds: UInt64(left + 50) * 1_000_000)
            XCTAssertEqual(try send("status", "ok")["capture"] as? String, "baseline")
            try send("http", "inactive", ["session": session])
            try send("debug", "ok", ["enabled": true])
            try send("http", "stale", ["session": session])
            let current = try XCTUnwrap(send("status", "ok")["session"] as? String)
            let socket = try send("socket", "recorded", ["session": current,
                "url": "wss://fixture.invalid/pending", "headers": []])
            let socketToken = try XCTUnwrap(socket["token"] as? String)
            try send("socketMessage", "invalid", ["session": current, "token": socketToken, "direction": "incoming",
                                                  "bytes": 1, "processedFromBytes": 13])
            try send("socketMessage", "recorded", ["session": current, "token": socketToken, "direction": "incoming",
                                                   "text": "x", "processedFromBytes": 13])
            try await dispose()
            lease = ""
            lease = try XCTUnwrap(send("init", "ok", config)["lease"] as? String)
            try await dispose()
            config["owner"] = other
            config["appWideDiagnostics"] = true
            lease = ""
            lease = try XCTUnwrap(send("init", "ok", config)["lease"] as? String)
            try send("diagnostics", "scheduled")
            let fresh = try XCTUnwrap(send("status", "ok")["session"] as? String)
            XCTAssertNotEqual(fresh, current)
            try send("socketEvent", "stale", ["session": current, "token": socketToken, "kind": "opened"])
            try send("socketEvent", "stale", ["session": fresh, "token": socketToken, "kind": "opened"])
            let valid = lease
            lease = active
            try send("dispose", "stale")
            lease = valid
            try await dispose()
        }
    }

    func testCancelledAndTimedOutReadsRejectLateValues() throws {
        let source = StorageReads(keys: ["key"])
        for cancel in [true, false] {
            let ended = expectation(description: "read failed explicitly")
            DispatchQueue.global().async {
                do {
                    _ = try source.read(key: "key")
                    XCTFail("Unexpected value")
                } catch InputFailure.unavailable {
                    ended.fulfill()
                } catch { XCTFail("Unexpected failure \(error)") }
            }
            var next = try parse(source.next())
            for _ in 0..<100 where next["ticket"] == nil {
                Thread.sleep(forTimeInterval: 0.01)
                next = try parse(source.next())
            }
            let ticket = try XCTUnwrap(next["ticket"] as? String)
            if cancel { source.cancel() }
            wait(for: [ended], timeout: 3)
            let input = try command(["op": "value", "v": "1", "lease": UUID().uuidString,
                                     "ticket": ticket, "kind": "string", "text": "late"])
            XCTAssertEqual(try parse(source.accept(Command(input)))["code"] as? String, "stale")
        }
    }
}
