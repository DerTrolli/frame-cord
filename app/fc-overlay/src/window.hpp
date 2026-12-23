// NOT WIRED IN YET: fc-overlay.cpp uses this when the floating window is built (docs/OVERLAY-WINDOW.md, step 1).
//
// The floating window's geometry and rules, without OpenVR calls so that they can be tested on their own:
// where a hand's laser meets a panel, when a panel may take the laser from the game, carrying and placing the
// window, resizing it at a corner, the double press that opens and closes it, pinning, when the wrist buttons show,
// and when nobody can see the window.
//
// How to use panels inside a running game is known from other Steam Frame projects: SteamVR's laser is switched on
// for one overlay only while a hand points at it, and stays on a moment after it leaves (Frametop, MIT,
// docs/design.md "Visibility and VR games"; Frame Dock, MIT, uses the same rule). The code here is our own.
#pragma once
#include <openvr.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

namespace fw {

struct V3 {
    float x = 0, y = 0, z = 0;
};
inline V3 operator-(V3 a, V3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
inline V3 operator+(V3 a, V3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
inline V3 operator*(V3 a, float k) { return {a.x * k, a.y * k, a.z * k}; }
inline float dot(V3 a, V3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
inline V3 cross(V3 a, V3 b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
inline float len(V3 a) { return std::sqrt(dot(a, a)); }
inline V3 norm(V3 a) {
    float l = len(a);
    return l > 1e-6f ? a * (1 / l) : V3{0, 0, 1};
}
constexpr float DEG = 57.29578f;
// Angle between two directions in degrees
inline float angle(V3 a, V3 b) { return std::acos(std::clamp(dot(norm(a), norm(b)), -1.0f, 1.0f)) * DEG; }

// A pose: axes and position. Panels face +z, lasers and heads look along -z.
struct Pose {
    V3 x{1, 0, 0}, y{0, 1, 0}, z{0, 0, 1}, p;
};
inline V3 rotate(const Pose &a, V3 v) { return a.x * v.x + a.y * v.y + a.z * v.z; }
inline V3 local(const Pose &a, V3 v) { return {dot(a.x, v), dot(a.y, v), dot(a.z, v)}; }  // inverse rotation
inline Pose operator*(const Pose &a, const Pose &b) { return {rotate(a, b.x), rotate(a, b.y), rotate(a, b.z), rotate(a, b.p) + a.p}; }
inline Pose from_vr(const vr::HmdMatrix34_t &m) {
    return {{m.m[0][0], m.m[1][0], m.m[2][0]}, {m.m[0][1], m.m[1][1], m.m[2][1]}, {m.m[0][2], m.m[1][2], m.m[2][2]}, {m.m[0][3], m.m[1][3], m.m[2][3]}};
}
inline vr::HmdMatrix34_t to_vr(const Pose &a) {
    return {{{a.x.x, a.y.x, a.z.x, a.p.x}, {a.x.y, a.y.y, a.z.y, a.p.y}, {a.x.z, a.y.z, a.z.z, a.p.z}}};
}

struct Hit {
    bool on = false;
    float x = 0, y = 0;  // metres from the panel's centre, right and up
    float dist = 0;      // metres along the laser
};
// Where the laser meets the front of a w x h panel, with a margin around it.
inline Hit hit_panel(const Pose &laser, const Pose &panel, float w, float h, float margin) {
    Hit r;
    V3 dir = laser.z * -1;
    float dn = dot(dir, panel.z);
    if (dn > -0.05f) return r;  // from behind or along the surface
    r.dist = dot(panel.p - laser.p, panel.z) / dn;
    if (r.dist < 0 || r.dist > 8) return r;
    V3 q = laser.p + dir * r.dist - panel.p;
    r.x = dot(q, panel.x);
    r.y = dot(q, panel.y);
    r.on = std::fabs(r.x) <= w / 2 + margin && std::fabs(r.y) <= h / 2 + margin;
    return r;
}

// A pose at p whose front looks at `eye`, level (no roll).
inline Pose facing(V3 p, V3 eye) {
    V3 z = eye - p;
    if (std::hypot(z.x, z.z) < 0.05f) z = {z.x, 0, 0.05f};  // straight above or below: no yaw to take
    z = norm(z);
    V3 x = norm(cross({0, 1, 0}, z));
    return {x, cross(z, x), z, p};
}
// The panel that hangs under another one, in the same plane (a hair nearer)
inline Pose below(const Pose &panel, float h, float gap, float under_h) {
    Pose r = panel;
    r.p = panel.p - panel.y * (h / 2 + gap + under_h / 2) + panel.z * 0.004f;
    return r;
}

// Whether a panel may take the laser (and with it the controllers) from the game. Turning it on needs a laser that
// rests on the panel: one that sweeps across it, as in a rhythm game, does not count. A held button keeps it.
struct Aim {
    static constexpr double DWELL = 0.15, LINGER = 0.3;
    static constexpr float MAX_SPEED = 1.0f, ARRIVE = 0.0f, LEAVE = 0.08f;  // m/s across the panel; margins in metres
    bool on = false;
    double since = -1, last = -1, last_t = -1;
    float lx = 0, ly = 0;
    float margin() const { return on ? LEAVE : ARRIVE; }
    bool update(const Hit &h, bool held, double t) {
        if (!on) {
            bool calm = h.on;
            if (h.on && since >= 0 && t > last_t) calm = std::hypot(h.x - lx, h.y - ly) <= MAX_SPEED * (float)(t - last_t);
            if (!calm) since = -1;
            if (h.on && since < 0) since = t;
            on = h.on && calm && t - since >= DWELL;
        }
        if (h.on || held) last = t;
        if (on && t - last > LINGER) on = false, since = -1;
        lx = h.x, ly = h.y, last_t = t;
        return on;
    }
};

// Carries the window with the hand that grabbed it (grab button, or a fist with tracked hands): the grabbed point
// stays on the laser, the window stays level and turns its front to the head. The stick moves it along the laser;
// so does moving the hand toward or away from it, further than the hand itself (tracked hands have no stick).
struct Grab {
    bool on = false;
    static constexpr float REACH = 3;  // metres the window goes per metre the hand is pushed or pulled
    bool moving = false;  // a short press must not nudge the window
    int hand = -1;
    float dist = 1;
    V3 at;   // where the hand was last
    V3 off;  // from the grabbed point to the window's centre, in the window's axes
    double t0 = 0, last_t = 0, last_valid = 0;
    void start(int h, const Pose &laser, const Pose &win, const Hit &hit, V3 fallback_point, double t) {
        on = true, moving = false, hand = h, t0 = last_t = last_valid = t;
        dist = std::clamp(hit.on ? hit.dist : len(fallback_point - laser.p), 0.2f, 4.0f);
        at = laser.p;
        off = local(win, win.p - (hit.on ? laser.p - laser.z * hit.dist : fallback_point));
    }
    // The stick of the same hand, -1..1, for dt seconds: forward pushes the window away, back pulls it closer.
    void stick(float y, float dt) {
        if (std::fabs(y) > 0.15f) dist = std::clamp(dist * std::exp(y * dt * 1.2f), 0.3f, 4.0f);
    }
    // The next pose of the window
    Pose carry(const Pose &laser, const Pose &win, V3 eye, double t) {
        if (t - t0 < 0.15) {
            last_t = t, at = laser.p;
            return win;
        }
        moving = true;
        dist = std::clamp(dist + (REACH - 1) * dot(laser.p - at, laser.z * -1), 0.3f, 4.0f);
        at = laser.p;
        V3 point = laser.p - laser.z * dist;
        Pose to = win;
        for (int i = 0; i < 3; i++) to = facing(point + rotate(to, off), eye);
        float k = 1 - std::exp(-(float)(t - last_t) / 0.05f);  // takes the shake out of tracked hands
        last_t = t;
        return facing(win.p + (to.p - win.p) * k, eye);
    }
};

// Pulling a corner: the opposite corner stays where it is, the shape stays the same.
struct Resize {
    bool on = false;
    float sx = 1, sy = -1;  // which corner: 1 right / -1 left, 1 top / -1 bottom
    V3 fixed;               // the opposite corner
    float slip = 0;         // the press was this far (along the diagonal) from the corner itself
    // Which corner the laser is on: within `reach` metres of it and outside the picture. 0 = none, else sets sx, sy.
    static bool corner_at(const Hit &h, float w, float hh, float reach, float &sx, float &sy) {
        if (h.dist <= 0) return false;
        const float dx = std::fabs(h.x) - w / 2, dy = std::fabs(h.y) - hh / 2;
        if ((dx <= 0 && dy <= 0) || dx > reach || dy > reach || dx < -reach || dy < -reach) return false;
        sx = h.x > 0 ? 1 : -1, sy = h.y > 0 ? 1 : -1;
        return true;
    }
    static float along(const Pose &win, V3 from, V3 to, float sx, float sy, float aspect) {
        V3 q = local(win, to - from);
        const float dx = sx, dy = sy * aspect, l = std::hypot(dx, dy);
        return (q.x * dx + q.y * dy) / l;
    }
    void start(const Pose &win, float w, float aspect, const Hit &h, float csx, float csy) {
        on = true, sx = csx, sy = csy;
        fixed = win.p - win.x * (sx * w / 2) - win.y * (sy * w * aspect / 2);
        slip = along(win, fixed, win.p + win.x * h.x + win.y * h.y, sx, sy, aspect) - w * std::hypot(1.0f, aspect);
    }
    // New width for where the laser is now; moves win so that the opposite corner stays.
    float pull(const Pose &laser, Pose &win, float w, float aspect, float min_w, float max_w) const {
        Hit h = hit_panel(laser, win, 100, 100, 0);
        if (!h.on) return w;
        const float d = along(win, fixed, win.p + win.x * h.x + win.y * h.y, sx, sy, aspect) - slip;
        w = std::clamp(d / std::hypot(1.0f, aspect), min_w, max_w);
        win.p = fixed + win.x * (sx * w / 2) + win.y * (sy * w * aspect / 2);
        return w;
    }
};

// Two short presses in quick succession. Holding the button, or a slow second press, does not count, and neither
// does a third press right after.
struct DoublePress {
    static constexpr double SHORT = 0.3, PAUSE = 0.35;  // longest press, longest time between them
    bool was = false;
    double down = -10, up = -10;
    int n = 0;
    bool update(bool pressed, double t) {
        bool fire = false;
        if (pressed && !was) {
            if (n == 0 || t - up > PAUSE) n = 0;
            down = t;
        } else if (!pressed && was) {
            n = t - down <= SHORT ? n + 1 : 0;
            up = t;
            if (n == 2) fire = true, n = 0;
        }
        was = pressed;
        return fire;
    }
};

// What is open and what can be touched. A double press hides an unpinned window and shows it again. A pinned window
// is locked by it instead: it stays in place without buttons and corners and cannot be moved, and with Block input it
// takes no clicks either, so a game never loses the controllers to it. The next double press unlocks it.
// The wrist buttons depend on the call alone.
struct Open {
    bool window = true, pinned = false, block = false, locked = false, in_call = false;
    bool wrist() const { return in_call; }  // and wrist_seen()
    bool controls() const { return window && !locked; }  // Pin, Block input, X, corners, moving
    bool clicks() const { return window && !(locked && block); }  // the laser may come on for the picture
    void double_press() {
        if (!window) show();
        else if (pinned) locked = !locked;
        else window = false;
    }
    void pin() {
        if (controls() && (pinned = !pinned) == false) block = false;
    }
    void block_input() {
        if (controls() && pinned) block = !block;
    }
    void show() { window = true, locked = false; }                     // also Pop out in the menu tab: always unlocks
    void put_back() { window = pinned = block = locked = false; }      // Put back in the menu tab
};

// The X closes all of Frame Cord, so it asks first. No, no answer for a while, or a double press takes the
// question away.
struct Quit {
    static constexpr double WAIT = 10, SETTLE = 0.5;  // a double click on the X must not land on Yes
    bool asking = false;
    double t0 = 0;
    void ask(double t) { asking = true, t0 = t; }
    void no() { asking = false; }
    bool yes(double t) const { return asking && t - t0 >= SETTLE; }
    void update(double t) { asking = asking && t - t0 < WAIT; }
};

// On while `want` holds for `rise` seconds, off when it has not held for `fall` seconds.
struct Latch {
    double rise, fall;
    bool on = false;
    double since = -1;
    bool update(bool want, double t) {
        if (want == on) since = -1;
        else if (since < 0) since = t;
        if (since >= 0 && t - since >= (on ? fall : rise)) on = !on, since = -1;
        return on;
    }
};

// Can the wearer see any of the window? `was` widens the limit so that it does not flicker at the edge.
// The Frame shows up to 110 degrees; 62 from the centre leaves room for the eyes' own movement and latency.
inline bool in_view(const Pose &head, const Pose &win, float w, bool was) {
    V3 to = win.p - head.p;
    float half = std::atan2(w / 2, std::max(len(to), 0.1f)) * DEG;
    return angle(head.z * -1, to) - half < (was ? 72.0f : 62.0f);
}
// The wrist buttons show when the wrist is held up near the head, turned to the face and looked at. A wrist turned
// in the lap is too low, however it is turned and wherever the wearer looks. Heights in metres from the eyes.
constexpr float RAISED = -0.25f, LOWERED = -0.32f, TOO_HIGH = 0.3f;
inline bool wrist_seen(const Pose &head, const Pose &chip, bool was) {
    V3 to = chip.p - head.p;
    if (to.y < (was ? LOWERED : RAISED) || to.y > TOO_HIGH) return false;
    return len(to) < 0.8f && angle(chip.z, to * -1) < (was ? 60.0f : 45.0f) && angle(head.z * -1, to) < (was ? 40.0f : 25.0f);
}
// On top of the wrist, readable from the elbow side: 5 cm above the controller's pose, 8 cm toward the arm (the
// place Frame Dock found for the Frame's controllers, MIT).
inline Pose wrist_offset() { return {{1, 0, 0}, {0, 0, -1}, {0, 1, 0}, {0, 0.05f, 0.08f}}; }

// What is remembered between runs: size, and where in front of the wearer the window opens.
struct Settings {
    static constexpr float MIN_W = 0.5f, MAX_W = 2.6f;
    float width = 1.0f, dist = 1.2f, up = -0.1f;
    void clamp() {
        auto fix = [](float &v, float lo, float hi, float def) { v = std::isfinite(v) ? std::clamp(v, lo, hi) : def; };
        fix(width, MIN_W, MAX_W, 1.0f);
        fix(dist, 0.4f, 4.0f, 1.2f);
        fix(up, -1.5f, 1.5f, -0.1f);
    }
    void load(const std::string &path) {
        FILE *f = path.empty() ? nullptr : fopen(path.c_str(), "r");
        if (!f) return;
        char k[32], v[64];
        while (fscanf(f, " %31[a-z_] = %63s", k, v) == 2) {
            float n = strtof(v, nullptr);
            if (!strcmp(k, "width")) width = n;
            else if (!strcmp(k, "distance")) dist = n;
            else if (!strcmp(k, "height")) up = n;
        }
        fclose(f);
        clamp();
    }
    bool save(const std::string &path) const {
        if (path.empty()) return true;
        std::string tmp = path + ".tmp";
        FILE *f = fopen(tmp.c_str(), "w");
        if (!f) return false;
        bool ok = fprintf(f, "width = %.3f\ndistance = %.3f\nheight = %.3f\n", width, dist, up) > 0;
        ok = fclose(f) == 0 && ok;
        return ok && rename(tmp.c_str(), path.c_str()) == 0;
    }
};

// Where the window opens: where it was, if that is still in front of the wearer and in reach; else straight ahead.
inline Pose open_pose(const Pose &head, const Pose *was, const Settings &s) {
    V3 fwd = {-head.z.x, 0, -head.z.z};
    if (len(fwd) < 0.1f) fwd = {head.y.x, 0, head.y.z};  // looking straight up or down: the top of the head points ahead (down)
    if (len(fwd) < 0.1f) fwd = {0, 0, -1};
    fwd = norm(fwd);
    if (was) {
        V3 to = was->p - head.p, flat = {to.x, 0, to.z};
        if (len(flat) > 0.3f && len(to) < 3.0f && angle(fwd, flat) < 60 && dot(was->z, to) < 0) return *was;
    }
    V3 p = head.p + fwd * s.dist + V3{0, s.up, 0};
    return facing(p, head.p);
}

}  // namespace fw
