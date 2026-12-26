// The button strips Frame Cord draws itself: the call bar under the dashboard tab, Pin, Block input and X at the bottom right
// of the floating window, and the wrist buttons. All are rows of 128x96 cells drawn by software into a BGRA buffer, so they keep
// working when Electron hangs. No OpenVR in here: shapes come from signed distance functions, the labels from
// labels.hpp. hit() turns a laser position into a button. Colours follow the Trolli Tools style sheet
// (frame-hand-tests docs/STYLE.md): red is only for recording, so "muted" and "leave" use the warn look.
#pragma once
#include "labels.hpp"

#include <cmath>
#include <cstdint>
#include <cstring>
#include <string_view>
#include <vector>

namespace strips {

constexpr int H = 96, CELL = 128, PAD = 8;  // PAD: between the cell edge and the button

enum Button { NONE = -1, MUTE, DEAFEN, LEAVE, RESTART, POP, PIN, BLOCK, CLOSE, ASK, YES, NO };
inline const char *id_name(int b) {
    static const char *n[] = {"mute", "deafen", "leave", "restart", "pop", "pin", "block", "close", "ask", "yes", "no"};
    return b >= 0 && b <= NO ? n[b] : "";
}

struct State {
    bool muted = false, deafened = false, in_call = false, window_open = false, pinned = false, blocked = false, locked = false;
    bool operator==(const State &o) const {
        return muted == o.muted && deafened == o.deafened && in_call == o.in_call && window_open == o.window_open && pinned == o.pinned && blocked == o.blocked && locked == o.locked;
    }
};

struct Item {
    Button id;
    int cells;
};
using Layout = std::vector<Item>;
inline Layout tab_layout(bool with_window) {
    Layout l = {{MUTE, 1}, {DEAFEN, 1}, {LEAVE, 1}, {RESTART, 1}};
    if (with_window) l.push_back({POP, 1});
    return l;
}
inline Layout window_layout() { return {{PIN, 1}, {BLOCK, 2}, {CLOSE, 1}}; }  // moving and resizing need no buttons
// Takes the place of these after a press on X. ASK is only text.
inline Layout confirm_layout() { return {{ASK, 5}, {YES, 1}, {NO, 1}}; }
inline Layout wrist_layout() { return {{MUTE, 1}, {DEAFEN, 1}}; }
inline int width(const Layout &l) {
    int n = 0;
    for (const Item &i : l) n += i.cells;
    return n * CELL;
}

// Button under the point (image pixels, origin top left), or NONE.
inline int hit(const Layout &l, float x, float y) {
    if (x < 0 || y < PAD || y >= H - PAD) return NONE;
    float x0 = 0;
    for (const Item &i : l) {
        float x1 = x0 + (float)(i.cells * CELL);
        if (x < x1) return x >= x0 + PAD && x < x1 - PAD && i.id != ASK ? i.id : NONE;
        x0 = x1;
    }
    return NONE;
}
// Centre of a button in image pixels (x < 0: not in this layout).
inline float center_x(const Layout &l, int b) {
    float x0 = 0;
    for (const Item &i : l) {
        float w = (float)(i.cells * CELL);
        if (i.id == b) return x0 + w / 2;
        x0 += w;
    }
    return -1;
}

// Style sheet tokens
constexpr uint32_t BG = 0xFF16181E, PANEL = 0xFF22252D, CARD = 0xFF2E323C, LINE = 0xFF464B58, TEXT = 0xFFF2F3F6, DIM = 0xFFA0A5B2, ACCENT = 0xFFFF9933;

struct Canvas {
    int w, h;
    std::vector<uint8_t> px;
    Canvas(int w_, int h_) : w(w_), h(h_), px((size_t)w_ * h_ * 4) {}

