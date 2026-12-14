package com.sandrox.osservio.uni;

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
    final String op;

    Command(String input) throws IOException {
        require(input != null && input.length() <= 32768);
        try (JsonReader reader = new JsonReader(new StringReader(input))) {
            reader.beginObject();
            while (reader.hasNext()) {
                String name = reader.nextName();
                require(fields.size() < 16 && !fields.containsKey(name));
                Object value;
                switch (reader.peek()) {
                    case STRING: value = readString(reader, 8192); break;
                    case BOOLEAN: value = reader.nextBoolean(); break;
                    case NUMBER:
                        String literal = reader.nextString();
                        require(literal.matches("0|[1-9][0-9]{0,9}"));
                        value = Integer.valueOf(literal); break;
                    case BEGIN_ARRAY:
                        require(name.equals("storageKeys") || name.equals("headers"));
                        reader.beginArray();
                        int total = 0;
                        while (reader.hasNext()) {
                            if (name.equals("headers")) {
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
    UUID owner() {
        String id = text("owner"); UUID owner = UUID.fromString(id);
        require(owner.toString().equalsIgnoreCase(id)); return owner;
    }
    <E extends Enum<E>> E choice(String key, Class<E> type) {
        String value = text(key);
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
