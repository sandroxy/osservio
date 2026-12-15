import Foundation
import OsservioCore

final class NetworkObservations {
    let http: HTTPRecorder
    let socket: WebSocketRecorder
    private var pending: [(id: UUID, connection: String)] = []
    private var session: String?
    private var requests: [String: HTTPExchangeToken] = [:]
    private var connections: [String: WebSocketToken] = [:]
    init(http: HTTPRecorder, socket: WebSocketRecorder) {
        self.http = http
        self.socket = socket
    }
    func reset() {
        for token in requests.values { _ = http.stopObserving(token) }
        for token in connections.values { _ = socket.lifecycle(token, kind: .observationEnded) }
        requests.removeAll()
        connections.removeAll()
        pending.removeAll()
    }
    func apply(_ input: Command) throws -> String {
        let id = try input.text("session")
        if session != id {
            requests.removeAll()
            connections.removeAll()
            pending.removeAll()
            session = id
        }
        if input.op == "http" || input.op == "socket" {
            guard requests.count + connections.count < 64 else { return reply("activeLimit") }
            let url = try input.text("url"), headers = try input.headers()
            if input.op == "http" {
                let method = try input.text("method")
                guard (1...32).contains(method.utf8.count), method.utf8.allSatisfy({ (65...90).contains($0) }) else {
                    throw InputFailure.invalid
                }
                let result = http.begin(method: method, url: url, headers: headers, source: .host)
                guard let token = result.token else { return reply(result.result) }
                requests[token.id] = token
                return reply(result.result, ["token": token.id])
            }
            let result = socket.begin(url: url, headers: headers, source: .host)
            guard let token = result.token else { return reply(result.result) }
            connections[token.connectionID] = token
            return reply(result.result, ["token": token.connectionID])
        }
        let key = try input.text("token")
        if input.op == "socketResult" || input.op == "socketMessage" || input.op == "socketEvent" { return try handleSocket(input, key) }
        guard let token = requests[key] else { return reply("stale") }
        switch input.op {
        case "body":
            let data = try Data(input.text("text").utf8)
            return try reply(http.observeBody(token, direction: input.choice("direction"), byteCount: Int64(data.count),
                                              processedFromBytes: processedFromBytes(input)) {
                data.prefix($0)
            })
        case "response":
            return try reply(http.receiveResponse(token, statusCode: input.number("statusCode"), headers: input.headers(), bodyIsDecoded: true, url: input.optional("responseURL")))
        case "finish", "abandon":
            let result: HTTPRecordResult
            if input.op == "abandon" { result = http.stopObserving(token) }
            else {
                result = try http.finish(token, state: input.choice("state"),
                    failure: input.has("failure") ? input.choice("failure") : nil,
                    requestComplete: input.flag("requestComplete"), responseComplete: input.flag("responseComplete"),
                    metrics: metrics(input), error: error(input))
            }
            if result != .busy && result != .invalid { requests.removeValue(forKey: key) }
            return reply(result)
        default: throw InputFailure.invalid
        }
    }
    private func processedFromBytes(_ input: Command) throws -> Int64? {
        guard input.has("processedFromBytes") else { return nil }
        let bytes = try input.number("processedFromBytes")
        guard input.has("text"), bytes <= 8192 * 3 else { throw InputFailure.invalid }
        return Int64(bytes)
    }
    private func error(_ input: Command) throws -> (() throws -> NetworkErrorInput?)? {
        let domain = try input.optional("domain"), code = try input.optional("errorCode")
        let type = try input.optional("type"), message = try input.optional("errorMessage")
        if domain == nil && code == nil && type == nil && message == nil { return nil }
        return { NetworkErrorInput(domain: domain, code: code, type: type, message: message) }
    }
    private func metrics(_ input: Command) throws -> HTTPMetrics? {
        guard input.has("phases") else {
            guard !["protocolName", "cache", "connectionReused", "limited"].contains(where: input.has) else {
                throw InputFailure.invalid
            }
            return nil
        }
        func offset(_ value: String) throws -> Int64 {
            guard let n = Int64(value), n >= 0, String(n) == value else { throw InputFailure.invalid }
            return n
        }
        let phases = try input.rows("phases").map { row in
            guard let phase = HTTPPhase(rawValue: row[0]) else { throw InputFailure.invalid }
            return try HTTPPhaseTiming(phase: phase, startMillis: offset(row[1]),
                endMillis: row[2].isEmpty ? nil : offset(row[2]))
        }
        return try HTTPMetrics(phases: phases, protocolName: input.optional("protocolName"),
            cache: input.has("cache") ? input.choice("cache") : .unknown,
            connectionReused: input.has("connectionReused") ? input.flag("connectionReused") : nil,
            limited: input.has("limited") ? input.flag("limited") : false)
    }
    private func handleSocket(_ input: Command, _ key: String) throws -> String {
        guard let token = connections[key] else { return reply("stale") }
        var failure: WebSocketFailure? = input.has("failure") ? try input.choice("failure") : nil
        if input.op == "socketEvent" {
            let kind: WebSocketKind = try input.choice("kind")
            if kind == .failed && failure == nil { failure = .unknown }
            let reason: ((Int) throws -> Data?)?
            if let value = try input.optional("reason") {
                reason = { limit in Data(value.utf8.prefix(limit)) }
            } else { reason = nil }
            let result = try socket.lifecycle(token, kind: kind, headers: input.has("headers") ? input.headers() : [],
                statusCode: input.has("statusCode") ? input.number("statusCode") : nil,
                closeCode: input.has("closeCode") ? input.number("closeCode") : nil,
                failure: failure, error: error(input), closeReason: reason)
            if [.closed, .failed, .cancelled, .cancelRequested, .observationEnded].contains(kind),
               result != .busy, result != .invalid {
                connections.removeValue(forKey: key)
                pending.removeAll { $0.connection == key }
            }
            return reply(result)
        }
        if input.op == "socketResult" {
            guard let id = UUID(uuidString: try input.text("messageId")) else { throw InputFailure.invalid }
            guard let i = pending.firstIndex(where: { $0.id == id && $0.connection == key }) else { return reply("stale") }
            let result = try socket.sendResult(token, messageID: id, outcome: input.choice("outcome"),
                failure: failure, error: error(input))
            if result != .busy && result != .invalid { pending.remove(at: i) }
            return reply(result)
        }
        let direction: WebSocketDirection = try input.choice("direction")
        let outcome: WebSocketMessageOutcome = input.has("outcome") ? try input.choice("outcome") :
            (direction == .incoming ? .received : .submitted)
        guard input.has("bytes") != input.has("text") else { throw InputFailure.invalid }
        let original = try processedFromBytes(input)
        let id = UUID()
        let result = input.has("bytes")
            ? try socket.binary(token, direction: direction, outcome: outcome, byteCount: Int64(input.number("bytes")), messageID: id)
            : try socket.text(token, direction: direction, outcome: outcome, value: input.text("text"), messageID: id, processedFromBytes: original)
        guard result == .recorded else { return reply(result) }
        if outcome == .submitted || outcome == .queued {
            if pending.count == 128 { pending.removeFirst() }
            pending.append((id, key))
        }
        return reply(result, ["messageId": id.uuidString])
    }
}
