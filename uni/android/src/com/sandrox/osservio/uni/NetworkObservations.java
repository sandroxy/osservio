package com.sandrox.osservio.uni;

import com.sandrox.osservio.core.HTTPEvent;
import com.sandrox.osservio.core.HTTPRecorder;
import com.sandrox.osservio.core.WebSocketEvent;
import com.sandrox.osservio.core.WebSocketRecorder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import static com.sandrox.osservio.uni.Command.*;

/** Opaque recorder tokens, scoped to the current capture session and runtime binding. */
final class NetworkObservations {
    private final HTTPRecorder http;
    private final WebSocketRecorder socket;
    private final Map<String, HTTPRecorder.Token> requests = new HashMap<>();
    private final Map<String, WebSocketRecorder.Token> connections = new HashMap<>();
    private String session;
    NetworkObservations(HTTPRecorder http, WebSocketRecorder socket) { this.http = http; this.socket = socket; }
    void reset() {
        for (HTTPRecorder.Token token : requests.values()) http.stopObserving(token);
        for (WebSocketRecorder.Token token : connections.values()) {
            socket.lifecycle(token, WebSocketEvent.Kind.OBSERVATION_ENDED, Collections.emptyList(), null, null, null);
        }
        requests.clear(); connections.clear();
    }
    String apply(Command input) {
        String id = input.text("session");
        if (!id.equals(session)) { requests.clear(); connections.clear(); session = id; }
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
        if (input.op.equals("socketEvent") || input.op.equals("socketMessage")) return socket(input, key);
        HTTPRecorder.Token token = requests.get(key);
        if (token == null) return reply("stale");
        switch (input.op) {
            case "body":
                byte[] data = input.text("text").getBytes(StandardCharsets.UTF_8);
                return reply(http.observeBody(token, input.choice("direction", HTTPRecorder.Direction.class), data.length,
                    max -> Arrays.copyOf(data, Math.min(data.length, max))));
            case "response":
                input.array("headers");
                return reply(http.receiveResponse(token, input.number("statusCode"), input.headers, true));
            case "abandon": case "finish":
                HTTPRecorder.Result result = input.op.equals("abandon") ? http.stopObserving(token) :
                    http.finish(token, input.choice("state", HTTPEvent.State.class),
                        input.has("failure") ? input.choice("failure", HTTPEvent.Failure.class) : null,
                        input.flag("requestComplete"), input.flag("responseComplete"));
                if (result != HTTPRecorder.Result.BUSY) requests.remove(key);
                return reply(result);
            default: return reply("invalid");
        }
    }
    private String socket(Command input, String key) {
        WebSocketRecorder.Token token = connections.get(key);
        if (token == null) return reply("stale");
        if (input.op.equals("socketEvent")) {
            WebSocketEvent.Kind kind = input.choice("kind", WebSocketEvent.Kind.class);
            require(kind == WebSocketEvent.Kind.OPENED || kind == WebSocketEvent.Kind.CLOSED ||
                kind == WebSocketEvent.Kind.FAILED || kind == WebSocketEvent.Kind.OBSERVATION_ENDED);
            WebSocketRecorder.Result result = socket.lifecycle(token, kind, Collections.emptyList(), null,
                input.has("closeCode") ? input.number("closeCode") : null,
                kind == WebSocketEvent.Kind.FAILED ? WebSocketEvent.Failure.UNKNOWN : null);
            if (kind != WebSocketEvent.Kind.OPENED && result != WebSocketRecorder.Result.BUSY) connections.remove(key);
            return reply(result);
        }
        WebSocketEvent.Direction direction = input.choice("direction", WebSocketEvent.Direction.class);
        WebSocketEvent.Outcome outcome = direction == WebSocketEvent.Direction.INCOMING ?
            WebSocketEvent.Outcome.RECEIVED : WebSocketEvent.Outcome.SUBMITTED;
        require(input.has("bytes") != input.has("text"));
        return reply(input.has("bytes") ? socket.binary(token, direction, outcome, input.number("bytes")) :
            socket.text(token, direction, outcome, input.text("text")));
    }
}
