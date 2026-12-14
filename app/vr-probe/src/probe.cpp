// vr-probe: phase 0 probe for a Frame Cord SteamVR overlay on the Steam Frame.
//
// Registers as an overlay app, creates a dashboard overlay and a world overlay (1 m in front of the
// headset at start), fills both with a generated test image, logs every input event the runtime
// delivers (mouse, smooth scroll, keyboard, shown/hidden, quit) and measures what re-uploading the
// image at 30 fps with SetOverlayRaw costs (this process, vrcompositor).
//
//   vr-probe [--seconds N] [--log FILE]      (N defaults to 60; Quit or Ctrl+C ends it earlier)
#include <openvr.h>

#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <csignal>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <fstream>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

using Clock = std::chrono::steady_clock;

namespace {

constexpr int W = 1280, H = 800;
constexpr int GRID = 80;
// KEYBOARD button, in image coordinates (origin top left)
constexpr int KB_X0 = 340, KB_X1 = 940, KB_Y0 = 280, KB_Y1 = 520;
constexpr int FPS = 30;

volatile std::sig_atomic_t g_stop = 0;
void on_signal(int) { g_stop = 1; }

FILE *g_logfile = nullptr;
Clock::time_point g_t0;

double since_start() { return std::chrono::duration<double>(Clock::now() - g_t0).count(); }

void logf(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
void logf(const char *fmt, ...) {
    char msg[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof msg, fmt, ap);
    va_end(ap);
    char line[600];
    snprintf(line, sizeof line, "[%8.3f] %s\n", since_start(), msg);
    fputs(line, stdout);
    fflush(stdout);
    if (g_logfile) {
        fputs(line, g_logfile);
        fflush(g_logfile);
    }
}

// ---- test image ----------------------------------------------------------------------------

// 5x7 glyphs, one byte per row, bit 4 = leftmost column
struct Glyph {
    char c;
    unsigned char rows[7];
};
const Glyph GLYPHS[] = {
    {'K', {0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11}}, {'E', {0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F}},
    {'Y', {0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04}}, {'B', {0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E}},
    {'O', {0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E}}, {'A', {0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11}},
    {'R', {0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11}}, {'D', {0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E}},
};

struct Image {
    std::vector<uint32_t> px = std::vector<uint32_t>(W * H);  // 0xAARRGGBB == BGRA bytes on little endian

    void fill(int x0, int y0, int x1, int y1, uint32_t c) {
        x0 = std::max(x0, 0);
        y0 = std::max(y0, 0);
        x1 = std::min(x1, W);
        y1 = std::min(y1, H);
        for (int y = y0; y < y1; y++)
            for (int x = x0; x < x1; x++) px[y * W + x] = c;
    }
    void text(const char *s, int x, int y, int scale, uint32_t c) {
        for (; *s; s++, x += 6 * scale)
            for (const Glyph &g : GLYPHS)
                if (g.c == *s)
                    for (int r = 0; r < 7; r++)
                        for (int col = 0; col < 5; col++)
                            if (g.rows[r] & (0x10 >> col)) fill(x + col * scale, y + r * scale, x + (col + 1) * scale, y + (r + 1) * scale, c);
    }
};

Image make_base() {
    Image im;
    for (int y = 0; y < H; y++)
        for (int x = 0; x < W; x++) {
            bool a = ((x / GRID) + (y / GRID)) & 1;
            im.px[y * W + x] = a ? 0xFF3C4350 : 0xFF2A2F3A;
        }
    for (int x = 0; x < W; x += GRID) im.fill(x, 0, x + 2, H, 0xFF8899AA);
    for (int y = 0; y < H; y += GRID) im.fill(0, y, W, y + 2, 0xFF8899AA);
    im.fill(0, 0, W, 6, 0xFF55CC55);  // top edge green, bottom edge red: makes a flipped image obvious
    im.fill(0, H - 6, W, H, 0xFF5555DD);
    im.fill(KB_X0, KB_Y0, KB_X1, KB_Y1, 0xFFB5651D);
    im.fill(KB_X0 + 8, KB_Y0 + 8, KB_X1 - 8, KB_Y1 - 8, 0xFFE8A33D);
    const int scale = 12, tw = 8 * 6 * scale - scale;
    im.text("KEYBOARD", KB_X0 + (KB_X1 - KB_X0 - tw) / 2, KB_Y0 + (KB_Y1 - KB_Y0 - 7 * scale) / 2, scale, 0xFF202020);
    return im;
}

bool in_keyboard(float x, float gl_y) {
    float y = H - gl_y;  // OpenVR mouse coordinates have their origin at the bottom left
    return x >= KB_X0 && x < KB_X1 && y >= KB_Y0 && y < KB_Y1;
}

// ---- /proc based CPU measurement -----------------------------------------------------------

// utime+stime of a process in clock ticks, or -1
long proc_ticks(const std::string &pid) {
    std::ifstream f("/proc/" + pid + "/stat");
    std::string s;
    if (!std::getline(f, s)) return -1;
    size_t p = s.rfind(')');
    if (p == std::string::npos) return -1;
    std::istringstream is(s.substr(p + 2));
    std::string tok;
    long ut = 0, st = 0;
    for (int i = 0; i < 13 && (is >> tok); i++) {  // tok 0 = state (field 3); utime is field 14, stime 15
        if (i == 11) ut = atol(tok.c_str());
        if (i == 12) st = atol(tok.c_str());
    }
    return ut + st;
}

std::string find_pid(const char *comm) {
    DIR *d = opendir("/proc");
    if (!d) return "";
    std::string found;
    while (dirent *e = readdir(d)) {
        if (e->d_name[0] < '0' || e->d_name[0] > '9') continue;
        std::ifstream f(std::string("/proc/") + e->d_name + "/comm");
        std::string c;
        if (std::getline(f, c) && c == comm) {
            found = e->d_name;
            break;
        }
    }
    closedir(d);
    return found;
}

// ---- events -------------------------------------------------------------------------------

struct Target {
    const char *name;
    vr::VROverlayHandle_t h;
};

bool g_quit = false;
int g_marker_x = -1, g_marker_y = -1;  // last click, image coordinates

void handle_event(const Target &t, const vr::VREvent_t &e) {
    switch (e.eventType) {
        case vr::VREvent_MouseMove:
        case vr::VREvent_MouseButtonDown:
        case vr::VREvent_MouseButtonUp: {
            const char *kind = e.eventType == vr::VREvent_MouseMove ? "MouseMove" : e.eventType == vr::VREvent_MouseButtonDown ? "MouseDown" : "MouseUp";
            float x = e.data.mouse.x, gy = e.data.mouse.y;
            logf("%s overlay=%s x=%.1f y=%.1f (flipped y=%.1f) button=%u", kind, t.name, x, gy, H - gy, e.data.mouse.button);
            if (e.eventType == vr::VREvent_MouseButtonDown) {
                g_marker_x = (int)x;
                g_marker_y = (int)(H - gy);
                if (in_keyboard(x, gy)) {
                    logf("KEYBOARD area clicked on overlay=%s: ShowKeyboardForOverlay", t.name);
                    vr::EVROverlayError err = vr::VROverlay()->ShowKeyboardForOverlay(
                        t.h, vr::k_EGamepadTextInputModeNormal, vr::k_EGamepadTextInputLineModeSingleLine, vr::KeyboardFlag_Modal,
                        "Frame Cord probe", 256, "", 1);
                    logf("ShowKeyboardForOverlay returned %d", (int)err);
                }
            }
            break;
        }
        case vr::VREvent_ScrollSmooth:
            logf("ScrollSmooth overlay=%s xdelta=%.3f ydelta=%.3f viewportscale=%.3f", t.name, e.data.scroll.xdelta, e.data.scroll.ydelta,
                 e.data.scroll.viewportscale);
            break;
        case vr::VREvent_KeyboardCharInput: {
            char buf[9] = {};
            memcpy(buf, e.data.keyboard.cNewInput, 8);
            logf("KeyboardCharInput overlay=%s text=\"%s\"", t.name, buf);
            break;
        }
        case vr::VREvent_KeyboardDone:
            logf("KeyboardDone overlay=%s", t.name);
            break;
        case vr::VREvent_OverlayShown:
            logf("OverlayShown overlay=%s", t.name);
            break;
        case vr::VREvent_OverlayHidden:
            logf("OverlayHidden overlay=%s", t.name);
            break;
        case vr::VREvent_ImageFailed:
            logf("ImageFailed overlay=%s", t.name);
            break;
        default:
            break;
    }
}

}  // namespace

int main(int argc, char **argv) {
    int seconds = 60;
    const char *logpath = nullptr;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--seconds") && i + 1 < argc) {
            seconds = atoi(argv[++i]);
        } else if (!strcmp(argv[i], "--log") && i + 1 < argc) {
            logpath = argv[++i];
        } else {
            fprintf(stderr, "usage: %s [--seconds N] [--log FILE]\n", argv[0]);
            return strcmp(argv[i], "-h") && strcmp(argv[i], "--help") ? 2 : 0;
        }
    }
    if (seconds < 1) seconds = 1;
    g_t0 = Clock::now();
    if (logpath && !(g_logfile = fopen(logpath, "w"))) {
        fprintf(stderr, "cannot write %s\n", logpath);
        return 2;
    }
    struct sigaction sa = {};
    sa.sa_handler = on_signal;
    sigaction(SIGINT, &sa, nullptr);
    sigaction(SIGTERM, &sa, nullptr);

    logf("vr-probe starting, %d s", seconds);
    vr::EVRInitError ierr = vr::VRInitError_None;
    vr::IVRSystem *sys = vr::VR_Init(&ierr, vr::VRApplication_Overlay);
    if (!sys || ierr != vr::VRInitError_None) {
        logf("VR_Init failed: %s (%s)", vr::VR_GetVRInitErrorAsSymbol(ierr), vr::VR_GetVRInitErrorAsEnglishDescription(ierr));
        return 3;
    }
    logf("VR_Init ok (VRApplication_Overlay), runtime %s", sys->GetRuntimeVersion());
    vr::IVROverlay *ov = vr::VROverlay();
    if (!ov) {
        logf("IVROverlay not available");
        vr::VR_Shutdown();
        return 3;
    }

    vr::VROverlayHandle_t dash = vr::k_ulOverlayHandleInvalid, dashThumb = vr::k_ulOverlayHandleInvalid, world = vr::k_ulOverlayHandleInvalid;
    vr::EVROverlayError e1 = ov->CreateDashboardOverlay("framecord.probe.dashboard", "Frame Cord probe", &dash, &dashThumb);
    vr::EVROverlayError e2 = ov->CreateOverlay("framecord.probe.world", "Frame Cord probe (world)", &world);
    logf("dashboard overlay create=%d handle=%llu, world overlay create=%d handle=%llu", (int)e1, (unsigned long long)dash, (int)e2,
         (unsigned long long)world);
    if (e1 != vr::VROverlayError_None || e2 != vr::VROverlayError_None) {
        vr::VR_Shutdown();
        return 4;
    }
    Target targets[] = {{"dashboard", dash}, {"world", world}};

    const vr::HmdVector2_t scale = {{(float)W, (float)H}};
    for (const Target &t : targets) {
        ov->SetOverlayWidthInMeters(t.h, 1.0f);
        ov->SetOverlayInputMethod(t.h, vr::VROverlayInputMethod_Mouse);
        ov->SetOverlayMouseScale(t.h, &scale);
        ov->SetOverlayFlag(t.h, vr::VROverlayFlags_SendVRSmoothScrollEvents, true);
        ov->SetOverlayFlag(t.h, vr::VROverlayFlags_EnableClickStabilization, true);
    }

    // World overlay 1 m in front of the headset, facing it, fixed in the standing universe
    vr::TrackedDevicePose_t pose = {};
    for (int i = 0; i < 20; i++) {
        sys->GetDeviceToAbsoluteTrackingPose(vr::TrackingUniverseStanding, 0.0f, &pose, 1);
        if (pose.bPoseIsValid) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    if (pose.bPoseIsValid) {
        vr::HmdMatrix34_t m = pose.mDeviceToAbsoluteTracking;
        for (int r = 0; r < 3; r++) m.m[r][3] += -m.m[r][2] * 1.0f;  // HMD looks down its -Z axis
        vr::EVROverlayError te = ov->SetOverlayTransformAbsolute(world, vr::TrackingUniverseStanding, &m);
        logf("world overlay placed at %.2f %.2f %.2f (HMD at %.2f %.2f %.2f) result=%d", m.m[0][3], m.m[1][3], m.m[2][3],
             pose.mDeviceToAbsoluteTracking.m[0][3], pose.mDeviceToAbsoluteTracking.m[1][3], pose.mDeviceToAbsoluteTracking.m[2][3], (int)te);
    } else {
        vr::HmdMatrix34_t m = {{{1, 0, 0, 0}, {0, 1, 0, 0}, {0, 0, 1, -1.0f}}};
        vr::EVROverlayError te = ov->SetOverlayTransformTrackedDeviceRelative(world, vr::k_unTrackedDeviceIndex_Hmd, &m);
        logf("no valid HMD pose; world overlay head-locked 1 m ahead, result=%d", (int)te);
    }
    ov->ShowOverlay(world);

    Image base = make_base();
    std::vector<uint32_t> rgba(W * H);
    auto upload = [&](const Target &t, long frame, std::vector<double> &ms) {
        Image im = base;
        im.fill((int)(frame * 8 % (W - 80)), H - 24, (int)(frame * 8 % (W - 80)) + 80, H - 12, 0xFFFFFFFF);  // moving bar
        if (g_marker_x >= 0) im.fill(g_marker_x - 10, g_marker_y - 10, g_marker_x + 10, g_marker_y + 10, 0xFF0000FF);
        for (int i = 0; i < W * H; i++) {  // BGRA (0xAARRGGBB) -> RGBA bytes
            uint32_t p = im.px[i];
            rgba[i] = (p & 0xFF00FF00u) | ((p >> 16) & 0xFFu) | ((p & 0xFFu) << 16);
        }
        auto a = Clock::now();
        vr::EVROverlayError err = ov->SetOverlayRaw(t.h, rgba.data(), W, H, 4);
        double d = std::chrono::duration<double, std::milli>(Clock::now() - a).count();
        ms.push_back(d);
        if (err != vr::VROverlayError_None) logf("SetOverlayRaw overlay=%s failed: %d", t.name, (int)err);
    };

    std::vector<double> ms;
    std::string comp = find_pid("vrcompositor");
    long comp_t0 = comp.empty() ? -1 : proc_ticks(comp), self_t0 = proc_ticks("self");
    auto run_t0 = Clock::now();
    logf("vrcompositor pid: %s", comp.empty() ? "not found" : comp.c_str());

    long frame = 0;
    auto deadline = run_t0 + std::chrono::seconds(seconds);
    while (!g_stop && !g_quit && Clock::now() < deadline) {
        auto frame_start = Clock::now();
        vr::VREvent_t e;
        while (sys->PollNextEvent(&e, sizeof e)) {
            if (e.eventType == vr::VREvent_Quit) {
                logf("Quit event received");
                g_quit = true;
                sys->AcknowledgeQuit_Exiting();
            }
        }
        for (const Target &t : targets)
            while (ov->PollNextOverlayEvent(t.h, &e, sizeof e)) handle_event(t, e);
        if (g_quit) break;
        for (const Target &t : targets) upload(t, frame, ms);
        frame++;
        std::this_thread::sleep_until(frame_start + std::chrono::microseconds(1000000 / FPS));
    }
    if (g_stop) logf("Signal received, exiting");

    double wall = std::chrono::duration<double>(Clock::now() - run_t0).count();
    long self_t1 = proc_ticks("self"), comp_t1 = comp.empty() ? -1 : proc_ticks(comp);
    double hz = (double)sysconf(_SC_CLK_TCK);
    std::sort(ms.begin(), ms.end());
    double sum = 0;
    for (double v : ms) sum += v;
    size_t n = ms.size();
    logf("SUMMARY run %.1f s, %ld frames, %zu SetOverlayRaw calls (%dx%d RGBA, 2 overlays)", wall, frame, n, W, H);
    if (n)
        logf("SUMMARY SetOverlayRaw ms: avg=%.3f p95=%.3f max=%.3f", sum / n, ms[std::min(n - 1, (size_t)(0.95 * n))], ms[n - 1]);
    else
        logf("SUMMARY SetOverlayRaw ms: no calls");
    logf("SUMMARY CPU%% over the run: vr-probe=%.1f", wall > 0 && self_t0 >= 0 ? 100.0 * (self_t1 - self_t0) / hz / wall : -1.0);
    if (comp_t0 >= 0 && comp_t1 >= 0 && wall > 0)
        logf("SUMMARY CPU%% over the run: vrcompositor=%.1f (percent of one core)", 100.0 * (comp_t1 - comp_t0) / hz / wall);
    else
        logf("SUMMARY CPU%% over the run: vrcompositor=n/a (process not found)");

    ov->DestroyOverlay(dash);
    ov->DestroyOverlay(world);
    vr::VR_Shutdown();
    logf("Clean exit");
    if (g_logfile) fclose(g_logfile);
    return 0;
}
