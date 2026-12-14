package com.sandrox.osservio.bridge;

import com.sandrox.osservio.core.*;
import java.util.ArrayList;
import java.util.List;
import static com.sandrox.osservio.bridge.Command.require;

/** Read bounded rows in pre-order, preserving duplicate names and signed integers exactly. */
final class LogContext {
    private final List<String[]> rows;
    private int index;
    private LogContext(Command command) {
        if (command.has("context")) command.array("context");
        else require(command.rows.isEmpty());
        rows = command.rows;
    }
    static LogDetails decode(Command event, String mode, String message) {
        return new LogContext(event).details(event, mode, message);
    }
    private LogDetails details(Command event, String mode, String message) {
        List<LogValue> arguments = new ArrayList<>();
        List<LogField> fields = new ArrayList<>();
        String prefix = mode.equals("react-native") ? "rn." : "uni.";
        fields.add(new LogField(prefix + "mode", LogValue.string(mode)));
        fields.add(new LogField(prefix + "at", LogValue.string(event.text("at"))));
        fields.add(new LogField(prefix + "sequence", LogValue.string(event.text("sequence"))));
        while (index < rows.size()) {
            String name = rows.get(index)[0];
            if (name.isEmpty()) {
                require(arguments.size() < 32);
                arguments.add(value(false, 0));
            } else {
                require(fields.size() < 64 && !name.startsWith(prefix));
                fields.add(new LogField(name, value(true, 0)));
            }
        }
        require(event.has("type") || !(event.has("stack") || event.has("domain") || event.has("errorCode")));
        require(event.has("file") || !(event.has("function") || event.has("line")));
        LogError error = event.has("type") ? new LogError(event.text("type"), message,
            event.optional("domain"), event.optional("errorCode"), event.optional("stack")) : null;
        LogCallSite site = event.has("file") ? new LogCallSite(event.text("file"), event.optional("function"),
            event.has("line") ? event.number("line") : null) : null;
        return LogDetails.publicValues(arguments.toArray(new LogValue[0]), fields.toArray(new LogField[0]), error, site);
    }
    private LogValue value(boolean named, int depth) {
        require(depth <= 8 && index < rows.size());
        String[] row = rows.get(index++);
        require(named != row[0].isEmpty());
        String text = row[2];
        switch (row[1]) {
            case "string": return LogValue.string(text);
            case "null": require(text.isEmpty()); return LogValue.nullValue();
            case "boolean":
                require(text.equals("true") || text.equals("false"));
                return LogValue.bool(text.equals("true"));
            case "integer":
                long integer = Long.parseLong(text);
                require(Long.toString(integer).equals(text));
                return LogValue.integer(integer);
            case "number":
                require(text.length() <= 64 && text.matches("-?(0|[1-9][0-9]*)([.][0-9]+)?([eE][+-]?[0-9]+)?"));
                double number = Double.parseDouble(text);
                require(!Double.isNaN(number) && !Double.isInfinite(number));
                return LogValue.number(number);
            case "object": case "array":
                int size = Integer.parseInt(text);
                require(size >= 0 && size <= 64 && size <= rows.size() - index && Integer.toString(size).equals(text));
                if (row[1].equals("array")) {
                    LogValue[] items = new LogValue[size];
                    for (int i = 0; i < size; i++) items[i] = value(false, depth + 1);
                    return LogValue.array(items);
                }
                LogField[] fields = new LogField[size];
                for (int i = 0; i < size; i++) {
                    require(index < rows.size());
                    fields[i] = new LogField(rows.get(index)[0], value(true, depth + 1));
                }
                return LogValue.object(fields);
            default: throw new IllegalArgumentException();
        }
    }
}
