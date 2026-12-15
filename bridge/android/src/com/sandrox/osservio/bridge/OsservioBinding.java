package com.sandrox.osservio.bridge;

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
import java.util.ArrayList;
import java.util.Collections;
import org.json.JSONObject;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.locks.ReentrantLock;
import static com.sandrox.osservio.bridge.Command.*;

/** One native composition per account. The JS/UTS caller never waits for the Android UI. */
public final class OsservioBinding {
    private static final ReentrantLock gate = new ReentrantLock();
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static volatile OsservioBinding active;
    private static Retirement retired;

    // Guarded by gate. Keep only the last lease and outcome after releasing the stores.
    private static final class Retirement {
        final String lease;
        final boolean reactNative;
        OsservioBinding binding;
        int pending;
        boolean failed, retry;
        private interface StoreStatus { PersistenceStatus read(); }
        private final List<StoreStatus> busyStores = new ArrayList<>(2);

        Retirement(OsservioBinding binding) {
            this.binding = binding;
            lease = binding.lease;
            reactNative = binding.mode.equals("react-native");
        }
        String poll() {
            if (binding == null) return failed ? "closeFailed" : "ok";
            if (pending == 0) {
                // BUSY can also be the final result of an occupied archive. An
                // idempotent second close would erase that error. Check before retrying.
                for (StoreStatus read : busyStores) {
                    PersistenceStatus status = read.read();
                    if (status == null) return "closing";
                    if (status.state == PersistenceStatus.State.CLOSED) failed = true;
                    else retry = true;
                }
                busyStores.clear();
                if (failed && !retry) { binding = null; return "closeFailed"; }
                pending = 3;
                retry = false;
                // A rejected admission can be tried again on the next poll. Close is idempotent.
                if (!main.post(() -> binding.close(this))) {
                    pending = 0;
                    return "busy";
                }
            }
            return "closing";
        }
        void completed(Object error, StoreStatus status) {
            gate.lock();
            try {
                if (error == PersistenceStatus.Error.BUSY && status != null) busyStores.add(status);
                else if (error == IncidentExporter.Error.BUSY) retry = true;
                else if (error != null) failed = true;
                if (--pending == 0 && !retry && busyStores.isEmpty()) binding = null;
            } finally { gate.unlock(); }
        }
    }

    public static String exchange(Activity activity, String input) {
        return exchange(activity == null ? null : activity.getApplication(), activity, input, false);
    }

    public static String exchangeReactNative(Application app, Activity activity, String input) {
        return exchange(app, activity, input, true);
    }

