package com.sandrox.osservio.uni;

import android.app.Activity;
import android.app.Application;
import android.os.Handler;
import android.os.Looper;
import com.sandrox.osservio.core.*;
import com.sandrox.osservio.export.IncidentExportOptions;
import com.sandrox.osservio.export.IncidentFileExporter;
import com.sandrox.osservio.runtime.*;
import com.sandrox.osservio.store.*;
import com.sandrox.osservio.ui.InspectorSession;
import com.sandrox.osservio.ui.InspectorView;
import java.io.IOException;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.locks.ReentrantLock;
import static com.sandrox.osservio.uni.Command.*;

/** One native composition per account. The JS/UTS caller never waits for the Android UI. */
public final class OsservioUni {
    private static final ReentrantLock gate = new ReentrantLock();
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static volatile OsservioUni active;

    public static String exchange(Activity activity, String input) {
        if (!gate.tryLock()) return reply("busy");
        try {
            Command event = new Command(input);
            if (event.op.equals("init")) {
                if (activity == null) return reply("unavailable");
                UUID owner = event.owner();
                String mode = event.text("mode");
                require(mode.equals("legacy") || mode.equals("uts") || mode.equals("x"));
                require(event.text("lease").isEmpty());
                event.array("storageKeys");
                boolean debug = event.flag("debug"), baseline = event.flag("baseline");
                int duration = event.number("durationMillis");
                require(duration <= 86400000);
                if (active == null) {
                    active = new OsservioUni(activity.getApplication(), owner, mode, event.keys, baseline, debug, duration);
                    OsservioUni instance = active;
                    main.post(instance::start);
                } else {
                    if (!active.owner.equals(owner)) return reply("ownerConflict");
                    if (!active.mode.equals(mode) || !active.keys.equals(event.keys) || active.duration != duration)
                        return reply("configurationConflict");
                    active.network.reset();
                    active.reads.cancel();
                }
                // A reload invalidates old callbacks without renewing the native debug deadline.
                active.lease = UUID.randomUUID().toString();
                return reply("ok", "lease", active.lease);
            }
            OsservioUni instance = active;
            if (instance == null || !instance.lease.equals(event.text("lease"))) return reply("stale");
            return instance.apply(activity, event);
        } catch (IOException | IllegalArgumentException | IllegalStateException e) {
            return reply("invalid");
        } catch (RuntimeException e) {
            return reply("nativeError", "type", e.getClass().getSimpleName());
        } finally { gate.unlock(); }
    }

    private final UUID owner;
    private final String mode;
    private final List<String> keys;
    private final int duration;
    private volatile String lease;
    private final Application app;
    private final CaptureController capture;
    private final MemoryLogStore logs = new MemoryLogStore(200, 65536);
    private final MemoryHTTPStore requests = new MemoryHTTPStore(100, 65536, 32768);
    private final MemoryWebSocketStore sockets = new MemoryWebSocketStore(200, 65536, 16384);
    private final LogRecorder log;
    private final HTTPRecorder http;
    private final WebSocketRecorder socket;
    private final NetworkObservations network;
    private final SQLiteBreadcrumbStore history;
    private final SQLiteIncidentStore incidents;
    private final IncidentFileExporter exporter;
    private final BreadcrumbRecorder markers;
    private final RuntimeEnvironment environment;
    private final RuntimeSignals signals;
    private final NetworkPathSignals paths;
    private final StorageReads reads;
    private final KeyValueInspection storage;
    private final SystemDiagnosticRecovery recovery;
    private final SystemDiagnostics provider;
    private volatile String ui = "hidden", diagnostics = "idle", pathStatus = "pending";
    private InspectorSession inspector;

