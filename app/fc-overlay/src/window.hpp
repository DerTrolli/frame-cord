// The floating window's geometry and rules, without OpenVR calls so that they can be tested on their own:
// where a hand's laser meets a panel, when a panel may take the laser from the game, carrying and placing the
// window, resizing it at a corner, the double press that opens and closes it, pinning, when the wrist buttons show,
// and when nobody can see the window. floating.hpp connects all of it to SteamVR (docs/OVERLAY-WINDOW.md).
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

// Why a laser went off, a grab ended or the wrist buttons went: every such line of the log takes its words from here.
enum class Why {
    NONE, LEFT, LEFT_WRIST, LEFT_KEYBOARD, KEYBOARD_CLOSED, NOT_TRACKED, NO_RAY, CONTROLLER_LOST, HEAD_LOST, STANDBY, HIDDEN, LOCKED,
    BLOCKED, LOCK_CHANGED, CLOSING, LEAVING, SERVER_GONE, STALLED, PAUSED, LET_GO, TRIGGER_UP, RELEASE_LOST, HAND_LOST,
    ROOM_MOVED, NO_FOLLOW, TAKEN_OVER, PLAYING, GAME_BACK, NO_CALL, TOO_LOW, TOO_HIGH, TOO_FAR, TURNED_AWAY, NOT_LOOKED_AT, BUTTONS_HIDDEN, COUNT
};
inline const char *why_text(Why w) {
    static const char *const T[] = {
        "no reason",
        "the hand left the window",
        "the hand left the wrist buttons",
        "the hand left the keyboard",
        "the keyboard closed",
        "the hand is not tracked",
        "nothing says where the hand points",
        "the controller is gone or not tracked",
        "the head is not tracked",
        "the headset is in standby",
        "the window is hidden",
        "the window is locked",
        "the window is locked with Block input",
        "the window was locked or unlocked",
        "Frame Cord is closing",
        "the helper is leaving SteamVR",
        "SteamVR's server is gone",
        "the helper's loop did not answer",
        "the helper's loop paused",
        "the grab button was let go",
        "the trigger was let go",
        "the release got lost",
        "the hand was lost",
        "the room has a new origin",
        "the hand came back pointing where the window cannot follow",
        "a grab took over",
        "a game runs and the hands move fast",
        "a game got the controllers back",
        "there is no call",
        "the wrist is too low",
        "the wrist is too high",
        "the wrist is too far from the head",
        "the wrist is not turned to the face",
        "it is not looked at",
        "the wrist buttons went away",
    };
    static_assert(sizeof T / sizeof *T == (size_t)Why::COUNT, "one text for each reason");
    return T[(int)w];
}

// For a line of the log that a game can bring about many times: at most one in EVERY seconds, with the count of the ones
// left out.
struct Sparse {
    static constexpr double EVERY = 10;
    double said = -100;
    int left = 0;
    bool say(double t) {
        if (t - said < EVERY) return left++, false;
        said = t;
        return true;
    }
    std::string more() {
        const int n = left;
        left = 0;
        return n ? " (" + std::to_string(n) + " like this left out)" : "";
    }
};

// A pose: axes and position. Panels face +z, lasers and heads look along -z.
struct Pose {
    V3 x{1, 0, 0}, y{0, 1, 0}, z{0, 0, 1}, p;
};
inline V3 rotate(const Pose &a, V3 v) { return a.x * v.x + a.y * v.y + a.z * v.z; }
inline V3 local(const Pose &a, V3 v) { return {dot(a.x, v), dot(a.y, v), dot(a.z, v)}; }  // inverse rotation
inline Pose operator*(const Pose &a, const Pose &b) { return {rotate(a, b.x), rotate(a, b.y), rotate(a, b.z), rotate(a, b.p) + a.p}; }
inline Pose inverse(const Pose &a) {
    Pose r{{a.x.x, a.y.x, a.z.x}, {a.x.y, a.y.y, a.z.y}, {a.x.z, a.y.z, a.z.z}, {}};
    r.p = local(a, a.p) * -1;
    return r;
}
// Axes of length 1 at right angles and a place in the room: anything else (all zeros, garbage from a file) is no pose.
inline bool sane(const Pose &a) {
    const float v[] = {a.p.x, a.p.y, a.p.z, a.x.x, a.x.y, a.x.z, a.y.x, a.y.y, a.y.z};
    for (float f : v)
        if (!std::isfinite(f)) return false;
    return len(a.p) < 100 && std::fabs(len(a.x) - 1) < 0.02f && std::fabs(len(a.y) - 1) < 0.02f && std::fabs(dot(a.x, a.y)) < 0.02f && len(cross(a.x, a.y) - a.z) < 0.04f;
}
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
// How many degrees one pose is turned against another
inline float turned(const Pose &a, const Pose &b) { return std::max(angle(a.y, b.y), angle(a.z, b.z)); }

