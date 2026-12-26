// Tests for the floating window's rules (app/fc-overlay/src/window.hpp), its button strips (strips.hpp), where its buttons
// are read from (buttons.hpp) and the reader for the web socket's messages (json.hpp).
// No SteamVR, no Vulkan. Built and run by app/tests/overlay.sh (part "window").
//   window-test [DIR]    DIR: also write every strip as a PAM picture there (previews)
#include "../../fc-overlay/src/buttons.hpp"
#include "../../fc-overlay/src/json.hpp"
#include "../../fc-overlay/src/strips.hpp"
#include "../../fc-overlay/src/thumbnail.hpp"
#include "../../fc-overlay/src/window.hpp"

#include <initializer_list>
#include <random>
#include <unistd.h>

using namespace fw;

static int failed = 0, passed = 0;
#define CHECK(c) ((c) ? (void)passed++ : (void)(failed++, printf("FAIL  window: line %d: %s\n", __LINE__, #c)))
static bool near(float a, float b, float eps = 1e-3f) { return std::fabs(a - b) < eps; }
static bool near(V3 a, V3 b, float eps = 1e-3f) { return len(a - b) < eps; }
// A laser at p that points at `to`
static Pose aim_at(V3 p, V3 to) { return facing(p, p + (p - to)); }
// Tracking noise: normally distributed, the same on every run
struct Noise {
    std::mt19937 r;
    explicit Noise(unsigned seed) : r(seed) {}
    float next(float sd) {
        const double a = (r() + 1.0) / 4294967296.0, b = r() / 4294967296.0;
        return sd * (float)(std::sqrt(-2 * std::log(a)) * std::cos(6.283185307 * b));
    }
    V3 v3(float sd) {
        const float x = next(sd), y = next(sd), z = next(sd);
        return {x, y, z};
    }
};

static Pose win_at(const Pose &head) { return facing(head.p + V3{0.3f, -0.1f, -1.2f}, head.p); }

static void geometry() {
    const Pose win = facing({0, 1.5f, -1.2f}, {0, 1.6f, 0});
    CHECK(near(dot(win.x, win.y), 0) && near(dot(win.y, win.z), 0) && near(cross(win.x, win.y), win.z));
    CHECK(near(win.x.y, 0) && win.y.y > 0.9f);  // level and upright
    const Pose rt = from_vr(to_vr(win));
    CHECK(near(rt.p, win.p) && near(rt.x, win.x) && near(rt.z, win.z));
    const V3 target = win.p + win.x * 0.3f - win.y * 0.2f;
    Hit h = hit_panel(aim_at({0.2f, 1.1f, -0.2f}, target), win, 1.0f, 0.625f, 0);
    CHECK(h.on && near(h.x, 0.3f) && near(h.y, -0.2f) && near(h.dist, len(target - V3{0.2f, 1.1f, -0.2f})));
    CHECK(!hit_panel(aim_at({0.2f, 1.1f, -0.2f}, win.p + win.x * 0.55f), win, 1, 0.625f, 0).on);
    CHECK(hit_panel(aim_at({0.2f, 1.1f, -0.2f}, win.p + win.x * 0.55f), win, 1, 0.625f, 0.08f).on);
    CHECK(!hit_panel(aim_at({0, 1.5f, -3}, win.p), win, 1, 0.625f, 0).on);   // from behind
    CHECK(!hit_panel(aim_at({0, 1.5f, -0.2f}, {0, 1.5f, 5}), win, 1, 0.625f, 0).on);  // pointing away
    const Pose bar = below(win, 0.625f, 0.02f, 0.075f);
    CHECK(near(dot(bar.p - win.p, win.y), -(0.3125f + 0.02f + 0.0375f)) && near(bar.z, win.z));
    CHECK(near(facing({0, 3, 0}, {0, 1, 0}).x.y, 0));  // straight above: still a valid, level pose
}

static void aiming() {
    const double dt = 1 / 30.0;
    auto at = [](float x) { Hit h; h.on = std::fabs(x) < 0.5f; h.x = x; return h; };
    Aim a;
    double t = 0;
    for (; t < 0.12; t += dt) CHECK(!a.update(at(0), false, t));  // a glance is not enough
    for (; t < 0.3; t += dt) a.update(at(0), false, t);
    CHECK(a.on);
    double left = t;
    for (; t < left + 0.25; t += dt) a.update(at(3), false, t);
    CHECK(a.on);  // lingers
    for (; t < left + 0.4; t += dt) a.update(at(3), false, t);
    CHECK(!a.on);
    // sabre swings: 4 m/s to and fro across the window for 10 s never take the laser from the game
    Aim s;
    bool ever = false;
    for (double u = 0; u < 10; u += dt) ever |= s.update(at(1.2f * std::sin((float)u * 3.3f)), false, u);
    CHECK(!ever);
    // a held button keeps it, even off the panel; letting go off the panel ends it
    Aim b;
    for (t = 0; t < 0.3; t += dt) b.update(at(0), false, t);
    for (; t < 3; t += dt) CHECK(b.update(at(3), true, t));
    for (; t < 3.5; t += dt) b.update(at(3), false, t);
    CHECK(!b.on);
}

static void moving() {
    const V3 eye{0, 1.6f, 0};
    Pose win = facing({0, 1.5f, -1.2f}, eye);
    const V3 hand{0.2f, 1.1f, -0.2f}, grip = win.p - win.y * 0.38f;
    Pose laser = aim_at(hand, grip);
    Hit h = hit_panel(laser, win, 1, 1, 0);
    Grab g;
    g.start(2, laser, win, h, grip, 0);
    CHECK(near(g.carry(laser, win, eye, 0.1).p, win.p) && !g.moving);  // a click does not move it
    double t = 0.1;
    for (; t < 1; t += 0.011) win = g.carry(laser, win, eye, t);
    CHECK(near(win.p, {0, 1.5f, -1.2f}, 0.01f));  // held still: it stays
    laser = aim_at(hand, {-1.2f, 1.2f, -0.3f});
    for (; t < 2; t += 0.011) win = g.carry(laser, win, eye, t);
    CHECK(near(win.x.y, 0) && angle(win.z, eye - win.p) < 0.5f);  // level, turned to the head
    CHECK(near(win.p + rotate(win, g.off * -1), laser.p - laser.z * g.dist, 0.02f));  // the grabbed point is on the laser
    const float d = g.dist;
    g.stick(0.1f, 1);
    CHECK(near(g.dist, d));  // a stick at rest is never exactly 0
    g.stick(1, 0.2f);
    CHECK(g.dist > d * 1.2f && g.dist < d * 1.3f);  // forward: away
    g.stick(-1, 0.2f);
    CHECK(near(g.dist, d));
    g.stick(1, 100);
    CHECK(near(g.dist, 4));
    g.stick(-1, 100);
    CHECK(near(g.dist, 0.3f));
}

