import Foundation
import OsservioCore
import OsservioRuntime
import OsservioCrash

/// A subscription, a one-shot recovery and process-wide handler installation are independent decisions.
final class AppleDiagnostics: @unchecked Sendable {
    private let lock = NSLock()
    private let metricRecovery: SystemDiagnosticRecovery
    private let signalRecovery: SystemDiagnosticRecovery
    private let capture: CaptureController
    private let directory: URL
    private var closed = false
    private var reports: CrashReports?
    private var installation = "idle"
    private var signals: [String: Any] = ["state": "idle"]
    private var delivery: [String: Any] = ["state": "idle"]
    private var subscription = "stopped"
    @MainActor private var observer: AnyObject?

    init(directory: URL, metricRecovery: SystemDiagnosticRecovery, capture: CaptureController,
         archive: any DiagnosticRecoveryArchive) {
        self.directory = directory
        self.metricRecovery = metricRecovery
        // Each recovery admits one source at a time. A MetricKit history read
        // must not consume the signal reader's slot during startup.
        signalRecovery = SystemDiagnosticRecovery(captureController: capture, archive: archive)
        self.capture = capture
    }
    func status() -> [String: Any] {
        lock.lock(); defer { lock.unlock() }
        return ["metricKit": subscription, "delivery": delivery, "signalRecovery": signals, "signalRecorder": installation]
    }
    func close() {
        lock.lock()
        closed = true
        reports = nil
        lock.unlock()
        signalRecovery.close()
        DispatchQueue.main.async { [self] in
            if #available(iOS 14, *) { (observer as? MetricDiagnosticObserver)?.stop() }
            observer = nil
        }
    }
    func subscribe(_ enabled: Bool) -> String {
        guard #available(iOS 14, *) else { return reply("unsupported") }
        lock.lock()
        guard !closed, subscription != "pending" else { lock.unlock(); return reply("busy") }
        subscription = "pending"
        lock.unlock()
        DispatchQueue.main.async { [self] in
            lock.lock(); defer { lock.unlock() }
            guard !closed else { return }
            if enabled && observer == nil {
                let current = MetricDiagnosticObserver()
                observer = current
                current.start { [weak self] result in
                    guard let self else { return }
                    switch result {
                    case .success(let batch):
                        self.metricRecovery.recover(batch) { [weak self] in self?.received(CaptureReport.recovery($0)) }
                    case .failure(let error):
                        self.received(CaptureReport.recovery(.failure(.source(error))))
                    }
                }
            } else if !enabled {
                (observer as? MetricDiagnosticObserver)?.stop()
                observer = nil
            }
            subscription = enabled ? "started" : "stopped"
        }
        return reply("scheduled")
    }
    private func received(_ result: [String: Any]) {
        lock.lock(); defer { lock.unlock() }
        if !closed { delivery = result }
    }
    func request(install: Bool) -> String {
        lock.lock()
        guard !closed, installation != "pending", signals["state"] as? String != "pending" else {
            lock.unlock(); return reply("busy")
        }
        if install && installation == "installed" { lock.unlock(); return reply("alreadyInstalled") }
        if install { installation = "pending" } else { signals = ["state": "pending"] }
        let current = reports
        lock.unlock()
        if let current { consume(.success(current), install: install) }
        else { CrashReports.open(directory: directory) { [weak self] in self?.consume($0, install: install) } }
        return reply("scheduled")
    }
    private func consume(_ result: Result<CrashReports, PersistenceError>, install: Bool) {
        lock.lock()
        guard !closed else { lock.unlock(); return }
        switch result {
        case .failure(let error):
            if install { installation = "failed:" + String(describing: error) }
            else { signals = CaptureReport.recovery(.failure(.persistence(error))) }
            lock.unlock()
        case .success(let source):
            reports = source
            lock.unlock()
            if install {
                CrashRecorder.install(reports: source, captureController: capture) { [weak self] outcome in
                    guard let self else { return }
                    self.lock.lock(); defer { self.lock.unlock() }
                    switch outcome {
                    case .success: self.installation = "installed"
                    case .failure(let error): self.installation = "failed:" + String(describing: error)
                    }
                }
            } else {
                signalRecovery.recover(from: source) { [weak self] outcome in
                    guard let self else { return }
                    self.lock.lock(); defer { self.lock.unlock() }
                    if !self.closed { self.signals = CaptureReport.recovery(outcome) }
                }
            }
        }
    }
}
