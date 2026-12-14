import Foundation
import OsservioCore

final class NetworkObservations {
    let http: HTTPRecorder
    let socket: WebSocketRecorder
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
    }
    func apply(_ input: Command) throws -> String {
        let id = try input.text("session")
        if session != id {
            requests.removeAll()
            connections.removeAll()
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
        if input.op == "socketMessage" || input.op == "socketEvent" { return try handleSocket(input, key) }
        guard let token = requests[key] else { return reply("stale") }
        switch input.op {
        case "body":
            let data = try Data(input.text("text").utf8)
            return try reply(http.observeBody(token, direction: input.choice("direction"), byteCount: Int64(data.count)) {
                data.prefix($0)
            })
        case "response":
            return try reply(http.receiveResponse(token, statusCode: input.number("statusCode"), headers: input.headers(), bodyIsDecoded: true))
        case "finish", "abandon":
            let result: HTTPRecordResult
            if input.op == "abandon" { result = http.stopObserving(token) }
            else {
                result = try http.finish(token, state: input.choice("state"),
                    failure: input.has("failure") ? input.choice("failure") : nil,
                    requestComplete: input.flag("requestComplete"), responseComplete: input.flag("responseComplete"))
            }
            if result != .busy { requests.removeValue(forKey: key) }
            return reply(result)
        default: throw InputFailure.invalid
        }
    }
    private func handleSocket(_ input: Command, _ key: String) throws -> String {
        guard let token = connections[key] else { return reply("stale") }
        if input.op == "socketEvent" {
            let kind: WebSocketKind = try input.choice("kind")
            guard [.opened, .closed, .failed, .observationEnded].contains(kind) else { throw InputFailure.invalid }
            let result = try socket.lifecycle(token, kind: kind,
                closeCode: input.has("closeCode") ? input.number("closeCode") : nil, failure: kind == .failed ? .unknown : nil)
            if kind != .opened && result != .busy { connections.removeValue(forKey: key) }
            return reply(result)
        }
        let direction: WebSocketDirection = try input.choice("direction")
        let outcome: WebSocketMessageOutcome = direction == .incoming ? .received : .submitted
        guard input.has("bytes") != input.has("text") else { throw InputFailure.invalid }
        if input.has("bytes") {
            return try reply(socket.binary(token, direction: direction, outcome: outcome, byteCount: Int64(input.number("bytes"))))
        }
        return try reply(socket.text(token, direction: direction, outcome: outcome, value: input.text("text")))
    }
}
