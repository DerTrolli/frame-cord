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
// Mouse coordinates follow OpenVR: GL space, (0,0) at the bottom left, scaled by the mouse scale.
#include <openvr.h>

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
#include <vector>

using namespace vr;

namespace {

std::recursive_mutex g_mu;
FILE *g_log = nullptr;
bool g_inited = false;
EVRApplicationType g_type = VRApplication_Other;

bool hands_mode() { return getenv("OPENVR_MOCK_HANDS") != nullptr; }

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
    bool IsInputAvailable() override { return g_scene == 0; }
    void AcknowledgeQuit_Exiting() override { rec("AcknowledgeQuit_Exiting"); }
    // Hands mode ($OPENVR_MOCK_HANDS=1): 0 HMD, 1 left hand (type mock_hand), 2 right controller
    // (type mock_controller). Otherwise no device exists, like the generated stubs answered before.
    ETrackedDeviceClass GetTrackedDeviceClass(TrackedDeviceIndex_t i) override {
        if (!hands_mode() || i > 2) return TrackedDeviceClass_Invalid;
        return i == 0 ? TrackedDeviceClass_HMD : TrackedDeviceClass_Controller;
    }
    bool IsTrackedDeviceConnected(TrackedDeviceIndex_t i) override { return hands_mode() && i <= 2; }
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
        if (hands_mode() && i <= 2) {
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
        d->bActive = g_actions_active;
        d->bState = g_actions_active && g_btn[names.at(a - 10)];
        return VRInputError_None;
    }
    // the hand's own pose; ComputeOverlayIntersection tells the hands apart by it
    EVRInputError GetPoseActionDataRelativeToNow(VRActionHandle_t a, ETrackingUniverseOrigin o, float, InputPoseActionData_t *d, uint32_t, VRInputValueHandle_t) override {
        *d = {};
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
        rec("SetOverlayFlag handle=%llu flag=%d on=%d", (unsigned long long)h, (int)f, (int)on);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayWidthInMeters(VROverlayHandle_t h, float w) override {
        g_width[h] = w;
        rec("SetOverlayWidthInMeters handle=%llu width=%.2f", (unsigned long long)h, w);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayInputMethod(VROverlayHandle_t h, VROverlayInputMethod m) override {
        rec("SetOverlayInputMethod handle=%llu method=%d", (unsigned long long)h, (int)m);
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
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayTransformTrackedDeviceRelative(VROverlayHandle_t h, TrackedDeviceIndex_t d, const HmdMatrix34_t *m) override {
        rec("SetOverlayTransformTrackedDeviceRelative handle=%llu device=%u pos=%.2f,%.2f,%.2f m=%s", (unsigned long long)h, d,
            m->m[0][3], m->m[1][3], m->m[2][3], mat_str(*m).c_str());
        return VROverlayError_None;
    }
    EVROverlayError ShowOverlay(VROverlayHandle_t h) override {
        rec("ShowOverlay handle=%llu", (unsigned long long)h);
        if (h == g_fc_bar) g_bar_visible = true;
        return VROverlayError_None;
    }
    EVROverlayError HideOverlay(VROverlayHandle_t h) override {
        rec("HideOverlay handle=%llu", (unsigned long long)h);
        if (h == g_fc_bar) g_bar_visible = false;
        return VROverlayError_None;
    }
    bool IsOverlayVisible(VROverlayHandle_t h) override { return (h == g_fc_dash && g_fc_visible) || (h == g_fc_bar && g_bar_visible); }
    bool IsDashboardVisible() override { return g_fc_visible; }
    bool ComputeOverlayIntersection(VROverlayHandle_t h, const VROverlayIntersectionParams_t *p, VROverlayIntersectionResults_t *r) override {
        *r = {};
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
        if (getenv("OPENVR_MOCK_EVENTS")) return VROverlayError_None;  // events mode: only what the script sends
        std::lock_guard<std::recursive_mutex> l(g_mu);
        auto &q = g_ov[h].events;
        q.push_back(chr("h"));
        q.push_back(chr("i"));
        q.push_back(ev(VREvent_KeyboardDone));
        q.push_back(ev(VREvent_OverlayHidden));
        return VROverlayError_None;
    }
    void HideKeyboard() override { rec("HideKeyboard"); }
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
