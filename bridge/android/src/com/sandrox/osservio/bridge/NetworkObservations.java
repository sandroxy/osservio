package com.sandrox.osservio.bridge;

import com.sandrox.osservio.core.HTTPEvent;
import com.sandrox.osservio.core.HTTPRecorder;
import com.sandrox.osservio.core.WebSocketEvent;
import com.sandrox.osservio.core.WebSocketRecorder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.UUID;
import java.util.ArrayList;
import java.util.List;
import com.sandrox.osservio.core.HTTPMetrics;
import com.sandrox.osservio.core.NetworkError;
import java.util.HashMap;
import java.util.Map;
import static com.sandrox.osservio.bridge.Command.*;

/** Opaque recorder tokens, scoped to the current capture session and runtime binding. */
final class NetworkObservations {
    private final HTTPRecorder http;
    private final WebSocketRecorder socket;
    private final Map<String, HTTPRecorder.Token> requests = new HashMap<>();
    private final Map<String, WebSocketRecorder.Token> connections = new HashMap<>();
    private String session;
    private final Map<UUID, String> pending = new LinkedHashMap<>();
    NetworkObservations(HTTPRecorder http, WebSocketRecorder socket) { this.http = http; this.socket = socket; }
    void reset() {
        for (HTTPRecorder.Token token : requests.values()) http.stopObserving(token);
        for (WebSocketRecorder.Token token : connections.values()) {
            socket.lifecycle(token, WebSocketEvent.Kind.OBSERVATION_ENDED, Collections.emptyList(), null, null, null);
        }
        requests.clear(); connections.clear(); pending.clear();
    }
    String apply(Command input) {
        String id = input.text("session");
        if (!id.equals(session)) { requests.clear(); connections.clear(); pending.clear(); session = id; }
        if (input.op.equals("http") || input.op.equals("socket")) {
            input.array("headers");
            if (requests.size() + connections.size() >= 64) return reply("activeLimit");
            if (input.op.equals("http")) {
                require(input.text("method").matches("[A-Z]{1,32}"));
                HTTPRecorder.BeginResult result = http.begin(input.text("method"), input.text("url"), input.headers, HTTPEvent.Source.HOST);
                if (result.token == null) return reply(result.result);
                requests.put(result.token.id, result.token);
                return reply(result.result, "token", result.token.id);
            }
            WebSocketRecorder.BeginResult result = socket.begin(input.text("url"), input.headers, WebSocketEvent.Source.HOST);
            if (result.token == null) return reply(result.result);
            connections.put(result.token.connectionId, result.token);
            return reply(result.result, "token", result.token.connectionId);
        }
        String key = input.text("token");
        if (input.op.equals("socketResult") || input.op.equals("socketEvent") || input.op.equals("socketMessage")) return socket(input, key);
        HTTPRecorder.Token token = requests.get(key);
        if (token == null) return reply("stale");
        switch (input.op) {
            case "body":
                byte[] data = input.text("text").getBytes(StandardCharsets.UTF_8);
                return reply(http.observeBody(token, input.choice("direction", HTTPRecorder.Direction.class), data.length, processedFromBytes(input),
                    max -> Arrays.copyOf(data, Math.min(data.length, max))));
            case "response":
                input.array("headers");
                return reply(http.receiveResponse(token, input.number("statusCode"), input.headers, true, input.optional("responseURL")));
            case "abandon": case "finish":
                HTTPRecorder.Result result = input.op.equals("abandon") ? http.stopObserving(token) :
                    http.finish(token, input.choice("state", HTTPEvent.State.class),
                        input.has("failure") ? input.choice("failure", HTTPEvent.Failure.class) : null,
                        input.flag("requestComplete"), input.flag("responseComplete"), metrics(input), error(input));
                if (result != HTTPRecorder.Result.BUSY && result != HTTPRecorder.Result.INVALID) requests.remove(key);
                return reply(result);
            default: return reply("invalid");
        }
    }
    private static Long processedFromBytes(Command input) {
        if (!input.has("processedFromBytes")) return null;
        int bytes = input.number("processedFromBytes");
        require(input.has("text") && bytes <= 8192 * 3);
        return (long) bytes;
    }
    private static NetworkError.Source error(Command input) {
        String domain = input.optional("domain"), code = input.optional("errorCode");
        String type = input.optional("type"), message = input.optional("errorMessage");
        if (domain == null && code == null && type == null && message == null) return null;
        return () -> new NetworkError.Input(domain, code, type, message);
    }
    private static long offset(String value) {
        long n = Long.parseLong(value);
        require(n >= 0 && Long.toString(n).equals(value));
        return n;
    }
    private static HTTPMetrics metrics(Command input) {
        if (!input.has("phases")) {
            require(!input.has("protocolName") && !input.has("cache") && !input.has("connectionReused") && !input.has("limited"));
            return null;
        }
        input.array("phases");
        List<HTTPMetrics.Timing> phases = new ArrayList<>();
        for (String[] row : input.rows) {
            phases.add(new HTTPMetrics.Timing(enumValue(row[0], HTTPMetrics.Phase.class), offset(row[1]),
                row[2].isEmpty() ? null : Long.valueOf(offset(row[2]))));
        }
        return new HTTPMetrics(phases, input.optional("protocolName"),
            input.has("cache") ? input.choice("cache", HTTPMetrics.Cache.class) : HTTPMetrics.Cache.UNKNOWN,
            input.has("connectionReused") ? input.flag("connectionReused") : null, input.has("limited") && input.flag("limited"));
    }