// From a controller to where it points, learned from SteamVR's pose action. A controller is rigid, so this stays true
// when SteamVR silences the action. Only a steady one is taken: several samples that agree while the controller barely
// turns. The two poses are read one after the other, so in a fast swing they do not belong together.
struct Offset {
    static constexpr double RUN = 0.1;
    static constexpr int SAMPLES = 3;
    static constexpr float TURN = 3, AGREE = 1.5f, APART = 0.02f;  // degrees, degrees, metres
    bool known = false;
    Pose off;  // the steady one
    Pose dev0, off0;
    double t0 = 0;
    int n = 0;
    void update(const Pose &dev, const Pose &now, double t) {
        if (n && (turned(dev0, dev) > TURN || turned(off0, now) > AGREE || len(now.p - off0.p) > APART)) n = 0;
        if (!n) t0 = t, dev0 = dev, off0 = now;
        if (++n >= SAMPLES && t - t0 >= RUN) off = now, known = true, n = 0;
    }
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
    const float flat = std::hypot(z.x, z.z);
    if (flat < 0.01f) z = {0, z.y, std::max(flat, 0.001f)};  // straight above or below: no yaw to take, the tilt stays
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

// Where SteamVR's keyboard goes when it opens for the window: under its lower edge, a little nearer to the wearer and
// tilted back like a desk. The distances are a first guess, nobody has seen them in a headset.
inline Pose keyboard_pose(const Pose &win, float h) {
    constexpr float DROP = 0.32f, NEARER = 0.15f, TILT = 35 / DEG;
    Pose r = win;
    r.y = win.y * std::cos(TILT) - win.z * std::sin(TILT);
    r.z = win.z * std::cos(TILT) + win.y * std::sin(TILT);
    r.p = win.p - win.y * (h / 2 + DROP) + win.z * NEARER;
    return r;
}

// What a running game means for our laser. While the laser is on, the game has no controllers: it gets no input, which
// some games answer with a pause, and its vibration does not reach the hands.
enum class Game {
    NONE,        // no game, or the open Steam menu has taken the controllers from it already
    CALM,        // the laser may come on, by the strict rule of Aim
    LOOKS_AWAY,  // the wearer does not look where the hand points
    PLAYED,      // the hands moved as they do while playing: never
};
// Whether the hands are busy with the game: one of them moved fast a moment ago. A song has short rests in which a sabre
// points at the window for a while, so a calm hand alone is no sign that the window is meant. The numbers are from
// recorded play (docs/OVERLAY-WINDOW.md, section 9). A hand that turns to the window in no great hurry stays under them.
struct Playing {
    static constexpr double QUIET = 4;              // seconds both hands have to be without a fast move
    static constexpr float MOVE = 3, TURN = 600;    // m/s, degrees per second
    static constexpr float LOOK = 40;               // degrees between where the head looks and where the hand points
    static constexpr double SPAN = 0.1, GAP = 0.5;  // the speed is taken over SPAN as in Aim; no update for longer than GAP: start over
    struct Past {
        Pose ref, next;
        double ref_t = -1, next_t = -1;
    } hand[2];
    double fast = -QUIET;  // the last fast move
    // Every loop, for each hand. A hand that is not tracked is not playing, and where it comes back is no move.
    void update(int s, bool valid, const Pose &p, double t) {
        Past &h = hand[s];
        if (!valid) return void(h = Past());
        if (h.ref_t < 0 || t - h.next_t > GAP) h.ref = h.next = p, h.ref_t = h.next_t = t;
        else if (t - h.next_t >= SPAN) h.ref = h.next, h.ref_t = h.next_t, h.next = p, h.next_t = t;
        const float age = (float)(t - h.ref_t);
        if (age >= SPAN && (len(p.p - h.ref.p) > MOVE * age || angle(p.z, h.ref.z) > TURN * age)) fast = t;
    }
    Game now(const Pose &head, bool head_valid, V3 at, double t) const {
        if (t - fast < QUIET) return Game::PLAYED;
        return head_valid && angle(head.z * -1, at - head.p) < LOOK ? Game::CALM : Game::LOOKS_AWAY;
    }
};

// Whether a panel may take the laser (and with it the controllers) from the game. Turning it on needs a laser that
// rests on the panel: one that sweeps across it, as in a rhythm game, does not count. A held button keeps it.
// While a game runs the rest is longer and in one spot, only calm hands count (Playing), and hands that start to play
// again turn the laser off.
// Pass one combined hit for everything that takes the laser (picture, active corner, window bar, question bar), with
// x and y in the window's plane for all of them. With the picture alone, the corners and the X cannot be reached
// directly: the laser would have to go off the picture while it is still on.
struct Aim {
    static constexpr double DWELL = 0.15, LINGER = 0.3;
    static constexpr double SPAN = 0.1;   // the speed is taken over at least this long, or a trembling hand looks fast
    static constexpr double MISS = 0.07;  // off the panel this long does not restart the dwell: a tremor at the edge
    static constexpr double GAP = 0.15;   // no update for longer than this while off: start over (a 100 ms wait takes a little more)
    static constexpr float MAX_SPEED = 1.0f, ARRIVE = 0.0f, LEAVE = 0.08f;  // m/s across the panel; margins in metres
    // Radians a resting hand may shake on top of that. An angle, because the same shake covers more metres on a panel
    // that is far away: without it a window moved to 2 m or more often never got the laser. A swing is far faster.
    static constexpr float SHAKE = 0.02f;
    static constexpr double GAME_DWELL = 0.6;
    static constexpr float SPOT = 0.1f, SPOT_MIN = 0.05f;  // in a game the rest stays this near to where it began: radians, but at least metres
    struct Sample {
        float x = 0, y = 0;
        double t = -1;  // below 0: none
    };
    enum Wait { NEW, FAST, SLIPPED, PLAYED, LOOKS_AWAY };  // what restarted the dwell last, for the log
    bool on = false;
    Wait wait = NEW;
    float speed = 0;  // m/s, when it was FAST
    double since = -1, last = -1, last_t = -1, gone = -1;  // gone: off the panel since
    Sample ref, next;  // where the laser was: ref is SPAN old or more, as soon as there was time for that
    Sample rest;       // where it came to rest
    float margin() const { return on ? LEAVE : ARRIVE; }
    void reset() { *this = Aim(); }  // when the window hides or locks
    bool update(const Hit &h, bool held, double t, Game game = Game::NONE) {
        const double pause = t - last_t;
        if (on ? !held && (pause > LINGER || game == Game::PLAYED) : pause > GAP + 1e-6) reset();
        last_t = t;
        if (!on && !h.on && gone < 0) gone = t;
        if (!on && h.on) {
            if (ref.t < 0 || (gone >= 0 && t - gone > MISS)) {  // new on the panel
                wait = ref.t < 0 ? NEW : SLIPPED;
                since = -1, ref = next = {h.x, h.y, t};
            } else if (t - next.t >= SPAN) ref = next, next = {h.x, h.y, t};
            gone = -1;
            const double age = t - ref.t;
            const float moved = std::hypot(h.x - ref.x, h.y - ref.y);
            const bool calm = age < SPAN || moved <= MAX_SPEED * (float)age + SHAKE * h.dist;
            if (game != Game::NONE && since >= 0 && std::hypot(h.x - rest.x, h.y - rest.y) > std::max(SPOT * h.dist, SPOT_MIN)) since = -1, wait = NEW;
            if (!calm) since = -1, wait = FAST, speed = moved / (float)age;
            else if (game == Game::PLAYED || game == Game::LOOKS_AWAY) since = -1, wait = game == Game::PLAYED ? PLAYED : LOOKS_AWAY;
            else if (since < 0) since = t, rest = {h.x, h.y, t};
            on = since >= 0 && t - since >= (game == Game::NONE ? DWELL : GAME_DWELL);
        }
        if (h.on || held) last = t;
        if (on && t - last > LINGER) on = false, since = -1, ref.t = -1;
        return on;
    }
};

// Carries the window with the hand that grabbed it (grab button, or a fist with tracked hands): the grabbed point
// stays on the laser, the window stays level and turns its front to the head. The stick moves it along the laser;
// so does moving the hand toward or away from it, further than the hand itself (tracked hands have no stick).
// What counts as a push is the hand against the head: walking moves both, so it carries the window along, and so does
// turning on the spot. The price: leaning only the head toward the window brings it closer too, until it is back.
struct Grab {
    bool on = false;
    static constexpr float REACH = 3;  // metres the window goes per metre the hand is pushed or pulled
    static constexpr float NEAR = 0.3f, FAR = 4.0f;  // metres: how close and how far it goes
    static constexpr double LOST = 1.0;   // the hand not tracked for this long ends the grab
    static constexpr double AWAY = 0.25;  // back after this long: take hold anew
    static constexpr double STEP = 0.1;   // most time one step of the smoothing covers
    static constexpr float CALM = 0.1f;   // seconds of smoothing for measuring a push
    bool moving = false;  // a short press must not nudge the window
    int hand = -1;
    float want = 1;  // the distance the wearer chose, along the laser from the hand to the grabbed point
    float dist = 1;  // the distance in use: `want`, or as near to it as place() can do
    float most = 1;  // the largest `want` this grab has had
    int level = 0, face = 0;  // the two limits in place(): each holds it farther (1) or nearer (-1) than `want`, or not
    V3 off;          // from the grabbed point to the window's centre, in the window's axes
    V3 at, along;    // smoothed: the hand from the eyes, and the laser's direction
    bool based = false;  // both are set
    double t0 = 0, last_t = 0, last_valid = 0;
    void start(int h, const Pose &laser, const Pose &win, const Hit &hit, V3 fallback_point, double t) {
        on = true, moving = false, based = false, hand = h, t0 = last_t = last_valid = t;
        level = face = 0, want = dist = most = std::clamp(hit.on ? hit.dist : len(fallback_point - laser.p), 0.2f, FAR);
        off = local(win, win.p - (hit.on ? laser.p - laser.z * hit.dist : fallback_point));
    }
    // Ask every loop, whether the hand is tracked or not; call carry() only while it is. False: there is no grab.
    bool alive(bool valid, double t) {
        if (t - last_valid > LOST) on = false;
        else if (valid) last_valid = t;
        return on;
    }
    // The stick of the same hand, -1..1, for dt seconds: forward pushes the window away, back pulls it closer.
    void stick(float y, float dt) {
        if (std::fabs(y) > 0.15f) want = dist = std::clamp(dist * std::exp(y * dt * 1.2f), NEAR, FAR);
    }
    // The next pose of the window. May end the grab (alive() says so): when the hand comes back pointing somewhere the
    // window cannot follow from where it is.
    Pose carry(const Pose &laser, const Pose &win, V3 eye, double t) {
        const V3 dir = laser.z * -1;
        const bool back = t - last_t > AWAY;
        if (back) {  // take hold of the window where it is: what the hand did meanwhile must not move it
            dist = std::clamp(dot(win.p - rotate(win, off) - laser.p, dir), NEAR, FAR);
            off = local(facing(win.p, eye), win.p - (laser.p + dir * dist));
            level = face = 0, want = most = dist;
            if (len(place(laser.p, dir, eye) - win.p) > 0.05f) on = false;
        }
        if (back || !based || t - t0 < 0.15) {
            based = true, at = laser.p - eye, along = dir, last_t = t;
            return win;
        }
        moving = true;
        const float dt = (float)std::min(t - last_t, STEP);
        last_t = t;
        want = std::clamp(want + (REACH - 1) * pushed(laser.p - eye, dir, 1 - std::exp(-dt / CALM)), NEAR, FAR);
        const V3 centre = place(laser.p, dir, eye);
        const float k = 1 - std::exp(-dt / 0.05f);  // takes the shake out of tracked hands
        V3 next = win.p + (centre - win.p) * k;
        if (len(next - eye) < NEAR) next = eye + norm(next - eye) * NEAR;  // the straight way there can cut past the head
        return facing(next, next + win.z + (norm(eye - next) - win.z) * k);  // the turn is smoothed as well
    }
    // How far the hand went along the laser since the last step, seen from the eyes. When the wearer turns, the hand
    // goes round the eyes and the laser turns with it: the turn both have in common is taken off. Nothing else is
    // dropped, so tracking noise does not add up.
    float pushed(V3 hand_now, V3 dir, float k) {
        auto turn = [](V3 a, V3 b) { return std::atan2(a.z * b.x - a.x * b.z, a.x * b.x + a.z * b.z); };  // about up, from a to b
        const V3 to = at + (hand_now - at) * k, ahead = along + (dir - along) * k;
        const float a = turn(at, to), b = turn(along, ahead), both = a * b > 0 ? (std::fabs(a) < std::fabs(b) ? a : b) : 0;
        const V3 round{at.x * std::cos(both) + at.z * std::sin(both), at.y, at.z * std::cos(both) - at.x * std::sin(both)};
        at = to, along = ahead;
        return dot(to - round, ahead);
    }
    // Where the centre belongs: the window there, turned to the eyes, has the grabbed point on the laser. Solved
    // directly: trying it step by step runs away when a wide window is held far from its middle. Sets dist from want.
    V3 place(V3 from, V3 dir, V3 eye) {
        const V3 e = eye - from;
        const float side = off.x * off.x + off.y * off.y, least = std::max(NEAR + off.z, 0.0f);
        // Where a*d^2 - 2*b*d + c is below 0: the stretch of the laser between lo and hi
        auto stretch = [](float a, float b, float c, float &lo, float &hi) {
            const float disc = b * b - a * c;
            if (a <= 1e-6f || disc <= 0) return false;
            lo = (b - std::sqrt(disc)) / a, hi = (b + std::sqrt(disc)) / a;
            return true;
        };
        // Once the window is held off, `want` stays on that side of the stretch: else it would jump past the head
        // when the stretch moves over it.
        auto inside = [this](int held, float lo, float hi) {
            if (held > 0) want = std::max(want, lo), dist = std::max(dist, lo);
            if (held < 0) want = std::min(want, hi), dist = std::min(dist, hi);
            return dist >= lo && dist <= hi;
        };
        const float drop = e.y - dir.y * dist;  // from the grabbed point up to the eyes, as it was last
        float lo, hi;
        dist = want;
        // No level window has the point there: measured level, it must be off.x from the eyes and a bit more; more
        // still (off.y) where the eyes are far above a grab over the middle, or below one under it, else the window
        // would have to tip over. This holds back a pull. It never pushes past where the grab has already been, so a
        // laser that turns steeply does not send the window away.
        most = std::max(most, dist);
        const float tip = drop * off.y < 0 ? std::fabs(off.y) : 0.0f;
        const float ahead = std::max(tip + 0.02f, std::min(std::fabs(off.x), NEAR));  // the level part besides off.x
        const float apart = off.x * off.x + ahead * ahead;
        if (stretch(dir.x * dir.x + dir.z * dir.z, e.x * dir.x + e.z * dir.z, e.x * e.x + e.z * e.z - apart, lo, hi) && inside(level, lo, hi))
            level = hi <= most ? 1 : level, dist = std::min(hi, most);
        else level = 0;
        // Keep the face out: with d from the eyes to the centre, |eye - point|^2 = off.x^2 + off.y^2 + (d + off.z)^2,
        // and d is NEAR or more. To the nearer end of the stretch that is too close, never under NEAR on the laser.
        if (stretch(1, dot(e, dir), dot(e, e) - side - least * least, lo, hi) && inside(face, lo, hi))
            face = lo < NEAR ? 1 : face ? face : dist - lo < hi - dist ? -1 : 1, dist = face < 0 ? lo : hi;
        else face = 0;
        const V3 v = e - dir * dist;  // from the grabbed point to the eyes; in the window's axes (off.x, off.y, front)
        const float front = std::sqrt(std::max(dot(v, v) - side, 0.0f));
        // Tilt from the height of v, then turn from its level part. w: front's share of the level part, never
        // negative. A point out of reach (a steep laser on a grab far from the middle) gives the nearest tilt.
        const float h = std::max(std::hypot(off.y, front), 1e-6f);
        const float tilt = std::clamp(std::asin(std::clamp(v.y / h, -1.0f, 1.0f)) - std::atan2(off.y, front), -90 / DEG, 90 / DEG);
        const float w = front * std::cos(tilt) - off.y * std::sin(tilt);
        const float turn = std::atan2(v.x, v.z) - std::atan2(off.x, w > 0 ? w : 0.0f);
        const V3 z{std::cos(tilt) * std::sin(turn), std::sin(tilt), std::cos(tilt) * std::cos(turn)};
        return eye - z * std::max(front - off.z, NEAR);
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
    // The owner's choice: a locked window without Block input can still be clicked while a game runs, by the strict rule
    // of Aim. With false here it would leave the controllers alone until the game ends or the Steam menu opens.
    static constexpr bool LOCKED_IN_GAME = true;
    bool takes_laser(bool game) const { return clicks() && (LOCKED_IN_GAME || !game || !locked); }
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

// What a double press does: while the X question is up it only takes the question away, the window stays as it is.
// A question left over from a window that is hidden by now does not count.
inline void double_press(Open &open, Quit &quit) {
    const bool asked = quit.asking && open.window;
    quit.no();
    if (!asked) open.double_press();
}
// Put back in the menu tab: the window goes, and the question with it.
inline void put_back(Open &open, Quit &quit) {
    quit.no();
    open.put_back();
}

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
// in the lap is too low, however it is turned and wherever the wearer looks. Heights in metres from the eyes. A forearm
// is rarely turned just so: the buttons may face well past the eyes before they stay away, and further before they go.
constexpr float RAISED = -0.25f, LOWERED = -0.32f, TOO_HIGH = 0.3f;
constexpr float TURN_SHOW = 60, TURN_KEEP = 80, LOOK_SHOW = 25, LOOK_KEEP = 40;  // degrees
// What keeps them away, or NONE
inline Why wrist_why(const Pose &head, const Pose &chip, bool was) {
    const V3 to = chip.p - head.p;
    if (to.y < (was ? LOWERED : RAISED)) return Why::TOO_LOW;
    if (to.y > TOO_HIGH) return Why::TOO_HIGH;
    if (len(to) >= 0.8f) return Why::TOO_FAR;
    if (angle(chip.z, to * -1) >= (was ? TURN_KEEP : TURN_SHOW)) return Why::TURNED_AWAY;
    if (angle(head.z * -1, to) >= (was ? LOOK_KEEP : LOOK_SHOW)) return Why::NOT_LOOKED_AT;
    return Why::NONE;
}
inline bool wrist_seen(const Pose &head, const Pose &chip, bool was) { return wrist_why(head, chip, was) == Why::NONE; }

// Where the wrist buttons sit: on the back of the hand that holds the controller, in the controller's own axes. In a
// neutral grip its +x points to the right for both hands, however the pose is tilted around x, so the back of the left
// hand looks to -x and that of the right hand to +x. +z is toward the arm (openvr.h: -z is forward). side: 0 left.
// The distances are guesses at half a hand plus a margin; the owner found them right in 0.27.0.
constexpr float WRIST_OUT = 0.06f, WRIST_BACK = 0.03f;
// The middle of the hand on the Frame's controller, seen from the point that SteamVR tracks, for when its model does not
// know. 0.26.0 had the buttons 5 cm up and 8 cm back, and the owner saw them on the front of the grip, where the thumb
// rests: so the grip is 8 cm back, and up is the thumb's side. The 1 cm is a guess.
constexpr V3 FRAME_GRIP{0, 0.01f, 0.08f};
inline V3 wrist_normal(int side) { return {side ? 1.0f : -1.0f, 0, 0}; }
inline V3 wrist_place(int side, V3 hand_middle) { return hand_middle + wrist_normal(side) * WRIST_OUT + V3{0, 0, WRIST_BACK}; }
// The buttons turn about their own middle in quarter turns, so that their text stands upright however the arm is held.
inline V3 wrist_up(int quarter) {
    const V3 up[4] = {{0, 1, 0}, {0, 0, -1}, {0, -1, 0}, {0, 0, 1}};
    return up[quarter & 3];
}
// The quarter turn whose top is nearest to the head's up. `now` (below 0: none) is kept until another is clearly better,
// about 60 degrees from the top that it has: else it would flicker on the diagonal, or with the panel lying flat.
inline int wrist_quarter(const Pose &arm, V3 up, int now) {
    int best = 0;
    for (int k = 1; k < 4; k++)
        if (dot(rotate(arm, wrist_up(k)), up) > dot(rotate(arm, wrist_up(best)), up)) best = k;
    if (now < 0) return best;
    return dot(rotate(arm, wrist_up(best)), up) - dot(rotate(arm, wrist_up(now)), up) > 0.35f ? best : now;
}
// The buttons as seen from the controller: at `place`, facing outward, `quarter` turned
inline Pose wrist_pose(int side, V3 place, int quarter) {
    const V3 z = wrist_normal(side), y = wrist_up(quarter);
    return {cross(y, z), y, z, place};
}

// SteamVR moves the origin of its room: a recentre, or a temporary room while it looks for the real one. Every place
// then has new numbers, and a window that keeps its old ones jumps. update() gives the correction for the window, once,
// or nullptr. `zero` is the tracking origin in the room (GetRawZeroPoseToStandingAbsoluteTrackingPose).
// The head decides whether a new origin really moved the numbers: tracking can also start over with a new raw origin
// while the room stays where it was. The two values do not have to change in the same loop.
struct Room {
    static constexpr double WAIT = 0.5, BEFORE = 0.25;  // how long the head may take to follow; how old the head to compare with is
    struct Seen {
        double t;
        Pose head;
    };
    bool have = false, open = false;  // open: a new origin that the head has not confirmed yet
    double t0 = 0;
    Pose zero, moved, fix, before;
    Seen seen[16];
    int n = 0;
    static float apart(const Pose &a, const Pose &b) { return len(a.p - b.p) + 0.5f * len(a.z - b.z); }
    const Pose *update(const Pose &z, bool head_valid, const Pose &head, double t) {
        if (!sane(z)) return nullptr;
        if (have && apart(z, zero) + len(z.x - zero.x) > 0.002f) {
            const Pose d = z * inverse(zero);
            if (open) moved = d * moved;
            else {
                moved = d, open = n > 0, t0 = t;
                for (int i = std::max(0, n - 16); i < n; i++)
                    if (before = seen[i % 16].head, t - seen[i % 16].t <= BEFORE) break;  // the oldest that is young enough
            }
        }
        have = true, zero = z;
        const Pose *r = nullptr;
        if (open && head_valid && apart(moved * before, head) + 0.02f < apart(before, head)) open = false, n = 0, fix = moved, r = &fix;
        if (open && t - t0 > WAIT) open = false;
        if (head_valid && !open) seen[n++ % 16] = {t, head};
        return r;
    }
};

// What is remembered between runs: size, where in front of the wearer the window opens, and the button for the double
// press on the Frame's left controller (SteamVR's name for it), which can be changed when a game needs D-pad down itself.
// Other lines are left out: 0.27.0 wrote where the wrist buttons had been moved to, and they cannot be moved any more.
struct Settings {
    static constexpr float MIN_W = 0.5f, MAX_W = 2.6f;
    float width = 1.0f, dist = 1.2f, up = -0.1f;
    std::string button = "dpad_down";
    static bool button_name(const std::string &s) { return !s.empty() && s.size() < 32 && s.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_") == std::string::npos; }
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
            else if (!strcmp(k, "button") && button_name(v)) button = v;
        }
        fclose(f);
        clamp();
    }
    bool save(const std::string &path) const {
        if (path.empty()) return true;
        std::string tmp = path + ".tmp";
        FILE *f = fopen(tmp.c_str(), "w");
        if (!f) return false;
        bool ok = fprintf(f, "width = %.3f\ndistance = %.3f\nheight = %.3f\nbutton = %s\n", width, dist, up, button.c_str()) > 0;
        ok = fclose(f) == 0 && ok;
        return ok && rename(tmp.c_str(), path.c_str()) == 0;
    }
};

// As far as a window can have been put: the most a grab reaches from the hand, plus an arm from the eyes to the hand.
constexpr float IN_REACH = Grab::FAR + 0.8f;

// Where the window opens: where it was, if that is still in front of the wearer and in reach; else straight ahead.
inline Pose open_pose(const Pose &head, const Pose *was, const Settings &s) {
    V3 fwd = {-head.z.x, 0, -head.z.z};
    // Looking straight up or down: the top of the head points back (up) or ahead (down)
    if (len(fwd) < 0.1f) fwd = V3{head.y.x, 0, head.y.z} * (head.z.y < 0 ? -1.0f : 1.0f);
    if (len(fwd) < 0.1f) fwd = {0, 0, -1};
    fwd = norm(fwd);
    if (was) {
        V3 to = was->p - head.p, flat = {to.x, 0, to.z};
        if (len(flat) > 0.3f && len(to) < IN_REACH && angle(fwd, flat) < 60 && dot(was->z, to) < 0) return *was;
    }
    V3 p = head.p + fwd * s.dist + V3{0, s.up, 0};
    return facing(p, head.p);
}

}  // namespace fw
