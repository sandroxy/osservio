import Foundation
import OsservioCore

/// Pull one explicitly selected key from the host. The only waiter is the native storage worker.
final class StorageReads: KeyValueSource {
    private final class Read {
        let ticket = UUID().uuidString
        let key: String
        let ready = DispatchSemaphore(value: 0)
        var value: KeyValueInspection.Value?
        init(key: String) { self.key = key }
    }
    let keys: [String]
    private let lock = NSLock()
    private var current: Read?
    init(keys: [String]) { self.keys = keys }
    func visitKeys(_ visitor: (String) -> Bool) throws -> Bool {
        for key in keys where !visitor(key) { return false }
        return true
    }
    func read(key: String) throws -> KeyValueInspection.Value {
        guard keys.contains(key) else { throw InputFailure.invalid }
        let pending = Read(key: key)
        lock.lock()
        guard current == nil else { lock.unlock(); throw InputFailure.unavailable }
        current = pending
        lock.unlock()
        defer {
            lock.lock()
            if current === pending { current = nil }
            lock.unlock()
        }
        guard pending.ready.wait(timeout: .now() + 2) == .success, let value = pending.value else {
            throw InputFailure.unavailable
        }
        return value
    }
    func next() -> String {
        lock.lock(); defer { lock.unlock() }
        guard let current else { return reply("idle") }
        return reply("ok", ["ticket": current.ticket, "key": current.key])
    }
    func accept(_ input: Command) throws -> String {
        lock.lock(); defer { lock.unlock() }
        guard let pending = current, pending.ticket == (try input.text("ticket")) else { return reply("stale") }
        switch try input.text("kind") {
        case "missing": pending.value = .unavailable(.missing)
        case "unsupported": pending.value = .unavailable(.unsupported)
        case "tooLarge": pending.value = .unavailable(.tooLarge)
        case "unavailable": break
        case "string", "boolean", "number":
            let text = try input.text("text")
            let kind: KeyValueInspection.Kind = try input.choice("kind")
            if kind == .boolean && !["true", "false"].contains(text) { throw InputFailure.invalid }
            if kind == .number && Double(text)?.isFinite != true { throw InputFailure.invalid }
            pending.value = .text(kind, text)
        default: throw InputFailure.invalid
        }
        current = nil
        pending.ready.signal()
        return reply("ok")
    }
    func cancel() {
        lock.lock(); defer { lock.unlock() }
        current?.ready.signal()
        current = nil
    }
}
