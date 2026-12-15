import Foundation
import UIKit
import OsservioCore
import OsservioStore
import OsservioRuntime
import OsservioExport
import OsservioUI

/// The synchronous port does not dispatch synchronously onto the main queue.
@objc(OsservioBinding)
public final class OsservioBinding: NSObject {
    private static let gate = NSLock()
    private static var active: Binding?
    private static var retired: Retirement?

    // Guarded by gate. Keep only the last lease and outcome after releasing the stores.
    private final class Retirement: @unchecked Sendable {
        let lease: String
        let reactNative: Bool
        var binding: Binding?
        private var pending = 0
        private var failed = false
        private var retry = false
        private var busyStores: [@Sendable () -> PersistenceStatus?] = []

        init(_ binding: Binding) {
            self.binding = binding
            lease = binding.lease
            reactNative = binding.mode == "react-native"
        }
        @discardableResult func poll() -> String {
            guard let binding else { return failed ? "closeFailed" : "ok" }
            if pending == 0 {
                // BUSY can also be the final result of an occupied archive. An
                // idempotent second close would erase that error. Check before retrying.
                for read in busyStores {
                    guard let status = read() else { return "closing" }
                    if status.state == .closed { failed = true } else { retry = true }
                }
                busyStores.removeAll()
                if failed && !retry { self.binding = nil; return "closeFailed" }
                pending = 3
                retry = false
                // A rejected admission can be tried again on the next poll. Close is idempotent.
                DispatchQueue.main.async {
                    binding.close { error, status in
                        gate.lock()
                        defer { gate.unlock() }
                        if error as? PersistenceError == .busy, let status { self.busyStores.append(status) }
                        else if error as? IncidentExportError == .busy { self.retry = true }
                        else if error != nil { self.failed = true }
                        self.pending -= 1
                        if self.pending == 0 && !self.retry && self.busyStores.isEmpty { self.binding = nil }
                    }
                }
            }
            return "closing"
        }
    }

    @objc(exchange:)
    public static func exchange(_ input: String) -> String {
        exchange(input, reactNative: false)
    }
    @objc(exchangeReactNative:)
    public static func exchangeReactNative(_ input: String) -> String {
        exchange(input, reactNative: true)
    }
    private static func exchange(_ input: String, reactNative: Bool) -> String {
        guard gate.try() else { return reply("busy") }
        defer { gate.unlock() }
        do {
            let event = try Command(input)
            if event.op == "init" {
                let mode = try event.text("mode"), keys = try event.keys(), duration = try event.number("durationMillis")
                let baseline = try event.flag("baseline"), debug = try event.flag("debug")
                let appWide = event.has("appWideDiagnostics") ? try event.flag("appWideDiagnostics") : false
                guard let owner = UUID(uuidString: try event.text("owner")), (reactNative ? mode == "react-native" : ["legacy", "uts", "x"].contains(mode)),
                      try event.text("lease").isEmpty, duration <= 86400000 else { throw InputFailure.invalid }
                if event.has("floatingMaterial") { return reply("unsupported") }
                let bodyLimit = event.has("bodyByteLimit") ? try event.number("bodyByteLimit") : 16384
                let messageLimit = event.has("messageByteLimit") ? try event.number("messageByteLimit") : 4096
                let materials = event.has("enhancedMaterials") ? try event.flag("enhancedMaterials") : true
                guard (1...65536).contains(bodyLimit), (1...65536).contains(messageLimit) else { throw InputFailure.invalid }
                if let retired, retired.binding != nil {
                    retired.poll()
                    return reply("busy")
                }
                let binding: Binding
                if let current = active {
                    guard current.owner == owner else { return reply("ownerConflict") }
                    guard current.mode == mode, current.duration == duration, current.reads.keys == keys,
                          current.bodyLimit == bodyLimit, current.messageLimit == messageLimit, current.materials == materials, current.appWide == appWide else {
                        return reply("configurationConflict")
                    }
                    current.network.reset()
                    current.reads.cancel()
                    binding = current
                } else {
                    binding = try Binding(owner: owner, mode: mode, keys: keys, duration: duration, baseline: baseline, debug: debug,
                        bodyLimit: bodyLimit, messageLimit: messageLimit, materials: materials, appWide: appWide)
                    active = binding
                    retired = nil
                    DispatchQueue.main.async {
                        gate.lock()
                        let valid = active === binding
                        gate.unlock()
                        if valid { binding.start() }
                    }
                }
                binding.lease = UUID().uuidString
                return reply("ok", ["lease": binding.lease])
            }
            let lease = try event.text("lease")
            if event.op == "dispose", let retired, retired.reactNative == reactNative, retired.lease == lease {
                return reply(retired.poll())
            }
            guard let binding = active, reactNative == (binding.mode == "react-native"), binding.lease == lease else { return reply("stale") }
            if event.op == "dispose" {
                guard binding.capture.close() else { return reply("busy") }
                active = nil
                binding.reads.cancel()
                binding.storage?.close()
                binding.apple.close()
                binding.recovery.close()
                binding.provider.close()
                let receipt = Retirement(binding)
                retired = receipt
                return reply(receipt.poll())
            }
            if ["show", "expand", "hide", "collapse"].contains(event.op) {
                let lease = binding.lease
                DispatchQueue.main.async {
                    gate.lock()
                    let valid = active === binding && binding.lease == lease
                    gate.unlock()
                    if valid { binding.present(event.op) }
                }
                return reply("scheduled")
            }
            return try binding.apply(event)
        } catch CaptureConfigurationError.busy { return reply("busy") }
        catch InputFailure.unavailable { return reply("unavailable") }
        catch InputFailure.invalid { return reply("invalid") }
        catch let error as CocoaError where error.code == .propertyListReadCorrupt { return reply("invalid") }
        catch { return reply("nativeError", ["type": String(describing: type(of: error))]) }
    }
}