    private OsservioUni(Application app, UUID owner, String mode, List<String> keys, boolean baseline, boolean debug, int duration) {
        this.app = app; this.owner = owner; this.mode = mode; this.keys = keys; this.duration = duration;
        capture = new CaptureController(baseline, debug, duration == 0 ? null : Long.valueOf(duration), LogClock.SYSTEM);
        log = new LogRecorder(logs, capture);
        http = new HTTPRecorder(requests, capture, new HTTPPrivacyPolicy());
        socket = new WebSocketRecorder(sockets, capture, new WebSocketPrivacyPolicy());
        network = new NetworkObservations(http, socket);
        history = new SQLiteBreadcrumbStore(app, owner, new BreadcrumbPersistenceOptions());
        incidents = new SQLiteIncidentStore(app, owner, new IncidentPersistenceOptions());
        exporter = new IncidentFileExporter(app, owner, new IncidentExportOptions());
        markers = new BreadcrumbRecorder(history, capture);
        environment = new RuntimeEnvironment(app);
        signals = new RuntimeSignals(app, markers);
        paths = new NetworkPathSignals(app, markers);
        reads = new StorageReads(keys);
        storage = keys.isEmpty() ? null : new KeyValueInspection(owner, Collections.singletonList(
            new KeyValueInspection.Registration(new KeyValueInspection.Domain("uni", "Uni", "uni.getStorage", "Registered keys"), reads)));
        provider = new SystemDiagnostics(app);
        recovery = new SystemDiagnosticRecovery(capture, incidents);
    }
    private void start() {
        if (active != this) return;
        signals.start();
        pathStatus = code(paths.start());
    }
    private void present(Activity activity, String binding, String action) {
        if (active != this || !lease.equals(binding)) return;
        if (activity.isFinishing() || activity.isDestroyed()) { ui = "unavailable"; return; }
        try {
            if (inspector == null) inspector = new InspectorSession(app, context -> {
                InspectorView view = new InspectorView(context, log, logs, http, requests, socket, sockets,
                    environment, markers, history, history, incidents, exporter, storage);
                view.setRecentFilterOwner(owner);
                return view;
            });
            inspector.attach(activity);
            boolean available = true;
            switch (action) {
                case "show": available = inspector.showEntry(); break;
                case "expand": available = inspector.expand(); break;
                case "collapse": inspector.collapse(); break;
                case "hide": inspector.hideEntry(); break;
                default: throw new IllegalArgumentException();
            }
            ui = available ? code(inspector.presentation()) : "unavailable";
        } catch (RuntimeException e) { ui = "failed:" + e.getClass().getSimpleName(); }
    }
    private String apply(Activity activity, Command event) {
        switch (event.op) {
            case "show": case "hide": case "expand": case "collapse":
                if (activity == null) return reply("unavailable");
                String binding = lease;
                if (!main.post(() -> present(activity, binding, event.op))) return reply("unavailable");
                return reply("scheduled");
            case "debug":
                try { capture.setDebugEnabled(event.flag("enabled")); }
                catch (IllegalStateException busy) { return reply("busy"); }
                return reply("ok");
            case "baseline": return reply(capture.setBaselineEnabled(event.flag("enabled")) ? "ok" : "busy");
            case "dispose":
                if (!capture.close()) return reply("busy");
                active = null;
                reads.cancel(); if (storage != null) storage.close();
                recovery.close(); provider.close();
                main.post(() -> {
                    if (inspector != null) inspector.dispose();
                    signals.stop(); paths.stop();
                    history.close(error -> reportClose("breadcrumbs", error));
                    incidents.close(error -> reportClose("incidents", error));
                    exporter.close(error -> reportClose("export", error));
                });
                return reply("ok");
            case "read": return reads.next();
            case "value": return reads.accept(event);
            case "diagnostics":
                if (diagnostics.equals("pending")) return reply("busy");
                diagnostics = "pending";
                recovery.recover(provider, (receipt, error) -> diagnostics = error == null ?
                    "saved:" + receipt.savedCount : "failed:" + code(error.kind));
                return reply("scheduled");
            default: break;
        }
        CaptureController.Status status = capture.status();
        if (status == null) return reply("busy");
        if (event.op.equals("status")) {
            return reply("ok", "capture", code(status.mode), "baseline", status.baselineEnabled,
                "session", status.sessionId, "remainingMillis", status.remainingMillis,
                "lastPresentation", ui, "diagnostics", diagnostics, "networkPath", pathStatus);
        }
        if (status.sessionId == null || (!status.debugEnabled && !event.op.equals("marker"))) return reply("inactive");
        if (!status.sessionId.equals(event.text("session"))) return reply("stale");
        if (event.op.equals("marker")) return reply(markers.record(BreadcrumbEvent.Kind.HOST_MARKER, event.text("category"),
            LogMessage.publicText(event.text("message")), null, event.flag("retain") ?
                BreadcrumbEvent.Retention.RESTART_RELEVANT : BreadcrumbEvent.Retention.MEMORY_ONLY));
        if (event.op.equals("log")) {
            boolean hidden = event.flag("privateText");
            String text = event.text("message"), at = event.text("at"), sequence = event.text("sequence");
            require(!hidden || (text.equals("[private]") && !event.has("type") && !event.has("stack")));
            require(at.matches("[0-9]{1,16}") && sequence.matches("[1-9][0-9]{0,18}"));
            LogDetails details = hidden ? null : LogDetails.publicValues(new LogValue[0], new LogField[] {
                new LogField("uni.mode", LogValue.string(mode)), new LogField("uni.at", LogValue.string(at)),
                new LogField("uni.sequence", LogValue.string(sequence)) },
                event.has("type") ? new LogError(event.text("type"), text, null, null, event.optional("stack")) : null, null);
            return reply(log.record(event.choice("level", LogLevel.class), event.text("category"),
                hidden ? LogMessage.privateText(text) : LogMessage.publicText(text), details));
        }
        return network.apply(event);
    }
    private static void reportClose(String source, Object error) {
        if (error != null) android.util.Log.w("Osservio", "Close failed: " + source);
    }
}
