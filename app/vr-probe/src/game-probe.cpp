// fc-game-probe: what still works for an overlay app while a VR game runs? (docs/OVERLAY-WINDOW.md, "What the first
// headset test must answer", questions 1 and 2.)
//
// Normally started by tools/game-probe.py, which also reads SteamVR's web socket and prints the comparison.
//
//   --read action   buttons and the laser pose through SteamVR actions at normal priority (the game keeps its buttons)
//   --read legacy   buttons through GetControllerState, in a process that never loads an action manifest: a process that
//                   uses actions may read zeros there (Frame Dock)
//   --panel         also shows a test panel 1.2 m ahead. SteamVR's laser is switched on for it only while a hand has
//                   pointed at it for 0.15 s, and off 0.3 s after it leaves. While the laser is on, SteamVR takes the
//                   controllers from the game.
//   --seconds N     ends by itself (default 60, at most 300)
//   --log FILE      the same lines in a file
//
// Every line starts with the monotonic clock in seconds, so that several logs can be put together. Lines for programs:
//   CTX scene=<pid> dashboard=0|1 input=0|1       BTN <left|right> <show|grab|trigger> <down|up>
//   ACTIVE <action> 0|1                           LASER on|off <hand>        PANEL <event>
// It never starts SteamVR, takes no button from the game and never uses SetOverlayRaw.
// Exit codes: 0 ok, 2 bad option, 3 SteamVR does not run, 4 no overlay, 5 no Vulkan, 6 the panel's texture failed.
#include "../../fc-overlay/src/vkup.hpp"
#include "vrconnect.hpp"

#include <poll.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <set>
#include <string>
#include <thread>
#include <vector>

namespace {

std::atomic<bool> g_stop{false};
FILE *g_log = nullptr;

double now_s() {
    timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);  // the clock of Python's time.monotonic()
    return (double)t.tv_sec + (double)t.tv_nsec / 1e9;
}

void logf(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
void logf(const char *fmt, ...) {
    char msg[900];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof msg, fmt, ap);
    va_end(ap);
    for (FILE *f : {stdout, g_log})
        if (f) {
            fprintf(f, "%.3f %s\n", now_s(), msg);
            fflush(f);
        }
}

void on_signal(int) { g_stop = true; }

struct V3 {
    float x = 0, y = 0, z = 0;
};

vr::HmdMatrix34_t mul(const vr::HmdMatrix34_t &a, const vr::HmdMatrix34_t &b) {
    vr::HmdMatrix34_t r = {};
    for (int i = 0; i < 3; i++)
        for (int j = 0; j < 4; j++) r.m[i][j] = a.m[i][0] * b.m[0][j] + a.m[i][1] * b.m[1][j] + a.m[i][2] * b.m[2][j] + (j == 3 ? a.m[i][3] : 0);
    return r;
}

enum { SHOW, GRAB, TRIGGER, BUTTONS };
const char *const BUTTON[BUTTONS] = {"show", "grab", "trigger"};
const char *const SIDE[2] = {"left", "right"};

// Which input means what, per controller type. "show" is the button that will hide and show the window: D-pad down on the
// Frame's left controller, and what our hand driver sends for it. Empty: that hand has none.
struct Map {
    const char *type, *show_left, *grab, *trigger;
};
const Map MAPS[] = {
    {"frame_controller", "dpad_down", "grip", "trigger"},
    {"fht_hand", "ring_pinch", "grip", "index_pinch"},
    {"oculus_touch", "x", "grip", "trigger"},
    {"knuckles", "a", "grip", "trigger"},
};
const Map FALLBACK = {"", "", "grip", "trigger"};

bool write_file(const std::string &path, const std::string &text) {
    FILE *f = fopen(path.c_str(), "w");
    if (!f) return false;
    bool ok = fwrite(text.data(), 1, text.size(), f) == text.size();
    return fclose(f) == 0 && ok;
}

std::string action(int button, int side) { return std::string("/actions/probe/in/") + BUTTON[button] + "_" + SIDE[side]; }
std::string pose_action(int side) { return std::string("/actions/probe/in/tip_") + SIDE[side]; }