private final class Binding: @unchecked Sendable {
    let owner: UUID
    let mode: String
    let duration: Int
    let bodyLimit: Int
    let messageLimit: Int
    let materials: Bool
    let appWide: Bool
    let apple: AppleDiagnostics
    private var receipt: [String: Any] = ["state": "idle"]
    var lease = ""
    let capture: CaptureController
    let network: NetworkObservations
    let reads: StorageReads
    let storage: KeyValueInspection?
    let provider = SystemDiagnostics()
    let recovery: SystemDiagnosticRecovery
    private let logs: MemoryLogStore
    private let log: LogRecorder
    private let requests: MemoryHTTPStore
    private let sockets: MemoryWebSocketStore
    private let history: SQLiteBreadcrumbStore
    private let incidents: SQLiteIncidentStore
    private let exporter: IncidentFileExporter
    private let markers: BreadcrumbRecorder
    private let environment = RuntimeEnvironment()
    private let statusLock = NSLock()
    private var diagnostics = "idle"
    private var presentation = "hidden"
    @MainActor private var inspector: InspectorSession?
    @MainActor private var signals: RuntimeSignals?
    @MainActor private var paths: NetworkPathSignals?
    @MainActor private weak var host: UIWindow?

    init(owner: UUID, mode: String, keys: [String], duration: Int, baseline: Bool, debug: Bool,
         bodyLimit: Int, messageLimit: Int, materials: Bool, appWide: Bool) throws {
        self.appWide = appWide
        self.bodyLimit = bodyLimit
        self.messageLimit = messageLimit
        self.materials = materials
        self.owner = owner
        self.mode = mode
        self.duration = duration
        capture = duration == 0 ? CaptureController(baselineEnabled: baseline, debugEnabled: debug) :
            try CaptureController(baselineEnabled: baseline, debugEnabled: debug, debugAutoOffAfterMillis: UInt64(duration))
        logs = try MemoryLogStore(recordLimit: 200, textByteLimit: 65536)
        log = try LogRecorder(sink: logs, captureController: capture)
        requests = try MemoryHTTPStore(recordLimit: 100, textByteLimit: 65536, bodyByteLimit: 32768)
        sockets = try MemoryWebSocketStore(recordLimit: 200, textByteLimit: 65536, payloadByteLimit: 16384)
        network = try NetworkObservations(
            http: HTTPRecorder(sink: requests, captureController: capture, privacy: HTTPPrivacyPolicy(bodyByteLimit: bodyLimit)),
            socket: WebSocketRecorder(sink: sockets, captureController: capture, privacy: WebSocketPrivacyPolicy(messageByteLimit: messageLimit)))
        reads = StorageReads(keys: keys)
        storage = keys.isEmpty ? nil : try KeyValueInspection(owner: owner, registrations: [
            .init(domain: mode == "react-native"
                ? .init(id: "rn", name: "React Native", backend: "Host reader", scope: "Registered keys")
                : .init(id: "uni", name: "Uni", backend: "uni.getStorage", scope: "Registered keys"), source: reads)
        ])
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
              let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { throw InputFailure.unavailable }
        let account = (mode == "react-native" ? "Osservio/ReactNative/" : "Osservio/Uni/") + owner.uuidString
        history = try SQLiteBreadcrumbStore(directory: support.appendingPathComponent(account + "/Breadcrumbs"))
        incidents = try SQLiteIncidentStore(directory: support.appendingPathComponent(account + "/Incidents"))
        exporter = try IncidentFileExporter(directory: caches.appendingPathComponent(account + "/Exports"))
        markers = try BreadcrumbRecorder(sink: history, captureController: capture)
        recovery = SystemDiagnosticRecovery(captureController: capture, archive: incidents)
        apple = AppleDiagnostics(directory: support.appendingPathComponent(account + "/Signals"),
                                 metricRecovery: recovery, capture: capture, archive: incidents)
    }