    private String socket(Command input, String key) {
        WebSocketRecorder.Token token = connections.get(key);
        if (token == null) return reply("stale");
        WebSocketEvent.Failure failure = input.has("failure") ? input.choice("failure", WebSocketEvent.Failure.class) : null;
        if (input.op.equals("socketEvent")) {
            WebSocketEvent.Kind kind = input.choice("kind", WebSocketEvent.Kind.class);
            if (kind == WebSocketEvent.Kind.FAILED && failure == null) failure = WebSocketEvent.Failure.UNKNOWN;
            if (input.has("headers")) input.array("headers");
            String reason = input.optional("reason");
            WebSocketRecorder.Result result = socket.lifecycle(token, kind, input.headers,
                input.has("statusCode") ? input.number("statusCode") : null,
                input.has("closeCode") ? input.number("closeCode") : null,
                failure, error(input), reason == null ? null : () -> reason);
            if (result != WebSocketRecorder.Result.BUSY && result != WebSocketRecorder.Result.INVALID) {
                switch (kind) {
                    case CLOSED: case FAILED: case CANCELLED: case CANCEL_REQUESTED: case OBSERVATION_ENDED:
                        connections.remove(key);
                        pending.values().removeAll(Collections.singleton(key));
                        break;
                    default: break;
                }
            }
            return reply(result);
        }
        if (input.op.equals("socketResult")) {
            UUID id = input.uuid("messageId");
            if (!key.equals(pending.get(id))) return reply("stale");
            WebSocketRecorder.Result result = socket.sendResult(token, id, input.choice("outcome", WebSocketEvent.Outcome.class),
                failure, error(input));
            if (result != WebSocketRecorder.Result.BUSY && result != WebSocketRecorder.Result.INVALID) pending.remove(id);
            return reply(result);
        }
        WebSocketEvent.Direction direction = input.choice("direction", WebSocketEvent.Direction.class);
        WebSocketEvent.Outcome outcome = input.has("outcome") ? input.choice("outcome", WebSocketEvent.Outcome.class) :
            direction == WebSocketEvent.Direction.INCOMING ? WebSocketEvent.Outcome.RECEIVED : WebSocketEvent.Outcome.SUBMITTED;
        require(input.has("bytes") != input.has("text"));
        Long original = processedFromBytes(input);
        UUID id = UUID.randomUUID();
        WebSocketRecorder.Result result = input.has("bytes") ? socket.binary(token, direction, outcome, input.number("bytes"), id) :
            socket.text(token, direction, outcome, input.text("text"), id, original);
        if (result != WebSocketRecorder.Result.RECORDED) return reply(result);
        if (outcome == WebSocketEvent.Outcome.SUBMITTED || outcome == WebSocketEvent.Outcome.QUEUED) {
            if (pending.size() == 128) pending.remove(pending.keySet().iterator().next());
            pending.put(id, key);
        }
        return reply(result, "messageId", id.toString());
    }
}