static void seeing() {
    Pose head;
    head.p = {0, 1.6f, 0};
    const Pose front = facing({0, 1.5f, -1.2f}, head.p), side = facing({1.2f, 1.5f, 0}, head.p), back = facing({0, 1.5f, 1.2f}, head.p);
    CHECK(in_view(head, front, 1, false) && !in_view(head, back, 1, true));
    CHECK(!in_view(head, side, 1, false) || in_view(head, side, 1, true));
    // wrist in front of the chest, buttons up to the eyes; and with the arm hanging
    const Pose chip = facing({-0.1f, 1.4f, -0.35f}, head.p);
    CHECK(!wrist_seen(head, chip, false));  // looking ahead: it stays away
    CHECK(wrist_seen(aim_at(head.p, {-0.1f, 1.4f, -0.4f}), chip, false));
    // height decides first: looked at and turned to the face, from the lap (0.6 m below the eyes) to above the head
    for (int cm = -80; cm <= 60; cm++) {
        const float y = cm / 100.0f;
        const Pose c = facing({-0.1f, head.p.y + y, -0.35f}, head.p);
        const Pose look = aim_at(head.p, c.p);
        if (y < -0.255f || y > 0.305f) CHECK(!wrist_seen(look, c, false));
        if (y > -0.245f && y < 0.295f) CHECK(wrist_seen(look, c, false));
        if (y < -0.325f) CHECK(!wrist_seen(look, c, true));
        if (y > -0.315f && y < 0.295f) CHECK(wrist_seen(look, c, true));  // no flicker at the limit
    }
    CHECK(!wrist_seen(aim_at(head.p, chip.p), facing(chip.p, chip.p + V3{0, -1, 0.1f}), true));  // the wrist is turned away
    Latch l{0.2, 0.15};
    CHECK(!l.update(true, 0) && !l.update(true, 0.1) && l.update(true, 0.21) && l.update(false, 0.3) && !l.update(false, 0.5));

    // turned away: shows below 60 degrees, stays below 80
    const Pose at_face = facing(chip.p, head.p), looking = aim_at(head.p, chip.p);
    for (float deg : {0.0f, 55.0f, 59.0f, 61.0f, 70.0f, 79.0f, 81.0f, 120.0f}) {
        const float a = deg / DEG;
        const Pose c = at_face * Pose{{std::cos(a), 0, -std::sin(a)}, {0, 1, 0}, {std::sin(a), 0, std::cos(a)}, {}};
        CHECK(wrist_seen(looking, c, false) == (deg < 60));
        CHECK(wrist_seen(looking, c, true) == (deg < 80));
        if (deg >= 80) CHECK(wrist_why(looking, c, true) == Why::TURNED_AWAY);
    }

    // on the back of the hand: outward to its own side, toward the arm, whatever the hand's middle is
    for (int side : {0, 1}) {
        const float out = side ? 1.0f : -1.0f;
        CHECK(near(wrist_place(side, {}), {out * WRIST_OUT, 0, WRIST_BACK}));
        CHECK(near(wrist_place(side, {0, -0.03f, 0.06f}), {out * WRIST_OUT, -0.03f, 0.06f + WRIST_BACK}));
        for (int k = 0; k < 4; k++) {
            const Pose p = wrist_pose(side, wrist_place(side, {}), k);
            CHECK(sane(p) && near(p.z, {out, 0, 0}) && near(p.y, wrist_up(k)));
        }
    }
    // the quarter turn that stands upright, for a forearm turned any way about the face
    for (int deg = 0; deg < 360; deg += 5) {
        const float a = deg / DEG;
        const Pose arm{{1, 0, 0}, {0, std::cos(a), std::sin(a)}, {0, -std::sin(a), std::cos(a)}, {}};  // turned about x
        const int k = wrist_quarter(arm, {0, 1, 0}, -1);
        CHECK(angle(rotate(arm, wrist_up(k)), {0, 1, 0}) <= 45.1f);
        // the one it had is kept a while past the diagonal, but not past 60 degrees or so
        for (int was = 0; was < 4; was++) {
            const float off = angle(rotate(arm, wrist_up(was)), {0, 1, 0});
            const int now = wrist_quarter(arm, {0, 1, 0}, was);
            if (off < 56) CHECK(now == was);
            if (off > 62) CHECK(now != was);
        }
    }
    CHECK(wrist_quarter({}, {1, 0, 0}, 2) == 2);  // lying flat (the head's up is the panel's normal): it stays

    // where a controller points, learned from the pose action
    Offset o;
    const Pose good = aim_at({0, -0.02f, -0.06f}, {0, -0.5f, -1}), bad = aim_at(good.p, {0.5f, -0.5f, -1});
    Pose dev;
    double t = 0;
    o.update(dev, good, t), o.update(dev, good, t += 0.05);
    CHECK(!o.known);  // not yet
    o.update(dev, good, t += 0.06);
    CHECK(o.known && near(o.off.z, good.z, 0.001f));
    o.update(dev, good, t += 0.05), o.update(dev, bad, t += 0.05), o.update(dev, good, t += 0.05), o.update(dev, good, t += 0.05);
    CHECK(near(o.off.z, good.z, 0.001f));  // one outlier is not taken
    Offset swing;  // a fast swing: the two poses do not belong together, they agree with each other all the same
    for (int i = 0; i < 100; i++) swing.update(aim_at({}, {std::sin(i * 0.05f), 0, -std::cos(i * 0.05f)}), bad, i * 0.011);
    CHECK(!swing.known);
    CHECK(btn::rigid("frame_controller") && btn::rigid("knuckles") && !btn::rigid("fht_hand") && !btn::rigid("ft_pointer"));
    CHECK(!btn::rigid("hand_of_tomorrow") && !btn::rigid(""));  // not known: maybe a hand

    for (int i = 0; i < (int)Why::COUNT; i++) CHECK(why_text((Why)i) && *why_text((Why)i));
    Sparse sp;
    CHECK(sp.say(0) && !sp.say(1) && !sp.say(9) && sp.say(10.5) && sp.more() == " (2 like this left out)" && sp.more().empty());

    // 0.27.0 wrote places for the wrist buttons: such a file is read, and the next one is without them
    char path[] = "/tmp/fc-wrist-XXXXXX";
    close(mkstemp(path));
    FILE *f = fopen(path, "w");
    fputs("wrist_left = 0.2,0.1,-0.1\nwidth = 1.5\nwrist_right_hand = nan,0,0\ndistance = 0.9\nheight = 0.2\nbutton = b\nwrist_left_hand = 9,9,9\n", f);
    fclose(f);
    Settings old;
    old.load(path);
    CHECK(old.width == 1.5f && old.dist == 0.9f && old.up == 0.2f && old.button == "b" && old.save(path));
    char text[300] = "";
    f = fopen(path, "r");
    CHECK(fread(text, 1, sizeof text - 1, f) > 0 && !strstr(text, "wrist") && strstr(text, "button = b"));
    fclose(f);
    unlink(path);
}

static void opening() {
    Settings s;
    Pose head;
    head.p = {1, 1.7f, 2};
    Pose p = open_pose(head, nullptr, s);
    CHECK(near(p.p, {1, 1.6f, 0.8f}));
    CHECK(near(open_pose(head, &p, s).p, p.p));  // still in front: exactly where it was
    Pose turned = aim_at(head.p, head.p + V3{5, 0, 0});
    CHECK(near(open_pose(turned, &p, s).p, {2.2f, 1.6f, 2}, 0.01f));  // behind or beside: comes to the front
    CHECK(near(open_pose(aim_at(head.p, head.p + V3{0.0001f, -1, 0}), nullptr, s).p.y, 1.6f));  // looking down: still a sane height
    char path[] = "/tmp/fc-window-XXXXXX";
    int fd = mkstemp(path);
    close(fd);
    s.width = 1.5f, s.dist = 0.9f, s.up = 0.2f;
    CHECK(s.save(path));
    Settings r;
    r.load(path);
    CHECK(near(r.width, 1.5f) && near(r.dist, 0.9f) && near(r.up, 0.2f));
    FILE *f = fopen(path, "w");
    fputs("width = nan\ndistance = 900\nheight = junk\nother = 1\n", f);
    fclose(f);
    r.load(path);
    CHECK(near(r.width, 1) && near(r.dist, 4) && near(r.up, 0));
    r.load("/nonexistent/x");
    CHECK(!r.save("/nonexistent/x"));
    unlink(path);
}

static void resizing() {
    const float asp = 0.625f;
    Pose win = facing({0, 1.5f, -1.2f}, {0, 1.5f, 0});
    float sx, sy, w = 1;
    auto hit = [&](float x, float y) { return hit_panel(aim_at({0.2f, 1.1f, 0}, win.p + win.x * x + win.y * y), win, 9, 9, 0); };
    CHECK(Resize::corner_at(hit(0.52f, -0.33f), w, asp, 0.05f, sx, sy) && sx == 1 && sy == -1);
    CHECK(Resize::corner_at(hit(-0.52f, 0.33f), w, asp, 0.05f, sx, sy) && sx == -1 && sy == 1);
    CHECK(!Resize::corner_at(hit(0.48f, -0.3f), w, asp, 0.05f, sx, sy));  // on the picture: a click for Discord
    CHECK(!Resize::corner_at(hit(0.52f, 0), w, asp, 0.05f, sx, sy) && !Resize::corner_at(hit(0.7f, -0.4f), w, asp, 0.05f, sx, sy));
    for (float x : {1.0f, -1.0f})
        for (float y : {1.0f, -1.0f}) {
            Pose p = win;
            const V3 fixed = p.p - p.x * (x * 0.5f) - p.y * (y * 0.5f * asp), hand{0.2f, 1.1f, 0};
            const V3 grab = p.p + p.x * (x * 0.52f) + p.y * (y * 0.33f);
            Resize r;
            r.start(p, 1, asp, hit_panel(aim_at(hand, grab), p, 9, 9, 0), x, y);
            CHECK(near(r.pull(aim_at(hand, grab), p, 1, asp, 0.5f, 2.6f), 1, 0.002f));  // no jump at the press
            const float n = r.pull(aim_at(hand, grab + p.x * (x * 0.4f) + p.y * (y * 0.4f * asp)), p, 1, asp, 0.5f, 2.6f);
            CHECK(near(n, 1.4f, 0.005f) && near(p.p - p.x * (x * n / 2) - p.y * (y * n * asp / 2), fixed, 0.003f));
            CHECK(near(r.pull(aim_at(hand, fixed), p, n, asp, 0.5f, 2.6f), 0.5f));
        }
}

static void pushing() {  // tracked hands have no stick: pushing the hand sends the window further than the hand
    const V3 eye{0, 1.6f, 0};
    Pose win = facing({0, 1.5f, -1.2f}, eye), laser = aim_at({0.1f, 1.3f, -0.2f}, win.p);
    Grab g;
    g.start(2, laser, win, hit_panel(laser, win, 1, 1, 0), win.p, 0);
    const V3 dir = laser.z * -1, from = win.p;
    double t = 0;
    for (; t < 0.3; t += 0.011) win = g.carry(laser, win, eye, t);
    for (int i = 0; i < 30; i++, t += 0.011) laser.p = laser.p + dir * 0.005f, win = g.carry(laser, win, eye, t);
    for (; t < 2; t += 0.011) win = g.carry(laser, win, eye, t);
    CHECK(near(len(win.p - from), 0.15f * Grab::REACH, 0.02f));
}