    @MainActor func start() {
        signals = RuntimeSignals(recorder: markers)
        paths = NetworkPathSignals(recorder: markers)
        signals?.start()
        paths?.start()
    }
    @MainActor private func makeInspector() -> InspectorViewController {
        let view = InspectorViewController(logRecorder: log, logHistory: logs,
            httpRecorder: network.http, httpHistory: requests, webSocketRecorder: network.socket, webSocketHistory: sockets,
            environment: environment, breadcrumbRecorder: markers, breadcrumbHistory: history, breadcrumbArchive: history,
            incidentArchive: incidents, incidentExporter: exporter, keyValueInspection: storage)
        view.recentFilterOwner = owner
        view.enhancedMaterialsEnabled = materials
        return view
    }
    @MainActor func present(_ action: String) {
        var result = "unavailable"
        defer { statusLock.lock(); presentation = result; statusLock.unlock() }
        if host == nil || host?.isHidden == true || host?.windowScene?.activationState == .unattached {
            inspector?.dispose()
            inspector = nil
            let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .filter { $0.activationState == .foregroundActive }.flatMap { $0.windows }.filter { $0.isKeyWindow }
            // A classic app without a scene manifest uses the delegate's window.
            guard let window = windows.count == 1 ? windows.first :
                    (UIApplication.shared.connectedScenes.isEmpty ? UIApplication.shared.delegate?.window ?? nil : nil),
                  !window.isHidden else { return }
            host = window
            inspector = InspectorSession(window: window) { [unowned self] in self.makeInspector() }
        }
        guard let inspector else { return }
        switch action {
        case "expand": guard inspector.expand() else { return }
        case "show": guard inspector.showEntry() else { return }
        case "collapse": inspector.collapse()
        case "hide": inspector.hideEntry()
        default: return
        }
        result = String(describing: inspector.presentation)
    }
    @MainActor func close(completed: @escaping @Sendable (Error?, (@Sendable () -> PersistenceStatus?)?) -> Void) {
        inspector?.dispose()
        signals?.stop()
        paths?.stop()
        history.close { [history] result in
            do { try result.get(); completed(nil, nil) } catch { completed(error, { history.persistenceStatus() }) }
        }
        incidents.close { [incidents] result in
            do { try result.get(); completed(nil, nil) } catch { completed(error, { incidents.persistenceStatus() }) }
        }
        exporter.close { result in
            do { try result.get(); completed(nil, nil) } catch { completed(error, nil) }
        }
    }
    func apply(_ event: Command) throws -> String {
        switch event.op {
        case "debug":
            try capture.setDebugEnabled(event.flag("enabled"))
            return reply("ok")
        case "baseline": return try reply(capture.setBaselineEnabled(event.flag("enabled")) ? "ok" : "busy")
        case "read": return reads.next()
        case "value": return try reads.accept(event)
        case "statistics": return CaptureReport.counters(capture.statistics.snapshot())
        case "metricKit":
            let enabled = try event.flag("enabled")
            guard appWide || !enabled else { return reply("applicationOwnerRequired") }
            return apple.subscribe(enabled)
        case "installSignals", "recoverSignals":
            guard appWide else { return reply("applicationOwnerRequired") }
            return apple.request(install: event.op == "installSignals")
        case "diagnostics":
            guard appWide else { return reply("applicationOwnerRequired") }
            statusLock.lock()
            guard diagnostics != "pending" else { statusLock.unlock(); return reply("busy") }
            diagnostics = "pending"
            receipt = ["state": "pending"]
            statusLock.unlock()
            recovery.recover(from: provider) { [weak self] outcome in
                guard let self else { return }
                self.statusLock.lock(); defer { self.statusLock.unlock() }
                self.receipt = CaptureReport.recovery(outcome)
                switch outcome {
                case .success(let receipt): self.diagnostics = "saved:" + String(receipt.savedCount)
                case .failure(let error): self.diagnostics = "failed:" + String(describing: error)
                }
            }
            return reply("scheduled")
        default: break
        }
        guard let status = capture.status() else { return reply("busy") }
        if event.op == "status" {
            statusLock.lock(); defer { statusLock.unlock() }
            var info: [String: Any] = ["capture": status.mode.rawValue, "baseline": status.baselineEnabled,
                "remainingMillis": status.remainingMillis, "lastPresentation": presentation, "diagnostics": diagnostics, "recovery": receipt, "mode": mode]
            info.merge(apple.status()) { old, _ in old }
            if let session = status.sessionID { info["session"] = session }
            return reply("ok", info)
        }
        guard let session = status.sessionID, status.debugEnabled || event.op == "marker" else { return reply("inactive") }
        guard session == (try event.text("session")) else { return reply("stale") }
        if event.op == "marker" {
            let hidden = event.has("privateText") ? try event.flag("privateText") : false
            let message = try event.text("message")
            guard !hidden || message == "[private]" else { throw InputFailure.invalid }
            return try reply(markers.record(.hostMarker, label: event.text("category"), message: hidden ? .privateText(message) : .publicText(message),
                retention: event.flag("retain") ? .restartRelevant : .memoryOnly))
        }
        if event.op == "log" {
            let hidden = try event.flag("privateText"), text = try event.text("message")
            let at = try event.text("at"), sequence = try event.text("sequence")
            guard !hidden || (text == "[private]" && !["type","stack","domain","errorCode","context","file","function","line"].contains(where: event.has)),
                  (1...16).contains(at.utf8.count), (1...19).contains(sequence.utf8.count), sequence.first != "0",
                  (at + sequence).utf8.allSatisfy({ (48...57).contains($0) }) else { throw InputFailure.invalid }
            var context = try LogContext(event)
            let details = hidden ? nil : try context.details(event, mode: mode, message: text)
            return try reply(log.record(event.choice("level"), category: event.text("category"),
                message: hidden ? .privateText(text) : .publicText(text), details: details))
        }
        return try network.apply(event)
    }
}
