// Mock libopenvr_api.so for testing vr-probe without SteamVR or a headset.
//
// Exports the C entry points the OpenVR header needs and serves fake IVRSystem_026 / IVROverlay_028
// objects. Every interesting call is appended to the file named by $OPENVR_MOCK_LOG (one line each)
// and a fixed event script is replayed:
//   dashboard overlay: OverlayShown, mouse move/down/up on the KEYBOARD area, a smooth scroll;
//   after ShowKeyboardForOverlay: KeyboardCharInput "h" and "i", KeyboardDone, OverlayHidden;
//   then (unless $OPENVR_MOCK_NOQUIT is set) a global VREvent_Quit.
// IVRCompositor serves the Vulkan extension lists ($OPENVR_MOCK_VK_INSTANCE_EXT / $OPENVR_MOCK_VK_DEVICE_EXT,
// space separated, default empty) and IVRSystem::GetOutputDevice (always "none", i.e. 0).
// SetOverlayTexture records type, handle, format and size; $OPENVR_MOCK_TEXTURE_ERROR=<code> makes it return
// that EVROverlayError. A "TOTAL ..." line with the call counts is written at VR_ShutdownInternal.
// $OPENVR_MOCK_INITFAIL=1 makes VR_InitInternal2 fail with VRInitError_Init_NoServerForBackgroundApp.
// $OPENVR_MOCK_NOSERVER=1: SteamVR does not run. A background app gets that same error; any other app type starts the
// server, as openvr.h allows, which is recorded as "SERVER STARTED" (a test failure for everything we ship).
// $OPENVR_MOCK_HANDS=1 (for fc-input-probe): two hand devices with poses, controller types and legacy state, plus an
// IVRInput whose left skeleton curls into a fist (see FakeInput). Without it no tracked device exists and IVRInput is absent.
//
//   With $OPENVR_MOCK_EVENTS also for fc-game-probe: "btn left show 1", "aim left 1", "scene 1234", "actions 0" and
//   "panel down 10 10".
// Scripted input for fc-overlay ($OPENVR_MOCK_EVENTS=<file>): the dashboard overlay then gets no canned
// script. Instead every line appended to that file (after VR_Init) is replayed as an event for it:
//   shown | hidden | move X Y | down X Y [button] | up X Y [button] | scroll DX DY | quit
// X Y are raw OpenVR mouse coordinates (GL space, origin bottom left). IsOverlayVisible follows
// shown/hidden. $OPENVR_MOCK_TEXLOG=1 logs every SetOverlayTexture call ("TEX handle=.. n=.. WxH").
// Phase 2 additions (events mode only):
//   char HEX      VREvent_KeyboardCharInput on the dashboard overlay with the bytes HEX (e.g. 68 = "h", 08 = backspace)
//   kdone         VREvent_KeyboardDone, kclosed: VREvent_KeyboardClosed (overlay), kclosedglobal: VREvent_KeyboardClosed_Global
//   bar move|down|up X Y [button]   the same mouse events for the second overlay "framecord.callbar" (created by fc-overlay)
// ShowKeyboardForOverlay/HideKeyboard are only recorded in events mode (no canned characters).
// GetTransformForOverlayCoordinates answers for a fake dashboard plane (centre 0.3,1.2,-1.5, yawed 20 degrees about Y,
// width/height from SetOverlayWidthInMeters and the mouse scale) with the rotation turned 180 degrees about Y, like the
// "-Z points out of the overlay" convention. $OPENVR_MOCK_XFORM_FAIL=1 makes it return an error ($OPENVR_MOCK_XFORM_FAILS=<n>: only the first n calls), $OPENVR_MOCK_XFORM_UNITS=norm
// makes it treat the coordinates as 0..1 (so that pixel coordinates give nonsense). SetOverlayTransformAbsolute and
// SetOverlayTransformTrackedDeviceRelative log the full matrix (m=...).
// The floating window ($OPENVR_MOCK_WORLD=1, with the events file): a head and two controllers with scripted poses, a
// laser that behaves like SteamVR's, actions and a render model with a tip. Instead of 1 the variable can hold lines that
// apply from the start, with a ; after each. Lines:
//   head X Y Z [YAW [PITCH]] | head lost | head back                 degrees; yaw left, pitch up
//   hand left|right X Y Z TX TY TZ                                  at X Y Z, its tip points at TX TY TZ
//   hand left|right lost | hand left|right back | hand left|right gone
//   wrist left|right X Y Z [ROLL [TURN]]                            the wrist buttons' place X Y Z, held up with the back of
//                                                                   that hand to the head. ROLL degrees about the device's
//                                                                   x (the arm turns), TURN about its z (away from the face)
//   trigger left|right 0|1        presses what the laser is on. SteamVR has one laser: a press with the other hand only moves it.
//   stick DX DY [left|right]      a scroll on what the laser is on, if it asked for smooth scrolling. With a hand: that
//                                 hand's stick, which scrolls only while the laser is that hand's
//   btn left show 1, actions 0|1 as below; tips 0|1: the pose actions; model 0|1: the render models know a tip
//   silent 0|1                    1: SteamVR's actions say nothing while one of our overlays has the laser
//   modeltip DEG                  the render model's tip points DEG degrees beside the pose action's
//   handgrip 0|1                  the render models know a handgrip
//   glitch left|right DEG         that hand's pose action is DEG degrees off once more, then all pose actions are gone
//   type left|right NAME          controller type
//   menu 0|1                      1: the open menu is in front of everything, the laser is on that
//   level N                       EDeviceActivityLevel of the headset
//   scene PID                     the process of the running game (IVRApplications), 0: none
//   zero X Y Z [YAW]              the tracking origin in the room. The devices stay where they are in the real room.
//   stall MS                      the next pose call takes that long; hang MS: the next SetOverlayFlag(.., false) does,
//                                 hangmouse MS: the next SetOverlayInputMethod
//   win|wbar|corner|chip move|down|up X Y [button]                  events for the window's own overlays, sent as they are
// The laser reaches an overlay when it is shown, takes the mouse, and either the dashboard is open or some shown overlay
// has MakeOverlaysInteractiveIfVisible. "LASER on|off" is logged for that flag; "CLICK LOST" when a release finds no laser.
// Mouse coordinates follow OpenVR: GL space, (0,0) at the bottom left, scaled by the mouse scale.
//
// Keyboards (world mode): FindOverlay knows the keys of SteamVR's keyboard and of a replacement. A visible one is a
// target of the laser, 0.8 x 0.32 m, where SetKeyboardTransformAbsolute put it. Lines:
//   kb plain|overlay|never|error|replaced   which call brings one: ShowKeyboard (default), only ShowKeyboardForOverlay,
//                                           neither, ShowKeyboard fails, or SteamVR's is closed at once for a replacement
//   kb takeover HIDE SHOW                   a replacement takes over: SteamVR's is there at once, HIDE ms later it is closed,
//                                           SHOW ms later the replacement is there. One that is asked for meanwhile stays
//   kb busy|stuck                           both calls fail (KeyboardAlreadyInUse); closed at once but still "visible"
//   kbshow                                  SteamVR's keyboard appears: late, or because another program asked for it
//   kbchar QUEUE HEX [foreign]              typed text. QUEUE: global, window or both. foreign: another program's value
//   kbdone QUEUE | kbclosed QUEUE           only the events
//   kbgone                                  the keyboard disappears without an event
//   kbother 0|1                             only the replacement goes or comes, whatever SteamVR's does
// "KEYBOARD steam=0 replacement=1" is logged when one of the two comes or goes.
#include <openvr.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <cmath>
#include <fstream>
#include <sstream>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

using namespace vr;