bool write_manifest(const std::string &dir, const std::set<std::string> &types, std::vector<std::string> &files) {
    std::string defaults, actions;
    for (const std::string &t : types) {
        Map m = FALLBACK;
        for (const Map &k : MAPS)
            if (t == k.type) m = k;
        std::string sources, poses;
        for (int s = 0; s < 2; s++) {
            const char *input[BUTTONS] = {s == 0 ? m.show_left : "", m.grab, m.trigger};
            for (int b = 0; b < BUTTONS; b++)
                if (*input[b])
                    sources += std::string(sources.empty() ? "" : ",\n") + "      { \"path\": \"/user/hand/" + SIDE[s] + "/input/" + input[b] +
                               "\", \"mode\": \"button\", \"inputs\": { \"click\": { \"output\": \"" + action(b, s) + "\" } } }";
            poses += std::string(s ? ",\n" : "") + "      { \"output\": \"" + pose_action(s) + "\", \"path\": \"/user/hand/" + SIDE[s] + "/pose/tip\" }";
        }
        std::string file = "bindings_" + std::to_string(files.size()) + ".json";
        files.push_back(dir + "/" + file);
        if (!write_file(files.back(), "{\n  \"controller_type\": \"" + t + "\",\n  \"description\": \"Frame Cord game probe\",\n  \"bindings\": { \"/actions/probe\": {\n    \"poses\": [\n" +
                                          poses + "\n    ],\n    \"sources\": [\n" + sources + "\n    ]\n  } }\n}\n"))
            return false;
        defaults += std::string(defaults.empty() ? "" : ",\n") + "    { \"controller_type\": \"" + t + "\", \"binding_url\": \"" + file + "\" }";
    }
    for (int s = 0; s < 2; s++) {
        for (int b = 0; b < BUTTONS; b++) actions += "    { \"name\": \"" + action(b, s) + "\", \"type\": \"boolean\", \"requirement\": \"optional\" },\n";
        actions += "    { \"name\": \"" + pose_action(s) + "\", \"type\": \"pose\", \"requirement\": \"optional\" }" + (s ? "\n" : ",\n");
    }
    files.push_back(dir + "/actions.json");
    return write_file(files.back(), "{\n  \"default_bindings\": [\n" + defaults + "\n  ],\n  \"actions\": [\n" + actions +
                                        "  ],\n  \"action_sets\": [ { \"name\": \"/actions/probe\", \"usage\": \"leftright\" } ],\n"
                                        "  \"localization\": [ { \"language_tag\": \"en_US\", \"/actions/probe\": \"Frame Cord game probe\" } ]\n}\n");
}

// A plain test picture: dark, with a grid and a light border, so that the laser dot is easy to see.
std::vector<uint8_t> panel_picture(uint32_t w, uint32_t h) {
    std::vector<uint8_t> px((size_t)w * h * 4);
    for (uint32_t y = 0; y < h; y++)
        for (uint32_t x = 0; x < w; x++) {
            bool border = x < 6 || y < 6 || x >= w - 6 || y >= h - 6, grid = x % 80 < 2 || y % 80 < 2;
            uint8_t v = border ? 230 : grid ? 90 : 40;
            uint8_t *p = &px[((size_t)y * w + x) * 4];
            p[0] = p[1] = p[2] = v;
            p[3] = 255;
        }
    return px;
}

}  // namespace