// Windows of every width, grabbed in the middle, at the edges and corners, 3 m away, above, level with and below the
// eyes, then pulled to 0.3 m with the stick or by hand, at the loop times in use. The worst of each group counts.
static void carrying() {
    const V3 eye{0, 1.6f, 0}, hand{0.2f, 1.2f, -0.25f};
    for (double dt : {0.011, 0.033, 0.1})
        for (bool stick : {true, false}) {
            float held = 0, still = 0, off_laser = 0, closest = 99, step = 0, near_face = 0;
            int runs = 0;
            for (float w : {0.5f, 1.0f, 2.0f, 2.6f})
                for (float fx : {-0.48f, 0.0f, 0.48f})
                    for (float fy : {-0.47f, 0.0f, 0.47f})
                        for (float up : {-25.0f, 0.0f, 30.0f}) {
                            Pose win = facing(eye + V3{0, 3 * std::sin(up / DEG), -3 * std::cos(up / DEG)}, eye);
                            const V3 point = win.p + win.x * (fx * w) + win.y * (fy * w * 0.625f);
                            Pose laser = aim_at(hand, point);
                            const Hit h = hit_panel(laser, win, w, w * 0.625f, 0);
                            if (!h.on) continue;
                            runs++;
                            Grab g;
                            g.start(2, laser, win, h, point, 0);
                            double t = dt;
                            auto carry = [&] {
                                const Pose next = g.carry(laser, win, eye, t);
                                const float moved = len(next.p - win.p);
                                closest = std::min(closest, len(next.p - eye));
                                win = next;
                                return moved;
                            };
                            for (; t < 0.5; t += dt) held = std::max(held, carry());
                            const double from = t;
                            const V3 start = laser.p, back = laser.z;
                            for (; t < from + 2.5; t += dt) {
                                if (stick) g.stick(-1, (float)dt);
                                else laser.p = start + back * (1.35f * (float)std::min(1.0, (t - from + dt) / 2.4));
                                step = std::max(step, carry());
                            }
                            for (const double rest = t; t < rest + 1.5; t += dt) {
                                const float moved = carry();
                                if (t > rest + 0.5) still = std::max(still, moved);
                            }
                            off_laser = std::max(off_laser, len(win.p - rotate(win, g.off) - (laser.p - laser.z * g.dist)));
                            if (fx == 0 && fy == 0 && stick) near_face = std::max(near_face, len(win.p - eye));
                        }
            CHECK(runs == 4 * 3 * 3 * 3);
            CHECK(held < 0.001f);       // a hand at rest: nothing moves
            CHECK(still < 0.001f);      // and after the pull it settles within half a second, and stays
            CHECK(off_laser < 0.01f);   // the grabbed point is on the laser
            CHECK(closest > 0.29f);     // never in the face
            CHECK(near_face < 0.85f);   // the pull did bring it close (the hand is half a metre from the eyes)
            // Full stick 3.5 m out moves the grabbed point at about 4 m/s; a window that turns as it comes close
            // swings somewhat faster. Twice that is the limit per step. Running away takes metres per step.
            CHECK(step < 10 * (float)dt);
        }
}

// A grab, and hand and head moving at a steady pace
struct Carried {
    static constexpr double DT = 0.011;
    Grab g;
    Pose win, laser;
    V3 eye{0, 1.6f, 0};
    double t = 0;
    explicit Carried(float fx = 0) {
        win = facing({0, 1.5f, -1.2f}, eye);
        const V3 point = win.p + win.x * fx;
        laser = aim_at({0.2f, 1.2f, -0.25f}, point);
        g.start(2, laser, win, hit_panel(laser, win, 1, 0.625f, 0), point, 0);
        move({}, {}, 0.5);
    }
    void step() {  // as the helper's loop does it
        if (g.alive(true, t += DT)) win = g.carry(laser, win, eye, t);
    }
    void move(V3 hand_by, V3 eye_by, double seconds) {
        const V3 hand0 = laser.p, eye0 = eye;
        const int n = (int)(seconds / DT) + 1;
        for (int i = 1; i <= n; i++) {
            laser.p = hand0 + hand_by * ((float)i / n), eye = eye0 + eye_by * ((float)i / n);
            step();
        }
        for (int i = 0; i < 50; i++) step();  // let it come to rest
    }
};

static void walking() {
    for (float fx : {0.0f, 0.3f}) {
        Carried c(fx);
        const V3 win = c.win.p, ahead{0, 0, -1}, dir = c.laser.z * -1;
        const float dist = c.g.dist;
        c.move(ahead, ahead, 1);
        CHECK(near(c.win.p, win + ahead, 0.01f) && near(c.g.dist, dist));  // walking takes it along, as far off as before
        c.move(ahead * -1, ahead * -1, 1);
        CHECK(near(c.win.p, win, 0.01f) && near(c.g.dist, dist));
        c.move({}, dir * 0.1f, 0.5);  // the head alone leans in: the window comes closer, and goes back with it
        CHECK(near(c.g.dist, dist - 0.1f * (Grab::REACH - 1), 0.005f));
        c.move({}, dir * -0.1f, 0.5);
        CHECK(near(c.win.p, win, 0.01f) && near(c.g.dist, dist, 0.005f));
        c.move(dir * 0.15f, {}, 0.5);  // the hand alone pushes
        CHECK(near(c.g.dist, dist + 0.15f * (Grab::REACH - 1), 0.005f));
        c.move(dir * -0.15f, {}, 0.5);
        CHECK(near(c.win.p, win, 0.01f));
        c.move(ahead + dir * 0.15f, ahead, 1);  // pushes while walking
        CHECK(near(c.g.dist, dist + 0.15f * (Grab::REACH - 1), 0.005f) && near(c.win.p, win + ahead + dir * (0.15f * Grab::REACH), 0.02f));
        c.move(dir * -0.15f, {}, 0.5);  // pulls after walking: counts at once, whatever was walked before
        CHECK(near(c.g.dist, dist, 0.005f) && near(c.win.p, win + ahead, 0.02f));
    }
    // tracking noise of 3 mm on hand and head for 20 s does not add up
    for (unsigned seed : {1u, 2u, 3u}) {
        Carried c;
        Noise n(seed);
        const V3 win = c.win.p, hand = c.laser.p, eye = c.eye;
        const float dist = c.g.dist;
        float worst = 0, far = 0;
        for (double until = c.t + 20; c.t < until;) {
            c.laser.p = hand + n.v3(0.003f), c.eye = eye + n.v3(0.003f);
            c.step();
            worst = std::max(worst, len(c.win.p - win)), far = std::max(far, std::fabs(c.g.dist - dist));
        }
        CHECK(worst < 0.02f);
        c.laser.p = hand, c.eye = eye;
        for (int i = 0; i < 100; i++) c.step();
        CHECK(near(c.win.p, win, 0.02f) && near(c.g.dist, dist, 0.02f) && far < 0.05f);  // no drift, along the laser either
    }
}

// The wearer turns on the spot, eyes 0.1 m ahead of the turning axis, the hand beside the middle: the window goes round
// with them and stays as far away. So it does on a circle walked while facing along it.
static void turning() {
    for (float noise : {0.0f, 0.002f})
        for (float side : {-0.2f, 0.0f, 0.3f})
            for (float round : {0.0f, 1.0f})  // metres from the axis to the middle of the walked circle
                for (int deg : {-180, -90, 45, 90, 360}) {
                    Noise n(7);
                    float yaw = 0;
                    auto body = [&](V3 v) {
                        v.x += round;
                        return V3{v.x * std::cos(yaw) + v.z * std::sin(yaw) - round, v.y, v.z * std::cos(yaw) - v.x * std::sin(yaw)};
                    };
                    const V3 eye0{0, 1.6f, -0.1f}, hand0{side, 1.2f, -0.4f}, at0{0, 1.5f, -1.3f};
                    Pose win = facing(at0, eye0), laser = aim_at(hand0, at0);
                    Grab g;
                    g.start(2, laser, win, hit_panel(laser, win, 1, 0.625f, 0), at0, 0);
                    double t = 0;
                    const int turn = (int)(std::abs(deg) / 90.0 / 0.011), rest = 60;
                    for (int i = -rest; i < turn + rest; i++) {
                        yaw = deg / DEG * std::clamp((float)i / turn, 0.0f, 1.0f);
                        const V3 hand = body(hand0) + n.v3(noise), eye = body(eye0) + n.v3(noise);
                        win = g.carry(aim_at(hand, hand + body(at0) - body(hand0)), win, eye, t += 0.011);
                    }
                    CHECK(near(win.p, body(at0), noise > 0 ? 0.15f : 0.01f));
                }
}

