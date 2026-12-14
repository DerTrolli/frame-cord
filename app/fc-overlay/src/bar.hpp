// The Frame Cord call bar: a small 512x96 strip with four buttons (Mute, Deafen, Leave call, Restart
// Frame Cord), drawn by software into a BGRA buffer. No fonts and no OpenVR in here: shapes come
// from signed distance functions, the labels from a built-in 5x7 bitmap font. The helper uploads the
// buffer as the texture of a second overlay and uses hit() to turn laser clicks into button ids.
#pragma once
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>

namespace bar {

constexpr int W = 512, H = 96;
constexpr int N_BUTTONS = 4;
constexpr int CELL = W / N_BUTTONS;  // 128
constexpr int PAD = 8;               // between the cell edge and the button

enum Button { MUTE = 0, DEAFEN = 1, LEAVE = 2, RESTART = 3 };
inline const char *id_name(int b) {
    static const char *n[] = {"mute", "deafen", "leave", "restart"};
    return b >= 0 && b < N_BUTTONS ? n[b] : "";
}

struct State {
    bool muted = false, deafened = false, in_call = false;
    bool operator==(const State &o) const { return muted == o.muted && deafened == o.deafened && in_call == o.in_call; }
};

// Button under the point (image pixels, origin top left), or -1.
inline int hit(float x, float y) {
    if (x < 0 || y < 0 || x >= W || y >= H) return -1;
    int c = (int)x / CELL;
    float lx = x - c * CELL;
    if (lx < PAD || lx >= CELL - PAD || y < PAD || y >= H - PAD) return -1;
    return c;
}
// Centre of a button in image pixels (for tests and docs).
inline void center(int b, float &x, float &y) {
    x = (float)(b * CELL + CELL / 2);
    y = (float)(H / 2);
}

constexpr uint32_t BG = 0xFF1E1F22, IDLE = 0xFF383A40, HOVER = 0xFF4E5058, PRESS = 0xFF2B2D31, RED = 0xFFDA373C, RED_HOVER = 0xFFF04747,
                   DIM = 0xFF2B2D31, WHITE = 0xFFFFFFFF, DIM_FG = 0xFF6D6F78;

struct Glyph {
    char c;
    uint8_t rows[7];
};
// Only the letters the labels use.
inline const Glyph *glyph(char c) {
    static const Glyph G[] = {
        {'A', {0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11}}, {'D', {0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E}},
        {'E', {0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F}}, {'F', {0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10}},
        {'L', {0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F}}, {'M', {0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11}},
        {'R', {0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11}}, {'S', {0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E}},
        {'T', {0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04}}, {'U', {0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E}},
        {'V', {0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04}},
    };
    for (const Glyph &g : G)
        if (g.c == c) return &g;
    return nullptr;
}

struct Canvas {
    std::vector<uint8_t> px = std::vector<uint8_t>((size_t)W * H * 4);