int main(int argc, char **argv) {
    std::string read;
    bool panel = false;
    int seconds = 60;
    const char *logpath = nullptr;
    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        if (a == "--read" && i + 1 < argc) read = argv[++i];
        else if (a == "--panel") panel = true;
        else if (a == "--seconds" && i + 1 < argc) seconds = atoi(argv[++i]);
        else if (a == "--log" && i + 1 < argc) logpath = argv[++i];
        else read = "?";
    }
    if ((read != "action" && read != "legacy") || (panel && read != "action") || seconds < 1 || seconds > 300) {
        fprintf(stderr, "usage: %s --read action [--panel] | --read legacy  [--seconds 1-300] [--log FILE]\n", argv[0]);
        return 2;
    }
    if (logpath && !(g_log = fopen(logpath, "w"))) {
        fprintf(stderr, "cannot write %s\n", logpath);
        return 2;
    }
    struct sigaction sa = {};
    sa.sa_handler = on_signal;
    for (int s : {SIGINT, SIGTERM, SIGHUP}) sigaction(s, &sa, nullptr);
    prctl(PR_SET_PDEATHSIG, SIGTERM);

    vr::EVRInitError ierr = vr::VRInitError_None;
    vr::IVRSystem *sys = connect_to_running_steamvr(ierr);
    if (!sys) {
        logf("VR_Init failed: %s", vr::VR_GetVRInitErrorAsSymbol(ierr));
        return 3;
    }
    const int server_pid = find_vrserver();
    logf("connected, runtime %s, reading %s%s, %d s", sys->GetRuntimeVersion(), read.c_str(), panel ? " with the test panel" : "", seconds);

    // ---- controllers
    vr::TrackedDeviceIndex_t dev[2] = {vr::k_unTrackedDeviceIndexInvalid, vr::k_unTrackedDeviceIndexInvalid};
    auto str_prop = [&](vr::TrackedDeviceIndex_t i, vr::ETrackedDeviceProperty p) {
        char b[256] = {};
        vr::ETrackedPropertyError e = vr::TrackedProp_Success;
        sys->GetStringTrackedDeviceProperty(i, p, b, sizeof b, &e);
        return std::string(e == vr::TrackedProp_Success ? b : "");
    };
    std::set<std::string> types;
    auto find_hands = [&]() {
        for (vr::TrackedDeviceIndex_t i = 0; i < vr::k_unMaxTrackedDeviceCount; i++) {
            if (sys->GetTrackedDeviceClass(i) != vr::TrackedDeviceClass_Controller) continue;
            std::string t = str_prop(i, vr::Prop_ControllerType_String);
            if (!t.empty()) types.insert(t);
            vr::ETrackedControllerRole r = sys->GetControllerRoleForTrackedDeviceIndex(i);
            int s = r == vr::TrackedControllerRole_LeftHand ? 0 : r == vr::TrackedControllerRole_RightHand ? 1 : -1;
            if (s < 0 || dev[s] == i || !sys->IsTrackedDeviceConnected(i)) continue;
            dev[s] = i;
            logf("%s hand: device %u, type %s", SIDE[s], i, t.c_str());  // no serial number: people paste these logs
        }
    };
    find_hands();
    for (const Map &m : MAPS) types.insert(m.type);  // a controller can wake up or change later

    // ---- SteamVR actions. The manifest has to be set before the first PollNextEvent.
    vr::IVRInput *input = read == "action" ? vr::VRInput() : nullptr;
    vr::VRActionSetHandle_t set = vr::k_ulInvalidActionSetHandle;
    vr::VRActionHandle_t act[2][BUTTONS] = {}, tip[2] = {};
    std::string dir;
    std::vector<std::string> files;
    if (read == "action") {
        char tmpl[300];
        snprintf(tmpl, sizeof tmpl, "%s/fc-game-probe-XXXXXX", getenv("TMPDIR") ? getenv("TMPDIR") : "/tmp");
        if (mkdtemp(tmpl)) dir = tmpl;
        if (!input) logf("SteamVR actions: not available");
        else if (dir.empty() || !write_manifest(dir, types, files)) {
            logf("cannot write the action manifest");
            input = nullptr;
        } else {
            vr::EVRInputError e = input->SetActionManifestPath(files.back().c_str());
            input->GetActionSetHandle("/actions/probe", &set);
            for (int s = 0; s < 2; s++) {
                for (int b = 0; b < BUTTONS; b++) input->GetActionHandle(action(b, s).c_str(), &act[s][b]);
                input->GetActionHandle(pose_action(s).c_str(), &tip[s]);
            }
            logf("SteamVR actions: manifest -> %d, legacy input %d", (int)e, (int)input->IsUsingLegacyInput());
        }
    }

    // ---- the test panel
    vr::IVROverlay *ov = vr::VROverlay();
    vku::Gpu gpu;
    gpu.log = logf;
    vku::Upload up;
    vr::VROverlayHandle_t ovh = vr::k_ulOverlayHandleInvalid;
    const uint32_t PW = 1280, PH = 800;
    const vr::VROverlayFlags LASER = vr::VROverlayFlags_MakeOverlaysInteractiveIfVisible;
    int rc = 0;
    vr::TrackedDevicePose_t poses[vr::k_unMaxTrackedDeviceCount];
    bool placed = false;
    if (panel) {
        vr::IVRCompositor *comp = vr::VRCompositor();
        if (!ov || !comp || ov->CreateOverlay("framecord.probe.panel", "Frame Cord test panel", &ovh) != vr::VROverlayError_None) {
            logf("cannot create the test panel");
            rc = 4;
        } else if (!vku::init_device(gpu, sys, comp) || !vku::init_upload(gpu, up, PW, PH)) {
            logf("no usable Vulkan device");
            rc = 5;
        } else {
            up.overlay = ovh;
            vr::HmdVector2_t scale = {{(float)PW, (float)PH}};
            ov->SetOverlayWidthInMeters(ovh, 1.0f);
            ov->SetOverlayMouseScale(ovh, &scale);
            ov->SetOverlayInputMethod(ovh, vr::VROverlayInputMethod_Mouse);
            ov->SetOverlayFlag(ovh, vr::VROverlayFlags_SendVRSmoothScrollEvents, true);
            std::vector<uint8_t> px = panel_picture(PW, PH);
            vku::write_rect(gpu, up, px.data(), (size_t)PW * 4, 0, 0, PW, PH);
            vr::EVROverlayError e = vku::copy_rect(gpu, up, 0, 0, PW, PH) ? vku::submit(ov, gpu, up) : vr::VROverlayError_RequestFailed;
            if (e != vr::VROverlayError_None) {
                logf("the panel's texture failed: %d", (int)e);
                rc = 6;
            }
        }
    }

    // ---- loop
    const double end = now_s() + seconds;
    double next_scan = 0, next_tip = 0, aim_since[2] = {-1, -1}, aim_last = 0;
    bool last[2][BUTTONS] = {}, laser_on = false, aim_api = false, server_gone = false;
    int active[2][BUTTONS + 1], laser_hand = -1;
    for (auto &a : active)
        for (int &v : a) v = -1;
    long moves = 0, scrolls = 0, downs = 0, laser_count = 0;
    double laser_time = 0, laser_since = 0;
    uint64_t legacy_mask[2] = {~0ull, ~0ull};
    vr::HmdMatrix34_t tip_offset[2];
    bool tip_found[2] = {};
    uint32_t scene = ~0u;
    int dash = -1, avail = -1;

    auto button = [&](int s, int b, bool down) {
        if (last[s][b] == down) return;
        last[s][b] = down;
        logf("BTN %s %s %s", SIDE[s], BUTTON[b], down ? "down" : "up");
    };
    auto is_active = [&](int s, int b, bool on, const std::string &name) {
        if (active[s][b] == (int)on) return;
        active[s][b] = on;
        logf("ACTIVE %s %d", name.c_str() + strlen("/actions/probe/in/"), (int)on);
    };
    auto laser = [&](bool on, int hand) {
        if (on == laser_on) return;
        laser_on = on;
        ov->SetOverlayFlag(ovh, LASER, on);
        if (on) laser_count++, laser_since = now_s(), laser_hand = hand;
        else laser_time += now_s() - laser_since;
        logf("LASER %s %s", on ? "on" : "off", hand < 0 ? "-" : SIDE[hand]);
    };

    while (!rc && !g_stop && now_s() < end) {
        const double t = now_s();
        vr::VREvent_t e;
        while (sys->PollNextEvent(&e, sizeof e)) {
            if (e.eventType == vr::VREvent_Quit) {
                logf("SteamVR quits");
                sys->AcknowledgeQuit_Exiting();
                g_stop = true;
            } else if (e.eventType == vr::VREvent_VRInputFocusChanged) {
                logf("FOCUS pid=%u (0: this program has the input)", e.data.process.pid);
            } else if (e.eventType == vr::VREvent_TrackedDeviceRoleChanged || e.eventType == vr::VREvent_TrackedDeviceActivated) {
                next_scan = 0;
            }
        }
        if (g_stop) break;
        if (t >= next_scan) {
            next_scan = t + 2;
            find_hands();
            if (process_gone(server_pid)) {
                logf("SteamVR's server is gone");
                server_gone = true;
                break;
            }
        }

        // what kind of moment is this?
        uint32_t sc = vr::VRApplications() ? vr::VRApplications()->GetCurrentSceneProcessId() : 0;
        int d = ov && ov->IsDashboardVisible(), av = sys->IsInputAvailable();
        if (sc != scene || d != dash || av != avail) logf("CTX scene=%u dashboard=%d input=%d", scene = sc, dash = d, avail = av);

        // buttons
        vr::HmdMatrix34_t ray[2];
        bool have_ray[2] = {};
        if (input) {
            vr::VRActiveActionSet_t as = {};
            as.ulActionSet = set;  // nPriority 0: nothing is taken from the game
            input->UpdateActionState(&as, sizeof as, 1);
            for (int s = 0; s < 2; s++) {
                for (int b = 0; b < BUTTONS; b++) {
                    if (b == SHOW && s == 1) continue;
                    vr::InputDigitalActionData_t v = {};
                    if (input->GetDigitalActionData(act[s][b], &v, sizeof v, vr::k_ulInvalidInputValueHandle) != vr::VRInputError_None) v.bActive = false;
                    is_active(s, b, v.bActive, action(b, s));
                    button(s, b, v.bActive && v.bState);
                }
                vr::InputPoseActionData_t p = {};
                bool ok = input->GetPoseActionDataRelativeToNow(tip[s], vr::TrackingUniverseStanding, 0, &p, sizeof p, vr::k_ulInvalidInputValueHandle) == vr::VRInputError_None &&
                          p.bActive && p.pose.bPoseIsValid;
                is_active(s, BUTTONS, ok, pose_action(s));
                if (ok) ray[s] = p.pose.mDeviceToAbsoluteTracking, have_ray[s] = true;
            }
        } else if (read == "legacy") {
            for (int s = 0; s < 2; s++) {
                vr::VRControllerState_t st = {};
                bool ok = dev[s] != vr::k_unTrackedDeviceIndexInvalid && sys->GetControllerState(dev[s], &st, sizeof st);
                is_active(s, 0, ok, std::string("/actions/probe/in/") + SIDE[s]);
                if (!ok) continue;
                if (st.ulButtonPressed != legacy_mask[s]) logf("MASK %s %llx", SIDE[s], (unsigned long long)st.ulButtonPressed);
                legacy_mask[s] = st.ulButtonPressed;
                button(s, SHOW, st.ulButtonPressed & vr::ButtonMaskFromId(vr::k_EButton_DPad_Down));
                button(s, GRAB, st.ulButtonPressed & vr::ButtonMaskFromId(vr::k_EButton_Grip));
                button(s, TRIGGER, st.ulButtonPressed & vr::ButtonMaskFromId(vr::k_EButton_SteamVR_Trigger));
            }
        }

        if (panel) {
            sys->GetDeviceToAbsoluteTrackingPose(vr::TrackingUniverseStanding, 0, poses, vr::k_unMaxTrackedDeviceCount);
            if (!placed && poses[0].bPoseIsValid) {  // level, 1.2 m ahead, a little below the eyes, facing the wearer
                const vr::HmdMatrix34_t &h = poses[0].mDeviceToAbsoluteTracking;
                float x = h.m[0][2], z = h.m[2][2], n = std::hypot(x, z);
                if (n < 0.1f) x = 0, z = 1, n = 1;
                x /= n, z /= n;
                vr::HmdMatrix34_t m = {{{z, 0, x, h.m[0][3] - 1.2f * x}, {0, 1, 0, h.m[1][3] - 0.15f}, {-x, 0, z, h.m[2][3] - 1.2f * z}}};
                ov->SetOverlayTransformAbsolute(ovh, vr::TrackingUniverseStanding, &m);
                ov->ShowOverlay(ovh);
                placed = true;
                logf("PANEL shown 1.2 m ahead");
            }
            // SteamVR's laser starts at the controller's "tip". Without the pose action, take it from the render model:
            // GetComponentState works while a game runs, GetComponentStateForDevicePath does not (Frametop, Frame Dock).
            if (t >= next_tip) {
                next_tip = t + 5;
                for (int s = 0; s < 2; s++) {
                    if (dev[s] == vr::k_unTrackedDeviceIndexInvalid || !vr::VRRenderModels()) continue;
                    vr::RenderModel_ControllerMode_State_t mode = {};
                    vr::RenderModel_ComponentState_t cs = {};
                    vr::VRControllerState_t none = {};
                    std::string model = str_prop(dev[s], vr::Prop_RenderModelName_String);
                    bool ok = !model.empty() && vr::VRRenderModels()->GetComponentState(model.c_str(), vr::k_pch_Controller_Component_Tip, &none, &mode, &cs);
                    if (ok) tip_offset[s] = cs.mTrackingToComponentLocal;
                    if (ok != tip_found[s]) logf("TIP %s from the render model: %s", SIDE[s], ok ? "yes" : "no");
                    tip_found[s] = ok;
                }
            }
            int hit = -1;
            for (int s = 0; s < 2; s++) {
                bool from_action = have_ray[s];
                if (!from_action && tip_found[s] && poses[dev[s]].bPoseIsValid)
                    ray[s] = mul(poses[dev[s]].mDeviceToAbsoluteTracking, tip_offset[s]), have_ray[s] = true;
                bool on = false;
                if (have_ray[s] && placed) {
                    vr::VROverlayIntersectionParams_t ip = {};
                    vr::VROverlayIntersectionResults_t ir = {};
                    ip.eOrigin = vr::TrackingUniverseStanding;
                    for (int i = 0; i < 3; i++) ip.vSource.v[i] = ray[s].m[i][3], ip.vDirection.v[i] = -ray[s].m[i][2];
                    on = ov->ComputeOverlayIntersection(ovh, &ip, &ir) && ir.fDistance > 0 && ir.fDistance < 5;
                }
                if (on && !aim_api) aim_api = true, logf("AIM works, %s hand, ray from the %s", SIDE[s], from_action ? "pose action" : "render model");
                if (!on) aim_since[s] = -1;
                else if (aim_since[s] < 0) aim_since[s] = t;
                if (on && t - aim_since[s] >= 0.15) hit = s;
                if (on && laser_on) aim_last = t;
            }
            if (hit >= 0) aim_last = t, laser(true, hit);
            else if (laser_on && t - aim_last > 0.3) laser(false, laser_hand);

            while (ov->PollNextOverlayEvent(ovh, &e, sizeof e)) {
                if (e.eventType == vr::VREvent_MouseMove) {
                    if (moves++ == 0) logf("PANEL first mouse move, device %u", e.trackedDeviceIndex);
                } else if (e.eventType == vr::VREvent_MouseButtonDown || e.eventType == vr::VREvent_MouseButtonUp) {
                    bool down = e.eventType == vr::VREvent_MouseButtonDown;
                    downs += down;
                    logf("PANEL %s button=%u device %u at %.0f,%.0f", down ? "press" : "release", e.data.mouse.button, e.trackedDeviceIndex, e.data.mouse.x, e.data.mouse.y);
                } else if (e.eventType == vr::VREvent_ScrollSmooth) {
                    if (scrolls++ == 0) logf("PANEL first scroll %.2f,%.2f", e.data.scroll.xdelta, e.data.scroll.ydelta);
                }
            }
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(11));
    }

    // ---- leave the way fc-overlay does: laser off, hide, wait, clear, destroy, wait, disconnect, then free the image
    if (ovh != vr::k_ulOverlayHandleInvalid && !server_gone) {
        laser(false, laser_hand);
        ov->HideOverlay(ovh);
        std::this_thread::sleep_for(std::chrono::milliseconds(150));
        ov->ClearOverlayTexture(ovh);
        ov->DestroyOverlay(ovh);
        std::this_thread::sleep_for(std::chrono::milliseconds(150));
    }
    if (panel) logf("SUMMARY panel: laser %ld times, %.1f s in all, %ld mouse moves, %ld presses, %ld scroll events", laser_count, laser_time, moves, downs, scrolls);
    vr::VR_Shutdown();
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    gpu.destroy();
    for (const std::string &f : files) unlink(f.c_str());
    if (!dir.empty()) rmdir(dir.c_str());
    logf("clean exit");
    if (g_log) fclose(g_log);
    return rc;
}