// Only the wrist turns, up to almost straight up or down and past the body, and back: no leaps, the window never in
// the face, and in the end it is where it was, also when it had been pulled close from far away.
static void swinging() {
    const V3 eye{0, 1.6f, 0}, hand{0.2f, 1.2f, -0.25f};
    const double dt = 0.011;
    int runs = 0;
    float closest = 99, jump = 0, astray = 0;
    for (float w : {0.5f, 1.0f, 2.0f, 2.6f})
        for (float fx : {-0.45f, 0.0f, 0.45f})
            for (float fy : {-0.4f, 0.4f})
                for (float pitch : {-85.0f, -40.0f, 0.0f, 40.0f, 85.0f})
                    for (float yaw : {-150.0f, 0.0f, 60.0f, 150.0f}) {
                        Pose win = facing(eye + V3{0, 0, -3}, eye);
                        const V3 point = win.p + win.x * (fx * w) + win.y * (fy * w * 0.625f);
                        const Pose held = aim_at(hand, point);
                        const Hit h = hit_panel(held, win, w, w * 0.625f, 0);
                        if (!h.on) continue;
                        runs++;
                        Grab g;
                        g.start(2, held, win, h, point, 0);
                        double t = 0;
                        auto carry = [&](const Pose &laser) {
                            const Pose next = g.carry(laser, win, eye, t += dt);
                            jump = std::max(jump, len(next.p - win.p)), closest = std::min(closest, len(next.p - eye));
                            win = next;
                        };
                        for (int i = 0; i < 30; i++) carry(held);
                        for (int i = 0; i < 150 && g.dist > 1.5f; i++) g.stick(-1, (float)dt), carry(held);
                        for (int i = 0; i < 60; i++) carry(held);
                        const V3 was = win.p, d = held.z * -1;
                        const float yaw0 = std::atan2(d.x, -d.z), pitch0 = std::asin(d.y);
                        for (int i = 0; i <= 2 * 150 + 60; i++) {  // 1.65 s there and as long back
                            const float k = std::max(1 - std::fabs(i / 150.0f - 1), i > 300 ? 0.0f : -1.0f);
                            const float y = yaw0 + (yaw / DEG) * k, p = pitch0 + (pitch / DEG - pitch0) * k;
                            carry(aim_at(hand, hand + V3{std::sin(y) * std::cos(p), std::sin(p), -std::cos(y) * std::cos(p)}));
                        }
                        if (std::fabs(yaw) < 90) astray = std::max(astray, len(win.p - was));  // past the body it may end up farther
                    }
    CHECK(runs == 4 * 3 * 2 * 5 * 4);
    CHECK(closest > 0.299f);
    CHECK(jump < 1.0f);
    CHECK(astray < 0.05f);
}

// Grabbed by someone who moved since the window was turned to them: it turns over a few frames, not in one
static void easing() {
    const V3 eye{0.4f, 1.6f, 0.2f}, hand{0.6f, 1.2f, -0.05f};
    Pose win = facing({0, 1.5f, -1.2f}, {0, 1.6f, 0});
    const Pose laser = aim_at(hand, win.p);
    const float first = angle(win.z, eye - win.p);
    Grab g;
    g.start(2, laser, win, hit_panel(laser, win, 1, 0.625f, 0), win.p, 0);
    float most = 0;
    for (double t = 0; t < 1; t += 0.011) {
        const Pose next = g.carry(laser, win, eye, t);
        most = std::max(most, angle(next.z, win.z)), win = next;
    }
    CHECK(first > 10 && most < first / 3 && angle(win.z, eye - win.p) < 0.5f);
}

static void losing() {
    {
        Grab g;
        CHECK(!g.alive(true, 0));  // nothing grabbed
        Carried c;
        for (double t = c.t; t < c.t + 0.5; t += 0.011) CHECK(c.g.alive(true, t));
        const double lost = c.t + 0.5;
        CHECK(c.g.alive(false, lost + 0.5) && c.g.alive(false, lost + 0.9) && c.g.alive(true, lost + 0.95));
        CHECK(c.g.alive(false, lost + 1.9) && !c.g.alive(false, lost + 2.0) && !c.g.on);
        CHECK(!c.g.alive(true, lost + 2.01));  // over is over
        Carried d;
        CHECK(!d.g.alive(true, d.t + 1.5));  // back too late, however long nobody asked
    }
    // back after half a second, somewhere else and pointing elsewhere: the window does not jump
    for (float fx : {0.0f, 0.4f})
        for (V3 by : {V3{0, 0, -0.3f}, V3{0.3f, -0.2f, 0.2f}, V3{-0.4f, 0.1f, 0}}) {
            Carried c(fx);
            const V3 win = c.win.p;
            c.laser = aim_at(c.laser.p + by, win + V3{0.3f, 0.2f, 0});
            c.t += 0.5;
            float moved = 0;
            for (int i = 0; i < 50; i++) c.step(), moved = std::max(moved, len(c.win.p - win));
            CHECK(moved < 0.01f);
            CHECK(c.g.on);
            const V3 ahead{0, 0, -0.5f};  // and carries on from there: walking takes it along
            c.move(ahead, ahead, 0.5);
            CHECK(near(c.win.p, win + ahead, 0.02f));
        }
    // a short gap: the smoothing does not treat it as time already gone by
    Carried c;
    const V3 win = c.win.p, side = c.laser.x * 0.1f;  // across the laser: no push
    c.laser.p = c.laser.p + side;
    c.t += 0.2 - Carried::DT;
    c.step();
    CHECK(len(c.win.p - win) < 0.09f && len(c.win.p - win) > 0.07f);
}

static void overhead() {
    const V3 eye{0, 1.6f, 0};
    for (float up : {1.2f, -1.0f, 0.4f})
        for (V3 beside : {V3{0, 0, 0}, V3{0.005f, 0, 0}, V3{0, 0, 0.005f}, V3{-0.02f, 0, -0.02f}, V3{0, 0, 0.04f}}) {
            const Pose p = facing(eye + V3{0, up, 0} + beside, eye);
            CHECK(angle(p.z, eye - p.p) < 1.5f);  // the front looks at the eyes
            CHECK(near(p.x.y, 0) && near(dot(p.x, p.y), 0) && near(cross(p.x, p.y), p.z) && near(len(p.x), 1));
        }
}

// Head poses built directly: yaw to the left and pitch up, in degrees
static Pose head_at(float yaw, float pitch) {
    const float a = yaw / DEG, b = pitch / DEG;
    const Pose turn{{std::cos(a), 0, -std::sin(a)}, {0, 1, 0}, {std::sin(a), 0, std::cos(a)}, {1, 1.7f, 2}};
    const Pose nod{{1, 0, 0}, {0, std::cos(b), std::sin(b)}, {0, -std::sin(b), std::cos(b)}, {0, 0, 0}};
    return turn * nod;
}
static void looking_up() {
    const Settings s;
    for (float yaw : {0.0f, 90.0f, 180.0f, -130.0f})
        for (float pitch : {-90.0f, -87.0f, -84.0f, 0.0f, 84.0f, 85.0f, 87.0f, 90.0f}) {
            const Pose head = head_at(yaw, pitch), p = open_pose(head, nullptr, s);
            const V3 ahead{-std::sin(yaw / DEG), 0, -std::cos(yaw / DEG)};
            CHECK(dot(p.p - head.p, ahead) > 0.9f * s.dist);  // in front of the wearer, not behind
        }
}

static void reaching() {
    const Settings s;
    const Pose head = head_at(0, 0);
    for (float d : {2.5f, 3.5f, 4.5f}) {
        const Pose was = facing(head.p + V3{0, 0, -d}, head.p);
        CHECK(near(open_pose(head, &was, s).p, was.p));  // as far as a grab can put it: still there
    }
    const Pose gone = facing(head.p + V3{0, 0, -(IN_REACH + 0.2f)}, head.p);
    CHECK(near(open_pose(head, &gone, s).p, head.p + V3{0, s.up, -s.dist}));
    CHECK(IN_REACH > Grab::FAR);
}

static Hit at_panel(float x, float y, float w) {
    Hit h;
    h.x = x, h.y = y, h.on = std::fabs(x) <= w / 2 && std::fabs(y) <= w * 0.3125f;
    return h;
}
static void resting() {
    // A laser at rest with tracking noise comes on and stays on, also with extra wake-ups 1 ms after a loop
    for (double dt : {0.011, 0.033})
        for (float sd : {0.002f, 0.004f, 0.006f, 0.008f})
            for (bool wake : {false, true}) {
                Aim a;
                Noise n(7);
                double on_at = -1;
                bool dropped = false;
                int i = 0;
                auto feed = [&](double t) {
                    const float x = n.next(sd), y = n.next(sd);
                    const bool on = a.update(at_panel(x, y, 1), false, t);
                    if (on && on_at < 0) on_at = t;
                    dropped |= !on && on_at >= 0;
                };
                for (double t = 1; t < 6; t += dt, i++) {
                    feed(t);
                    if (wake && i % 4 == 0) feed(t + 0.001);
                }
                CHECK(on_at >= 0 && on_at < 1.6 && !dropped);
            }
    // Sweeps across, 1.5 m/s and faster, never turn it on
    for (double dt : {0.011, 0.033, 0.1})
        for (float speed : {1.5f, 2.5f, 4.0f})
            for (float w : {0.5f, 1.0f, 2.6f})
                for (float slope : {0.0f, 0.3f}) {
                    bool ever = false;
                    Noise n(11);
                    for (int phase = 0; phase < 10; phase++) {
                        Aim a;
                        for (double t = 0; t * speed < w + 1; t += dt) {
                            const float x = -w / 2 - 0.5f + speed * (float)(t + phase * dt / 10), ex = n.next(0.004f), ey = n.next(0.004f);
                            ever |= a.update(at_panel(x + ex, slope * x + ey, w), false, 1 + t);
                        }
                    }
                    CHECK(!ever);
                }
    // to and fro inside a wide window, as fast as a sabre
    for (double dt : {0.011, 0.033, 0.1}) {
        Aim a;
        bool ever = false;
        for (double t = 0; t < 20; t += dt) ever |= a.update(at_panel(0.6f * std::sin((float)t * 7), 0, 2.6f), false, t);
        CHECK(!ever);
    }
    // one missed sample, or 40 ms off the panel, does not restart the dwell; 80 ms does
    auto dwell = [](double dt, double from, double to) {  // off the panel between from and to; on by 0.22 s?
        Aim a;
        bool on = false;
        for (double t = 0; t <= 0.22; t += dt) on = a.update(at_panel(t >= from && t < to ? 3.0f : 0, 0, 1), false, 1 + t);
        return on;
    };
    CHECK(dwell(0.011, 9, 9) && dwell(0.011, 0.1, 0.14) && dwell(0.033, 0.09, 0.11));
    CHECK(!dwell(0.011, 0.08, 0.16) && !dwell(0.033, 0.06, 0.14));
    Aim m;
    for (int i = 0; i < 60; i++) m.update(at_panel(i % 5 == 4 ? 3.0f : 0, 0, 1), false, 1 + i * 0.011);
    CHECK(m.on);
}

