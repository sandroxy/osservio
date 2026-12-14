import Foundation
import OsservioCore

/// Children immediately follow their container. Empty root names select arguments.
struct LogContext {
    private let rows: [[String]]
    private var index = 0
    init(_ event: Command) throws {
        rows = event.has("context") ? try event.rows("context") : []
    }
    mutating func details(_ event: Command, mode: String, message: String) throws -> LogDetails {
        var arguments: [LogValue] = []
        let prefix = mode == "react-native" ? "rn." : "uni."
        var fields = try [LogField(prefix + "mode", .string(mode)), LogField(prefix + "at", .string(event.text("at"))),
                          LogField(prefix + "sequence", .string(event.text("sequence")))]
        while index < rows.count {
            let name = rows[index][0]
            if name.isEmpty {
                guard arguments.count < 32 else { throw InputFailure.invalid }
                arguments.append(try value(named: false, depth: 0))
            } else {
                guard fields.count < 64, !name.hasPrefix(prefix) else { throw InputFailure.invalid }
                fields.append(try LogField(name, value(named: true, depth: 0)))
            }
        }
        guard event.has("type") || !(event.has("stack") || event.has("domain") || event.has("errorCode")),
              event.has("file") || !(event.has("function") || event.has("line")) else { throw InputFailure.invalid }
        let error = event.has("type") ? try LogError(type: event.text("type"), message: message,
            domain: event.optional("domain"), code: event.optional("errorCode"), stackTrace: event.optional("stack")) : nil
        let site = event.has("file") ? try LogCallSite(file: event.text("file"), function: event.optional("function"),
            line: event.has("line") ? event.number("line") : nil) : nil
        return .publicValues(arguments: arguments, attributes: fields, error: error, callSite: site)
    }
    private mutating func value(named: Bool, depth: Int) throws -> LogValue {
        guard depth <= 8, index < rows.count, named != rows[index][0].isEmpty else { throw InputFailure.invalid }
        let row = rows[index], text = row[2]
        index += 1
        switch row[1] {
        case "null" where text.isEmpty: return .null
        case "string": return .string(text)
        case "boolean" where ["true", "false"].contains(text): return .boolean(text == "true")
        case "integer":
            guard let number = Int64(text), String(number) == text else { throw InputFailure.invalid }
            return .integer(number)
        case "number":
            guard text.utf8.count <= 64, text.range(of: "^-?(0|[1-9][0-9]*)([.][0-9]+)?([eE][+-]?[0-9]+)?$", options: .regularExpression) != nil,
                  let number = Double(text), number.isFinite else { throw InputFailure.invalid }
            return .number(number)
        case "object", "array":
            guard let size = Int(text), String(size) == text, (0...64).contains(size), size <= rows.count - index else { throw InputFailure.invalid }
            if row[1] == "array" { return .array(try (0..<size).map { _ in try value(named: false, depth: depth + 1) }) }
            var children: [LogField] = []
            for _ in 0..<size {
                guard index < rows.count else { throw InputFailure.invalid }
                let key = rows[index][0]
                children.append(try LogField(key, value(named: true, depth: depth + 1)))
            }
            return .object(children)
        default: throw InputFailure.invalid
        }
    }
}
