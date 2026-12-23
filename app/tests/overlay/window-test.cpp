// Tests for the floating window's rules (app/fc-overlay/src/window.hpp) and its button strips (strips.hpp).
// No SteamVR, no Vulkan. Built and run by app/tests/overlay.sh (part "window").
//   window-test [DIR]    DIR: also write every strip as a PAM picture there (previews)
#include "../../fc-overlay/src/strips.hpp"
#include "../../fc-overlay/src/window.hpp"

#include <initializer_list>
#include <unistd.h>

using namespace fw;

static int failed = 0, passed = 0;
#define CHECK(c) ((c) ? (void)passed++ : (void)(failed++, printf("FAIL  window: line %d: %s\n", __LINE__, #c)))
static bool near(float a, float b, float eps = 1e-3f) { return std::fabs(a - b) < eps; }
static bool near(V3 a, V3 b, float eps = 1e-3f) { return len(a - b) < eps; }
// A laser at p that points at `to`
static Pose aim_at(V3 p, V3 to) { return facing(p, p + (p - to)); }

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
    CHECK(near(wrist_offset().z, {0, 1, 0}) && near(cross(wrist_offset().x, wrist_offset().y), wrist_offset().z));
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
}

int main(int argc, char **argv) {
    geometry();
    aiming();
    moving();
    seeing();
    opening();
    resizing();
    pushing();
    opening_and_closing();
    quitting();
    unlocking();
    drawing(argc > 1 ? argv[1] : nullptr);
    printf("%s  window: %d of %d checks passed\n", failed ? "FAIL" : "PASS", passed, passed + failed);
    return failed ? 1 : 0;
}
