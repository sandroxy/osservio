import Foundation
import OsservioCore

enum InputFailure: Error { case invalid, unavailable }

/// Only a flat command and bounded header pairs cross this boundary.
struct Command {
    private let values: [String: Any]
    let op: String

    init(_ input: String) throws {
        guard input.utf16.prefix(32769).count <= 32768,
              let object = try JSONSerialization.jsonObject(with: Data(input.utf8)) as? [String: Any],
              object.count <= 16, object["v"] as? String == "1", let op = object["op"] as? String else {
            throw InputFailure.invalid
        }
        for (key, value) in object {
            if let text = value as? String {
                guard text.utf16.count <= 8192 else { throw InputFailure.invalid }
            } else if !(value is NSNumber) && key != "headers" && key != "storageKeys" {
                throw InputFailure.invalid
            }
        }
        self.values = object
        self.op = op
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