// A held controller is never quite still: the pointer shakes by an angle, so by more metres the farther the window is.
// Returns when the laser came on (below 0: not in 3 s); steady: it stayed on from then.
static double trembling_aim(float degrees, float dist, float x, double hz, double phase, bool &steady) {
    Aim a;
    double t = 0, on_at = -1;
    steady = true;
    while (t < 3) {
        const float shake = dist * degrees / DEG;
        Hit h = at_panel(x + shake * (float)std::sin(6.283 * hz * t + phase), shake * (float)std::sin(6.283 * (hz + 1.3) * t + 2 * phase), 1);
        h.dist = dist;
        h.on = std::fabs(h.x) <= 0.5f + a.margin() && std::fabs(h.y) <= 0.3125f + a.margin();
        const bool on = a.update(h, false, 1 + t);
        if (on && on_at < 0) on_at = t;
        steady &= on || on_at < 0;
        t += a.since >= 0 || a.on ? 0.011 : 0.033;  // as fast as the helper's loop then is
    }
    return on_at;
}
static void shaking() {
    // In the middle and 2 cm inside the edge, near and far: the laser comes within half a second and stays
    for (float degrees : {0.3f, 0.7f, 1.0f, 1.3f})
        for (float dist : {1.0f, 2.0f, 3.5f})
            for (float x : {0.0f, 0.48f}) {
                int late = 0;
                for (int i = 0; i < 40; i++) {
                    bool steady;
                    const double on_at = trembling_aim(degrees, dist, x, 6 + 0.1 * i, 0.7 * i, steady);
                    late += on_at < 0 || on_at > 0.5 || !steady;
                }
                CHECK(late <= 1);
            }
    // What the shake is allowed does not let a swing through, however far away the panel is
    for (float speed : {2.0f, 4.0f, 8.0f})
        for (float dist : {1.0f, 2.0f, 3.5f})
            for (float w : {0.5f, 1.0f, 2.6f}) {
                bool ever = false;
                for (double dt : {0.011, 0.033})
                    for (int phase = 0; phase < 10; phase++) {
                        Aim a;
                        for (double t = 0; t * speed < w + 1; t += dt) {
                            Hit h = at_panel(-w / 2 - 0.5f + speed * (float)(t + phase * dt / 10), 0, w);
                            h.dist = dist;
                            ever |= a.update(h, false, 1 + t);
                        }
                    }
                CHECK(!ever);
            }
    // and the log can say what held it back
    Aim a;
    for (int i = 0; i < 20; i++) a.update(at_panel(i * 0.066f - 0.6f, 0, 2.6f), false, 1 + i * 0.033);
    CHECK(!a.on && a.wait == Aim::FAST && near(a.speed, 2, 0.1f));
}

// A player in front of the window: both hands as poses, the head, and the rule for each hand, as in Floating::aim()
struct Song {
    const Pose head{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {0, 1.6f, 0}}, win = facing({0, 1.4f, -1.2f}, head.p);
    const V3 at[2] = {{-0.2f, 1.1f, -0.3f}, {0.2f, 1.1f, -0.3f}};
    Playing playing;
    Aim aim[2];
    bool game = true, looks = true, tracked = true;
    double t = 1, dt = 0.033;
    // One loop with the hands pointing at these places. True: the laser is on.
    bool step(V3 left, V3 right, bool held = false) {
        const Pose ray[2] = {aim_at(at[0], left), aim_at(at[1], right)};
        Pose h = head;
        if (!looks) h.x = {0, 0, 1}, h.z = {-1, 0, 0};
        bool on = false;
        for (int s = 0; s < 2; s++) playing.update(s, tracked, ray[s], t);
        for (int s = 0; s < 2; s++) {
            const Hit hit = hit_panel(ray[s], win, 1, 0.625f, aim[s].margin());
            on |= aim[s].update(hit, held, t, game ? playing.now(h, true, win.p + win.x * hit.x + win.y * hit.y, t) : Game::NONE);
        }
        t += dt;
        return on;
    }
    bool rest(double seconds, V3 right, V3 left = {-0.3f, 0, -0.6f}) {
        bool on = false;
        for (const double until = t + seconds; t < until;) on |= step(left, right);
        return on;
    }
    // Sabre swings from high to low, about 900 degrees per second in the middle of each
    bool swing(double seconds, int hands = 3) {
        bool on = false;
        const V3 low{0, 0, -0.6f};
        for (const double until = t + seconds; t < until;) {
            const float a = 1.2f * std::sin((float)t * 13);
            const V3 up{0, std::sin(a), -std::cos(a)};
            on |= step(hands & 1 ? at[0] + up : low, hands & 2 ? at[1] + up : low);
        }
        return on;
    }
};
static void in_a_game() {
    const V3 beside{0.7f, 1.4f, -1.1f};
    for (double dt : {0.011, 0.033, 0.05}) {
        // a song: swings, then a rest of up to 3 s with the sabre right on the window. Without the rule for games the
        // laser comes on in every rest.
        for (bool game : {true, false}) {
            Song s;
            s.dt = dt, s.game = game;
            int on = 0;
            for (double pause : {0.4, 1.0, 2.0, 3.0})
                for (int hands : {1, 2, 3}) s.swing(1.5, hands), on += s.rest(pause, s.win.p);
            CHECK(on == (game ? 0 : 12));
        }
        // a hand that wants the window: calm from the start it gets the laser after 0.6 s, after a song 4 s later
        Song s;
        s.dt = dt;
        s.rest(1, beside);
        CHECK(!s.rest(0.55, s.win.p) && s.rest(0.25, s.win.p));
        // playing again gives the controllers back at once, with the hand still on the window
        CHECK(s.step({-0.3f, 0, -0.6f}, s.win.p));
        for (int i = 0; i < 12 && s.aim[1].on; i++) s.step(s.at[0] + V3{std::sin((float)(i * dt * 15)), 0, -std::cos((float)(i * dt * 15))}, s.win.p);
        CHECK(!s.aim[1].on);
        const double end = s.t + 9;
        while (s.t < end && !s.step({-0.3f, 0, -0.6f}, s.win.p)) {}
        CHECK(near((float)(s.t - s.playing.fast), 4.65f, 0.1f));
        // not while the head looks elsewhere, and not for a hand that wanders slowly over the window
        Song away;
        away.dt = dt, away.looks = false;
        CHECK(!away.rest(3, away.win.p) && away.aim[1].wait == Aim::LOOKS_AWAY);
        away.looks = true;
        CHECK(away.rest(0.8, away.win.p));
        for (bool game : {true, false}) {
            Song slow;
            slow.dt = dt, slow.game = game;
            bool on = false;
            for (float x = -0.8f; x < 0.8f; x += 0.3f * (float)dt) on |= slow.step({-0.3f, 0, -0.6f}, slow.win.p + slow.win.x * x);
            CHECK(on == !game);
        }
        // turning to the window is no play, also when it is done quickly
        Song turn;
        turn.dt = dt;
        for (float a = 1.4f; a > 0; a -= 400 / DEG * (float)dt) turn.step({-0.3f, 0, -0.6f}, turn.at[1] + V3{std::sin(a), 0, -std::cos(a)} * 1.2f);
        CHECK(turn.playing.fast < 0 && turn.rest(0.9, turn.win.p));
        // a held button keeps the laser, whatever the hands do; a hand that was lost and comes back elsewhere did not play
        for (int i = 0; i < 20; i++) CHECK(turn.step(turn.at[0] + V3{0, std::sin(i * 1.0f), -std::cos(i * 1.0f)}, turn.win.p, true));
        Song lost;
        lost.dt = dt;
        lost.rest(1, beside);
        lost.tracked = false, lost.rest(0.1, beside);
        lost.tracked = true, lost.rest(1, lost.at[1] + V3{0, 1, 0});
        CHECK(lost.playing.fast < 0);
    }
    // the hand rests in one spot, but it may shake there
    Song s;
    Noise n(3);
    double on_at = -1;
    for (const double t0 = s.t; s.t < t0 + 3;)
        if (s.step({-0.3f, 0, -0.6f}, s.win.p + n.v3(0.008f)) && on_at < 0) on_at = s.t - t0;
    CHECK(on_at > 0.6 && on_at < 1 && s.aim[1].on);
    Open o;
    CHECK(o.takes_laser(true) && o.takes_laser(false));
    o.pin(), o.double_press();
    CHECK(o.locked && o.takes_laser(false) && o.takes_laser(true) == Open::LOCKED_IN_GAME);
    o.double_press(), o.block_input(), o.double_press();
    CHECK(o.locked && !o.takes_laser(false) && !o.takes_laser(true));
}