    private static String exchange(Application app, Activity activity, String input, boolean reactNative) {
        if (!gate.tryLock()) return reply("busy");
        try {
            Command event = new Command(input);
            if (event.op.equals("init")) {
                if (app == null) return reply("unavailable");
                UUID owner = event.owner();
                String mode = event.text("mode");
                require(reactNative ? mode.equals("react-native") : mode.equals("legacy") || mode.equals("uts") || mode.equals("x"));
                require(event.text("lease").isEmpty());
                event.array("storageKeys");
                boolean debug = event.flag("debug"), baseline = event.flag("baseline");
                boolean appWide = event.has("appWideDiagnostics") && event.flag("appWideDiagnostics");
                int duration = event.number("durationMillis");
                int bodyLimit = event.has("bodyByteLimit") ? event.number("bodyByteLimit") : 16384;
                int messageLimit = event.has("messageByteLimit") ? event.number("messageByteLimit") : 4096;
                boolean materials = !event.has("enhancedMaterials") || event.flag("enhancedMaterials");
                boolean floating = !event.has("floatingMaterial") || event.flag("floatingMaterial");
                require(bodyLimit > 0 && bodyLimit <= 65536 && messageLimit > 0 && messageLimit <= 65536);
                require(duration <= 86400000);
                if (retired != null && retired.binding != null) {
                    retired.poll();
                    return reply("busy");
                }
                if (active == null) {
                    active = new OsservioBinding(app, owner, mode, event.keys, baseline, debug, duration,
                        bodyLimit, messageLimit, materials, floating, appWide);
                    retired = null;
                    OsservioBinding instance = active;
                    main.post(instance::start);
                } else {
                    if (!active.owner.equals(owner)) return reply("ownerConflict");
                    if (!active.mode.equals(mode) || !active.keys.equals(event.keys) || active.duration != duration ||
                        active.bodyLimit != bodyLimit || active.messageLimit != messageLimit ||
                        active.materials != materials || active.floating != floating || active.appWide != appWide)
                        return reply("configurationConflict");
                    active.network.reset();
                    active.reads.cancel();
                }
                // A reload invalidates old callbacks without renewing the native debug deadline.
                active.lease = UUID.randomUUID().toString();
                return reply("ok", "lease", active.lease);
            }
            if (event.op.equals("dispose") && retired != null && retired.reactNative == reactNative
                && retired.lease.equals(event.text("lease"))) return reply(retired.poll());
            OsservioBinding instance = active;
            if (instance == null || reactNative != instance.mode.equals("react-native") || !instance.lease.equals(event.text("lease"))) return reply("stale");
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
    private final int duration, bodyLimit, messageLimit;
    private final boolean materials, floating, appWide;
    private volatile JSONObject receipt = new JSONObject(Collections.singletonMap("state", "idle"));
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

    private OsservioBinding(Application app, UUID owner, String mode, List<String> keys, boolean baseline, boolean debug,
                        int duration, int bodyLimit, int messageLimit, boolean materials, boolean floating, boolean appWide) {
        this.appWide = appWide;
        this.bodyLimit = bodyLimit; this.messageLimit = messageLimit; this.materials = materials; this.floating = floating;
        this.app = app; this.owner = owner; this.mode = mode; this.keys = keys; this.duration = duration;
        capture = new CaptureController(baseline, debug, duration == 0 ? null : Long.valueOf(duration), LogClock.SYSTEM);
        log = new LogRecorder(logs, capture);
        http = new HTTPRecorder(requests, capture, new HTTPPrivacyPolicy(true, null, HTTPPrivacyPolicy.BodyPolicy.PUBLIC_UTF8, bodyLimit));
        socket = new WebSocketRecorder(sockets, capture, new WebSocketPrivacyPolicy(true, null, true, messageLimit));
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
            new KeyValueInspection.Registration(mode.equals("react-native")
                ? new KeyValueInspection.Domain("rn", "React Native", "Host reader", "Registered keys")
                : new KeyValueInspection.Domain("uni", "Uni", "uni.getStorage", "Registered keys"), reads)));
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
                view.setEnhancedMaterialsEnabled(materials);
                return view;
            });
            inspector.setFloatingEntryMaterialEnabled(floating);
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
                retired = new Retirement(this);
                return reply(retired.poll());
            case "read": return reads.next();
            case "value": return reads.accept(event);
            case "statistics": return CaptureReport.counters(capture.statistics.snapshot());
            case "metricKit": case "recoverSignals": case "installSignals": return reply("unsupported");
            case "diagnostics":
                if (!appWide) return reply("applicationOwnerRequired");
                if (diagnostics.equals("pending")) return reply("busy");
                diagnostics = "pending";
                receipt = new JSONObject(Collections.singletonMap("state", "pending"));
                recovery.recover(provider, (result, error) -> {
                    receipt = CaptureReport.recovery(result, error);
                    diagnostics = error == null ? "saved:" + result.savedCount : "failed:" + code(error.kind);
                });
                return reply("scheduled");
            default: break;
        }
        CaptureController.Status status = capture.status();
        if (status == null) return reply("busy");
        if (event.op.equals("status")) {
            return reply("ok", "capture", code(status.mode), "baseline", status.baselineEnabled,
                "session", status.sessionId, "remainingMillis", status.remainingMillis,
                "lastPresentation", ui, "diagnostics", diagnostics, "recovery", receipt, "networkPath", pathStatus,
                "mode", mode, "metricKit", "unsupported", "signalRecorder", "unsupported");
        }
        if (status.sessionId == null || (!status.debugEnabled && !event.op.equals("marker"))) return reply("inactive");
        if (!status.sessionId.equals(event.text("session"))) return reply("stale");
        if (event.op.equals("marker")) {
            boolean hidden = event.has("privateText") && event.flag("privateText");
            String message = event.text("message");
            require(!hidden || message.equals("[private]"));
            return reply(markers.record(BreadcrumbEvent.Kind.HOST_MARKER, event.text("category"),
                hidden ? LogMessage.privateText(message) : LogMessage.publicText(message), null, event.flag("retain") ?
                    BreadcrumbEvent.Retention.RESTART_RELEVANT : BreadcrumbEvent.Retention.MEMORY_ONLY));
        }
        if (event.op.equals("log")) {
            boolean hidden = event.flag("privateText");
            String text = event.text("message"), at = event.text("at"), sequence = event.text("sequence");
            if (hidden) {
                require(text.equals("[private]"));
                for (String field : new String[] {"type","stack","domain","errorCode","context","file","function","line"})
                    require(!event.has(field));
            }
            require(at.matches("[0-9]{1,16}") && sequence.matches("[1-9][0-9]{0,18}"));
            LogDetails details = hidden ? null : LogContext.decode(event, mode, text);
            return reply(log.record(event.choice("level", LogLevel.class), event.text("category"),
                hidden ? LogMessage.privateText(text) : LogMessage.publicText(text), details));
        }
        return network.apply(event);
    }
    private void close(Retirement receipt) {
        if (inspector != null) inspector.dispose();
        signals.stop(); paths.stop();
        history.close(error -> receipt.completed(error, history::persistenceStatus));
        incidents.close(error -> receipt.completed(error, incidents::persistenceStatus));
        exporter.close(error -> receipt.completed(error, null));
    }
}