    // src-over blend of an 0xAARRGGBB colour with coverage 0..1 (the result is opaque)
    void blend(int x, int y, uint32_t c, float cov) {
        if (x < 0 || y < 0 || x >= W || y >= H || cov <= 0) return;
        if (cov > 1) cov = 1;
        uint8_t *p = &px[((size_t)y * W + x) * 4];
        float a = cov * ((c >> 24) / 255.0f);
        const int tb = (int)(c & 0xFF), tg = (int)((c >> 8) & 0xFF), tr = (int)((c >> 16) & 0xFF);
        p[0] = (uint8_t)((float)p[0] + (float)(tb - p[0]) * a + 0.5f);
        p[1] = (uint8_t)((float)p[1] + (float)(tg - p[1]) * a + 0.5f);
        p[2] = (uint8_t)((float)p[2] + (float)(tr - p[2]) * a + 0.5f);
        p[3] = 0xFF;
    }
    void clear(uint32_t c) {
        for (int i = 0; i < W * H; i++) {
            px[i * 4 + 0] = c & 0xFF;
            px[i * 4 + 1] = (c >> 8) & 0xFF;
            px[i * 4 + 2] = (c >> 16) & 0xFF;
            px[i * 4 + 3] = 0xFF;
        }
    }
    // Fills every pixel in the box whose signed distance (negative inside) is below 0, with 1 px of anti-aliasing.
    template <class F> void shape(float x0, float y0, float x1, float y1, uint32_t c, F sd) {
        for (int y = (int)std::floor(y0); y <= (int)std::ceil(y1); y++)
            for (int x = (int)std::floor(x0); x <= (int)std::ceil(x1); x++) blend(x, y, c, 0.5f - sd(x + 0.5f, y + 0.5f));
    }
    void round_rect(float x, float y, float w, float h, float r, uint32_t c) {
        float cx = x + w / 2, cy = y + h / 2;
        shape(x - 1, y - 1, x + w + 1, y + h + 1, c, [&](float px_, float py_) {
            float dx = std::fabs(px_ - cx) - (w / 2 - r), dy = std::fabs(py_ - cy) - (h / 2 - r);
            float ox = std::fmax(dx, 0), oy = std::fmax(dy, 0);
            return std::sqrt(ox * ox + oy * oy) + std::fmin(std::fmax(dx, dy), 0) - r;
        });
    }
    void disc(float cx, float cy, float r, uint32_t c) {
        shape(cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1, c, [&](float x, float y) { return std::hypot(x - cx, y - cy) - r; });
    }
    // Ring of radius r and thickness t, only where the angle (degrees, 0 = right, 90 = down, screen space) is within [a0, a1] (wraps)
    void arc(float cx, float cy, float r, float t, float a0, float a1, uint32_t c) {
        shape(cx - r - t, cy - r - t, cx + r + t, cy + r + t, c, [&](float x, float y) {
            float ang = std::atan2(y - cy, x - cx) * 57.29578f;
            if (ang < 0) ang += 360;
            float lo = std::fmod(a0 + 360, 360), hi = std::fmod(a1 + 360, 360);
            bool in = lo <= hi ? (ang >= lo && ang <= hi) : (ang >= lo || ang <= hi);
            if (!in) return 1.0f;
            return std::fabs(std::hypot(x - cx, y - cy) - r) - t / 2;
        });
    }
    void line(float x0, float y0, float x1, float y1, float t, uint32_t c) {
        float minx = std::fmin(x0, x1) - t, maxx = std::fmax(x0, x1) + t, miny = std::fmin(y0, y1) - t, maxy = std::fmax(y0, y1) + t;
        shape(minx, miny, maxx, maxy, c, [&](float x, float y) {
            float dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
            float h = l2 > 0 ? std::fmin(std::fmax(((x - x0) * dx + (y - y0) * dy) / l2, 0), 1) : 0;
            return std::hypot(x - (x0 + h * dx), y - (y0 + h * dy)) - t / 2;
        });
    }
    void triangle(float ax, float ay, float bx, float by, float cx, float cy, uint32_t c) {
        auto edge = [](float px_, float py_, float x0, float y0, float x1, float y1) { return (px_ - x0) * (y1 - y0) - (py_ - y0) * (x1 - x0); };
        shape(std::fmin(ax, std::fmin(bx, cx)) - 1, std::fmin(ay, std::fmin(by, cy)) - 1, std::fmax(ax, std::fmax(bx, cx)) + 1,
              std::fmax(ay, std::fmax(by, cy)) + 1, c, [&](float x, float y) {
                  float e0 = edge(x, y, ax, ay, bx, by), e1 = edge(x, y, bx, by, cx, cy), e2 = edge(x, y, cx, cy, ax, ay);
                  bool in = (e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0);
                  return in ? -1.0f : 1.0f;
              });
    }
    // 5x7 text, `scale` px per dot, centred horizontally on cx, top at y
    void text(const char *s, float cx, int y, int scale, uint32_t c) {
        int n = (int)strlen(s), adv = 6 * scale, w = n * adv - scale;
        int x0 = (int)cx - w / 2;
        for (int i = 0; i < n; i++) {
            const Glyph *g = glyph(s[i]);
            if (!g) continue;
            for (int r = 0; r < 7; r++)
                for (int col = 0; col < 5; col++)
                    if (g->rows[r] & (0x10 >> col))
                        for (int yy = 0; yy < scale; yy++)
                            for (int xx = 0; xx < scale; xx++) blend(x0 + i * adv + col * scale + xx, y + r * scale + yy, c, 1);
        }
    }
};

inline void slash(Canvas &cv, float cx, float cy, uint32_t knock) {
    cv.line(cx - 17, cy - 17, cx + 17, cy + 17, 9, knock);  // the button colour around it, so that it reads on the icon
    cv.line(cx - 17, cy - 17, cx + 17, cy + 17, 4.5f, WHITE);
}

inline void icon(Canvas &cv, int b, float cx, float cy, const State &s, uint32_t bg, uint32_t fg) {
    switch (b) {
        case MUTE:  // microphone
            cv.round_rect(cx - 7, cy - 19, 14, 26, 7, fg);
            cv.arc(cx, cy - 2, 13, 3, 0, 180, fg);
            cv.line(cx, cy + 11, cx, cy + 18, 3, fg);
            cv.line(cx - 7, cy + 18, cx + 7, cy + 18, 3, fg);
            if (s.muted) slash(cv, cx, cy, bg);
            break;
        case DEAFEN:  // headphones
            cv.arc(cx, cy + 2, 17, 4, 180, 360, fg);
            cv.round_rect(cx - 21, cy + 1, 9, 17, 3.5f, fg);
            cv.round_rect(cx + 12, cy + 1, 9, 17, 3.5f, fg);
            if (s.deafened) slash(cv, cx, cy, bg);
            break;
        case LEAVE:  // a cross: hang up
            cv.line(cx - 14, cy - 14, cx + 14, cy + 14, 6, fg);
            cv.line(cx + 14, cy - 14, cx - 14, cy + 14, 6, fg);
            break;
        case RESTART:  // circular arrow, open at the upper right
            cv.arc(cx, cy, 15, 5, 330, 270, fg);
            cv.triangle(cx + 4, cy - 23, cx + 4, cy - 7, cx + 18, cy - 15, fg);
            break;
    }
}

// Renders the whole bar. hover / pressed are button ids or -1.
inline void render(Canvas &cv, const State &s, int hover, int pressed) {
    cv.clear(BG);
    static const char *labels[N_BUTTONS] = {"MUTE", "DEAF", "LEAVE", "RESTART"};
    for (int b = 0; b < N_BUTTONS; b++) {
        bool active = (b == MUTE && s.muted) || (b == DEAFEN && s.deafened) || (b == LEAVE && s.in_call);
        bool dim = b == LEAVE && !s.in_call;
        bool hv = hover == b, pr = pressed == b;
        uint32_t bg = dim ? DIM : active ? (hv ? RED_HOVER : RED) : hv ? HOVER : IDLE;
        if (pr && !dim) bg = PRESS;
        uint32_t fg = dim ? DIM_FG : WHITE;
        float x = (float)(b * CELL + PAD), y = (float)PAD;
        cv.round_rect(x, y, (float)(CELL - 2 * PAD), (float)(H - 2 * PAD), 14, bg);
        float cx = (float)(b * CELL + CELL / 2);
        icon(cv, b, cx, 38, s, bg, fg);
        cv.text(labels[b], cx, 62, 2, fg);
    }
}

}  // namespace bar
