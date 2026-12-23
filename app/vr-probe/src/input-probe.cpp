// fc-input-probe: what can a SteamVR overlay app read about hands and controllers on the Frame?
//
// Frame Cord wants a "fist in front of your face" mute gesture and an optional controller button
// or radial menu. Before building either, this probe answers, on the real device:
//   1. which tracked devices exist (class, role, controller type, input profile) and their poses;
//   2. whether IVRInput skeletal actions give an overlay app finger curls for each hand
//      (action manifest + generated skeleton bindings for every controller type seen);
//   3. whether legacy controller state and ButtonPress events reach an overlay app;
//   4. where the hands are relative to the head (to tune "close to the middle of the face").
// It draws nothing and creates no overlay. It polls at --hz (default 10, ~80 IPC calls/s) and stops
// after --seconds (default 60, at most 600), on SIGINT, SIGTERM or SIGHUP or on VREvent_Quit.
//
//   fc-input-probe [--seconds N] [--hz N] [--log FILE]
// Exit codes: 0 ok, 2 bad option, 3 VR_Init failed (SteamVR does not run; this never starts it).
#include "vrconnect.hpp"

#include <atomic>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <set>
#include <string>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

namespace {

std::atomic<bool> g_stop{false};
FILE *g_log = nullptr;
auto g_t0 = std::chrono::steady_clock::now();
int g_lines = 0;
size_t g_binding_files = 0;
const int MAX_LINES = 20000;

void logf(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
void logf(const char *fmt, ...) {
    if (g_lines >= MAX_LINES) return;
    if (++g_lines == MAX_LINES) fmt = "log line limit reached, further lines dropped";
    double t = std::chrono::duration<double>(std::chrono::steady_clock::now() - g_t0).count();
    char msg[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof msg, fmt, ap);
    va_end(ap);
    fprintf(stdout, "[%7.2f] %s\n", t, msg);
    fflush(stdout);
    if (g_log) {
        fprintf(g_log, "[%7.2f] %s\n", t, msg);
        fflush(g_log);
    }
}

void on_signal(int) { g_stop = true; }

const char *class_name(vr::ETrackedDeviceClass c) {
    switch (c) {
    case vr::TrackedDeviceClass_HMD: return "hmd";
    case vr::TrackedDeviceClass_Controller: return "controller";
    case vr::TrackedDeviceClass_GenericTracker: return "tracker";
    case vr::TrackedDeviceClass_TrackingReference: return "base";
    case vr::TrackedDeviceClass_DisplayRedirect: return "display";
    default: return "invalid";
    }
}
const char *role_name(vr::ETrackedControllerRole r) {
    switch (r) {
    case vr::TrackedControllerRole_LeftHand: return "left";
    case vr::TrackedControllerRole_RightHand: return "right";
    case vr::TrackedControllerRole_OptOut: return "optout";
    case vr::TrackedControllerRole_Treadmill: return "treadmill";
    case vr::TrackedControllerRole_Stylus: return "stylus";
    default: return "none";
    }
}

std::string prop(vr::IVRSystem *sys, vr::TrackedDeviceIndex_t i, vr::ETrackedDeviceProperty p) {
    char buf[512] = {0};
    vr::ETrackedPropertyError err = vr::TrackedProp_Success;
    sys->GetStringTrackedDeviceProperty(i, p, buf, sizeof buf, &err);
    if (err != vr::TrackedProp_Success) return "-";
    // keep the log one line per record
    for (char *c = buf; *c; c++)
        if (*c == '\n' || *c == '\r' || *c == '"') *c = ' ';
    return buf[0] ? buf : "-";
}

struct Vec3 {
    float x, y, z;
};
Vec3 pos(const vr::HmdMatrix34_t &m) { return {m.m[0][3], m.m[1][3], m.m[2][3]}; }
// p expressed in the head's frame (OpenVR: +X right, +Y up, -Z forward)
Vec3 to_head(const vr::HmdMatrix34_t &head, Vec3 p) {
    Vec3 d = {p.x - head.m[0][3], p.y - head.m[1][3], p.z - head.m[2][3]};
    return {head.m[0][0] * d.x + head.m[1][0] * d.y + head.m[2][0] * d.z,
            head.m[0][1] * d.x + head.m[1][1] * d.y + head.m[2][1] * d.z,
            head.m[0][2] * d.x + head.m[1][2] * d.y + head.m[2][2] * d.z};
}
float len(Vec3 v) { return std::sqrt(v.x * v.x + v.y * v.y + v.z * v.z); }

struct Dev {
    std::string type, model, profile, serial;
    vr::ETrackedDeviceClass cls = vr::TrackedDeviceClass_Invalid;
    std::string role = "none";
    bool connected = false;
    float min_head_dist = 1e9f;
    uint64_t buttons_seen = 0;
    vr::VRControllerState_t last{};
    bool state_ok_logged = false, state_fail_logged = false;
};

struct Hand {
    const char *name;
    vr::VRActionHandle_t action = vr::k_ulInvalidActionHandle;
    int last_err = -1;
    int level = -1;
    float curl_min[5] = {9, 9, 9, 9, 9}, curl_max[5] = {-9, -9, -9, -9, -9};
    float last_curl[5] = {-1, -1, -1, -1, -1};
    int fist_samples = 0, samples = 0;
};

bool write_file(const std::string &path, const std::string &text) {
    FILE *f = fopen(path.c_str(), "w");
    if (!f) return false;
    bool ok = fwrite(text.data(), 1, text.size(), f) == text.size();
    return fclose(f) == 0 && ok;
}

// Writes actions.json plus one skeleton binding file per controller type into dir.
bool write_manifest(const std::string &dir, const std::set<std::string> &types) {
    std::string defaults;
    const std::string binding_body =
        "  \"bindings\": { \"/actions/fc\": { \"sources\": [], \"skeleton\": [\n"
        "    { \"output\": \"/actions/fc/in/skel_left\", \"path\": \"/user/hand/left/input/skeleton/left\" },\n"
        "    { \"output\": \"/actions/fc/in/skel_right\", \"path\": \"/user/hand/right/input/skeleton/right\" }\n"
        "  ] } }\n}\n";
    int n = 0;
    for (const std::string &t : types) {
        std::string file = "bindings_" + std::to_string(n++) + ".json";
        if (!write_file(dir + "/" + file, "{\n  \"controller_type\": \"" + t + "\",\n  \"description\": \"Frame Cord input probe\",\n" + binding_body))
            return false;
        g_binding_files = n;
        defaults += std::string(defaults.empty() ? "" : ",\n") + "    { \"controller_type\": \"" + t + "\", \"binding_url\": \"" + file + "\" }";
    }
    std::string manifest =
        "{\n  \"default_bindings\": [\n" + defaults + "\n  ],\n"
        "  \"actions\": [\n"
        "    { \"name\": \"/actions/fc/in/skel_left\", \"type\": \"skeleton\", \"skeleton\": \"/skeleton/hand/left\" },\n"
        "    { \"name\": \"/actions/fc/in/skel_right\", \"type\": \"skeleton\", \"skeleton\": \"/skeleton/hand/right\" }\n"
        "  ],\n"
        "  \"action_sets\": [ { \"name\": \"/actions/fc\", \"usage\": \"leftright\" } ],\n"
        "  \"localization\": [ { \"language_tag\": \"en_US\", \"/actions/fc\": \"Frame Cord\",\n"
        "    \"/actions/fc/in/skel_left\": \"Left hand skeleton\", \"/actions/fc/in/skel_right\": \"Right hand skeleton\" } ]\n}\n";
    return write_file(dir + "/actions.json", manifest);
}

}  // namespace

int main(int argc, char **argv) {
    int seconds = 60, hz = 10;
    const char *logpath = nullptr;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--seconds") && i + 1 < argc) {
            seconds = atoi(argv[++i]);
        } else if (!strcmp(argv[i], "--hz") && i + 1 < argc) {
            hz = atoi(argv[++i]);
        } else if (!strcmp(argv[i], "--log") && i + 1 < argc) {
            logpath = argv[++i];
        } else {
            fprintf(stderr, "usage: %s [--seconds N (1-600)] [--hz N (1-30)] [--log FILE]\n", argv[0]);
            return strcmp(argv[i], "-h") && strcmp(argv[i], "--help") ? 2 : 0;
        }
    }
    if (seconds < 1 || seconds > 600 || hz < 1 || hz > 30) {
        fprintf(stderr, "--seconds must be 1-600 and --hz 1-30\n");
        return 2;
    }
    if (logpath && !(g_log = fopen(logpath, "w"))) {
        fprintf(stderr, "cannot write %s\n", logpath);
        return 2;
    }
    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);
    signal(SIGHUP, on_signal);  // the terminal or SSH session was closed

    vr::EVRInitError ierr = vr::VRInitError_None;
    vr::IVRSystem *sys = connect_to_running_steamvr(ierr);
    if (!sys) {
        logf("VR_Init failed: %s (%s)", vr::VR_GetVRInitErrorAsSymbol(ierr), vr::VR_GetVRInitErrorAsEnglishDescription(ierr));
        return 3;
    }
    logf("VR_Init ok (VRApplication_Overlay), runtime %s; %d s at %d Hz", sys->GetRuntimeVersion(), seconds, hz);

    // 1. devices
    std::map<vr::TrackedDeviceIndex_t, Dev> devs;
    std::set<std::string> types;
    auto scan = [&](bool initial) {
        for (vr::TrackedDeviceIndex_t i = 0; i < vr::k_unMaxTrackedDeviceCount; i++) {
            vr::ETrackedDeviceClass c = sys->GetTrackedDeviceClass(i);
            if (c == vr::TrackedDeviceClass_Invalid || devs.count(i)) continue;
            Dev &d = devs[i];
            d.cls = c;
            d.type = prop(sys, i, vr::Prop_ControllerType_String);
            d.model = prop(sys, i, vr::Prop_ModelNumber_String);
            d.profile = prop(sys, i, vr::Prop_InputProfilePath_String);
            d.serial = prop(sys, i, vr::Prop_SerialNumber_String);
            d.role = role_name(sys->GetControllerRoleForTrackedDeviceIndex(i));
            d.connected = sys->IsTrackedDeviceConnected(i);
            vr::ETrackedPropertyError pe = vr::TrackedProp_Success;
            int32_t hint = sys->GetInt32TrackedDeviceProperty(i, vr::Prop_ControllerRoleHint_Int32, &pe);
            logf("%s device %u: class=%s role=%s roleHint=%d type=%s model=\"%s\" serial=%s connected=%d profile=%s",
                 initial ? "found" : "new", i, class_name(c), d.role.c_str(), pe == vr::TrackedProp_Success ? hint : -1,
                 d.type.c_str(), d.model.c_str(), d.serial.c_str(), (int)d.connected, d.profile.c_str());
            if (d.type != "-" && c != vr::TrackedDeviceClass_HMD && c != vr::TrackedDeviceClass_TrackingReference) types.insert(d.type);
        }
    };
    scan(true);

    // 2. IVRInput skeleton actions
    Hand hands[2] = {{"left"}, {"right"}};
    vr::IVRInput *input = vr::VRInput();
    vr::VRActionSetHandle_t set = vr::k_ulInvalidActionSetHandle;
    char dir[256];
    snprintf(dir, sizeof dir, "%s/fc-input-probe-%d", getenv("TMPDIR") ? getenv("TMPDIR") : "/tmp", (int)getpid());
    bool have_dir = mkdir(dir, 0700) == 0;
    if (!input) {
        logf("IVRInput: not available to this process");
    } else if (!have_dir || !write_manifest(dir, types)) {
        logf("IVRInput: cannot write the action manifest in %s", dir);
        input = nullptr;
    } else {
        std::string mpath = std::string(dir) + "/actions.json";
        vr::EVRInputError e = input->SetActionManifestPath(mpath.c_str());
        logf("IVRInput: SetActionManifestPath -> %d (skeleton bindings for %zu controller types)", (int)e, types.size());
        e = input->GetActionSetHandle("/actions/fc", &set);
        logf("IVRInput: action set handle -> %d", (int)e);
        for (Hand &h : hands) {
            std::string name = std::string("/actions/fc/in/skel_") + h.name;
            e = input->GetActionHandle(name.c_str(), &h.action);
            logf("IVRInput: %s handle -> %d", name.c_str(), (int)e);
        }
    }

    // 3 + 4. poll
    const auto period = std::chrono::microseconds(1000000 / hz);
    const auto end = std::chrono::steady_clock::now() + std::chrono::seconds(seconds);
    auto next_rescan = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    auto next_near = std::chrono::steady_clock::now();
    vr::TrackedDevicePose_t poses[vr::k_unMaxTrackedDeviceCount];
    int ticks = 0, events = 0, button_events = 0;
    bool quit = false;
    while (!g_stop && !quit && std::chrono::steady_clock::now() < end) {
        auto tick_start = std::chrono::steady_clock::now();
        ticks++;
        vr::VREvent_t ev;
        while (sys->PollNextEvent(&ev, sizeof ev)) {
            events++;
            switch (ev.eventType) {
            case vr::VREvent_ButtonPress:
            case vr::VREvent_ButtonUnpress:
            case vr::VREvent_ButtonTouch:
            case vr::VREvent_ButtonUntouch:
                button_events++;
                logf("event %s device=%u button=%u", ev.eventType == vr::VREvent_ButtonPress ? "ButtonPress"
                     : ev.eventType == vr::VREvent_ButtonUnpress ? "ButtonUnpress" : ev.eventType == vr::VREvent_ButtonTouch ? "ButtonTouch" : "ButtonUntouch",
                     ev.trackedDeviceIndex, ev.data.controller.button);
                break;
            case vr::VREvent_TrackedDeviceActivated:
            case vr::VREvent_TrackedDeviceRoleChanged:
                logf("event device %s %u", ev.eventType == vr::VREvent_TrackedDeviceActivated ? "activated" : "role changed", ev.trackedDeviceIndex);
                devs.erase(ev.trackedDeviceIndex);
                scan(false);
                break;
            case vr::VREvent_Quit:
                logf("event Quit: leaving");
                sys->AcknowledgeQuit_Exiting();
                quit = true;
                break;
            default:
                break;
            }
        }
        if (quit) break;
        if (tick_start >= next_rescan) {
            scan(false);
            next_rescan = tick_start + std::chrono::seconds(5);
        }

        if (input && set != vr::k_ulInvalidActionSetHandle) {
            vr::VRActiveActionSet_t active{};
            active.ulActionSet = set;
            active.ulRestrictedToDevice = vr::k_ulInvalidInputValueHandle;
            vr::EVRInputError e = input->UpdateActionState(&active, sizeof active, 1);
            if (e != vr::VRInputError_None && ticks == 1) logf("IVRInput: UpdateActionState -> %d", (int)e);
            for (Hand &h : hands) {
                if (h.action == vr::k_ulInvalidActionHandle) continue;
                vr::VRSkeletalSummaryData_t s{};
                e = input->GetSkeletalSummaryData(h.action, vr::VRSummaryType_FromDevice, &s);
                if ((int)e != h.last_err) {
                    logf("skeleton %s: summary -> %d%s", h.name, (int)e, e == vr::VRInputError_None ? " (finger curls available)" : "");
                    h.last_err = (int)e;
                }
                if (ticks % hz == 1 || hz == 1) {
                    vr::EVRSkeletalTrackingLevel lvl = vr::VRSkeletalTracking_Estimated;
                    if (input->GetSkeletalTrackingLevel(h.action, &lvl) == vr::VRInputError_None && (int)lvl != h.level) {
                        logf("skeleton %s: tracking level %d (0 estimated, 1 partial, 2 full)", h.name, (int)lvl);
                        h.level = (int)lvl;
                    }
                }
                if (e != vr::VRInputError_None) continue;
                h.samples++;
                bool fist = true, changed = false;
                for (int f = 0; f < 5; f++) {
                    float c = s.flFingerCurl[f];
                    h.curl_min[f] = std::fmin(h.curl_min[f], c);
                    h.curl_max[f] = std::fmax(h.curl_max[f], c);
                    if (f > 0 && c < 0.75f) fist = false;
                    if (std::fabs(c - h.last_curl[f]) > 0.15f) changed = true;
                }
                if (fist) h.fist_samples++;
                if (changed) {
                    logf("skeleton %s: curl thumb %.2f index %.2f middle %.2f ring %.2f pinky %.2f%s", h.name, s.flFingerCurl[0],
                         s.flFingerCurl[1], s.flFingerCurl[2], s.flFingerCurl[3], s.flFingerCurl[4], fist ? "  FIST" : "");
                    memcpy(h.last_curl, s.flFingerCurl, sizeof h.last_curl);
                }
            }
        }

        sys->GetDeviceToAbsoluteTrackingPose(vr::TrackingUniverseStanding, 0, poses, vr::k_unMaxTrackedDeviceCount);
        bool head_ok = poses[0].bPoseIsValid;
        bool log_near = tick_start >= next_near;
        if (log_near) next_near = tick_start + std::chrono::milliseconds(500);
        for (auto &[i, d] : devs) {
            if (d.cls != vr::TrackedDeviceClass_Controller && d.cls != vr::TrackedDeviceClass_GenericTracker) continue;
            vr::VRControllerState_t st{};
            if (sys->GetControllerState(i, &st, sizeof st)) {
                if (!d.state_ok_logged) {
                    logf("device %u: legacy controller state readable (packet %u)", i, st.unPacketNum);
                    d.state_ok_logged = true;
                }
                if (st.ulButtonPressed != d.last.ulButtonPressed || st.ulButtonTouched != d.last.ulButtonTouched) {
                    logf("device %u (%s): buttons pressed=0x%llx touched=0x%llx axes %.2f/%.2f %.2f/%.2f", i, d.role.c_str(),
                         (unsigned long long)st.ulButtonPressed, (unsigned long long)st.ulButtonTouched, st.rAxis[0].x, st.rAxis[0].y,
                         st.rAxis[1].x, st.rAxis[1].y);
                    d.buttons_seen |= st.ulButtonPressed;
                }
                d.last = st;
            } else if (!d.state_fail_logged) {
                logf("device %u: legacy controller state NOT readable", i);
                d.state_fail_logged = true;
            }
            if (head_ok && poses[i].bPoseIsValid) {
                Vec3 rel = to_head(poses[0].mDeviceToAbsoluteTracking, pos(poses[i].mDeviceToAbsoluteTracking));
                float dist = len(rel);
                d.min_head_dist = std::fmin(d.min_head_dist, dist);
                if (log_near && dist < 0.5f)
                    logf("near face: device %u (%s) %.2f m, right %+.2f up %+.2f forward %+.2f", i, d.role.c_str(), dist, rel.x, rel.y, -rel.z);
            }
        }
        std::this_thread::sleep_until(tick_start + period);
    }

    // summary
    logf("summary: %d ticks, %d events (%d button events)%s", ticks, events, button_events, g_stop ? ", stopped by signal" : "");
    for (auto &[i, d] : devs)
        logf("summary device %u: class=%s role=%s type=%s closest to head %s m, buttons seen 0x%llx", i, class_name(d.cls), d.role.c_str(),
             d.type.c_str(), d.min_head_dist < 1e8f ? std::to_string(d.min_head_dist).substr(0, 4).c_str() : "-",
             (unsigned long long)d.buttons_seen);
    for (Hand &h : hands) {
        if (!h.samples) {
            logf("summary skeleton %s: no finger curls (last error %d)", h.name, h.last_err);
            continue;
        }
        logf("summary skeleton %s: %d samples, fist in %d; curl ranges thumb %.2f-%.2f index %.2f-%.2f middle %.2f-%.2f ring %.2f-%.2f pinky %.2f-%.2f",
             h.name, h.samples, h.fist_samples, h.curl_min[0], h.curl_max[0], h.curl_min[1], h.curl_max[1], h.curl_min[2], h.curl_max[2],
             h.curl_min[3], h.curl_max[3], h.curl_min[4], h.curl_max[4]);
    }
    vr::VR_Shutdown();
    if (have_dir) {
        std::string d(dir);
        unlink((d + "/actions.json").c_str());
        for (size_t n = 0; n < g_binding_files; n++) unlink((d + "/bindings_" + std::to_string(n) + ".json").c_str());
        rmdir(dir);
    }
    logf("clean exit");
    if (g_log) fclose(g_log);
    return 0;
}