    // src-over blend of an 0xAARRGGBB colour with coverage 0..1; the pixel's own alpha stays
    void blend(int x, int y, uint32_t c, float cov) {
        if (x < 0 || y < 0 || x >= w || y >= h || cov <= 0) return;
        if (cov > 1) cov = 1;
        uint8_t *p = &px[((size_t)y * w + x) * 4];
        for (int i = 0; i < 3; i++) p[i] = (uint8_t)((float)p[i] + (float)((int)((c >> (8 * i)) & 0xFF) - p[i]) * cov + 0.5f);
    }
    // The strip itself: colour c everywhere, transparent outside a rounded rectangle
    void base(uint32_t c, float r) {
        for (int y = 0; y < h; y++)
            for (int x = 0; x < w; x++) {
                uint8_t *p = &px[((size_t)y * w + x) * 4];
                for (int i = 0; i < 3; i++) p[i] = (uint8_t)((c >> (8 * i)) & 0xFF);
                float cov = 0.5f - rr_sd(x + 0.5f, y + 0.5f, 0, 0, (float)w, (float)h, r);
                p[3] = (uint8_t)(std::fmin(std::fmax(cov, 0), 1) * 255.0f + 0.5f);
            }
    }
    static float rr_sd(float px_, float py_, float x, float y, float w, float h, float r) {
        float dx = std::fabs(px_ - (x + w / 2)) - (w / 2 - r), dy = std::fabs(py_ - (y + h / 2)) - (h / 2 - r);
        return std::hypot(std::fmax(dx, 0), std::fmax(dy, 0)) + std::fmin(std::fmax(dx, dy), 0) - r;
    }
    // Fills every pixel in the box whose signed distance (negative inside) is below 0, with 1 px of anti-aliasing.
    template <class F> void shape(float x0, float y0, float x1, float y1, uint32_t c, F sd) {
        for (int y = (int)std::floor(y0); y <= (int)std::ceil(y1); y++)
            for (int x = (int)std::floor(x0); x <= (int)std::ceil(x1); x++) blend(x, y, c, 0.5f - sd(x + 0.5f, y + 0.5f));
    }
    void round_rect(float x, float y, float rw, float rh, float r, uint32_t c) {
        shape(x - 1, y - 1, x + rw + 1, y + rh + 1, c, [&](float a, float b) { return rr_sd(a, b, x, y, rw, rh, r); });
    }
    // Ring of radius r and thickness t, only where the angle (degrees, 0 = right, 90 = down) is within [a0, a1] (wraps)
    void arc(float cx, float cy, float r, float t, float a0, float a1, uint32_t c) {
        shape(cx - r - t, cy - r - t, cx + r + t, cy + r + t, c, [&](float x, float y) {
            float ang = std::atan2(y - cy, x - cx) * 57.29578f;
            if (ang < 0) ang += 360;
            float lo = std::fmod(a0 + 360, 360), hi = std::fmod(a1 + 360, 360);
            bool in = lo <= hi ? (ang >= lo && ang <= hi) : (ang >= lo || ang <= hi);
            return in ? std::fabs(std::hypot(x - cx, y - cy) - r) - t / 2 : 1.0f;
        });
    }
    void line(float x0, float y0, float x1, float y1, float t, uint32_t c) {
        shape(std::fmin(x0, x1) - t, std::fmin(y0, y1) - t, std::fmax(x0, x1) + t, std::fmax(y0, y1) + t, c, [&](float x, float y) {
            float dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
            float k = l2 > 0 ? std::fmin(std::fmax(((x - x0) * dx + (y - y0) * dy) / l2, 0), 1) : 0;
            return std::hypot(x - (x0 + k * dx), y - (y0 + k * dy)) - t / 2;
        });
    }
    void triangle(float ax, float ay, float bx, float by, float cx, float cy, uint32_t c) {
        auto edge = [](float x, float y, float x0, float y0, float x1, float y1) { return (x - x0) * (y1 - y0) - (y - y0) * (x1 - x0); };
        shape(std::fmin(ax, std::fmin(bx, cx)) - 1, std::fmin(ay, std::fmin(by, cy)) - 1, std::fmax(ax, std::fmax(bx, cx)) + 1,
              std::fmax(ay, std::fmax(by, cy)) + 1, c, [&](float x, float y) {
                  float e0 = edge(x, y, ax, ay, bx, by), e1 = edge(x, y, bx, by, cx, cy), e2 = edge(x, y, cx, cy, ax, ay);
                  return (e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0) ? -1.0f : 1.0f;
              });
    }
    // A label from labels.hpp, centred on cx, top at y
    void text(const char *s, float cx, int y, uint32_t c) {
        for (const labels::Label &l : labels::ALL) {
            if (std::string_view(l.text) != s) continue;
            int x0 = (int)std::lround(cx - l.w / 2.0f);
            for (int r = 0; r < labels::H; r++)
                for (int k = 0; k < l.w; k++) {
                    char d = l.px[r * l.w + k];
                    blend(x0 + k, y + r, c, (float)(d <= '9' ? d - '0' : d - 'a' + 10) / 15.0f);
                }
            return;
        }
    }
};

inline void slash(Canvas &cv, float cx, float cy, uint32_t knock, uint32_t fg) {
    cv.line(cx - 15, cy - 15, cx + 15, cy + 15, 9, knock);  // the button colour around it, so that it reads on the icon
    cv.line(cx - 15, cy - 15, cx + 15, cy + 15, 4, fg);
}

inline void icon(Canvas &cv, int b, float cx, float cy, const State &s, uint32_t bg, uint32_t fg) {
    switch (b) {
        case MUTE:  // microphone
            cv.round_rect(cx - 6, cy - 17, 12, 22, 6, fg);
            cv.arc(cx, cy - 2, 11, 3, 0, 180, fg);
            cv.line(cx, cy + 9, cx, cy + 15, 3, fg);
            cv.line(cx - 6, cy + 15, cx + 6, cy + 15, 3, fg);
            if (s.muted) slash(cv, cx, cy, bg, fg);
            break;
        case DEAFEN:  // headphones
            cv.arc(cx, cy + 2, 15, 4, 180, 360, fg);
            cv.round_rect(cx - 19, cy + 1, 8, 14, 3, fg);
            cv.round_rect(cx + 11, cy + 1, 8, 14, 3, fg);
            if (s.deafened) slash(cv, cx, cy, bg, fg);
            break;
        case LEAVE:  // a cross: hang up
        case CLOSE:
            cv.line(cx - 12, cy - 12, cx + 12, cy + 12, 5, fg);
            cv.line(cx + 12, cy - 12, cx - 12, cy + 12, 5, fg);
            break;
        case RESTART:  // circular arrow, open at the upper right
            cv.arc(cx, cy, 13, 4, 330, 270, fg);
            cv.triangle(cx + 2, cy - 21, cx + 2, cy - 6, cx + 15, cy - 13, fg);
            break;
        case POP: {  // a window with a plus (or a minus: put it back)
            cv.round_rect(cx - 19, cy - 14, 38, 28, 6, fg);
            cv.round_rect(cx - 15, cy - 10, 30, 20, 3, bg);
            bool out = !s.window_open || s.locked;
            if (out) {
                cv.line(cx - 6, cy, cx + 6, cy, 3.5f, fg);
                cv.line(cx, cy - 6, cx, cy + 6, 3.5f, fg);
            } else cv.line(cx - 6, cy, cx + 6, cy, 3.5f, fg);
            break;
        }
        case BLOCK:  // a pointer, crossed out
            cv.triangle(cx - 9, cy - 15, cx - 9, cy + 9, cx + 9, cy + 3, fg);
            cv.line(cx - 1, cy + 3, cx + 5, cy + 14, 5, fg);
            slash(cv, cx, cy, bg, fg);
            break;
        case PIN:  // a drawing pin: head, body, plate, needle
            cv.round_rect(cx - 9, cy - 17, 18, 5, 2, fg);
            cv.round_rect(cx - 6, cy - 14, 12, 15, 2, fg);
            cv.round_rect(cx - 13, cy - 1, 26, 5, 2, fg);
            cv.line(cx, cy + 4, cx, cy + 15, 3, fg);
            break;
    }
}

inline const char *label(int b, const State &s) {
    switch (b) {
        case MUTE: return s.muted ? "Muted" : "Mute";
        case DEAFEN: return "Full mute";  // Discord's Deafen: microphone and sound off
        case LEAVE: return "Leave";
        case RESTART: return "Restart";
        case POP: return s.locked ? "Unlock" : s.window_open ? "Put back" : "Pop out";  // Unlock and Pop out: Open::show()
        case ASK: return "Are you sure you want to close Frame Cord?";
        case YES: return "Yes";
        case NO: return "No";
        case PIN: return s.pinned ? "Pinned" : "Pin";
        case BLOCK: return s.blocked && s.pinned ? "Input blocked" : "Block input";
        case CLOSE: return "";  // the cross says it
    }
    return "";
}

// Renders a whole strip. hover / pressed are button ids or NONE.
inline void render(Canvas &cv, const Layout &l, const State &s, int hover, int pressed) {
    cv.base(BG, 20);
    float x0 = 0;
    for (const Item &i : l) {
        const int b = i.id;
        const float w = (float)(i.cells * CELL), x = x0 + PAD, y = PAD, bw = w - 2 * PAD, bh = H - 2 * PAD;
        const bool warn = (b == MUTE && s.muted) || (b == DEAFEN && s.deafened) || (b == LEAVE && s.in_call) || (b == PIN && s.pinned) || (b == BLOCK && s.blocked && s.pinned),
                   dim = (b == LEAVE && !s.in_call) || (b == BLOCK && !s.pinned);  // only a pinned window can be blocked
        const uint32_t bg = dim || pressed == b ? PANEL : hover == b ? LINE : CARD, fg = dim ? DIM : warn ? ACCENT : TEXT;
        if (b == ASK) {
            cv.text(label(b, s), x0 + w / 2, (H - labels::H) / 2, TEXT);
            x0 += w;
            continue;
        }
        cv.round_rect(x, y, bw, bh, 16, warn ? ACCENT : bg);
        if (warn) cv.round_rect(x + 4, y + 4, bw - 8, bh - 8, 12, bg);
        icon(cv, b, x0 + w / 2, b == CLOSE ? 48 : 34, s, bg, fg);
        cv.text(label(b, s), x0 + w / 2, b == YES || b == NO ? (H - labels::H) / 2 : 54, fg);
        x0 += w;
    }
}

// The mark outside a window corner that resizes it, on a see-through square. Drawn for the bottom right corner;
// right / bottom mirror it for the others. hot: a laser is on it, or it is being pulled.
constexpr int CORNER = 128;
inline void render_corner(Canvas &cv, bool right, bool bottom, bool hot) {
    const float t = hot ? 14 : 10, r = 52, e = CORNER - 14;  // thickness, bend, outer edge
    const uint32_t c = hot ? ACCENT : TEXT;
    for (int y = 0; y < cv.h; y++)
        for (int x = 0; x < cv.w; x++) {
            const float px = right ? x + 0.5f : cv.w - x - 0.5f, py = bottom ? y + 0.5f : cv.h - y - 0.5f;
            const float cx = e - r, cy = e - r;
            float d;
            if (px > cx && py > cy) d = std::fabs(std::hypot(px - cx, py - cy) - r);
            else if (px <= cx) d = std::hypot(std::fmax(14 - px, 0), py - e);
            else d = std::hypot(px - e, std::fmax(14 - py, 0));
            uint8_t *p = &cv.px[((size_t)y * cv.w + x) * 4];
            for (int i = 0; i < 3; i++) p[i] = (uint8_t)((c >> (8 * i)) & 0xFF);
            p[3] = (uint8_t)(std::fmin(std::fmax(0.5f + t / 2 - d, 0), 1) * 255.0f + 0.5f);
        }
}

// The frame around the window that a hand can take it by, on a see-through picture that reaches `band` pixels past the
// window on every side. The line runs where the corner marks have theirs. hot: a laser is on it, or it is being held.
constexpr int FRAME = 512;  // pixels wide
inline void render_frame(Canvas &cv, float band, bool hot) {
    const float t = hot ? 5 : 3, in = band * 0.72f;  // thickness, the line's middle from the outer edge
    const uint32_t c = hot ? ACCENT : TEXT;
    for (int y = 0; y < cv.h; y++)
        for (int x = 0; x < cv.w; x++) {
            const float d = std::fabs(Canvas::rr_sd(x + 0.5f, y + 0.5f, in, in, cv.w - 2 * in, cv.h - 2 * in, 2 * (band - in)));
            uint8_t *p = &cv.px[((size_t)y * cv.w + x) * 4];
            for (int i = 0; i < 3; i++) p[i] = (uint8_t)((c >> (8 * i)) & 0xFF);
            p[3] = (uint8_t)(std::fmin(std::fmax(0.5f + t / 2 - d, 0), 1) * 255.0f + 0.5f);
        }
}

}  // namespace strips