namespace {

std::recursive_mutex g_mu;
FILE *g_log = nullptr;
bool g_inited = false;
EVRApplicationType g_type = VRApplication_Other;

bool world_mode() { return getenv("OPENVR_MOCK_WORLD") != nullptr; }
bool hands_mode() { return getenv("OPENVR_MOCK_HANDS") != nullptr || world_mode(); }

void rec(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
void rec(const char *fmt, ...) {
    std::lock_guard<std::recursive_mutex> l(g_mu);
    if (!g_log) {
        const char *p = getenv("OPENVR_MOCK_LOG");
        g_log = p ? fopen(p, "a") : nullptr;
        if (!g_log) return;
    }
    va_list ap;
    va_start(ap, fmt);
    vfprintf(g_log, fmt, ap);
    va_end(ap);
    fputc('\n', g_log);
    fflush(g_log);
}

struct Ov {
    std::string key;
    bool dashboard = false;
    std::deque<VREvent_t> events;
};
std::map<VROverlayHandle_t, Ov> g_ov;
VROverlayHandle_t g_next = 0x1000;
std::deque<VREvent_t> g_global;
int g_tex_calls = 0, g_tex_errors = 0, g_clear_calls = 0, g_raw_calls = 0;
int g_quit_delay = -1;  // PollNextEvent calls left before Quit is delivered (-1: not scheduled)

// ---- scripted events from a file ($OPENVR_MOCK_EVENTS)
VROverlayHandle_t g_fc_dash = 0;  // the dashboard overlay that receives them
VROverlayHandle_t g_fc_bar = 0;   // fc-overlay's call bar (events mode)
bool g_fc_visible = false, g_bar_visible = false;
std::map<VROverlayHandle_t, float> g_width;
std::map<VROverlayHandle_t, HmdVector2_t> g_scale;
long g_events_pos = 0;
// fc-game-probe: its test panel, the running game, actions ("left show" etc.) and which hand points at the panel
VROverlayHandle_t g_panel = 0;
uint32_t g_scene = 0;
bool g_actions_active = true, g_aim[2] = {false, false};
std::map<std::string, bool> g_btn;

long file_size(const char *p) {
    std::ifstream f(p, std::ios::binary | std::ios::ate);
    return f ? (long)f.tellg() : 0;
}

std::string mat_str(const HmdMatrix34_t &m) {
    char b[256];
    snprintf(b, sizeof b, "%.4f,%.4f,%.4f,%.4f/%.4f,%.4f,%.4f,%.4f/%.4f,%.4f,%.4f,%.4f", m.m[0][0], m.m[0][1], m.m[0][2], m.m[0][3], m.m[1][0], m.m[1][1], m.m[1][2],
             m.m[1][3], m.m[2][0], m.m[2][1], m.m[2][2], m.m[2][3]);
    return b;
}

// ---- the world of $OPENVR_MOCK_WORLD
struct Mat {  // axes in columns, like HmdMatrix34_t
    float m[3][4] = {{1, 0, 0, 0}, {0, 1, 0, 0}, {0, 0, 1, 0}};
};
Mat operator*(const Mat &a, const Mat &b) {
    Mat r;
    for (int i = 0; i < 3; i++)
        for (int j = 0; j < 4; j++) r.m[i][j] = a.m[i][0] * b.m[0][j] + a.m[i][1] * b.m[1][j] + a.m[i][2] * b.m[2][j] + (j == 3 ? a.m[i][3] : 0);
    return r;
}
Mat inv(const Mat &a) {
    Mat r;
    for (int i = 0; i < 3; i++) {
        for (int j = 0; j < 3; j++) r.m[i][j] = a.m[j][i];
        r.m[i][3] = -(a.m[0][i] * a.m[0][3] + a.m[1][i] * a.m[1][3] + a.m[2][i] * a.m[2][3]);
    }
    return r;
}
HmdMatrix34_t hmd(const Mat &a) {
    HmdMatrix34_t r;
    memcpy(r.m, a.m, sizeof r.m);
    return r;
}
Mat turned(float x, float y, float z, float yaw, float pitch) {
    const float a = yaw * 0.01745329f, b = pitch * 0.01745329f, ca = std::cos(a), sa = std::sin(a), cb = std::cos(b), sb = std::sin(b);
    return {{{ca, sa * sb, sa * cb, x}, {0, cb, -sb, y}, {-sa, ca * sb, ca * cb, z}}};
}
struct World {
    Mat dev[3], zero, zero0;            // device poses as the script says them, in the room of the start; the origin now and at the start
    bool valid[3] = {true, true, true}, there[3] = {true, true, true};
    std::string type[3] = {"", "frame_controller", "frame_controller"};
    bool tips = true, model = true, handgrip = true, menu = false, silent = false;
    float modeltip = 0, glitch[3] = {};
    int level = k_EDeviceActivityLevel_UserInteraction, laser = 1;  // laser: the hand that has it
    std::atomic<int> stall{0}, hang{0}, hangmouse{0};
    VROverlayHandle_t on = 0, pressed = 0;
    float x = -1, y = -1;
    Mat room(int i) const { return zero * inv(zero0) * dev[i]; }  // in today's numbers
} g_world;
// The tip sits a bit in front of the controller and looks down by 40 degrees, so aiming with the device's own axis misses
const Mat TIP = turned(0, -0.02f, -0.06f, 0, -40);
// Where a hand holds the controller: behind and below the device's own point
const Mat GRIP = turned(0, -0.03f, 0.06f, 0, -20);
struct Place {
    bool shown = false, interactive = false, takes_mouse = false, in_dashboard = false, scrolls = false;
    int device = -1;  // attached to it
    Mat at;
};
std::map<VROverlayHandle_t, Place> g_place;
const char *const KB_KEYS[] = {"valve.steam.gamepadui.keyboard", "system.keyboard", "valve.steam.keyboard", "org.framekeyboard.panel"};
constexpr VROverlayHandle_t KB = 0x9000;  // fixed handles, so that the numbers of everybody else stay
constexpr int KB_STEAM = 0, KB_OTHER = 3;
struct Keyboard {
    std::string mode = "plain";
    bool visible[4] = {};
    uint64_t user = 0;
    Mat at = {{{1, 0, 0, 0}, {0, 1, 0, 0}, {0, 0, 1, -1}}};
    int hide = 0, show = 0;                       // takeover: ms after since
    std::chrono::steady_clock::time_point since;
    bool hides = false, shows = false;            // takeover: still to come
} g_kb;
VREvent_t ev(EVREventType t);
VREvent_t mouse(EVREventType t, float x, float y, uint32_t button);
bool laser_flag() {
    for (const auto &p : g_place)
        if (p.second.shown && p.second.interactive) return true;
    return false;
}
bool actions_heard() { return g_actions_active && !(g_world.silent && laser_flag()); }
bool laser_works() {
    if (g_fc_visible) return true;
    for (const auto &p : g_place)
        if (p.second.shown && p.second.interactive) return true;
    return false;
}
void send(VROverlayHandle_t h, VREvent_t e) {
    e.trackedDeviceIndex = 1 + (TrackedDeviceIndex_t)g_world.laser;
    g_ov[h].events.push_back(e);
}
// What the laser is on: the nearest overlay. Sends enter, move and leave.
void laser() {
    VROverlayHandle_t best = 0;
    float near = 9, bx = 0, by = 0;
    const int s = g_world.laser;
    if (laser_works() && !g_world.menu && g_world.valid[1 + s] && g_world.there[1 + s]) {
        const Mat ray = g_world.room(1 + s) * TIP;
        for (const auto &p : g_place) {
            const Place &o = p.second;
            if (!o.shown || !o.takes_mouse || (g_fc_visible && !o.in_dashboard && !o.interactive)) continue;
            const Mat q = inv(o.device >= 0 ? g_world.room(o.device) * o.at : o.at) * ray;  // the ray seen from the overlay
            if (q.m[2][2] < 0.01f || q.m[2][3] < 0) continue;                               // from behind or away
            const float d = q.m[2][3] / q.m[2][2], x = q.m[0][3] - q.m[0][2] * d, y = q.m[1][3] - q.m[1][2] * d;
            const float w = g_width[p.first], h = w * g_scale[p.first].v[1] / g_scale[p.first].v[0];
            if (std::fabs(x) > w / 2 || std::fabs(y) > h / 2 || d > near) continue;
            best = p.first, near = d, bx = (x / w + 0.5f) * g_scale[p.first].v[0], by = (y / h + 0.5f) * g_scale[p.first].v[1];
        }
    }
    if (best != g_world.on) {
        if (g_world.on) send(g_world.on, ev(VREvent_MouseLeave));
        if (best) send(best, ev(VREvent_MouseEnter));
        g_world.on = best, g_world.x = -1;
    }
    if (best && std::fabs(bx - g_world.x) + std::fabs(by - g_world.y) > 0.5f) send(best, mouse(VREvent_MouseMove, g_world.x = bx, g_world.y = by, 0));
}
void keyboard_visible(int i, bool on) {
    const bool changed = g_kb.visible[i] != on;
    g_kb.visible[i] = on;
    if (changed) rec("KEYBOARD steam=%d replacement=%d", g_kb.visible[KB_STEAM], g_kb.visible[KB_OTHER]);
    Place &p = g_place[KB + i];
    p.shown = p.takes_mouse = on, p.at = g_kb.at;
    g_width[KB + i] = 0.8f;
    g_scale[KB + i] = {{1000, 400}};
    g_ov[KB + i].key = KB_KEYS[i];
}
void keyboard_event(const std::string &queue, VREvent_t e) {
    if (queue != "window") g_global.push_back(e);
    if (queue != "global")
        for (auto &q : g_ov)
            if (q.second.key == "framecord.window") q.second.events.push_back(e);
}
VREvent_t keyboard_ev(EVREventType t, uint64_t user, const std::string &hex = "") {
    VREvent_t e = ev(t);
    memset(&e.data, 0, sizeof(VREvent_Keyboard_t));
    e.data.keyboard.uUserValue = user;
    for (size_t i = 0; i < 7 && i * 2 + 1 < hex.size(); i++) e.data.keyboard.cNewInput[i] = (char)std::stoi(hex.substr(i * 2, 2), nullptr, 16);
    return e;
}
// What the replacement has to do by now. Called wherever somebody looks at the keyboards.
void keyboard_tick() {
    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - g_kb.since).count();
    if (g_kb.hides && ms >= g_kb.hide) {
        g_kb.hides = false;
        keyboard_visible(KB_STEAM, false);
        keyboard_event("global", keyboard_ev(VREvent_KeyboardClosed, g_kb.user));
    }
    if (g_kb.shows && ms >= g_kb.show) g_kb.shows = false, keyboard_visible(KB_OTHER, true);
}
// A call that asks for a keyboard. overlay: ShowKeyboardForOverlay.
EVROverlayError keyboard_asked(bool overlay, uint64_t user) {
    const std::string &m = g_kb.mode;
    keyboard_tick();
    g_kb.user = user;
    if (m == "takeover" && !overlay) {
        if (!g_kb.shows && !g_kb.visible[KB_OTHER]) g_kb.hides = g_kb.shows = true, g_kb.since = std::chrono::steady_clock::now();
        keyboard_visible(KB_STEAM, true);
        g_global.push_back(ev(VREvent_KeyboardOpened_Global));
        return laser(), VROverlayError_None;
    }
    if (m == "busy" || (!overlay && m == "error")) return VROverlayError_KeyboardAlreadyInUse;
    if (overlay ? m == "overlay" || m == "error" : m == "plain") {
        keyboard_visible(KB_STEAM, true);
        g_global.push_back(ev(VREvent_KeyboardOpened_Global));
    } else if (!overlay && m == "stuck") {
        keyboard_visible(KB_STEAM, true);
    } else if (!overlay && m == "replaced") {
        g_global.push_back(ev(VREvent_KeyboardOpened_Global));
        keyboard_event("global", keyboard_ev(VREvent_KeyboardClosed, user));
        keyboard_visible(KB_OTHER, true);
    }
    laser();
    return VROverlayError_None;
}

void press(int s, bool down) {
    if (down && s != g_world.laser && laser_works()) {
        g_world.laser = s;
        return laser();
    }
    laser();
    if (s != g_world.laser) return;
    if (down) {
        g_world.pressed = g_world.on;
        if (g_world.on) send(g_world.on, mouse(VREvent_MouseButtonDown, g_world.x, g_world.y, 1));
    } else if (g_world.pressed) {
        if (laser_works()) send(g_world.pressed, mouse(VREvent_MouseButtonUp, g_world.x, g_world.y, 1));
        else rec("CLICK LOST");
        g_world.pressed = 0;
    }
}
// One line of the script. False: it is not one of these.
bool world_line(const std::string &line) {
    std::istringstream is(line);
    std::string c, a;
    is >> c;
    std::lock_guard<std::recursive_mutex> l(g_mu);
    if (c == "head" || c == "hand" || c == "wrist") {
        int d = 0;
        if (c != "head") is >> a, d = a == "right" ? 2 : 1;
        const auto at = is.tellg();
        if (is >> a && (a == "lost" || a == "back" || a == "gone")) {
            g_world.valid[d] = a == "back", g_world.there[d] = a != "gone";
            if (a != "lost") {
                VREvent_t e = ev(a == "gone" ? VREvent_TrackedDeviceDeactivated : VREvent_TrackedDeviceActivated);
                e.trackedDeviceIndex = (TrackedDeviceIndex_t)d;
                g_global.push_back(e);
            }
            return laser(), true;
        }
        is.clear(), is.seekg(at);
        float x = 0, y = 0, z = 0, tx = 0, ty = 0, tz = 0;
        is >> x >> y >> z;
        if (c == "head") {
            is >> tx >> ty;
            g_world.dev[0] = turned(x, y, z, tx, ty);
        } else if (c == "wrist") {  // the back of the hand (-x left, +x right) toward the eyes, z (the arm) down
            const Mat h = g_world.dev[0];
            float roll = 0, turn = 0;
            is >> roll >> turn;
            const float side = d == 2 ? 1.0f : -1.0f;
            const float to[3] = {h.m[0][3] - x, h.m[1][3] - y, h.m[2][3] - z};
            const float n = std::sqrt(to[0] * to[0] + to[1] * to[1] + to[2] * to[2]);
            Mat m;
            for (int i = 0; i < 3; i++) m.m[i][0] = side * to[i] / n;
            const float down = -m.m[1][0];  // z: straight down, made square to x
            float zz[3] = {-down * m.m[0][0], -1 - down * m.m[1][0], -down * m.m[2][0]};
            const float zn = std::sqrt(zz[0] * zz[0] + zz[1] * zz[1] + zz[2] * zz[2]);
            for (int i = 0; i < 3; i++) m.m[i][2] = zz[i] / zn;
            for (int i = 0; i < 3; i++) m.m[i][1] = m.m[(i + 1) % 3][2] * m.m[(i + 2) % 3][0] - m.m[(i + 2) % 3][2] * m.m[(i + 1) % 3][0];
            const float r = roll * 0.01745329f, t = turn * 0.01745329f;
            const Mat rx = {{{1, 0, 0, 0}, {0, std::cos(r), -std::sin(r), 0}, {0, std::sin(r), std::cos(r), 0}}};
            const Mat rz = {{{std::cos(t), -std::sin(t), 0, 0}, {std::sin(t), std::cos(t), 0, 0}, {0, 0, 1, 0}}};
            m = m * rx * rz;
            // the buttons sit 6 cm out from the back of the hand and 3 cm toward the arm, from the handgrip if known, else
            // from where the grip of the Frame's controller is
            const bool frame = g_world.type[d] == "frame_controller";
            const float at[3] = {side * 0.06f, g_world.handgrip ? GRIP.m[1][3] : frame ? 0.01f : 0, (g_world.handgrip ? GRIP.m[2][3] : frame ? 0.08f : 0) + 0.03f};
            for (int i = 0; i < 3; i++) m.m[i][3] = (i == 0 ? x : i == 1 ? y : z) - m.m[i][0] * at[0] - m.m[i][1] * at[1] - m.m[i][2] * at[2];
            g_world.dev[d] = m;
        } else {
            is >> tx >> ty >> tz;
            const float dx = tx - x, dy = ty - y, dz = tz - z;
            const Mat tip = turned(x, y, z, std::atan2(-dx, -dz) * 57.29578f, std::atan2(dy, std::hypot(dx, dz)) * 57.29578f);
            g_world.dev[d] = tip * inv(TIP);
        }
        return laser(), true;
    }
    if (c == "kb") return is >> g_kb.mode >> g_kb.hide >> g_kb.show, true;
    if (c == "kbchar" && is >> a) {
        std::string hex, who;
        is >> hex >> who;
        return keyboard_event(a, keyboard_ev(VREvent_KeyboardCharInput, who == "foreign" ? 7 : g_kb.user, hex)), true;
    }
    if ((c == "kbdone" || c == "kbclosed") && is >> a)
        return keyboard_event(a, keyboard_ev(c == "kbdone" ? VREvent_KeyboardDone : VREvent_KeyboardClosed, g_kb.user)), true;
    if (c == "kbshow") return keyboard_visible(KB_STEAM, true), laser(), true;
    if (c == "kbother") return is >> a, keyboard_visible(KB_OTHER, a == "1"), laser(), true;
    if (c == "kbgone") {
        for (int i = 0; i < 4; i++) keyboard_visible(i, false);
        return laser(), true;
    }
    int v = 0;
    if (c == "trigger" && is >> a >> v) return press(a == "right", v), true;
    if (c == "stick") {
        VREvent_t e = ev(VREvent_ScrollSmooth);
        is >> e.data.scroll.xdelta >> e.data.scroll.ydelta;
        const bool mine = !(is >> a) || (a == "right") == g_world.laser;
        if (mine && g_world.on && laser_works() && g_place[g_world.on].scrolls) send(g_world.on, e);
        return true;
    }
    if (c == "tips") return is >> g_world.tips, true;
    if (c == "actions") return is >> g_actions_active, true;
    if (c == "model") return is >> g_world.model, true;
    if (c == "silent") return is >> g_world.silent, true;
    if (c == "modeltip") return is >> g_world.modeltip, true;
    if (c == "handgrip") return is >> g_world.handgrip, true;
    if (c == "glitch" && is >> a) return is >> g_world.glitch[a == "right" ? 2 : 1], true;
    if (c == "type" && is >> a) return is >> g_world.type[a == "right" ? 2 : 1], true;
    if (c == "menu") return is >> g_world.menu, laser(), true;
    if (c == "level") return is >> g_world.level, true;
    if (c == "stall" && is >> v) return g_world.stall = v, true;
    if (c == "hang" && is >> v) return g_world.hang = v, true;
    if (c == "hangmouse" && is >> v) return g_world.hangmouse = v, true;
    if (c == "zero") {
        float x = 0, y = 0, z = 0, yaw = 0;
        is >> x >> y >> z >> yaw;
        return g_world.zero = turned(x, y, z, yaw, 0), true;
    }
    static const std::map<std::string, std::string> OWN = {{"win", "framecord.window"}, {"wbar", "framecord.windowbar"}, {"corner", "framecord.corner"}, {"chip", "framecord.wrist"}};
    const auto o = OWN.find(c);
    if (o == OWN.end()) return false;
    float x = 0, y = 0;
    unsigned b = 1;
    is >> a >> x >> y;
    if (!(is >> b)) b = 1;
    for (const auto &q : g_ov)
        if (q.second.key == o->second) return send(q.first, mouse(a == "move" ? VREvent_MouseMove : a == "down" ? VREvent_MouseButtonDown : VREvent_MouseButtonUp, x, y, a == "move" ? 0 : b)), true;
    return true;
}
void sleep_once(std::atomic<int> &ms, const char *what) {
    if (const int n = ms.exchange(0)) {
        rec("%s %d ms", what, n);
        std::this_thread::sleep_for(std::chrono::milliseconds(n));
    }
}

VREvent_t ev(EVREventType t);
VREvent_t mouse(EVREventType t, float x, float y, uint32_t button);

void pump_events() {
    const char *path = getenv("OPENVR_MOCK_EVENTS");
    if (!path || (!g_fc_dash && !hands_mode())) return;
    std::ifstream f(path, std::ios::binary);
    if (!f) return;
    f.seekg(g_events_pos);
    std::string line;
    while (std::getline(f, line)) {
        if (f.eof()) break;  // incomplete last line: read it again next time
        g_events_pos = (long)f.tellg();
        std::istringstream is(line);
        std::string c;
        if (!(is >> c)) continue;
        if (world_mode() && world_line(line)) {
            rec("EVENTS script: %s", line.c_str());
            continue;
        }
        bool to_bar = false;
        if (c == "bar") {
            to_bar = true;
            if (!(is >> c)) continue;
        }
        bool to_panel = c == "panel";
        if (to_panel && !(is >> c)) continue;
        if (c == "btn" || c == "aim" || c == "scene" || c == "actions") {  // fc-game-probe
            std::string side, name;
            int v = 0;
            if (c == "btn" && is >> side >> name >> v) g_btn[name + "_" + side] = v;
            else if (c == "aim" && is >> side >> v) g_aim[side == "right"] = v;
            else if (c == "scene" && is >> v) g_scene = (uint32_t)v;
            else if (c == "actions" && is >> v) g_actions_active = v;
            rec("EVENTS script: %s", line.c_str());
            continue;
        }
        float a = 0, b = 0;
        unsigned btn = 1;
        std::string hex;
        if (c == "char") is >> hex;
        else {
            is >> a >> b;
            if (!(is >> btn)) btn = 1;
        }
        std::lock_guard<std::recursive_mutex> l(g_mu);
        if ((to_bar && !g_fc_bar) || (to_panel && !g_panel)) continue;
        auto &q = g_ov[to_bar ? g_fc_bar : to_panel ? g_panel : g_fc_dash].events;
        if (c == "shown") {
            g_fc_visible = true;
            q.push_back(ev(VREvent_OverlayShown));
        } else if (c == "hidden") {
            g_fc_visible = false;
            q.push_back(ev(VREvent_OverlayHidden));
        } else if (c == "move") {
            q.push_back(mouse(VREvent_MouseMove, a, b, 0));
        } else if (c == "down") {
            q.push_back(mouse(VREvent_MouseButtonDown, a, b, btn));
        } else if (c == "up") {
            q.push_back(mouse(VREvent_MouseButtonUp, a, b, btn));
        } else if (c == "scroll") {
            VREvent_t s = ev(VREvent_ScrollSmooth);
            s.data.scroll.xdelta = a;
            s.data.scroll.ydelta = b;
            q.push_back(s);
        } else if (c == "quit") {
            g_global.push_back(ev(VREvent_Quit));
        } else if (c == "char") {
            VREvent_t k = ev(VREvent_KeyboardCharInput);
            size_t n = 0;
            for (size_t i = 0; i + 1 < hex.size() && n < 7; i += 2, n++) k.data.keyboard.cNewInput[n] = (char)std::stoi(hex.substr(i, 2), nullptr, 16);
            q.push_back(k);
        } else if (c == "kdone") {
            q.push_back(ev(VREvent_KeyboardDone));
        } else if (c == "kclosed") {
            q.push_back(ev(VREvent_KeyboardClosed));
        } else if (c == "kclosedglobal") {
            VREvent_t k = ev(VREvent_KeyboardClosed_Global);
            k.data.keyboard.overlayHandle = g_fc_dash;
            g_global.push_back(k);
        }
        rec("EVENTS script: %s", line.c_str());
    }
}

VREvent_t ev(EVREventType t) {
    VREvent_t e;
    memset(&e, 0, sizeof e);
    e.eventType = t;
    return e;
}
VREvent_t mouse(EVREventType t, float x, float y, uint32_t button) {
    VREvent_t e = ev(t);
    e.data.mouse.x = x;
    e.data.mouse.y = y;
    e.data.mouse.button = button;
    return e;
}
VREvent_t chr(const char *s) {
    VREvent_t e = ev(VREvent_KeyboardCharInput);
    strncpy(e.data.keyboard.cNewInput, s, 7);
    return e;
}

class FakeSystem : public IVRSystem {
public:
#include "stubs_system.inc"
    const char *GetRuntimeVersion() override { return "mock-1.0"; }
    EVRInitError SetSDKVersion(uint32_t, uint32_t, uint32_t) override { return VRInitError_None; }
    void GetDeviceToAbsoluteTrackingPose(ETrackingUniverseOrigin o, float, TrackedDevicePose_t *p, uint32_t n) override {
        if (world_mode()) {
            sleep_once(g_world.stall, "STALL");
            std::lock_guard<std::recursive_mutex> l(g_mu);
            for (uint32_t i = 0; i < n; i++) {
                memset(&p[i], 0, sizeof p[i]);
                if (i > 2) continue;
                p[i].bDeviceIsConnected = g_world.there[i], p[i].bPoseIsValid = g_world.there[i] && g_world.valid[i];
                p[i].mDeviceToAbsoluteTracking = hmd(g_world.room((int)i));
            }
            return;
        }
        rec("GetDeviceToAbsoluteTrackingPose origin=%d n=%u", (int)o, n);
        for (uint32_t i = 0; i < n; i++) memset(&p[i], 0, sizeof p[i]);
        if (n == 0) return;
        // HMD 1.6 m up, looking down -Z, 0.5 m to the right
        HmdMatrix34_t m = {{{1, 0, 0, 0.5f}, {0, 1, 0, 1.6f}, {0, 0, 1, 0}}};
        p[0].mDeviceToAbsoluteTracking = m;
        p[0].bPoseIsValid = true;
        p[0].bDeviceIsConnected = true;
        p[0].eTrackingResult = TrackingResult_Running_OK;
        if (hands_mode() && n > 2) {
            // left hand 20 cm in front of the face, right hand 60 cm to the right
            HmdMatrix34_t l = {{{1, 0, 0, 0.5f}, {0, 1, 0, 1.6f}, {0, 0, 1, -0.2f}}};
            HmdMatrix34_t r = {{{1, 0, 0, 1.1f}, {0, 1, 0, 1.6f}, {0, 0, 1, 0}}};
            p[1].mDeviceToAbsoluteTracking = l;
            p[2].mDeviceToAbsoluteTracking = r;
            p[1].bPoseIsValid = p[2].bPoseIsValid = true;
            p[1].bDeviceIsConnected = p[2].bDeviceIsConnected = true;
        }
    }
    bool PollNextEvent(VREvent_t *e, uint32_t) override {
        pump_events();
        std::lock_guard<std::recursive_mutex> l(g_mu);
        if (g_quit_delay > 0 && --g_quit_delay == 0) g_global.push_back(ev(VREvent_Quit));
        if (g_global.empty()) return false;
        *e = g_global.front();
        g_global.pop_front();
        return true;
    }
    EDeviceActivityLevel GetTrackedDeviceActivityLevel(TrackedDeviceIndex_t) override { return (EDeviceActivityLevel)g_world.level; }
    HmdMatrix34_t GetRawZeroPoseToStandingAbsoluteTrackingPose() override {
        if (!world_mode()) return {};
        std::lock_guard<std::recursive_mutex> l(g_mu);
        return hmd(g_world.zero);
    }
    bool IsInputAvailable() override { return g_scene == 0; }
    void AcknowledgeQuit_Exiting() override { rec("AcknowledgeQuit_Exiting"); }
    // Hands mode ($OPENVR_MOCK_HANDS=1): 0 HMD, 1 left hand (type mock_hand), 2 right controller
    // (type mock_controller). Otherwise no device exists, like the generated stubs answered before.
    ETrackedDeviceClass GetTrackedDeviceClass(TrackedDeviceIndex_t i) override {
        if (!hands_mode() || i > 2) return TrackedDeviceClass_Invalid;
        return i == 0 ? TrackedDeviceClass_HMD : TrackedDeviceClass_Controller;
    }
    bool IsTrackedDeviceConnected(TrackedDeviceIndex_t i) override { return hands_mode() && i <= 2 && g_world.there[i]; }
    ETrackedControllerRole GetControllerRoleForTrackedDeviceIndex(TrackedDeviceIndex_t i) override {
        if (!hands_mode()) return TrackedControllerRole_Invalid;
        return i == 1 ? TrackedControllerRole_LeftHand : i == 2 ? TrackedControllerRole_RightHand : TrackedControllerRole_Invalid;
    }
    int32_t GetInt32TrackedDeviceProperty(TrackedDeviceIndex_t i, ETrackedDeviceProperty, ETrackedPropertyError *e) override {
        if (e) *e = TrackedProp_UnknownProperty;
        return 0;
    }
    uint32_t GetStringTrackedDeviceProperty(TrackedDeviceIndex_t i, ETrackedDeviceProperty p, char *v, uint32_t n, ETrackedPropertyError *e) override {
        std::string out;
        if (world_mode() && i <= 2) {
            if (p == Prop_ControllerType_String) out = g_world.type[i];
            else if (p == Prop_RenderModelName_String && i > 0) out = "{mock}controller";
            else if (p == Prop_SerialNumber_String) out = "SECRET-SERIAL";
        } else if (hands_mode() && i <= 2) {
            if (p == Prop_ControllerType_String && i > 0) out = i == 1 ? "mock_hand" : "mock_controller";
            else if (p == Prop_ModelNumber_String) out = i == 0 ? "Mock HMD" : "Mock \"hand\"\nmodel";
            else if (p == Prop_SerialNumber_String) out = "MOCK-" + std::to_string(i);
            else if (p == Prop_InputProfilePath_String && i > 0) out = "{mock}/input/mock_profile.json";
        }
        if (out.empty()) {
            if (e) *e = TrackedProp_UnknownProperty;
            if (n) v[0] = 0;
            return 0;
        }
        if (e) *e = TrackedProp_Success;
        if (n) snprintf(v, n, "%s", out.c_str());
        return (uint32_t)out.size() + 1;
    }
    // right controller: legacy state readable, button 2 pressed during calls 10-14; left hand: not readable
    bool GetControllerState(TrackedDeviceIndex_t i, VRControllerState_t *st, uint32_t) override {
        if (!hands_mode() || i != 2) return false;
        static int calls = 0;
        calls++;
        memset(st, 0, sizeof *st);
        st->unPacketNum = (uint32_t)calls;
        if (calls >= 10 && calls < 15) st->ulButtonPressed = 1ull << 2;
        return true;
    }
    void GetOutputDevice(uint64_t *d, ETextureType t, VkInstance_T *inst) override {
        rec("GetOutputDevice type=%d instance_nonnull=%d", (int)t, inst != nullptr);
        *d = 0;
    }
};

FakeSystem g_sys;

uint32_t copy_str(const char *env, char *buf, uint32_t n) {
    const char *v = getenv(env);
    std::string s = v ? v : "";
    if (buf && n) {
        strncpy(buf, s.c_str(), n - 1);
        buf[n - 1] = 0;
    }
    return s.empty() ? 0 : (uint32_t)s.size() + 1;
}

// IVRInput for hands mode: the left skeleton curls all fingers a bit more on every summary call
// (0.05 per call, so a fist after 20 calls); the right one has no data. Records the manifest it got.
class FakeInput : public IVRInput {
public:
#include "stubs_input.inc"
    int summary_calls = 0, updates = 0;
    EVRInputError SetActionManifestPath(const char *path) override {
        std::ifstream f(path);
        std::stringstream ss;
        ss << f.rdbuf();
        std::string m = ss.str();
        int types = 0;
        for (size_t at = 0; (at = m.find("\"controller_type\"", at)) != std::string::npos; at++) types++;
        rec("SetActionManifestPath readable=%d skeleton=%d default_bindings=%d", f.good() || !m.empty(),
            m.find("\"type\": \"skeleton\"") != std::string::npos, types);
        return VRInputError_None;
    }
    EVRInputError GetActionSetHandle(const char *name, VRActionSetHandle_t *h) override {
        rec("GetActionSetHandle %s", name);
        *h = 100;
        return VRInputError_None;
    }
    EVRInputError GetActionHandle(const char *name, VRActionHandle_t *h) override {
        rec("GetActionHandle %s", name);
        const char *last = strrchr(name, '/');
        if (!strncmp(last, "/skel", 5)) *h = strstr(name, "left") ? 1 : 2;
        else names.push_back(last + 1), *h = 9 + names.size();
        return VRInputError_None;
    }
    std::vector<std::string> names;  // actions of fc-game-probe, handle 10 and up
    EVRInputError GetDigitalActionData(VRActionHandle_t a, InputDigitalActionData_t *d, uint32_t, VRInputValueHandle_t) override {
        *d = {};
        d->bActive = actions_heard();
        d->bState = d->bActive && g_btn[names.at(a - 10)];
        return VRInputError_None;
    }
    // the hand's own pose; ComputeOverlayIntersection tells the hands apart by it
    EVRInputError GetPoseActionDataRelativeToNow(VRActionHandle_t a, ETrackingUniverseOrigin o, float, InputPoseActionData_t *d, uint32_t, VRInputValueHandle_t) override {
        *d = {};
        if (world_mode()) {
            std::lock_guard<std::recursive_mutex> l(g_mu);
            const int i = names.at(a - 10) == "tip_left" ? 1 : 2;
            d->bActive = actions_heard() && g_world.tips && g_world.there[i];
            d->pose.bPoseIsValid = d->bActive && g_world.valid[i];
            d->pose.mDeviceToAbsoluteTracking = hmd(g_world.room(i) * TIP);
            if (g_world.glitch[i] != 0 && d->bActive) {
                d->pose.mDeviceToAbsoluteTracking = hmd(g_world.room(i) * turned(0, -0.02f, -0.06f, g_world.glitch[i], -40));
                g_world.glitch[i] = 0, g_world.tips = false;
            }
            return VRInputError_None;
        }
        TrackedDevicePose_t p[3];
        g_sys.GetDeviceToAbsoluteTrackingPose(o, 0, p, 3);
        d->bActive = g_actions_active;
        d->pose = p[names.at(a - 10) == "tip_left" ? 1 : 2];
        return VRInputError_None;
    }
    EVRInputError UpdateActionState(VRActiveActionSet_t *sets, uint32_t size, uint32_t count) override {
        if (updates++ == 0) rec("UpdateActionState set=%llu size=%u count=%u priority=%d", (unsigned long long)sets[0].ulActionSet, size, count, sets[0].nPriority);
        return size == sizeof(VRActiveActionSet_t) ? VRInputError_None : VRInputError_InvalidParam;
    }
    EVRInputError GetSkeletalSummaryData(VRActionHandle_t a, EVRSummaryType, VRSkeletalSummaryData_t *s) override {
        if (a != 1) return VRInputError_NoData;
        float c = std::fmin(1.0f, 0.05f * (float)++summary_calls);
        for (float &f : s->flFingerCurl) f = c;
        return VRInputError_None;
    }
    EVRInputError GetSkeletalTrackingLevel(VRActionHandle_t a, EVRSkeletalTrackingLevel *l) override {
        if (a != 1) return VRInputError_NoData;
        *l = VRSkeletalTracking_Partial;
        return VRInputError_None;
    }
};
FakeInput g_input;

class FakeApplications : public IVRApplications {
public:
#include "stubs_applications.inc"
    uint32_t GetCurrentSceneProcessId() override { return g_scene; }
};
FakeApplications g_apps;

class FakeModels : public IVRRenderModels {
public:
#include "stubs_models.inc"
    bool GetComponentState(const char *model, const char *component, const VRControllerState_t *, const RenderModel_ControllerMode_State_t *, RenderModel_ComponentState_t *s) override {
        if (!world_mode() || strcmp(model, "{mock}controller")) return false;
        if (g_world.model && !strcmp(component, k_pch_Controller_Component_Tip)) s->mTrackingToComponentLocal = hmd(turned(0, -0.02f, -0.06f, g_world.modeltip, -40));
        else if (g_world.handgrip && !strcmp(component, k_pch_Controller_Component_HandGrip)) s->mTrackingToComponentLocal = hmd(GRIP);
        else return false;
        return true;
    }
};
FakeModels g_models;

class FakeCompositor : public IVRCompositor {
public:
#include "stubs_compositor.inc"
    uint32_t GetVulkanInstanceExtensionsRequired(char *buf, uint32_t n) override {
        rec("GetVulkanInstanceExtensionsRequired size=%u", n);
        return copy_str("OPENVR_MOCK_VK_INSTANCE_EXT", buf, n);
    }
    uint32_t GetVulkanDeviceExtensionsRequired(VkPhysicalDevice_T *phys, char *buf, uint32_t n) override {
        rec("GetVulkanDeviceExtensionsRequired physical_device_nonnull=%d size=%u", phys != nullptr, n);
        return copy_str("OPENVR_MOCK_VK_DEVICE_EXT", buf, n);
    }
    // A game that has shown 9000 pictures, 12 of them late
    void GetCumulativeStats(Compositor_CumulativeStats *s, uint32_t n) override {
        rec("GetCumulativeStats size_ok=%d", n == sizeof *s);
        *s = {};
        s->m_nPid = (uint32_t)getpid();
        s->m_nNumFramePresents = 9000, s->m_nNumDroppedFrames = 12, s->m_nNumReprojectedFrames = 34, s->m_nNumTimedOut = 1, s->m_nNumFrameSubmits = 8950;
        s->m_flSumApplicationCPUTimeMS = 40000.4, s->m_flSumApplicationGPUTimeMS = 60000, s->m_flSumCompositorCPUTimeMS = 9000, s->m_flSumCompositorGPUTimeMS = 18000, s->m_flSumTargetFrameTimes = 99000;
    }
};

class FakeOverlay : public IVROverlay {
public:
#include "stubs_overlay.inc"
    EVROverlayError CreateOverlay(const char *key, const char *name, VROverlayHandle_t *h) override {
        std::lock_guard<std::recursive_mutex> l(g_mu);
        *h = g_next++;
        g_ov[*h].key = key;
        if (getenv("OPENVR_MOCK_EVENTS") && !strcmp(key, "framecord.callbar")) g_fc_bar = *h;
        if (!strcmp(key, "framecord.probe.panel")) g_panel = *h;
        rec("CreateOverlay key=%s name=%s handle=%llu", key, name, (unsigned long long)*h);
        // world overlays only get "shown"
        g_ov[*h].events.push_back(ev(VREvent_OverlayShown));
        return VROverlayError_None;
    }
    EVROverlayError CreateDashboardOverlay(const char *key, const char *name, VROverlayHandle_t *m, VROverlayHandle_t *t) override {
        std::lock_guard<std::recursive_mutex> l(g_mu);
        *m = g_next++;
        *t = g_next++;
        Ov &o = g_ov[*m];
        o.key = key;
        o.dashboard = true;
        rec("CreateDashboardOverlay key=%s name=%s handle=%llu thumbnail=%llu", key, name, (unsigned long long)*m, (unsigned long long)*t);
        if (getenv("OPENVR_MOCK_EVENTS")) {
            g_fc_dash = *m;
            return VROverlayError_None;  // input comes from the events file
        }
        o.events.push_back(ev(VREvent_OverlayShown));
        // KEYBOARD button is around image (640,350) = GL y 450 at 1280x800
        o.events.push_back(mouse(VREvent_MouseMove, 10, 10, 0));
        o.events.push_back(mouse(VREvent_MouseMove, 640, 450, 0));
        o.events.push_back(mouse(VREvent_MouseButtonDown, 640, 450, 1));
        o.events.push_back(mouse(VREvent_MouseButtonUp, 640, 450, 1));
        VREvent_t s = ev(VREvent_ScrollSmooth);
        s.data.scroll.xdelta = 0.25f;
        s.data.scroll.ydelta = -1.5f;
        o.events.push_back(s);
        return VROverlayError_None;
    }
    EVROverlayError DestroyOverlay(VROverlayHandle_t h) override {
        rec("DestroyOverlay handle=%llu", (unsigned long long)h);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayFlag(VROverlayHandle_t h, VROverlayFlags f, bool on) override {
        if (f == VROverlayFlags_MakeOverlaysInteractiveIfVisible && !on) sleep_once(g_world.hang, "HANG");
        std::lock_guard<std::recursive_mutex> l(g_mu);
        rec("SetOverlayFlag handle=%llu flag=%d on=%d", (unsigned long long)h, (int)f, (int)on);
        if (f == VROverlayFlags_VisibleInDashboard) g_place[h].in_dashboard = on;
        if (f == VROverlayFlags_SendVRSmoothScrollEvents) g_place[h].scrolls = on;
        if (f == VROverlayFlags_MakeOverlaysInteractiveIfVisible) {
            g_place[h].interactive = on;
            if (world_mode()) rec("LASER %s %s", on ? "on" : "off", g_ov[h].key.c_str()), laser();
        }
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayWidthInMeters(VROverlayHandle_t h, float w) override {
        g_width[h] = w;
        rec("SetOverlayWidthInMeters handle=%llu width=%.2f", (unsigned long long)h, w);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayInputMethod(VROverlayHandle_t h, VROverlayInputMethod m) override {
        sleep_once(g_world.hangmouse, "HANGMOUSE");
        rec("SetOverlayInputMethod handle=%llu method=%d", (unsigned long long)h, (int)m);
        g_place[h].takes_mouse = m == VROverlayInputMethod_Mouse && h != g_fc_dash;
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayMouseScale(VROverlayHandle_t h, const HmdVector2_t *s) override {
        g_scale[h] = *s;
        rec("SetOverlayMouseScale handle=%llu scale=%.0fx%.0f", (unsigned long long)h, s->v[0], s->v[1]);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayRaw(VROverlayHandle_t h, void *buf, uint32_t w, uint32_t hh, uint32_t bpp) override {
        static std::map<VROverlayHandle_t, int> n;
        g_raw_calls++;
        int c = ++n[h];
        // log the first call per overlay, and a few pixels to check the RGBA order
        if (c == 1) {
            const unsigned char *p = static_cast<const unsigned char *>(buf);
            rec("SetOverlayRaw handle=%llu %ux%u bpp=%u first_pixel=%02x%02x%02x%02x", (unsigned long long)h, w, hh, bpp,
                p[0], p[1], p[2], p[3]);
        }
        if (c % 10 == 0) rec("SetOverlayRaw handle=%llu count=%d", (unsigned long long)h, c);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayTexture(VROverlayHandle_t h, const Texture_t *t) override {
        static std::map<VROverlayHandle_t, int> n;
        int c = ++n[h];
        g_tex_calls++;
        if (c == 1) {
            const VRVulkanTextureData_t *vk = t && t->eType == TextureType_Vulkan ? static_cast<const VRVulkanTextureData_t *>(t->handle) : nullptr;
            rec("SetOverlayTexture handle=%llu type=%d handle_nonnull=%d colorspace=%d", (unsigned long long)h, t ? (int)t->eType : -1,
                t && t->handle != nullptr, t ? (int)t->eColorSpace : -1);
            if (vk)
                rec("SetOverlayTexture handle=%llu vulkan format=%u size=%ux%u samples=%u image_nonnull=%d device_nonnull=%d instance_nonnull=%d queue_nonnull=%d",
                    (unsigned long long)h, vk->m_nFormat, vk->m_nWidth, vk->m_nHeight, vk->m_nSampleCount, vk->m_nImage != 0,
                    vk->m_pDevice != nullptr, vk->m_pInstance != nullptr, vk->m_pQueue != nullptr);
        }
        if (c % 10 == 0) rec("SetOverlayTexture handle=%llu count=%d", (unsigned long long)h, c);
        if (getenv("OPENVR_MOCK_TEXLOG")) {
            const VRVulkanTextureData_t *vk = t && t->eType == TextureType_Vulkan ? static_cast<const VRVulkanTextureData_t *>(t->handle) : nullptr;
            rec("TEX handle=%llu n=%d %ux%u", (unsigned long long)h, c, vk ? vk->m_nWidth : 0, vk ? vk->m_nHeight : 0);
        }
        if (const char *e = getenv("OPENVR_MOCK_TEXTURE_ERROR")) {
            g_tex_errors++;
            return (EVROverlayError)atoi(e);
        }
        return VROverlayError_None;
    }
    EVROverlayError ClearOverlayTexture(VROverlayHandle_t h) override {
        g_clear_calls++;
        rec("ClearOverlayTexture handle=%llu", (unsigned long long)h);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayTransformAbsolute(VROverlayHandle_t h, ETrackingUniverseOrigin o, const HmdMatrix34_t *m) override {
        rec("SetOverlayTransformAbsolute handle=%llu origin=%d pos=%.2f,%.2f,%.2f m=%s", (unsigned long long)h, (int)o,
            m->m[0][3], m->m[1][3], m->m[2][3], mat_str(*m).c_str());
        place(h, -1, *m);
        return VROverlayError_None;
    }
    void place(VROverlayHandle_t h, int device, const HmdMatrix34_t &m) {
        std::lock_guard<std::recursive_mutex> l(g_mu);
        g_place[h].device = device;
        memcpy(g_place[h].at.m, m.m, sizeof m.m);
        if (world_mode()) laser();
    }
    EVROverlayError SetOverlayTransformTrackedDeviceRelative(VROverlayHandle_t h, TrackedDeviceIndex_t d, const HmdMatrix34_t *m) override {
        rec("SetOverlayTransformTrackedDeviceRelative handle=%llu device=%u pos=%.2f,%.2f,%.2f m=%s", (unsigned long long)h, d,
            m->m[0][3], m->m[1][3], m->m[2][3], mat_str(*m).c_str());
        place(h, (int)d, *m);
        return VROverlayError_None;
    }
    void shown(VROverlayHandle_t h, bool on) {
        std::lock_guard<std::recursive_mutex> l(g_mu);
        g_place[h].shown = on && h != g_fc_dash;
        if (world_mode()) laser();
    }
    bool IsHoverTargetOverlay(VROverlayHandle_t h) override { return h == g_world.on; }
    EVROverlayError ShowOverlay(VROverlayHandle_t h) override {
        shown(h, true);
        rec("ShowOverlay handle=%llu", (unsigned long long)h);
        if (h == g_fc_bar) g_bar_visible = true;
        return VROverlayError_None;
    }
    EVROverlayError HideOverlay(VROverlayHandle_t h) override {
        shown(h, false);
        rec("HideOverlay handle=%llu", (unsigned long long)h);
        if (h == g_fc_bar) g_bar_visible = false;
        return VROverlayError_None;
    }
    bool IsOverlayVisible(VROverlayHandle_t h) override {
        std::lock_guard<std::recursive_mutex> l(g_mu);
        if (h >= KB && h < KB + 4) return keyboard_tick(), g_kb.visible[h - KB];
        return (h == g_fc_dash && g_fc_visible) || (h == g_fc_bar && g_bar_visible);
    }
    EVROverlayError FindOverlay(const char *key, VROverlayHandle_t *h) override {
        for (int i = 0; i < 4; i++)
            if (!strcmp(key, KB_KEYS[i])) return *h = KB + i, VROverlayError_None;
        return VROverlayError_UnknownOverlay;
    }
    void SetKeyboardTransformAbsolute(ETrackingUniverseOrigin o, const HmdMatrix34_t *m) override {
        std::lock_guard<std::recursive_mutex> l(g_mu);
        rec("SetKeyboardTransformAbsolute origin=%d m=%s", (int)o, mat_str(*m).c_str());
        memcpy(g_kb.at.m, m->m, sizeof m->m);
        for (int i = 0; i < 4; i++)
            if (g_kb.visible[i]) keyboard_visible(i, true);
        if (world_mode()) laser();
    }
    EVROverlayError ShowKeyboard(EGamepadTextInputMode mode, EGamepadTextInputLineMode line, uint32_t flags, const char *desc, uint32_t max,
                                 const char *text, uint64_t uv) override {
        rec("ShowKeyboard mode=%d line=%d flags=%u desc=%s max=%u text=%s uv=%llu", (int)mode, (int)line, flags, desc ? desc : "", max,
            text ? text : "", (unsigned long long)uv);
        std::lock_guard<std::recursive_mutex> l(g_mu);
        return world_mode() ? keyboard_asked(false, uv) : VROverlayError_None;
    }
    bool IsDashboardVisible() override { return g_fc_visible; }
    bool ComputeOverlayIntersection(VROverlayHandle_t h, const VROverlayIntersectionParams_t *p, VROverlayIntersectionResults_t *r) override {
        *r = {};
        std::lock_guard<std::recursive_mutex> l(g_mu);
        if (h >= KB && h < KB + 4) {
            if (!g_kb.visible[h - KB]) return false;
            const Mat back = inv(g_kb.at);
            float o[3], d[3];
            for (int i = 0; i < 3; i++) {
                o[i] = back.m[i][3], d[i] = 0;
                for (int j = 0; j < 3; j++) o[i] += back.m[i][j] * p->vSource.v[j], d[i] += back.m[i][j] * p->vDirection.v[j];
            }
            if (d[2] > -0.01f) return false;
            const float t = -o[2] / d[2], x = o[0] + d[0] * t, y = o[1] + d[1] * t;
            r->fDistance = t;
            return t > 0 && std::fabs(x) <= 0.4f && std::fabs(y) <= 0.16f;
        }
        r->fDistance = 1;
        return h == g_panel && g_aim[p->vSource.v[0] > 0.8f];  // the right hand is at x 1.1, the left one at 0.5
    }
    EVROverlayError GetTransformForOverlayCoordinates(VROverlayHandle_t h, ETrackingUniverseOrigin o, HmdVector2_t c, HmdMatrix34_t *m) override {
        rec("GetTransformForOverlayCoordinates handle=%llu origin=%d at=%.1f,%.1f", (unsigned long long)h, (int)o, c.v[0], c.v[1]);
        if (getenv("OPENVR_MOCK_XFORM_FAIL")) return VROverlayError_InvalidParameter;
        static int fails_left = getenv("OPENVR_MOCK_XFORM_FAILS") ? atoi(getenv("OPENVR_MOCK_XFORM_FAILS")) : 0;
        if (fails_left > 0) return fails_left--, VROverlayError_InvalidParameter;
        float w = g_width.count(h) ? g_width[h] : 1.0f;
        HmdVector2_t sc = g_scale.count(h) ? g_scale[h] : HmdVector2_t{{1280, 800}};
        float hm = w * sc.v[1] / sc.v[0];
        bool norm = getenv("OPENVR_MOCK_XFORM_UNITS") && !strcmp(getenv("OPENVR_MOCK_XFORM_UNITS"), "norm");
        float xm = norm ? (c.v[0] - 0.5f) * w : (c.v[0] / sc.v[0] - 0.5f) * w;
        float ym = norm ? (c.v[1] - 0.5f) * hm : (c.v[1] / sc.v[1] - 0.5f) * hm;
        const float yaw = 20.0f * 3.14159265f / 180.0f, cs = std::cos(yaw), sn = std::sin(yaw);
        // plane axes: right (cs,0,-sn), up (0,1,0), normal (sn,0,cs); centre 0.3,1.2,-1.5
        float px = 0.3f + cs * xm, py = 1.2f + ym, pz = -1.5f - sn * xm;
        // rotation: the plane's, turned 180 degrees about Y (x and z negated)
        *m = {{{-cs, 0, -sn, px}, {0, 1, 0, py}, {sn, 0, -cs, pz}}};
        return VROverlayError_None;
    }
    bool PollNextOverlayEvent(VROverlayHandle_t h, VREvent_t *e, uint32_t) override {
        if (h == g_fc_dash || h == g_fc_bar) pump_events();
        std::lock_guard<std::recursive_mutex> l(g_mu);
        auto it = g_ov.find(h);
        if (it == g_ov.end() || it->second.events.empty()) return false;
        *e = it->second.events.front();
        it->second.events.pop_front();
        if (e->eventType == VREvent_OverlayHidden && !getenv("OPENVR_MOCK_NOQUIT") && !getenv("OPENVR_MOCK_EVENTS")) g_quit_delay = 15;  // let ~0.5 s of frames go by first
        return true;
    }
    EVROverlayError ShowKeyboardForOverlay(VROverlayHandle_t h, EGamepadTextInputMode mode, EGamepadTextInputLineMode line,
                                           uint32_t flags, const char *desc, uint32_t max, const char *text, uint64_t uv) override {
        rec("ShowKeyboardForOverlay handle=%llu mode=%d line=%d flags=%u desc=%s max=%u text=%s uv=%llu", (unsigned long long)h, (int)mode, (int)line,
            flags, desc ? desc : "", max, text ? text : "", (unsigned long long)uv);
        if (getenv("OPENVR_MOCK_EVENTS")) {  // events mode: only what the script sends
            std::lock_guard<std::recursive_mutex> l(g_mu);
            return world_mode() && uv ? keyboard_asked(true, uv) : VROverlayError_None;
        }
        std::lock_guard<std::recursive_mutex> l(g_mu);
        auto &q = g_ov[h].events;
        q.push_back(chr("h"));
        q.push_back(chr("i"));
        q.push_back(ev(VREvent_KeyboardDone));
        q.push_back(ev(VREvent_OverlayHidden));
        return VROverlayError_None;
    }
    void HideKeyboard() override {
        rec("HideKeyboard");
        std::lock_guard<std::recursive_mutex> l(g_mu);
        g_kb.hides = g_kb.shows = false;
        for (int i = 0; i < 4; i++)
            if (g_kb.visible[i]) {
                keyboard_visible(i, false);
                keyboard_event("global", keyboard_ev(VREvent_KeyboardClosed, g_kb.user));
            }
        if (world_mode()) laser();
    }
};

FakeCompositor g_comp;
FakeOverlay g_overlay;

}  // namespace

VR_INTERFACE uint32_t VR_CALLTYPE VR_InitInternal2(EVRInitError *e, EVRApplicationType t, const char *) {
    rec("VR_InitInternal2 type=%d", (int)t);
    if (getenv("OPENVR_MOCK_INITFAIL")) {
        *e = VRInitError_Init_NoServerForBackgroundApp;
        return 0;
    }
    if (getenv("OPENVR_MOCK_NOSERVER")) {
        if (t == VRApplication_Background) {
            *e = VRInitError_Init_NoServerForBackgroundApp;
            return 0;
        }
        rec("SERVER STARTED by application type %d", (int)t);
    }
    g_type = t;
    g_inited = true;
    g_fc_dash = 0;
    g_fc_visible = false;
    if (const char *ep = getenv("OPENVR_MOCK_EVENTS")) g_events_pos = file_size(ep);  // only events from now on
    if (world_mode() && t != VRApplication_Background) {
        std::istringstream is(getenv("OPENVR_MOCK_WORLD"));
        for (std::string line; std::getline(is, line, ';');) world_line(line);
    }
    *e = VRInitError_None;
    return 42;
}
VR_INTERFACE void VR_CALLTYPE VR_ShutdownInternal() {
    if (g_type == VRApplication_Background) {  // the "does SteamVR run?" check before the real connection
        rec("background check disconnected");
        g_inited = false;
        return;
    }
    rec("VR_ShutdownInternal");
    rec("TOTAL SetOverlayTexture=%d errors=%d ClearOverlayTexture=%d SetOverlayRaw=%d", g_tex_calls, g_tex_errors, g_clear_calls, g_raw_calls);
    g_inited = false;
}
VR_INTERFACE void *VR_CALLTYPE VR_GetGenericInterface(const char *v, EVRInitError *e) {
    *e = VRInitError_None;
    if (!g_inited) {
        *e = VRInitError_Init_NotInitialized;
        return nullptr;
    }
    if (!strcmp(v, IVRSystem_Version)) return &g_sys;
    if (!strcmp(v, IVROverlay_Version)) return &g_overlay;
    if (!strcmp(v, IVRCompositor_Version)) return &g_comp;
    if (!strcmp(v, IVRInput_Version) && hands_mode()) return &g_input;
    if (!strcmp(v, IVRApplications_Version) && hands_mode()) return &g_apps;
    if (!strcmp(v, IVRRenderModels_Version) && hands_mode()) return &g_models;
    *e = VRInitError_Init_InterfaceNotFound;
    return nullptr;
}
VR_INTERFACE bool VR_CALLTYPE VR_IsInterfaceVersionValid(const char *v) {
    return !strcmp(v, IVRSystem_Version) || !strcmp(v, IVROverlay_Version) || !strcmp(v, IVRCompositor_Version);
}
VR_INTERFACE uint32_t VR_CALLTYPE VR_GetInitToken() { return g_inited ? 42 : 0; }
VR_INTERFACE bool VR_CALLTYPE VR_IsHmdPresent() { return true; }
VR_INTERFACE bool VR_CALLTYPE VR_IsRuntimeInstalled() { return true; }
VR_INTERFACE bool VR_CALLTYPE VR_GetRuntimePath(char *b, uint32_t n, uint32_t *r) {
    if (r) *r = 1;
    if (n) b[0] = 0;
    return true;
}
VR_INTERFACE const char *VR_CALLTYPE VR_GetVRInitErrorAsSymbol(EVRInitError e) {
    return e == VRInitError_Init_NoServerForBackgroundApp ? "VRInitError_Init_NoServerForBackgroundApp" : "VRInitError_Other";
}
VR_INTERFACE const char *VR_CALLTYPE VR_GetVRInitErrorAsEnglishDescription(EVRInitError e) {
    return e == VRInitError_Init_NoServerForBackgroundApp ? "No SteamVR server running (mock)" : "mock error";
}
