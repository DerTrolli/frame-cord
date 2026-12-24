// A small JSON reader for what SteamVR's web socket sends (websocket.hpp). It accepts any input: nothing it reads can
// crash or hang it, broken text gives false.
#pragma once
#include <cstdlib>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

namespace json {

struct Value {
    enum Type { NUL, BOOL, NUMBER, STRING, ARRAY, OBJECT } type = NUL;
    double num = 0;  // also true (1) and false (0)
    std::string str;
    std::vector<Value> items;
    std::vector<std::pair<std::string, Value>> fields;
    const Value *get(const char *key) const {
        for (const auto &f : fields)
            if (f.first == key) return &f.second;
        return nullptr;
    }
    std::string text(const char *key) const {
        const Value *v = get(key);
        return v && v->type == STRING ? v->str : "";
    }
};

class Reader {
public:
    explicit Reader(const std::string &s) : p(s.c_str()), end(p + s.size()) {}
    bool read(Value &v) { return value(v, 0) && (space(), p == end); }

private:
    const char *p, *end;
    void space() {
        while (p < end && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r')) p++;
    }
    bool is(char c) {
        space();
        return p < end && *p == c && (p++, true);
    }
    bool word(const char *w) {
        const size_t n = strlen(w);
        return (size_t)(end - p) >= n && !strncmp(p, w, n) && (p += n, true);
    }
    bool string(std::string &out) {
        if (!is('"')) return false;
        for (; p < end; p++) {
            if (*p == '"') return p++, true;
            if (*p != '\\') {
                out += *p;
                continue;
            }
            if (++p == end) return false;
            if (*p == 'u') {  // nothing we look for has one: keep its place
                if (end - p < 5) return false;
                p += 4, out += '?';
            } else out += *p == 'n' ? '\n' : *p == 't' ? '\t' : *p == 'r' ? '\r' : *p == 'b' ? '\b' : *p == 'f' ? '\f' : *p;
        }
        return false;
    }
    bool value(Value &v, int depth) {
        space();
        if (p == end || depth > 32) return false;
        if (*p == '"') return v.type = Value::STRING, string(v.str);
        if (*p == '{') {
            v.type = Value::OBJECT, p++;
            if (is('}')) return true;
            do {
                v.fields.emplace_back();
                if (!string(v.fields.back().first) || !is(':') || !value(v.fields.back().second, depth + 1)) return false;
            } while (is(','));
            return is('}');
        }
        if (*p == '[') {
            v.type = Value::ARRAY, p++;
            if (is(']')) return true;
            do {
                v.items.emplace_back();
                if (!value(v.items.back(), depth + 1)) return false;
            } while (is(','));
            return is(']');
        }
        if (word("true")) return v.type = Value::BOOL, v.num = 1, true;
        if (word("false")) return v.type = Value::BOOL, true;
        if (word("null")) return true;
        if (*p != '-' && (*p < '0' || *p > '9')) return false;
        char *e = nullptr;  // the text ends with a 0 byte, so strtod stops in time
        v.type = Value::NUMBER, v.num = strtod(p, &e);
        return e > p && e <= end && (p = e, true);
    }
};

inline bool parse(const std::string &s, Value &v) { return Reader(s).read(v); }

}  // namespace json
