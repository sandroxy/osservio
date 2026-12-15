import Foundation
import OsservioCore

enum InputFailure: Error { case invalid, unavailable }

/// Only scalars and bounded header, context and timing rows cross this boundary.
struct Command {
    private let values: [String: Any]
    let op: String

    init(_ input: String) throws {
        guard input.utf16.prefix(32769).count <= 32768,
              let object = try JSONSerialization.jsonObject(with: Data(input.utf8)) as? [String: Any],
              object.count <= 24, object["v"] as? String == "1", let op = object["op"] as? String else {
            throw InputFailure.invalid
        }
        let allowed = try Self.fields(for: op)
        for (key, value) in object {
            guard key == "v" || key == "op" || key == "lease" || allowed.contains(key) else { throw InputFailure.invalid }
            if let text = value as? String {
                guard text.utf16.count <= 8192 else { throw InputFailure.invalid }
            } else if !(value is NSNumber) && !["headers", "storageKeys", "context", "phases"].contains(key) {
                throw InputFailure.invalid
            }
        }
        self.values = object
        self.op = op
    }
    private static func fields(for op: String) throws -> Set<String> {
        switch op {
        case "init": return ["mode", "owner", "appWideDiagnostics", "debug", "baseline", "durationMillis", "storageKeys", "bodyByteLimit", "messageByteLimit", "enhancedMaterials", "floatingMaterial"]
        case "debug", "baseline", "metricKit": return ["enabled"]
        case "value": return ["ticket", "kind", "text"]
        case "log": return ["session", "level", "category", "message", "privateText", "type", "stack", "domain", "errorCode", "context", "file", "function", "line", "at", "sequence"]
        case "marker": return ["session", "category", "message", "privateText", "retain"]
        case "http": return ["session", "method", "url", "headers"]
        case "socket": return ["session", "url", "headers"]
        case "abandon": return ["session", "token"]
        case "body": return ["session", "token", "direction", "processedFromBytes", "text"]
        case "response": return ["session", "token", "statusCode", "headers", "responseURL"]
        case "finish": return ["session", "token", "state", "requestComplete", "responseComplete", "failure", "type", "domain", "errorCode", "errorMessage", "phases", "protocolName", "cache", "connectionReused", "limited"]
        case "socketEvent": return ["session", "token", "kind", "closeCode", "statusCode", "headers", "failure", "type", "domain", "errorCode", "errorMessage", "reason"]
        case "socketMessage": return ["session", "token", "direction", "processedFromBytes", "text", "bytes", "outcome"]
        case "socketResult": return ["session", "token", "messageId", "outcome", "failure", "type", "domain", "errorCode", "errorMessage"]
        case "status", "statistics", "diagnostics", "recoverSignals", "installSignals", "show", "hide", "expand", "collapse", "read", "dispose": return []
        default: throw InputFailure.invalid
        }
    }
    func has(_ key: String) -> Bool { values[key] != nil }
    func text(_ key: String) throws -> String {
        guard let value = values[key] as? String else { throw InputFailure.invalid }
        return value
    }
    func flag(_ key: String) throws -> Bool {
        guard let n = values[key] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { throw InputFailure.invalid }
        return n.boolValue
    }
    func number(_ key: String) throws -> Int {
        guard let n = values[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              let i = Int(n.stringValue), (0...2147483647).contains(i) else { throw InputFailure.invalid }
        return i
    }
    func choice<T: RawRepresentable>(_ key: String) throws -> T where T.RawValue == String {
        guard let value = T(rawValue: try text(key)) else { throw InputFailure.invalid }
        return value
    }
    func rows(_ key: String) throws -> [[String]] {
        guard let rows = values[key] as? [[String]], rows.count <= (key == "context" ? 128 : 32) else { throw InputFailure.invalid }
        var total = 0
        for row in rows {
            guard row.count == 3, row[0].utf16.count <= 128, row[1].utf16.count <= 32,
                  row[2].utf16.count <= (key == "context" ? 4096 : 20) else { throw InputFailure.invalid }
            total += row.reduce(0) { $0 + $1.utf16.count }
            guard total <= 8192 else { throw InputFailure.invalid }
        }
        return rows
    }
    func optional(_ key: String) throws -> String? { has(key) ? try text(key) : nil }
    func headers() throws -> [HTTPHeader] {
        guard let pairs = values["headers"] as? [[String]], pairs.count <= 32 else { throw InputFailure.invalid }
        var total = 0
        return try pairs.map { pair in
            guard pair.count == 2, pair[0].utf16.count <= 128, pair[1].utf16.count <= 4096 else { throw InputFailure.invalid }
            total += pair[0].utf16.count + pair[1].utf16.count
            guard total <= 8192 else { throw InputFailure.invalid }
            return HTTPHeader(name: pair[0], value: pair[1])
        }
    }
    func keys() throws -> [String] {
        guard let keys = values["storageKeys"] as? [String], keys.count <= 32, Set(keys).count == keys.count,
              keys.allSatisfy({ !$0.isEmpty && $0.utf16.count <= 128 }) else { throw InputFailure.invalid }
        return keys
    }
}

func reply(_ code: Any, _ fields: [String: Any] = [:]) -> String {
    var result = fields
    result["code"] = String(describing: code)
    do { return String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self) }
    catch { return #"{"code":"encodingError"}"# }
}
