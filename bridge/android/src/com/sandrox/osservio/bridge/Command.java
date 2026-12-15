package com.sandrox.osservio.bridge;

import android.util.JsonReader;
import android.util.JsonToken;
import com.sandrox.osservio.core.HTTPHeader;
import java.io.IOException;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/** Flat wire format. No recursive JSON tree, numeric coercion or loss of identifier precision. */
final class Command {
    private final Map<String, Object> fields = new HashMap<>();
    final List<HTTPHeader> headers = new ArrayList<>();
    final List<String> keys = new ArrayList<>();
    final List<String[]> rows = new ArrayList<>();
    final String op;

    Command(String input) throws IOException {
        require(input != null && input.length() <= 32768);
        try (JsonReader reader = new JsonReader(new StringReader(input))) {
            reader.beginObject();
            while (reader.hasNext()) {
                String name = reader.nextName();
                require(fields.size() < 24 && !fields.containsKey(name));
                Object value;
                switch (reader.peek()) {
                    case STRING: value = readString(reader, 8192); break;
                    case BOOLEAN: value = reader.nextBoolean(); break;
                    case NUMBER:
                        String literal = reader.nextString();
                        require(literal.matches("0|[1-9][0-9]{0,9}"));
                        value = Integer.valueOf(literal); break;
                    case BEGIN_ARRAY:
                        boolean context = name.equals("context");
                        boolean timings = name.equals("phases");
                        require(context || timings || name.equals("storageKeys") || name.equals("headers"));
                        if (timings || context) require(rows.isEmpty() && !has(context ? "phases" : "context"));
                        reader.beginArray();
                        int total = 0;
                        while (reader.hasNext()) {
                            if (context || timings) {
                                require(rows.size() < (context ? 128 : 32));
                                reader.beginArray();
                                String a = readString(reader, 128), b = readString(reader, 32);
                                String c = readString(reader, context ? 4096 : 20);
                                reader.endArray();
                                total += a.length() + b.length() + c.length();
                                require(total <= 8192);
                                rows.add(new String[] {a, b, c});
                            } else if (name.equals("headers")) {
                                require(headers.size() < 32);
                                reader.beginArray();
                                String key = readString(reader, 128), text = readString(reader, 4096);
                                reader.endArray();
                                total += key.length() + text.length();
                                require(total <= 8192);
                                headers.add(new HTTPHeader(key, text));
                            } else {
                                String key = readString(reader, 128);
                                require(keys.size() < 32 && !key.isEmpty() && !keys.contains(key));
                                keys.add(key);
                            }
                        }
                        reader.endArray(); value = this; break;
                    default: throw new IllegalArgumentException();
                }
                fields.put(name, value);
            }
            reader.endObject();
            require(reader.peek() == JsonToken.END_DOCUMENT);
        }
        require(text("v").equals("1"));
        op = text("op");
        java.util.List<String> allowed = fieldsFor(op);
        for (String key : fields.keySet()) {
            require(key.equals("op") || key.equals("v") || key.equals("lease") || allowed.contains(key));
        }
    }
    private static java.util.List<String> fieldsFor(String operation) {
        switch (operation) {
            case "init": return java.util.Arrays.asList("mode", "owner", "appWideDiagnostics", "debug", "baseline", "durationMillis", "storageKeys", "bodyByteLimit", "messageByteLimit", "enhancedMaterials", "floatingMaterial");
            case "debug": case "baseline": case "metricKit": return java.util.Arrays.asList("enabled");
            case "value": return java.util.Arrays.asList("ticket", "kind", "text");
            case "log": return java.util.Arrays.asList("session", "level", "category", "message", "privateText", "type", "stack", "domain", "errorCode", "context", "file", "function", "line", "at", "sequence");
            case "marker": return java.util.Arrays.asList("session", "category", "message", "privateText", "retain");
            case "http": return java.util.Arrays.asList("session", "method", "url", "headers");
            case "socket": return java.util.Arrays.asList("session", "url", "headers");
            case "abandon": return java.util.Arrays.asList("session", "token");
            case "body": return java.util.Arrays.asList("session", "token", "direction", "processedFromBytes", "text");
            case "response": return java.util.Arrays.asList("session", "token", "statusCode", "headers", "responseURL");
            case "finish": return java.util.Arrays.asList("session", "token", "state", "requestComplete", "responseComplete", "failure", "type", "domain", "errorCode", "errorMessage", "phases", "protocolName", "cache", "connectionReused", "limited");
            case "socketEvent": return java.util.Arrays.asList("session", "token", "kind", "closeCode", "statusCode", "headers", "failure", "type", "domain", "errorCode", "errorMessage", "reason");
            case "socketMessage": return java.util.Arrays.asList("session", "token", "direction", "processedFromBytes", "text", "bytes", "outcome");
            case "socketResult": return java.util.Arrays.asList("session", "token", "messageId", "outcome", "failure", "type", "domain", "errorCode", "errorMessage");
            case "status": case "statistics": case "diagnostics": case "recoverSignals": case "installSignals": case "show": case "hide": case "expand": case "collapse": case "read": case "dispose": return java.util.Arrays.asList();
            default: throw new IllegalArgumentException();
        }
    }
    static void require(boolean condition) { if (!condition) throw new IllegalArgumentException(); }
    private static String readString(JsonReader reader, int limit) throws IOException {
        require(reader.peek() == JsonToken.STRING);
        String value = reader.nextString();
        require(value.length() <= limit);
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (Character.isSurrogate(c)) {
                require(Character.isHighSurrogate(c) && ++i < value.length() && Character.isLowSurrogate(value.charAt(i)));
            }
        }
        return value;
    }
    void array(String name) { require(fields.get(name) == this); }
    boolean has(String name) { return fields.containsKey(name); }
    String text(String key) { Object value = fields.get(key); require(value instanceof String); return (String) value; }
    String optional(String key) { return has(key) ? text(key) : null; }
    int number(String key) { Object value = fields.get(key); require(value instanceof Integer); return (Integer) value; }
    boolean flag(String key) { Object value = fields.get(key); require(value instanceof Boolean); return (Boolean) value; }
    UUID owner() { return uuid("owner"); }
    UUID uuid(String key) {
        String id = text(key); UUID owner = UUID.fromString(id);
        require(owner.toString().equalsIgnoreCase(id)); return owner;
    }
    <E extends Enum<E>> E choice(String key, Class<E> type) {
        return enumValue(text(key), type);
    }
    static <E extends Enum<E>> E enumValue(String value, Class<E> type) {
        for (E option : type.getEnumConstants()) if (code(option).equals(value)) return option;
        throw new IllegalArgumentException();
    }
    static String code(Enum<?> value) {
        StringBuilder result = new StringBuilder();
        boolean capitalize = false;
        for (char c : value.name().toLowerCase(Locale.ROOT).toCharArray()) {
            if (c == '_') capitalize = true;
            else { result.append(capitalize ? Character.toUpperCase(c) : c); capitalize = false; }
        }
        return result.toString();
    }
    static String reply(Object code, Object... pairs) {
        try {
            JSONObject result = new JSONObject().put("code", code instanceof Enum ? code((Enum<?>) code) : code);
            for (int i = 0; i < pairs.length; i += 2) result.put((String) pairs[i], pairs[i+1]);
            return result.toString();
        } catch (JSONException error) { throw new IllegalArgumentException(error); }
    }
}
