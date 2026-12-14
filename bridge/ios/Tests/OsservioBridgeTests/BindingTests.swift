import XCTest
@testable import OsservioBridge

final class BindingTests: XCTestCase {
    private func command(_ fields: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: fields), as: UTF8.self)
    }
    private func parse(_ frame: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(frame.utf8)) as? [String: Any])
    }

    func testLeaseDeadlineAndTransportOwnership() throws {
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
            var config: [String: Any] = ["mode": mode, "owner": owner, "baseline": true, "debug": true,
                                         "storageKeys": ["key"], "durationMillis": 1600]
            try send("init", "invalid", config, wrongPort: true)
            lease = try XCTUnwrap(send("init", "ok", config)["lease"] as? String)
            let old = lease
            let started = try send("status", "ok")
            let session = try XCTUnwrap(started["session"] as? String)
            let remaining = try XCTUnwrap(started["remainingMillis"] as? Int)
            let request = try send("http", "recorded", ["session": session, "method": "GET",
                "url": "https://fixture.invalid/pending", "headers": []])
            let token = try XCTUnwrap(request["token"] as? String)
            try send("dispose", "stale", wrongPort: true)
            Thread.sleep(forTimeInterval: 0.25)
            lease = ""
            let other = "159E4D74-73D8-4C34-AA42-11A3DE3B1757"
            config["owner"] = other
            try send("init", "ownerConflict", config)
            config["owner"] = owner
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
            Thread.sleep(forTimeInterval: Double(left) / 1000 + 0.05)
            XCTAssertEqual(try send("status", "ok")["capture"] as? String, "baseline")
            try send("http", "inactive", ["session": session])
            try send("debug", "ok", ["enabled": true])
            try send("http", "stale", ["session": session])
            let current = try XCTUnwrap(send("status", "ok")["session"] as? String)
            let socket = try send("socket", "recorded", ["session": current,
                "url": "wss://fixture.invalid/pending", "headers": []])
            let socketToken = try XCTUnwrap(socket["token"] as? String)
            try send("dispose", "ok")
            try send("status", "stale")
            config["owner"] = other
            lease = ""
            lease = try XCTUnwrap(send("init", "ok", config)["lease"] as? String)
            let fresh = try XCTUnwrap(send("status", "ok")["session"] as? String)
            XCTAssertNotEqual(fresh, current)
            try send("socketEvent", "stale", ["session": current, "token": socketToken, "kind": "opened"])
            try send("socketEvent", "stale", ["session": fresh, "token": socketToken, "kind": "opened"])
            let valid = lease
            lease = active
            try send("dispose", "stale")
            lease = valid
            try send("dispose", "ok")
            try send("status", "stale")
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
