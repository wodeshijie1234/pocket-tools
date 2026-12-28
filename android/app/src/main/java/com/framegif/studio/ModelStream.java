package com.framegif.studio;

import org.json.JSONArray;
import org.json.JSONObject;

/** Shared stream framing and client-observed model timings. */
final class ModelStream {
    static final class Events {
        final StringBuilder data = new StringBuilder();
        final StringBuilder fallback = new StringBuilder();
        boolean sawData;
        boolean firstLine = true;
        int size;
        final int limit;

        Events() { this(262144); }
        Events(int limit) { this.limit = limit; }

        String line(String line) {
            if (firstLine) { line = line.replaceFirst("^\\uFEFF", ""); firstLine = false; }
            size += line.length();
            if (size > limit) throw new IllegalArgumentException("Stream exceeded probe limit");
            if (line.isEmpty()) return finish();
            if (line.startsWith("data:")) {
                sawData = true;
                String value = line.substring(5);
                if (value.startsWith(" ")) value = value.substring(1);
                data.append(value).append('\n');
            } else if (!sawData && fallback.length() < 262144) {
                fallback.append(line, 0, Math.min(line.length(), 262144 - fallback.length())).append('\n');
            }
            return null;
        }

        String finish() {
            if (data.length() == 0) return null;
            String value = data.substring(0, data.length() - 1);
            data.setLength(0);
            return value;
        }
    }

    static final class Timing {
        volatile long firstMs;
        volatile long reasoningMs;
        volatile long contentMs;
        volatile long headerMs;
        volatile long firstEventMs;
        volatile String firstKind = "";

        void accept(JSONObject chunk, long elapsed) {
            if (firstEventMs == 0) firstEventMs = Math.max(1, elapsed);
            JSONObject message = message(chunk);
            boolean content = text(message.opt("content")) || text(message.opt("text"));
            boolean reasoning = text(message.opt("reasoning_content")) || text(message.opt("reasoning"));
            if ("content_block_delta".equals(chunk.optString("type"))) {
                JSONObject delta = chunk.optJSONObject("delta");
                content |= delta != null && text(delta.opt("text"));
                reasoning |= delta != null && text(delta.opt("thinking"));
            }
            if (chunk.opt("delta") instanceof String) {
                boolean thinking = chunk.optString("type").contains("reasoning");
                content |= !thinking && text(chunk.opt("delta"));
                reasoning |= thinking && text(chunk.opt("delta"));
            }
            elapsed = Math.max(1, elapsed);
            if (content && contentMs == 0) contentMs = elapsed;
            if (reasoning && reasoningMs == 0) reasoningMs = elapsed;
            if ((content || reasoning) && firstMs == 0) {
                firstMs = elapsed;
                firstKind = content ? "content" : "reasoning";
            }
        }

        JSONObject addTo(JSONObject result) {
            try {
                return result.put("ttftMs", firstMs).put("contentMs", contentMs)
                    .put("reasoningMs", reasoningMs).put("firstOutputKind", firstKind).put("headerMs", headerMs)
                    .put("firstEventMs", firstEventMs);
            } catch (org.json.JSONException error) {
                throw new IllegalStateException("Unable to record model timing", error);
            }
        }
    }

    static JSONObject message(JSONObject response) {
        JSONArray choices = response.optJSONArray("choices");
        JSONObject first = choices == null ? null : choices.optJSONObject(0);
        if (first == null) return new JSONObject();
        JSONObject message = first.optJSONObject("delta");
        if (message == null) message = first.optJSONObject("message");
        return message == null ? first : message;
    }

    static boolean text(Object value) {
        if (value instanceof String) return !((String)value).trim().isEmpty();
        if (value instanceof JSONArray) {
            JSONArray values = (JSONArray)value;
            for (int i = 0; i < values.length(); i++) {
                JSONObject part = values.optJSONObject(i);
                if (part != null && text(part.opt("text"))) return true;
            }
        }
        return false;
    }
}