// A hand that comes back pointing where the window could only follow with a leap lets go, any other takes hold anew
static void returning() {
    const V3 eye{0, 1.6f, 0};
    int kept = 0, let_go = 0;
    float moved = 0;
    for (V3 hand : {V3{-0.35f, 1.2f, -0.3f}, V3{0.35f, 1.2f, -0.3f}})
        for (float away : {0.8f, 1.2f, 3.0f})
            for (float fx : {-0.45f, 0.0f, 0.45f})
                for (float fy : {-0.4f, 0.0f, 0.4f})
                    for (float pitch : {-85.0f, -60.0f, -30.0f, 0.0f, 30.0f, 60.0f, 85.0f})
                        for (float yaw : {-130.0f, -60.0f, 0.0f, 60.0f, 130.0f}) {
                            Pose win = facing(eye + V3{0, 0, -away}, eye);
                            const V3 at = win.p, point = win.p + win.x * (fx * 2.6f) + win.y * (fy * 2.6f * 0.625f);
                            Pose laser = aim_at(hand, point);
                            const Hit h = hit_panel(laser, win, 2.6f, 2.6f * 0.625f, 0);
                            if (!h.on) continue;
                            Grab g;
                            g.start(2, laser, win, h, point, 0);
                            double t = 0;
                            for (; t < 0.4; t += 0.011)
                                if (g.alive(true, t)) win = g.carry(laser, win, eye, t);
                            const float y = yaw / DEG, p = pitch / DEG;
                            laser = aim_at(hand, hand + V3{std::sin(y) * std::cos(p), std::sin(p), -std::cos(y) * std::cos(p)});
                            t += 0.6;
                            for (const double until = t + 0.6; t < until; t += 0.011)
                                if (g.alive(true, t)) win = g.carry(laser, win, eye, t);
                            (g.on ? kept : let_go)++, moved = std::max(moved, len(win.p - at));
                        }
    CHECK(kept > 9 * let_go && let_go > 0 && moved < 0.06f);
}

static void pausing() {
    const Hit on = at_panel(0, 0, 1), off = at_panel(3, 0, 1);
    auto come_on = [&](Aim &a, double t) {
        for (int i = 0; i < 30; i++) a.update(on, false, t + i * 0.011);
        return t + 29 * 0.011;
    };
    // a loop that waits 100 ms takes a little more each time; the laser still comes on
    for (double dt : {0.1005, 0.12}) {
        Aim slow;
        bool came = false;
        for (double t = 1; t < 1.5; t += dt) came = slow.update(on, false, t);
        CHECK(came);
    }
    // off: a longer pause starts over
    Aim a;
    for (double t = 0; t < 0.1; t += 0.011) a.update(on, false, t);
    CHECK(!a.update(on, false, 1.0));
    for (double t = 1.011; t < 1.1; t += 0.011) CHECK(!a.update(on, false, t));
    CHECK(a.update(on, false, 1.16));
    // on: a short pause keeps it, one longer than LINGER turns it off, unless a button is held
    double t = come_on(a, 2);
    CHECK(a.on && a.update(on, false, t + 0.2));
    CHECK(!a.update(on, false, t + 0.7));
    t = come_on(a, 4);
    CHECK(a.on && a.update(off, true, t + 0.5) && a.update(off, true, t + 2));
    a.reset();  // hide and lock
    CHECK(!a.on && !a.update(on, false, t + 2.01));
    t = come_on(a, 8);
    CHECK(a.on);
}

static void opening_and_closing() {
    auto presses = [](std::initializer_list<double> edges, double until) {  // times of down, up, down, up ...
        DoublePress d;
        int n = 0;
        for (double t = 0; t < until; t += 0.011) {
            bool down = false;
            for (double e : edges) down ^= t >= e;
            n += d.update(down, t);
        }
        return n;
    };
    CHECK(presses({1, 1.1, 1.3, 1.4}, 3) == 1);
    CHECK(presses({1, 1.1}, 3) == 0 && presses({1, 1.1, 2, 2.1}, 3) == 0);     // once, or twice slowly
    CHECK(presses({1, 1.9, 2.0, 2.1}, 4) == 0 && presses({1, 1.1, 1.3, 2.5}, 4) == 0);  // held
    CHECK(presses({1, 1.1, 1.3, 1.4, 1.6, 1.7}, 4) == 1);                      // three are not two double presses
    CHECK(presses({1, 1.1, 1.3, 1.4, 1.6, 1.7, 1.9, 2.0}, 4) == 2);
    Open o;
    CHECK(o.window && o.controls() && o.clicks() && !o.wrist());  // open when Frame Cord starts
    o.double_press();
    CHECK(!o.window && !o.controls() && !o.clicks());
    o.double_press();
    CHECK(o.window && o.controls() && o.clicks());
    o.block_input();
    CHECK(!o.block);  // needs a pin
    o.pin();
    CHECK(o.pinned && o.controls() && o.clicks());  // pinned alone changes nothing
    o.double_press();
    CHECK(o.window && !o.controls() && o.clicks());  // locked: stays, no buttons, Discord still works
    o.pin(), o.block_input();
    CHECK(o.pinned && !o.block);  // the buttons are gone, nothing can press them
    o.double_press();
    CHECK(o.controls() && o.pinned);
    o.block_input();
    CHECK(o.block && o.clicks());  // takes effect only when locked
    o.double_press();
    CHECK(o.window && !o.controls() && !o.clicks());  // out of the game's way
    o.double_press();
    CHECK(o.controls() && o.clicks() && o.block);  // the choice is kept for the next lock
    o.double_press();
    o.show();
    CHECK(o.controls());  // Pop out in the menu unlocks, if the double press cannot
    o.pin();
    CHECK(!o.pinned && !o.block);
    o.double_press();
    CHECK(!o.window);
    // whatever is pressed: hidden is never locked, only pinned is locked, the wrist follows the call alone
    unsigned r = 1;
    for (int i = 0; i < 5000; i++) {
        r = r * 1103515245u + 12345u;
        const unsigned k = (r >> 16) % 7;
        const Open was = o;
        if (k == 0 || k == 1) o.double_press();
        else if (k == 2) o.pin();
        else if (k == 3) o.block_input();
        else if (k == 4) o.show();
        else if (k == 5) o.put_back();
        else o.in_call = !o.in_call;
        if ((o.locked && !(o.window && o.pinned)) || (o.block && !o.pinned) || o.wrist() != o.in_call || (was.pinned && k < 2 && !o.window)) {
            CHECK(!"an impossible state");
            break;
        }
    }
}

static void quitting() {
    Quit q;
    CHECK(!q.yes(0));  // never without the question
    q.ask(5);
    CHECK(q.asking && !q.yes(5.2) && q.yes(5.6));
    q.no();
    CHECK(!q.asking && !q.yes(6));
    q.ask(7);
    q.update(16);
    CHECK(q.asking);
    q.update(17.1);
    CHECK(!q.asking && !q.yes(17.2));
    // a double press during the question only takes the question away
    for (bool pinned : {false, true}) {
        Open o;
        if (pinned) o.pin();
        q.ask(20);
        double_press(o, q);
        CHECK(!q.asking && o.window && !o.locked && o.controls() && o.pinned == pinned);
        double_press(o, q);  // the next one does what it always does
        CHECK(pinned ? o.locked && o.window : !o.window);
        // a window that goes away takes its question along, and a double press brings the window back at once
        Open p;
        q.ask(30);
        put_back(p, q);
        CHECK(!q.asking && !p.window);
        q.ask(30), p.window = false;
        double_press(p, q);
        CHECK(!q.asking && p.window);
    }
}

// The POP button of the menu tab: it says what it does, and while the window is locked that is Unlock (Open::show)
static void unlocking() {
    strips::State s;
    CHECK(!strcmp(strips::label(strips::POP, s), "Pop out"));
    s.window_open = true;
    CHECK(!strcmp(strips::label(strips::POP, s), "Put back"));
    strips::State l = s;
    l.locked = true;
    CHECK(!strcmp(strips::label(strips::POP, l), "Unlock") && !(l == s));  // and the row is drawn again
    Open o;
    o.pin(), o.block_input(), o.double_press();
    CHECK(o.locked && !o.controls() && !o.clicks());
    o.show();
    CHECK(o.window && !o.locked && o.controls() && o.clicks() && o.pinned);
}

