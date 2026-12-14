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
// Mouse coordinates follow OpenVR: GL space, (0,0) at the bottom left, scaled by the mouse scale.
#include <openvr.h>

#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <map>
#include <mutex>
#include <string>

using namespace vr;

namespace {

std::recursive_mutex g_mu;
FILE *g_log = nullptr;
bool g_inited = false;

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
    }
    bool PollNextEvent(VREvent_t *e, uint32_t) override {
        std::lock_guard<std::recursive_mutex> l(g_mu);
        if (g_quit_delay > 0 && --g_quit_delay == 0) g_global.push_back(ev(VREvent_Quit));
        if (g_global.empty()) return false;
        *e = g_global.front();
        g_global.pop_front();
        return true;
    }
    void AcknowledgeQuit_Exiting() override { rec("AcknowledgeQuit_Exiting"); }
    void GetOutputDevice(uint64_t *d, ETextureType t, VkInstance_T *inst) override {
        rec("GetOutputDevice type=%d instance_nonnull=%d", (int)t, inst != nullptr);
        *d = 0;
    }
};

uint32_t copy_str(const char *env, char *buf, uint32_t n) {
    const char *v = getenv(env);
    std::string s = v ? v : "";
    if (buf && n) {
        strncpy(buf, s.c_str(), n - 1);
        buf[n - 1] = 0;
    }
    return s.empty() ? 0 : (uint32_t)s.size() + 1;
}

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
        rec("CreateDashboardOverlay key=%s name=%s handle=%llu", key, name, (unsigned long long)*m);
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
        rec("SetOverlayWidthInMeters handle=%llu width=%.2f", (unsigned long long)h, w);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayInputMethod(VROverlayHandle_t h, VROverlayInputMethod m) override {
        rec("SetOverlayInputMethod handle=%llu method=%d", (unsigned long long)h, (int)m);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayMouseScale(VROverlayHandle_t h, const HmdVector2_t *s) override {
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
        rec("SetOverlayTransformAbsolute handle=%llu origin=%d pos=%.2f,%.2f,%.2f", (unsigned long long)h, (int)o,
            m->m[0][3], m->m[1][3], m->m[2][3]);
        return VROverlayError_None;
    }
    EVROverlayError SetOverlayTransformTrackedDeviceRelative(VROverlayHandle_t h, TrackedDeviceIndex_t d, const HmdMatrix34_t *m) override {
        rec("SetOverlayTransformTrackedDeviceRelative handle=%llu device=%u pos=%.2f,%.2f,%.2f", (unsigned long long)h, d,
            m->m[0][3], m->m[1][3], m->m[2][3]);
        return VROverlayError_None;
    }
    EVROverlayError ShowOverlay(VROverlayHandle_t h) override {
        rec("ShowOverlay handle=%llu", (unsigned long long)h);
        return VROverlayError_None;
    }
    bool PollNextOverlayEvent(VROverlayHandle_t h, VREvent_t *e, uint32_t) override {
        std::lock_guard<std::recursive_mutex> l(g_mu);
        auto it = g_ov.find(h);
        if (it == g_ov.end() || it->second.events.empty()) return false;
        *e = it->second.events.front();
        it->second.events.pop_front();
        if (e->eventType == VREvent_OverlayHidden && !getenv("OPENVR_MOCK_NOQUIT")) g_quit_delay = 15;  // let ~0.5 s of frames go by first
        return true;
    }
    EVROverlayError ShowKeyboardForOverlay(VROverlayHandle_t h, EGamepadTextInputMode mode, EGamepadTextInputLineMode line,
                                           uint32_t flags, const char *desc, uint32_t, const char *, uint64_t) override {
        rec("ShowKeyboardForOverlay handle=%llu mode=%d line=%d flags=%u desc=%s", (unsigned long long)h, (int)mode, (int)line,
            flags, desc ? desc : "");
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

FakeSystem g_sys;
FakeCompositor g_comp;
FakeOverlay g_overlay;

}  // namespace

VR_INTERFACE uint32_t VR_CALLTYPE VR_InitInternal2(EVRInitError *e, EVRApplicationType t, const char *) {
    rec("VR_InitInternal2 type=%d", (int)t);
    if (getenv("OPENVR_MOCK_INITFAIL")) {
        *e = VRInitError_Init_NoServerForBackgroundApp;
        return 0;
    }
    g_inited = true;
    *e = VRInitError_None;
    return 42;
}
VR_INTERFACE void VR_CALLTYPE VR_ShutdownInternal() {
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
