package com.sandrox.osservio.bridge;

import com.sandrox.osservio.core.KeyValueInspection;
import com.sandrox.osservio.core.KeyValueSource;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import static com.sandrox.osservio.bridge.Command.*;

/** One read at a time on the existing inspection worker. The UI never waits for JS. */
final class StorageReads implements KeyValueSource {
    private final List<String> keys;
    private static final class Read {
        final String ticket = UUID.randomUUID().toString();
        final String key;
        final CountDownLatch ready = new CountDownLatch(1);
        KeyValueInspection.Value value;
        Read(String key) { this.key = key; }
    }
    private Read current;
    StorageReads(List<String> keys) { this.keys = keys; }
    @Override public boolean visitKeys(KeyVisitor visitor) {
        for (String key : keys) if (!visitor.visit(key)) return false;
        return true;
    }
    @Override public KeyValueInspection.Value read(String key) throws InterruptedException {
        if (!keys.contains(key)) throw new IllegalArgumentException();
        Read pending = new Read(key);
        synchronized (this) {
            if (current != null) throw new IllegalStateException();
            current = pending;
        }
        try {
            if (!pending.ready.await(2, TimeUnit.SECONDS) || pending.value == null) throw new IllegalStateException();
            return pending.value;
        } finally { synchronized (this) { if (pending == current) current = null; } }
    }
    synchronized String next() {
        return current == null ? reply("idle") : reply("ok", "ticket", current.ticket, "key", current.key);
    }
    synchronized String accept(Command event) {
        if (current == null || !current.ticket.equals(event.text("ticket"))) return reply("stale");
        switch (event.text("kind")) {
            case "unavailable": break;
            case "missing": current.value = KeyValueInspection.Value.unavailable(KeyValueInspection.State.MISSING); break;
            case "unsupported": current.value = KeyValueInspection.Value.unavailable(KeyValueInspection.State.UNSUPPORTED); break;
            case "tooLarge": current.value = KeyValueInspection.Value.unavailable(KeyValueInspection.State.TOO_LARGE); break;
            case "string": case "boolean": case "number":
                KeyValueInspection.Kind kind = event.choice("kind", KeyValueInspection.Kind.class);
                String text = event.text("text");
                if (kind == KeyValueInspection.Kind.BOOLEAN) require(text.equals("true") || text.equals("false"));
                if (kind == KeyValueInspection.Kind.NUMBER) require(!Double.isInfinite(Double.parseDouble(text)) && !Double.isNaN(Double.parseDouble(text)));
                current.value = KeyValueInspection.Value.text(kind, text); break;
            default: return reply("invalid");
        }
        cancel();
        return reply("ok");
    }
    synchronized void cancel() {
        if (current != null) current.ready.countDown();
        current = null;
    }
}