// SteamVR gives its room a new origin: the window has to get new numbers for the same place, and only then.
static void moving_room() {
    const double dt = 1 / 90.0;
    const Pose head{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {0.4f, 1.6f, -0.7f}};
    Pose shift = facing({0.8f, 0, -0.5f}, {3, 0, 2});  // turned and moved, level
    const Pose zero = facing({0.1f, 0, 0.2f}, {1, 0, 0.3f});
    for (int late = -5; late <= 20; late += 5) {  // the head's numbers may change some loops before or after the origin does
        Room r;
        int fixes = 0;
        for (int i = 0; i < 200; i++) {
            Pose h = head;
            h.p.x += 0.01f * std::sin((float)i / 9);  // nobody holds still
            const Pose *f = r.update(i < 100 ? zero : shift * zero, true, i < 100 + late ? h : shift * h, i * dt);
            if (f) fixes++, CHECK(near((*f * win_at(head)).p, (shift * win_at(head)).p, 0.002f));
        }
        CHECK(fixes == 1);
    }
    Room same;  // a new raw origin while the room's numbers stay
    for (int i = 0; i < 200; i++) CHECK(!same.update(i < 100 ? zero : shift * zero, true, head, i * dt));
    Room walk;  // walking and turning
    for (int i = 0; i < 500; i++) CHECK(!walk.update(zero, true, facing({(float)i * 0.02f, 1.6f, 0}, {std::sin(i * 0.05f) * 9, 1.6f, std::cos(i * 0.05f) * 9}), i * dt));
    Room bad;  // no origin at all (all zeros)
    for (int i = 0; i < 100; i++) CHECK(!bad.update(Pose{{0, 0, 0}, {0, 0, 0}, {0, 0, 0}, {0, 0, 0}}, true, head, i * dt));
    CHECK(near((inverse(shift) * shift).p, {0, 0, 0}) && near((shift * inverse(shift)).x, {1, 0, 0}));
    CHECK(sane(shift) && !sane(Pose{{1, 0, 0}, {1, 0, 0}, {0, 0, 1}, {}}) && !sane(Pose{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {NAN, 0, 0}}) && !sane(Pose{{1, 0, 0}, {0, 1, 0}, {0, 0, -1}, {}}));
}

// One button, seen by the web socket, by an action, or by both
static void two_sources() {
    using btn::Button;
    struct Ev {
        double t;
        bool web, down;
    };
    // How often a double press fires for these events; both: the web socket is connected
    auto fires = [](std::initializer_list<Ev> evs, bool live) {
        Button b;
        DoublePress d;
        int n = 0;
        auto next = evs.begin();
        bool act = false;
        for (double t = 0; t < 4; t += 0.01) {
            for (; next != evs.end() && next->t <= t; ++next) {
                if (next->web) b.on_web(next->down, t), n += d.update(b.down(), t);
                else act = next->down;
            }
            if (!live) b.web_gone();
            b.on_action(act, live, t);
            n += d.update(b.down(), t);
        }
        return n;
    };
    CHECK(fires({{1, true, true}, {1.1, true, false}, {1.2, true, true}, {1.3, true, false}}, true) == 1);
    CHECK(fires({{1, false, true}, {1.1, false, false}, {1.2, false, true}, {1.3, false, false}}, false) == 1);
    for (double lag = -0.12; lag <= 0.121; lag += 0.02) {  // the action earlier or later than the web socket
        if (std::fabs(lag) < 0.001) continue;
        const double a = 1 + std::max(0.0, -lag), b = a + lag;
        if (b > a) {
            CHECK(fires({{a, true, true}, {b, false, true}, {b + 0.13, true, false}, {b + 0.14, false, false}}, true) == 0);
            CHECK(fires({{1, true, true}, {1.05, true, false}, {1.2, false, true}, {1.25, false, false}}, true) == 0);  // one press, one source late
        } else {
            CHECK(fires({{b, false, true}, {a, true, true}, {a + 0.13, false, false}, {a + 0.14, true, false}}, true) == 0);
            CHECK(fires({{1, false, true}, {1.05, false, false}, {1.2, true, true}, {1.25, true, false}}, true) == 0);
        }
    }
    // Connected, but it never reports this button: after the first press the action counts
    CHECK(fires({{1, false, true}, {1.1, false, false}, {2, false, true}, {2.1, false, false}, {2.2, false, true}, {2.3, false, false}}, true) == 1);
    Button b;
    b.on_web(true, 1);
    b.web_gone();
    CHECK(!b.down());  // nothing stays pressed when the connection breaks
    b.on_action(true, false, 2);
    CHECK(b.down() && b.from == Button::ACTION);
}

// The stick of the holding hand, seen by the web socket, by SteamVR's laser, or by both
static void two_sticks() {
    using btn::Stick;
    struct Way {
        bool web, laser;         // which of them sees the stick
        double told = 0.5;       // the web socket's first word about it; 9: never
        double every = 0.011;    // seconds between two scroll events
    };
    // How far the window goes when the stick is pushed by y from 1 s to 2 s, with a loop every dt seconds
    auto goes = [](Way w, float y, double dt, Stick::From *from = nullptr) {
        Stick s;
        Stick::Web web;
        Grab g;
        g.on = true, g.dist = 1;
        double sent = 1;
        for (double t = 0.5 + dt; t < 2.5; t += dt) {
            const bool pushed = t >= 1 && t < 2;
            if (w.told < 9 && web.at < 0) web = {0, w.told};
            if (w.web && web.y != (pushed ? y : 0)) web = {pushed ? y : 0, t};
            for (; w.laser && pushed && sent <= t; sent += w.every) s.scroll(y / 5);
            float step = (float)dt;
            const float push = s.update(web, step, t);
            if (push != 0) g.stick(push, step);
        }
        if (from) *from = s.from;
        return g.dist;
    };
    Stick::From from;
    for (double dt : {0.011, 0.033})
        for (float y : {1.0f, -0.5f}) {
            const float once = std::exp((std::fabs(y) > 0.9f ? 1.0f : -0.5f) * 1.2f);
            CHECK(near(goes({true, false}, y, dt, &from), once, 0.05f) && from == Stick::WEB);
            CHECK(near(goes({true, true}, y, dt, &from), once, 0.05f) && from == Stick::WEB);  // never both at once
            CHECK(near(goes({true, false, 9}, y, dt, &from), once, 0.05f) && from == Stick::WEB);
        }
    for (double told : {0.5, 9.0})  // the web socket is deaf for the stick, or knows nothing of it
        for (double every : {0.011, 0.02, 0.05}) {
            const double late = told < 9 ? Stick::LATE : 0;
            CHECK(near(goes({false, true, told, every}, 1, 0.011, &from), (float)std::exp((1 - late) * 1.2), 0.2f) && from == Stick::SCROLL);
        }
    CHECK(goes({false, false}, 1, 0.011, &from) == 1 && from == Stick::NONE);
    CHECK(goes({true, false}, 0.1f, 0.011, &from) == 1 && from == Stick::NONE);  // a stick at rest is never exactly 0
    CHECK(near(goes({true, false}, 0.2f, 0.011), std::exp(Stick::LEAST * 1.2f), 0.02f));
    // Pushed sideways: SteamVR scrolls up or down for that as well, the web socket knows better
    Stick side;
    for (double t = 1; t < 3; t += 0.011) {
        float dt = 0.011f;
        side.scroll(-0.2f);
        CHECK(side.update({0.05f, 0.98}, dt, t) == 0);
    }
    CHECK(btn::stick_name("frame_controller") == "thumbstick" && btn::stick_name("oculus_touch") == "joystick" && btn::stick_name("fht_hand").empty() && btn::stick_name("gamepad").empty());
}

static void button_names() {
    CHECK(btn::input_name("frame_controller", 0, btn::SHOW, "dpad_down") == "dpad_down" && btn::input_name("frame_controller", 1, btn::SHOW, "dpad_down").empty());
    CHECK(btn::input_name("fht_hand", 0, btn::SHOW, "dpad_up") == "ring_pinch");  // the setting is for the Frame's controller
    CHECK(btn::input_name("fht_hand", 1, btn::GRAB, "") == "grip" && btn::input_name("ft_pointer", 1, btn::GRAB, "").empty() && btn::input_name("gamepad", 0, btn::GRAB, "").empty());
    char dir[] = "/tmp/fc-manifest-XXXXXX";
    CHECK(mkdtemp(dir) != nullptr);
    const std::string path = btn::write_manifest(dir, "dpad_up");
    auto parse = [](const std::string &file) {
        json::Value v;
        std::string text;
        if (FILE *f = fopen(file.c_str(), "r")) {
            char b[4096];
            for (size_t n; (n = fread(b, 1, sizeof b, f)) > 0;) text.append(b, n);
            fclose(f);
        }
        CHECK(json::parse(text, v));
        return v;
    };
    const json::Value m = parse(path);
    const json::Value *list = m.get("default_bindings"), *actions = m.get("actions");
    CHECK(list && list->items.size() == 5 && actions && actions->items.size() == 5);
    if (!list || !actions) return;
    for (const json::Value &d : list->items) {
        const json::Value b = parse(std::string(dir) + "/" + d.text("binding_url"));
        CHECK(b.text("controller_type") == d.text("controller_type"));
        const json::Value *all = b.get("bindings"), *set = all ? all->get("/actions/framecord") : nullptr, *src = set ? set->get("sources") : nullptr, *poses = set ? set->get("poses") : nullptr;
        CHECK(src && poses && poses->items.size() == 2 && src->items.size() == (d.text("controller_type") == "ft_pointer" ? 0u : 3u));
        for (const json::Value *l : {src, poses})  // every output is an action of the manifest
            for (size_t i = 0; l && i < l->items.size(); i++) {
                const json::Value *in = l->items[i].get("inputs"), *click = in ? in->get("click") : nullptr;
                const std::string out = click ? click->text("output") : l->items[i].text("output");
                bool found = false;
                for (const json::Value &a : actions->items) found |= a.text("name") == out;
                CHECK(found);
            }
        remove((std::string(dir) + "/" + d.text("binding_url")).c_str());
    }
    remove(path.c_str()), rmdir(dir);
    CHECK(btn::write_manifest("/nonexistent", "dpad_down").empty());
    const std::string file = std::string("/tmp/fc-settings-") + std::to_string(getpid());
    for (const auto &c : {std::pair<const char *, const char *>{"dpad_up", "dpad_up"}, {"x\"},{", "dpad_down"}, {"", "dpad_down"}}) {
        if (FILE *f = fopen(file.c_str(), "w")) fprintf(f, "width = 1.2\nbutton = %s\n", c.first), fclose(f);
        Settings s;
        s.load(file);
        CHECK(s.button == c.second && near(s.width, 1.2f));
        CHECK(s.save(file));
        Settings again;
        again.load(file);
        CHECK(again.button == s.button);
    }
    remove(file.c_str());
}

static void reading_json() {
    json::Value v;
    CHECK(json::parse(R"( {"type":"update_component_states","device":"/user/hand/left","components":{"/input/a/click":true,"/input/x/value":0.5,"n":-1e2},"l":[1,"two",null,{}]} )", v));
    CHECK(v.text("device") == "/user/hand/left" && v.get("components")->get("/input/a/click")->num == 1 && near((float)v.get("components")->get("/input/x/value")->num, 0.5f));
    CHECK(v.get("components")->get("n")->num == -100 && v.get("l")->items.size() == 4 && v.get("l")->items[1].str == "two" && !v.get("nothing"));
    json::Value q;
    CHECK(json::parse(R"("a\"b\\c\u00e9\n")", q) && q.str == "a\"b\\c?\n");
    for (const char *bad : {"", "{", "}", "[1,", "{\"a\"}", "{\"a\":}", "{a:1}", "\"x", "\"\\", "\"\\u12", "tru", "1 2", "[1]]", "-", "+1", "nul"}) {
        json::Value b;
        CHECK(!json::parse(bad, b));
    }
    json::Value deep;
    CHECK(!json::parse(std::string(100000, '['), deep) && !json::parse(std::string(100000, '{'), deep));
    // whatever comes: no crash (run with -fsanitize=address,undefined it says more)
    std::mt19937 r(7);
    const std::string good = R"({"a":[1,2.5e3,"x\u0041y",{"b":true}],"c":null,"d":{"e":"f"}})";
    for (int i = 0; i < 20000; i++) {
        std::string t = good;
        for (int k = 0; k < 1 + i % 4; k++) t[r() % t.size()] = (char)(r() % 256);
        t.resize(r() % (t.size() + 1));
        json::Value any;
        json::parse(t, any);
    }
    CHECK(true);
}

static void drawing(const char *dir) {
    struct { const char *name; strips::Layout l; int w; } all[] = {
        {"tab", strips::tab_layout(true), 640}, {"window", strips::window_layout(), 512}, {"wrist", strips::wrist_layout(), 256}, {"confirm", strips::confirm_layout(), 896}};
    for (auto &a : all) {
        CHECK(strips::width(a.l) == a.w);
        for (const strips::Item &i : a.l) CHECK(strips::hit(a.l, strips::center_x(a.l, i.id), 48) == (i.id == strips::ASK ? strips::NONE : i.id));
        CHECK(strips::hit(a.l, 3, 48) == strips::NONE && strips::hit(a.l, 64, 3) == strips::NONE && strips::hit(a.l, (float)a.w + 5, 48) == strips::NONE);
        for (int k = 0; k < 2; k++) {
            strips::State s;
            s.muted = s.in_call = s.window_open = s.pinned = s.blocked = s.locked = k;
            for (const strips::Item &i : a.l) {  // every label exists and fits its button
                bool found = i.id == strips::CLOSE;  // has no label
                for (const labels::Label &b : labels::ALL) found |= !strcmp(b.text, strips::label(i.id, s)) && b.w <= i.cells * strips::CELL - 2 * strips::PAD;
                CHECK(found);
            }
            strips::Canvas c(a.w, strips::H);
            strips::render(c, a.l, s, strips::NONE, strips::NONE);
            CHECK(c.px[3] == 0 && c.px[((size_t)48 * a.w + 4) * 4 + 3] == 255);  // round corners are see-through
            if (!dir) continue;
            FILE *f = fopen((std::string(dir) + "/" + a.name + (k ? "-on" : "") + ".pam").c_str(), "wb");
            fprintf(f, "P7\nWIDTH %d\nHEIGHT %d\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n", a.w, strips::H);
            for (size_t i = 0; i < c.px.size(); i += 4) {
                const uint8_t rgba[4] = {c.px[i + 2], c.px[i + 1], c.px[i], c.px[i + 3]};
                fwrite(rgba, 1, 4, f);
            }
            fclose(f);
        }
    }
    for (int k = 0; k < 8; k++) {
        const bool right = k & 1, bottom = k & 2, hot = k & 4;
        strips::Canvas c(strips::CORNER, strips::CORNER);
        strips::render_corner(c, right, bottom, hot);
        auto alpha = [&](int x, int y) { return c.px[((size_t)y * c.w + x) * 4 + 3]; };
        const int x = right ? 114 : 14, y = bottom ? 114 : 14;
        CHECK(alpha(x, 64 - (bottom ? 20 : -20)) == 255 && alpha(64 - (right ? 20 : -20), y) == 255 && alpha(64, 64) == 0 && alpha(x, y) == 0);
        if (!dir || k % 4 != 3) continue;
        FILE *f = fopen((std::string(dir) + (hot ? "/corner-on.pam" : "/corner.pam")).c_str(), "wb");
        fprintf(f, "P7\nWIDTH %d\nHEIGHT %d\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n", c.w, c.h);
        for (size_t i = 0; i < c.px.size(); i += 4) {
            const uint8_t rgba[4] = {c.px[i + 2], c.px[i + 1], c.px[i], c.px[i + 3]};
            fwrite(rgba, 1, 4, f);
        }
        fclose(f);
    }
    for (int hot = 0; hot < 2; hot++) {  // the frame a hand takes the window by: see-through over the picture and outside the line
        strips::Canvas c(strips::FRAME, 347);
        const float band = 35.3f;  // the window ends here
        strips::render_frame(c, band, hot);
        auto at = [&](int x, int y) { return &c.px[((size_t)y * c.w + x) * 4]; };
        for (const auto &p : {std::pair<int, int>{25, 173}, {486, 173}, {256, 25}, {256, 321}})
            CHECK(at(p.first, p.second)[3] == 255 && at(p.first, p.second)[2] == (hot ? 0xFF : (strips::TEXT >> 16 & 0xFF)));
        for (const auto &p : {std::pair<int, int>{36, 173}, {475, 173}, {256, 36}, {256, 310}, {256, 173}, {2, 173}, {2, 2}, {256, 344}}) CHECK(at(p.first, p.second)[3] == 0);
        if (!dir) continue;
        FILE *f = fopen((std::string(dir) + (hot ? "/frame-on.pam" : "/frame.pam")).c_str(), "wb");
        fprintf(f, "P7\nWIDTH %d\nHEIGHT %d\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n", c.w, c.h);
        for (size_t i = 0; i < c.px.size(); i += 4) {
            const uint8_t rgba[4] = {c.px[i + 2], c.px[i + 1], c.px[i], c.px[i + 3]};
            fwrite(rgba, 1, 4, f);
        }
        fclose(f);
    }
}

// The menu tab's picture is the app's icon (app/assets/frame-cord.svg): clear corners, the white speech bubble, the
// dark visor with its two turquoise eyes. Colours are BGRA and may be off by the reduction to 64 of them.
static void tab_picture() {
    const std::vector<uint8_t> px = thumbnail::pixels();
    CHECK(px.size() == (size_t)thumbnail::SIZE * thumbnail::SIZE * 4);
    if (px.size() != (size_t)256 * 256 * 4) return;
    auto is = [&](int x, int y, int r, int g, int b) {
        const uint8_t *p = &px[((size_t)y * 256 + x) * 4];
        return std::abs(p[0] - b) < 12 && std::abs(p[1] - g) < 12 && std::abs(p[2] - r) < 12 && p[3] > 240;
    };
    CHECK(px[3] == 0 && px[px.size() - 1] == 0);
    CHECK(is(128, 75, 255, 255, 255));  // bubble
    CHECK(is(80, 126, 35, 48, 122));    // visor
    CHECK(is(100, 126, 63, 224, 208) && is(156, 126, 63, 224, 208));  // eyes
}

int main(int argc, char **argv) {
    geometry();
    aiming();
    moving();
    carrying();
    walking();
    turning();
    swinging();
    easing();
    returning();
    losing();
    overhead();
    looking_up();
    reaching();
    resting();
    shaking();
    in_a_game();
    pausing();
    seeing();
    opening();
    resizing();
    pushing();
    opening_and_closing();
    quitting();
    unlocking();
    moving_room();
    two_sources();
    two_sticks();
    button_names();
    tab_picture();
    reading_json();
    drawing(argc > 1 ? argv[1] : nullptr);
    printf("%s  window: %d of %d checks passed\n", failed ? "FAIL" : "PASS", passed, passed + failed);
    return failed ? 1 : 0;
}
