// fc-overlay: the Frame Cord SteamVR overlay helper.
//
// Owns OpenVR (VRApplication_Overlay) and, unless --no-tab, one dashboard overlay "Frame Cord" (default
// 1280x800, 1.4 m wide, with a thumbnail). The Electron main process renders Discord and hands the
// frames over through shared memory; this helper uploads them into a Vulkan image created once and
// calls SetOverlayTexture. SetOverlayRaw is never used (it crashed vrcompositor on the Frame).
//
//   fc-overlay --socket PATH [--shm PATH] [--size WxH] [--width-m M] [--log FILE] [--debug]
//              [--launcher PATH] [--restart-timeout MS] [--bar-gap M] [--no-bar] [--bar-dump FILE]
//              [--no-tab] [--no-window] [--no-wrist] [--wrist left|right] [--window-hidden] [--state FILE]
//
// --no-tab: no tab and no call bar in SteamVR's menu, for when Steam shows Frame Cord's own window there already
// (two would look like two programs). The floating window is then shown, unlocked or put back by the app's settings
// ("window" lines) and by the double press. Without a floating window there is a tab all the same.
//
// Next to the tab in SteamVR's menu there are:
//   keyboard   Electron says an editable element has focus -> ShowKeyboardForOverlay (not modal, so the
//              panel stays usable); KeyboardCharInput / Done / Closed go back as JSON lines. The overlay
//              also has the control bar keyboard button (VROverlayFlags_EnableControlBarKeyboard). A field of the floating
//              window asks with "win":1 (keyboard.hpp).
//   call bar   buttons under the tab (640x96, strip.hpp): Mute, Deafen, Leave call, Restart, Pop out.
//              State comes from Electron, clicks go back to it. Restart: Electron should answer "restart_ack"
//              within the timeout (default 5 s); if it does not (hung renderer or main), the helper itself
//              starts the launcher (--launcher, default ~/.local/bin/frame-cord) detached, which replaces the instance.
//   window     Discord as a window in the room, also during a game, with its own bar, and the wrist
//              buttons (floating.hpp, docs/OVERLAY-WINDOW.md). --state is where size and distance are kept
//              (default ~/.config/frame-cord/overlay-window.conf).
//
// Protocol: Electron listens on the Unix socket PATH, this helper connects. Both directions are
// JSON lines (docs/ARCHITECTURE.md, docs/OVERLAY-WINDOW.md "Protocol"). The shared memory file layout is fixed (see
// HDR_* below and src/main/frameOverlayCore.ts). The helper exits when the socket closes.
// Exit codes: 0 ok (socket closed, SIGTERM, "quit", or SteamVR quit), 2 bad option, 3 VR_Init
// failed (SteamVR not running; the helper never starts it), 4 overlay creation failed, 5 no usable Vulkan, 6 uploads stopped
// after 10 consecutive SetOverlayTexture errors, 7 cannot connect to the socket, 8 the laser could not be switched off (laser.hpp).
#include "../../vr-probe/src/vrconnect.hpp"
#include "floating.hpp"
#include "strip.hpp"
#include "thumbnail.hpp"
#include "vkup.hpp"
#include "window.hpp"

#include <poll.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cerrno>
#include <csignal>
#include <cstdarg>
#include <cstdlib>
#include <cstdio>
#include <map>
#include <numeric>
#include <thread>

using Clock = std::chrono::steady_clock;

namespace {

constexpr int MAX_CONSEC_ERRORS = 10;
constexpr int THUMB = thumbnail::SIZE;

// Shared memory header (little endian), see frameOverlayCore.ts
constexpr uint32_t HDR_MAGIC = 0x564F4346;  // "FCOV"
constexpr uint32_t HDR_VERSION = 1;
constexpr size_t HDR_SIZE = 4096;  // frames start here
constexpr size_t H_MAGIC = 0, H_VERSION = 4, H_WIDTH = 8, H_HEIGHT = 12, H_STRIDE = 16, H_SLOTS = 20, H_COUNTER = 24, H_READY = 32,
                 H_DX = 40, H_DY = 44, H_DW = 48, H_DH = 52;

volatile std::sig_atomic_t g_stop = 0;
void on_signal(int) { g_stop = 1; }

FILE *g_logfile = nullptr;
Clock::time_point g_t0;
bool g_debug = false;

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

// ---- tiny JSON line helpers (our own, flat, trusted format) ------------------------------------

bool jint(const std::string &s, const char *key, long &out) {
    std::string k = std::string("\"") + key + "\":";
    size_t p = s.find(k);
    if (p == std::string::npos) return false;
    char *end = nullptr;
    long v = strtol(s.c_str() + p + k.size(), &end, 10);
    if (end == s.c_str() + p + k.size()) return false;
    out = v;
    return true;
}

bool jfloat(const std::string &s, const char *key, float &out) {
    const std::string k = std::string("\"") + key + "\":";
    const size_t p = s.find(k);
    if (p == std::string::npos) return false;
    char *end = nullptr;
    const float v = strtof(s.c_str() + p + k.size(), &end);
    return end != s.c_str() + p + k.size() && (out = v, true);
}

bool jstr(const std::string &s, const char *key, std::string &out) {
    std::string k = std::string("\"") + key + "\":\"";
    size_t p = s.find(k);
    if (p == std::string::npos) return false;
    size_t e = s.find('"', p + k.size());
    if (e == std::string::npos) return false;
    out = s.substr(p + k.size(), e - p - k.size());
    return true;
}

// ---- socket ---------------------------------------------------------------------------------------

struct Sock {
    int fd = -1;
    std::string buf;
    bool closed = false;
    bool warned = false;
    std::string out;  // lines the socket did not take yet
    static constexpr size_t OUT_MAX = 64 * 1024;

    bool connect_to(const std::string &path, int tries) {
        for (int i = 0; i < tries && !g_stop; i++) {
            int s = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
            sockaddr_un a = {};
            a.sun_family = AF_UNIX;
            if (path.size() >= sizeof a.sun_path) return false;
            strcpy(a.sun_path, path.c_str());
            if (connect(s, (sockaddr *)&a, sizeof a) == 0) {
                fcntl(s, F_SETFL, fcntl(s, F_GETFL) | O_NONBLOCK);
                fd = s;
                return true;
            }
            close(s);
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        return false;
    }

    void send_line(const char *fmt, ...) __attribute__((format(printf, 2, 3))) {
        if (fd < 0 || closed) return;
        char line[640];
        va_list ap;
        va_start(ap, fmt);
        int n = vsnprintf(line, sizeof line - 1, fmt, ap);
        va_end(ap);
        if (n <= 0 || n >= (int)sizeof line - 1) return;
        line[n++] = '\n';
        // Electron reads too slowly: keep the line for flush_out(). Only mouse moves may get lost (the next one replaces
        // them), never a button release or "visible".
        if (!out.empty() && (strstr(line, "\"k\":\"move\"") || out.size() > OUT_MAX)) {
            if (!warned) logf("socket write blocked, dropping mouse moves");
            warned = true;
            return;
        }
        out.append(line, (size_t)n);
        flush_out();
    }

    void flush_out() {
        while (!out.empty() && fd >= 0 && !closed) {
            ssize_t w = send(fd, out.data(), out.size(), MSG_NOSIGNAL);
            if (w > 0) out.erase(0, (size_t)w);
            else if (w < 0 && errno == EINTR) continue;
            else {
                if (w < 0 && errno != EAGAIN) closed = true;
                break;
            }
        }
    }

    // Appends what is readable; returns complete lines.
    std::vector<std::string> read_lines() {
        std::vector<std::string> out;
        if (fd < 0 || closed) return out;
        char tmp[4096];
        for (;;) {
            ssize_t r = recv(fd, tmp, sizeof tmp, 0);
            if (r > 0) {
                buf.append(tmp, (size_t)r);
                continue;
            }
            if (r == 0) closed = true;
            else if (errno == EINTR) continue;
            else if (errno != EAGAIN) closed = true;
            break;
        }
        size_t p;
        while ((p = buf.find('\n')) != std::string::npos) {
            out.push_back(buf.substr(0, p));
            buf.erase(0, p + 1);
        }
        return out;
    }
};

// ---- shared memory --------------------------------------------------------------------------------

struct Shm {
    const uint8_t *base = nullptr;
    size_t len = 0;
    uint32_t w = 0, h = 0, stride = 0;

    uint32_t u32(size_t off) const { uint32_t v; memcpy(&v, base + off, 4); return v; }
    uint64_t u64(size_t off) const { uint64_t v; memcpy(&v, base + off, 8); return v; }

    bool open_map(const std::string &path, uint32_t want_w, uint32_t want_h) {
        int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC);
        if (fd < 0) return false;
        struct stat st;
        if (fstat(fd, &st) != 0 || (size_t)st.st_size < HDR_SIZE) {
            close(fd);
            return false;
        }
        void *m = mmap(nullptr, (size_t)st.st_size, PROT_READ, MAP_SHARED, fd, 0);
        close(fd);
        if (m == MAP_FAILED) return false;
        base = static_cast<const uint8_t *>(m);
        len = (size_t)st.st_size;
        w = u32(H_WIDTH);
        h = u32(H_HEIGHT);
        stride = u32(H_STRIDE);
        uint32_t slots = u32(H_SLOTS);
        if (u32(H_MAGIC) != HDR_MAGIC || u32(H_VERSION) != HDR_VERSION || w != want_w || h != want_h || stride < w * 4 || slots < 2 ||
            len < HDR_SIZE + (size_t)slots * stride * h) {
            logf("shared memory %s: bad header (magic=%08x version=%u %ux%u stride=%u slots=%u size=%zu), expected %ux%u", path.c_str(), u32(H_MAGIC),
                 u32(H_VERSION), w, h, stride, slots, len, want_w, want_h);
            munmap(const_cast<uint8_t *>(base), len);
            base = nullptr;
            return false;
        }
        return true;
    }
    ~Shm() {
        if (base) munmap(const_cast<uint8_t *>(base), len);
    }
};

// ---- small helpers for the keyboard, the call bar and the restart ---------------------------------------

// Starts the launcher fully detached (double fork + setsid, stdio on /dev/null) so that it survives
// us and is not our child. The launcher stops the running instance (that is us and Electron) and
// starts a new one. Returns false if the launcher is not executable or fork failed.
bool run_launcher(const std::string &path) {
    if (path.empty() || access(path.c_str(), X_OK) != 0) {
        logf("launcher %s is not executable", path.c_str());
        return false;
    }
    pid_t p = fork();
    if (p < 0) return false;
    if (p == 0) {
        setsid();
        pid_t q = fork();
        if (q == 0) {
            signal(SIGPIPE, SIG_DFL);  // ignored signals stay ignored over exec
            signal(SIGTERM, SIG_DFL);
            signal(SIGINT, SIG_DFL);
            sigset_t none;
            sigemptyset(&none);
            sigprocmask(SIG_SETMASK, &none, nullptr);
            int dn = open("/dev/null", O_RDWR);
            if (dn >= 0) {
                dup2(dn, 0);
                dup2(dn, 1);
                dup2(dn, 2);
            }
            for (int fd = 3; fd < 1024; fd++) close(fd);
            execl(path.c_str(), path.c_str(), (char *)nullptr);
            _exit(127);
        }
        _exit(q < 0 ? 1 : 0);
    }
    int st = 0;
    waitpid(p, &st, 0);
    return WIFEXITED(st) && WEXITSTATUS(st) == 0;
}

// ---- ending the whole program ---------------------------------------------------------------------------
// The X on the window means all of Frame Cord. Normally the app quits itself; this is for an app that hangs.

// The word after the closing bracket of /proc/PID/stat: state, parent, ...
int parent_of(int pid) {
    char path[64], b[512] = {};
    snprintf(path, sizeof path, "/proc/%d/stat", pid);
    FILE *f = fopen(path, "r");
    if (!f) return 0;
    const size_t n = fread(b, 1, sizeof b - 1, f);
    fclose(f);
    const char *p = n ? strrchr(b, ')') : nullptr;
    int parent = 0;
    char state;
    return p && sscanf(p + 1, " %c %d", &state, &parent) == 2 ? parent : 0;
}
// Is this process the launcher script? Its command line is "bash <path>" or "<path>".
bool is_launcher(int pid, const std::string &launcher) {
    char path[64], b[1024] = {};
    snprintf(path, sizeof path, "/proc/%d/cmdline", pid);
    FILE *f = pid > 1 && !launcher.empty() ? fopen(path, "r") : nullptr;
    if (!f) return false;
    const size_t n = fread(b, 1, sizeof b - 1, f);
    fclose(f);
    const std::string first(b), second = first.size() + 1 < n ? std::string(b + first.size() + 1) : "";
    return first == launcher || second == launcher;
}

struct Ending {
    static constexpr double ANSWER = 5, LEAVE = 10, KILL = 10;  // seconds: to say quit_ack, then to be gone, then after TERM
    bool on = false, acked = false;
    double t0 = 0, term_t = -1;
    void start(double t) { on = true, t0 = t; }
    void update(double t, int app, const std::string &launcher) {
        if (!on || app <= 1) return;
        if (term_t < 0) {
            if (t - t0 < (acked ? LEAVE : ANSWER)) return;
            term_t = t;
            const int l = parent_of(app);  // it would start the app again if only that one ended
            const bool known = is_launcher(l, launcher);
            logf("Frame Cord does not close by itself: ending %s", known ? "the launcher and the app" : "the app");
            if (known) kill(l, SIGTERM);
            kill(app, SIGTERM);
        } else if (t - term_t > KILL) {
            logf("the app does not react: killing it");
            kill(app, SIGKILL);
            term_t = t;
        }
    }
};

// Where SteamVR finds our action files: a directory that only this user can write to
std::string private_dir() {
    if (const char *r = getenv("XDG_RUNTIME_DIR"); r && *r) {
        const std::string d = std::string(r) + "/frame-cord-overlay";
        struct stat st;
        if ((mkdir(d.c_str(), 0700) == 0 || errno == EEXIST) && lstat(d.c_str(), &st) == 0 && S_ISDIR(st.st_mode) && st.st_uid == getuid()) return d;
    }
    char t[] = "/tmp/frame-cord-overlay-XXXXXX";
    const char *d = mkdtemp(t);
    return d ? d : "";
}
void make_dirs(const std::string &file) {
    for (size_t p = file.find('/', 1); p != std::string::npos; p = file.find('/', p + 1)) mkdir(file.substr(0, p).c_str(), 0755);
}

// ---- placing the call bar under the dashboard overlay -------------------------------------------------
// SetOverlayTransformOverlayRelative is not in the pinned OpenVR (2.x) header, so the pose is derived
// from four points of the dashboard overlay (GetTransformForOverlayCoordinates, tracking space). Only
// the translations of those samples are used (their rotation convention is irrelevant): bottom centre,
// top centre, left and right centre give "up" and "right"; the normal is right x up (toward the viewer).
// Returns false if the four samples do not look like the dashboard plane (wrong size, not perpendicular), so
// that a wrong coordinate convention cannot put the bar somewhere silly.
bool bar_pose(fw::V3 bottom, fw::V3 top, fw::V3 left, fw::V3 right, float width_m, float height_m, float bar_h_m, float gap_m, fw::Pose &out) {
    const fw::V3 up = top - bottom, side = right - left;
    const float hu = fw::len(up), hr = fw::len(side);
    if (hu < 1e-4f || hr < 1e-4f || std::fabs(hu - height_m) > 0.2f * height_m || std::fabs(hr - width_m) > 0.2f * width_m) return false;
    out.y = up * (1.0f / hu), out.x = side * (1.0f / hr), out.z = fw::cross(out.x, out.y);
    out.p = bottom - out.y * (gap_m + bar_h_m / 2) + out.z * 0.004f;
    return std::fabs(fw::dot(out.x, out.y)) <= 0.1f;
}

// ---- state ------------------------------------------------------------------------------------------

struct Pending {
    bool any = false, full = false;
    uint32_t x0 = 0, y0 = 0, x1 = 0, y1 = 0;  // union of the dirty rectangles
    long n = 0;
    int slot = 0;
};

}  // namespace

int main(int argc, char **argv) {
    std::string sock_path, shm_path, logpath;
    uint32_t W = 1280, H = 800;
    float width_m = 1.4f;
    std::string launcher;
    Floating::Options win;
    long restart_timeout_ms = 5000;
    float bar_gap_m = 0.14f;  // below the dashboard's own control bar
    bool want_bar = true, want_tab = true;
    // Minimal: each key is sent as it is pressed. Without it SteamVR collects the text for GetKeyboardText, which we never
    // ask for. Modal stays off so the panel remains usable.
    uint32_t kbd_flags = vr::KeyboardFlag_Minimal | vr::KeyboardFlag_ShowArrowKeys;
    const char *home = getenv("HOME"), *config = getenv("XDG_CONFIG_HOME");
    if (home) launcher = std::string(home) + "/.local/bin/frame-cord";
    if ((config && *config) || home) win.state = (config && *config ? config : std::string(home) + "/.config") + "/frame-cord/overlay-window.conf";
    if (const char *port = getenv("FC_VRSERVER_PORT")) win.port = atoi(port);  // tests
    if (const char *kf = getenv("FC_OVERLAY_KBD_FLAGS")) kbd_flags = (uint32_t)strtoul(kf, nullptr, 0);
    char def_shm[64];
    snprintf(def_shm, sizeof def_shm, "/dev/shm/frame-cord-overlay-%u", (unsigned)getuid());
    shm_path = def_shm;
    g_debug = getenv("FC_OVERLAY_DEBUG") && *getenv("FC_OVERLAY_DEBUG") == '1';
    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        if (a == "--socket" && i + 1 < argc) sock_path = argv[++i];
        else if (a == "--shm" && i + 1 < argc) shm_path = argv[++i];
        else if (a == "--log" && i + 1 < argc) logpath = argv[++i];
        else if (a == "--debug") g_debug = true;
        else if (a == "--width-m" && i + 1 < argc) width_m = (float)atof(argv[++i]);
        else if (a == "--launcher" && i + 1 < argc) launcher = argv[++i];
        else if (a == "--restart-timeout" && i + 1 < argc) restart_timeout_ms = std::max(0L, atol(argv[++i]));
        else if (a == "--bar-gap" && i + 1 < argc) bar_gap_m = (float)atof(argv[++i]);
        else if (a == "--bar-dump" && i + 1 < argc) win.dump = argv[++i];
        else if (a == "--no-bar") want_bar = false;
        else if (a == "--no-tab") want_tab = false;
        else if (a == "--no-window") win.window = false;
        else if (a == "--no-wrist") win.wrist = false;
        else if (a == "--window-hidden") win.hidden = true;
        else if (a == "--state" && i + 1 < argc) win.state = argv[++i];
        else if (a == "--wrist" && i + 1 < argc && (!strcmp(argv[i + 1], "left") || !strcmp(argv[i + 1], "right"))) win.wrist_side = !strcmp(argv[++i], "right");
        else if (a == "--size" && i + 1 < argc) {
            unsigned w = 0, h = 0;
            if (sscanf(argv[++i], "%ux%u", &w, &h) != 2 || w < 64 || h < 64 || w > 4096 || h > 4096) {
                fprintf(stderr, "bad --size\n");
                return 2;
            }
            W = w;
            H = h;
        } else {
            fprintf(stderr, "usage: %s --socket PATH [--shm PATH] [--size WxH] [--width-m M] [--log FILE] [--debug] [--launcher PATH] [--restart-timeout MS] [--bar-gap M] [--no-bar] [--bar-dump FILE] [--no-tab] [--no-window] [--no-wrist] [--wrist left|right] [--window-hidden] [--state FILE]\n", argv[0]);
            return a == "-h" || a == "--help" ? 0 : 2;
        }
    }
    if (!win.window) want_tab = true;  // there has to be something that shows Discord
    if (sock_path.empty()) {
        fprintf(stderr, "--socket is required\n");
        return 2;
    }
    g_t0 = Clock::now();
    if (!logpath.empty() && !(g_logfile = fopen(logpath.c_str(), "a"))) {
        fprintf(stderr, "cannot write %s\n", logpath.c_str());
        return 2;
    }
    struct sigaction sa = {};
    sa.sa_handler = on_signal;
    sigaction(SIGINT, &sa, nullptr);
    sigaction(SIGTERM, &sa, nullptr);
    sigaction(SIGHUP, &sa, nullptr);  // Frame Cord was started from a terminal that is closed now
    signal(SIGPIPE, SIG_IGN);
    prctl(PR_SET_PDEATHSIG, SIGTERM);  // the socket close is the main signal; this covers a hung peer thread

    logf("fc-overlay starting (pid %d), %ux%u, %.2f m", (int)getpid(), W, H, width_m);
    Sock sock;
    if (!sock.connect_to(sock_path, 100)) {
        logf("cannot connect to %s", sock_path.c_str());
        return 7;
    }

    vr::EVRInitError ierr = vr::VRInitError_None;
    vr::IVRSystem *sys = connect_to_running_steamvr(ierr);  // never starts SteamVR
    if (!sys) {
        logf("VR_Init failed: %s (%s)", vr::VR_GetVRInitErrorAsSymbol(ierr), vr::VR_GetVRInitErrorAsEnglishDescription(ierr));
        sock.send_line("{\"t\":\"error\",\"code\":3,\"msg\":\"VR_Init failed\"}");
        return 3;
    }
    const int server_pid = find_vrserver();
    logf("VR_Init ok (VRApplication_Overlay), runtime %s, vrserver pid %d", sys->GetRuntimeVersion(), server_pid);
    vr::IVROverlay *ov = vr::VROverlay();
    vr::IVRCompositor *vrcomp = vr::VRCompositor();
    if (!ov || !vrcomp) {
        logf("IVROverlay/IVRCompositor not available");
        vr::VR_Shutdown();
        return 3;
    }
    win.debug = g_debug;
    if (win.window || win.wrist) win.manifest_dir = private_dir();
    if (win.window) make_dirs(win.state);
    vku::Upload main_up, thumb_up;
    Strip bar;
    Page page([&](const char *line) { sock.send_line("%s", line); });
    Floating floating(win, W, H);
    vku::Gpu gpu;  // destroyed on every return path: after VR_Shutdown, and before the uploads above that it owns
    gpu.log = logf;
    auto no_vulkan = [&] {
        logf("No usable Vulkan device; cannot submit overlay textures (exit 5)");
        sock.send_line("{\"t\":\"error\",\"code\":5,\"msg\":\"no Vulkan\"}");
        floating.stop_threads();
        vr::VR_Shutdown();
        return 5;
    };
    // The owner saw the old blue picture of the tab in red: on its way into the menu red and blue change places when the
    // image is BGRA (the windows are fine). Every Vulkan device can do RGBA, which reads the same either way.
    thumb_up.format = VK_FORMAT_R8G8B8A8_UNORM;
    if (!vku::init_device(gpu, sys, vrcomp) || !vku::init_upload(gpu, main_up, W, H) || !vku::init_upload(gpu, thumb_up, THUMB, THUMB)) return no_vulkan();

    vr::VROverlayHandle_t dash = vr::k_ulOverlayHandleInvalid, thumb = vr::k_ulOverlayHandleInvalid;
    auto no_overlay = [&] {
        sock.send_line("{\"t\":\"error\",\"code\":4,\"msg\":\"overlay creation failed\"}");
        floating.stop_threads();
        vr::VR_Shutdown();
        return 4;
    };
    const vr::HmdVector2_t scale = {{(float)W, (float)H}};
    auto make_tab = [&] {
        const vr::EVROverlayError ce = ov->CreateDashboardOverlay("framecord.dashboard", "Frame Cord", &dash, &thumb);
        logf("dashboard overlay create=%d handle=%llu thumbnail=%llu", (int)ce, (unsigned long long)dash, (unsigned long long)thumb);
        if (ce != vr::VROverlayError_None) return false;
        main_up.overlay = dash;
        thumb_up.overlay = thumb;
        ov->SetOverlayWidthInMeters(dash, width_m);
        ov->SetOverlayInputMethod(dash, vr::VROverlayInputMethod_Mouse);
        ov->SetOverlayMouseScale(dash, &scale);
        ov->SetOverlayFlag(dash, vr::VROverlayFlags_SendVRSmoothScrollEvents, true);
        ov->SetOverlayFlag(dash, vr::VROverlayFlags_EnableClickStabilization, true);
        ov->SetOverlayFlag(dash, vr::VROverlayFlags_EnableControlBarKeyboard, true);  // the control bar gets a keyboard button

        {  // thumbnail, once
            const std::vector<uint8_t> t = thumbnail::pixels();
            vku::write_rect(thumb_up, t.data(), (size_t)THUMB * 4, 0, 0, THUMB, THUMB);
            if (vku::copy_rect(gpu, thumb_up, 0, 0, THUMB, THUMB)) {
                vr::EVROverlayError te = vku::submit(ov, gpu, thumb_up);
                logf("thumbnail submitted result=%d", (int)te);
            }
        }
        return true;
    };
    if (want_tab && !make_tab()) return no_overlay();
    if (!want_tab) logf("no tab in SteamVR's menu (--no-tab)");

    // The call bar: a second, plain overlay. Failing to make it is not fatal.
    const float dash_h_m = width_m * (float)H / (float)W;
    if (want_bar && want_tab) {
        if (!bar.create(ov, gpu, "framecord.callbar", "Frame Cord Call bar", "call bar", {strips::tab_layout(win.window), strips::tab_layout(false)}, width_m / (float)W)) return no_vulkan();
        // Only this one may have the laser all the time: it is up only while the menu is
        if (bar.made) ov->SetOverlayFlag(bar.handle, vr::VROverlayFlags_MakeOverlaysInteractiveIfVisible, true);
        bar.dump = win.dump;
    }
    if (!floating.create(sys, ov, gpu, main_up, page, [&](const char *line) { sock.send_line("%s", line); }, since_start)) return no_vulkan();
    if (win.window && !floating.has_window()) bar.set_layout(ov, 1);  // no Pop out without a window
    if (!want_tab) {
        // Without tab and window nothing would show Discord
        if (!floating.has_window()) {
            floating.destroy_all();
            return no_overlay();
        }
        main_up.overlay = floating.window();  // gets the first picture, so that it has one when it is shown
    }
    bool bar_pose_warned = false, bar_have_pose = false;
    fw::Pose bar_last;
    auto last_pose_check = Clock::now();
    bool kbd_open = false;
    bool kbd_hid = false;  // we hid the tab's keyboard: its "closed", which may come late, is no news for the app
    bool restart_pending = false;
    Clock::time_point restart_at;

    Shm shm;
    Pending pend;
    bool need_full = true;  // the staging buffer does not hold a complete frame yet
    bool tab = false;                             // the tab is what the menu shows now
    bool visible = false;                         // somebody can see Discord's page: in the tab, or in the window
    bool tab_stale = false;                       // the image is newer than what SteamVR has for the tab
    Ending ending;
    const auto app_pid = [&] {
        ucred c = {};
        socklen_t n = sizeof c;
        return getsockopt(sock.fd, SOL_SOCKET, SO_PEERCRED, &c, &n) == 0 ? (int)c.pid : 0;
    };
    bool gave_up = false, shm_warned = false, server_lost = false;
    int consec_errors = 0;
    long uploads = 0, torn = 0, notices = 0, last_n = 0;
    std::map<int, long> err_counts;
    std::vector<double> set_ms, up_ms;
    auto last_visible_check = Clock::now();

    // "kbd": 1 says that "kbd" lines with "win" are understood
    sock.send_line("{\"t\":\"hello\",\"pid\":%d,\"w\":%u,\"h\":%u,\"dashboard\":%llu,\"bar\":%d,\"v\":2,\"window\":%d,\"wrist\":%d,\"kbd\":1}", (int)getpid(), W, H, (unsigned long long)dash,
                   bar.ok ? 1 : 0, floating.has_window() ? 1 : 0, floating.has_wrist() ? 1 : 0);

    // Returns false when the bar can't sit under the dashboard; then it stays hidden. It must
    // never be head-locked (user: stuck in peripheral vision, useless when the menu closes).
    auto place_bar = [&]() -> bool {
        auto sample = [&](float x, float y, fw::V3 &o) {
            vr::HmdVector2_t c = {{x, y}};
            vr::HmdMatrix34_t t;
            if (ov->GetTransformForOverlayCoordinates(dash, vr::TrackingUniverseStanding, c, &t) != vr::VROverlayError_None) return false;
            o = fw::from_vr(t).p;
            return true;
        };
        fw::V3 b, t, l, r;
        fw::Pose p;
        if (sample(W / 2.0f, 0, b) && sample(W / 2.0f, (float)H, t) && sample(0, H / 2.0f, l) && sample((float)W, H / 2.0f, r) &&
            bar_pose(b, t, l, r, width_m, dash_h_m, bar.height_m(), bar_gap_m, p)) {
            if (bar_have_pose && fw::len(p.p - bar_last.p) + fw::len(p.x - bar_last.x) + fw::len(p.y - bar_last.y) < 5e-4f) return true;
            bar_last = p, bar_have_pose = true;
            const vr::HmdMatrix34_t m = fw::to_vr(p);
            ov->SetOverlayTransformAbsolute(bar.handle, vr::TrackingUniverseStanding, &m);
            return true;
        }
        if (!bar_pose_warned) logf("call bar: cannot derive the dashboard pose, bar stays hidden");
        bar_pose_warned = true;
        return false;
    };
    auto show_bar = [&](bool on) {
        if (bar.ok) bar.show(ov, gpu, on && place_bar(), g_debug);
    };

    // What the app paints for. Both can be true, or one after the other: the app must not notice a change from one to
    // the other, so nothing is sent then, and SteamVR gets the newest image from here.
    auto update_visible = [&]() {
        const bool now = tab || floating.seen();
        if (now == visible) return;
        visible = now;
        sock.send_line("{\"t\":\"visible\",\"v\":%d}", visible ? 1 : 0);
    };
    auto set_tab = [&](bool v, const char *why) {
        if (v == tab || !want_tab) return;
        tab = v;
        logf("dashboard overlay %s (%s)", v ? "visible" : "hidden", why);
        if (!v) page.release(Page::TAB);
        update_visible();
        show_bar(v);
    };
    if (bar.ok) bar.draw(ov, gpu, g_debug);  // the overlay has a texture before it is ever shown

    bool quit = false;
    auto handle_event = [&](const vr::VREvent_t &e) {
        // While the window has a keyboard, one that shows up here is that one too, and must not be forwarded twice
        const bool windows_keyboard = floating.keyboard_active();
        if (windows_keyboard) floating.keyboard_event(e, WinKeyboard::TAB);
        switch (e.eventType) {
            // OpenVR has the origin at the bottom left
            case vr::VREvent_MouseMove: page.move(e.data.mouse.x, (float)H - e.data.mouse.y); break;
            case vr::VREvent_MouseButtonDown:
            case vr::VREvent_MouseButtonUp:
                page.button(Page::TAB, e.eventType == vr::VREvent_MouseButtonDown, e.data.mouse.x, (float)H - e.data.mouse.y, e.data.mouse.button);
                break;
            case vr::VREvent_ScrollSmooth: page.scroll(e.data.scroll.xdelta, e.data.scroll.ydelta); break;
            case vr::VREvent_OverlayShown:
                set_tab(true, "OverlayShown");
                break;
            case vr::VREvent_OverlayHidden:
                set_tab(false, "OverlayHidden");
                break;
            case vr::VREvent_ImageFailed:
                logf("ImageFailed");
                break;
            case vr::VREvent_KeyboardCharInput: {
                if (windows_keyboard) break;
                const std::string line = key_line(keyboard_data(e));
                if (line.empty()) break;
                if (g_debug) logf("KeyboardCharInput");
                sock.send_line("%s", line.c_str());
                break;
            }
            case vr::VREvent_KeyboardDone:
                if (windows_keyboard) break;
                logf("KeyboardDone");
                sock.send_line("{\"t\":\"kbd_done\"}");
                break;
            case vr::VREvent_KeyboardClosed:
                if (windows_keyboard || kbd_hid) break;
                kbd_open = false;
                logf("KeyboardClosed");
                sock.send_line("{\"t\":\"kbd_closed\"}");
                break;
            default:
                break;
        }
    };

    auto bar_click = [&](int b) {
        logf("call bar: %s clicked", strips::id_name(b));
        if (b == strips::POP) return floating.menu_button();
        sock.send_line("{\"t\":\"bar_click\",\"id\":\"%s\"}", strips::id_name(b));
        if (b == strips::RESTART) {  // Electron must acknowledge, or we replace the instance ourselves
            restart_pending = true;
            restart_at = Clock::now();
        }
    };

    auto handle_line = [&](const std::string &line) {
        std::string t;
        if (!jstr(line, "t", t)) return;
        if (t == "frame") {
            long n = 0, slot = 0, x = 0, y = 0, w = 0, h = 0;
            jint(line, "n", n);
            jint(line, "slot", slot);
            bool have_rect = jint(line, "x", x) && jint(line, "y", y) && jint(line, "w", w) && jint(line, "h", h) && w > 0 && h > 0;
            if (!have_rect) {
                x = 0;
                y = 0;
                w = W;
                h = H;
            }
            uint32_t x0 = (uint32_t)std::max(0L, std::min(x, (long)W)), y0 = (uint32_t)std::max(0L, std::min(y, (long)H));
            uint32_t x1 = (uint32_t)std::max(0L, std::min(x + w, (long)W)), y1 = (uint32_t)std::max(0L, std::min(y + h, (long)H));
            if (x1 <= x0 || y1 <= y0) return;
            if (!pend.any) {
                pend.x0 = x0, pend.y0 = y0, pend.x1 = x1, pend.y1 = y1;
            } else {
                pend.x0 = std::min(pend.x0, x0), pend.y0 = std::min(pend.y0, y0);
                pend.x1 = std::max(pend.x1, x1), pend.y1 = std::max(pend.y1, y1);
            }
            pend.any = true;
            pend.n = n;
            pend.slot = (int)(slot & 1);
            notices++;
        } else if (t == "quit") {
            logf("quit requested by Electron");
            g_stop = 1;
        } else if (t == "kbd") {
            long show = 0, multi = 0, maxc = 0, win_kbd = 0;
            jint(line, "show", show);
            jint(line, "win", win_kbd);
            // one keyboard at a time: whatever is asked for now, the window's ends unless it is for the window again
            if (!show || !win_kbd) floating.close_keyboard(show ? "the menu tab wants it" : "no field any more", false);
            if (!show) {
                if (kbd_open) ov->HideKeyboard(), kbd_hid = true;
                kbd_open = false;
                logf("keyboard hidden");
                return;
            }
            jint(line, "multi", multi);
            jint(line, "max", maxc);
            std::string desc;
            jstr(line, "desc", desc);
            if (maxc <= 0 || maxc > 100000) maxc = 2000;
            if (win_kbd) {
                if (kbd_open) ov->HideKeyboard(), kbd_open = false, kbd_hid = true;
                floating.keyboard(desc, kbd_flags);
                return;
            }
            if (!tab) {  // the page can focus a text box by itself, also while a game runs
                logf("keyboard not shown: the dashboard tab is hidden");
                sock.send_line("{\"t\":\"kbd_closed\"}");
                return;
            }
            vr::EVROverlayError ke = ov->ShowKeyboardForOverlay(dash, vr::k_EGamepadTextInputModeNormal,
                                                                (vr::EGamepadTextInputLineMode)(multi ? 1 : vr::k_EGamepadTextInputLineModeSingleLine), kbd_flags,
                                                                desc.c_str(), (uint32_t)maxc, "", 0);
            kbd_open = ke == vr::VROverlayError_None;
            kbd_hid = false;
            logf("keyboard shown (%s line, max %ld) result=%d", multi ? "multi" : "single", maxc, (int)ke);
            if (ke != vr::VROverlayError_None) sock.send_line("{\"t\":\"kbd_closed\"}");
        } else if (t == "bar") {
            long m = 0, d = 0, c = 0;
            jint(line, "muted", m);
            jint(line, "deaf", d);
            jint(line, "call", c);
            strips::State ns = bar.state;
            ns.muted = m != 0, ns.deafened = d != 0, ns.in_call = c != 0;
            bar.set_state(ns);
            floating.set_call(ns.muted, ns.deafened, ns.in_call);
        } else if (t == "win") {  // what we told the app before we were started again
            long fresh = 0, open = 0, pin = 0, lock = 0, block = 0;
            float w = 0;
            std::string pose;
            jint(line, "fresh", fresh), jint(line, "open", open), jint(line, "pin", pin), jint(line, "lock", lock), jint(line, "block", block);
            jfloat(line, "w", w), jstr(line, "pose", pose);
            floating.restore(fresh != 0, open != 0, pin != 0, lock != 0, block != 0, w, pose);
        } else if (t == "window") {  // the buttons in the app's settings, what Pop out and Put back in the tab do
            std::string what;
            jstr(line, "do", what);
            logf("window: %s asked for in the settings", what.c_str());
            if (what == "show") floating.show_window();
            else if (what == "put_back") floating.put_back_window();
        } else if (t == "figures") {  // the app's detailed log: our own work, and what SteamVR counted for the running game. Only sums
            const auto sum = [](const std::vector<double> &v) { return std::accumulate(v.begin(), v.end(), 0.0); };
            vr::Compositor_CumulativeStats c = {};
            vrcomp->GetCumulativeStats(&c, sizeof c);
            sock.send_line("{\"t\":\"figures\",\"uploads\":%ld,\"torn\":%ld,\"upload_ms\":%.0f,\"submit_ms\":%.0f,\"game\":%u,\"presents\":%u,\"dropped\":%u,\"reprojected\":%u,"
                           "\"timed_out\":%u,\"frames\":%u,\"game_cpu_ms\":%.0f,\"game_gpu_ms\":%.0f,\"steamvr_cpu_ms\":%.0f,\"steamvr_gpu_ms\":%.0f,\"target_ms\":%.0f}",
                           uploads, torn, sum(up_ms), sum(set_ms), c.m_nPid, c.m_nNumFramePresents, c.m_nNumDroppedFrames, c.m_nNumReprojectedFrames, c.m_nNumTimedOut, c.m_nNumFrameSubmits,
                           (double)c.m_flSumApplicationCPUTimeMS, (double)c.m_flSumApplicationGPUTimeMS, (double)c.m_flSumCompositorCPUTimeMS, (double)c.m_flSumCompositorGPUTimeMS,
                           (double)c.m_flSumTargetFrameTimes);
        } else if (t == "quit_ack") {
            if (ending.on && !ending.acked) logf("the app is closing");
            ending.acked = true;
        } else if (t == "restart_ack") {
            if (restart_pending) logf("restart acknowledged by Electron");
            restart_pending = false;
        }
    };

    auto apply_frame = [&]() {
        pend.any = false;
        if (!shm.base && !shm.open_map(shm_path, W, H)) {
            if (!shm_warned) logf("shared memory %s not usable yet", shm_path.c_str());
            shm_warned = true;
            need_full = true;
            return;
        }
        uint32_t x0 = pend.x0, y0 = pend.y0, x1 = pend.x1, y1 = pend.y1;
        if (need_full) x0 = 0, y0 = 0, x1 = W, y1 = H;
        const uint8_t *slot = shm.base + HDR_SIZE + (size_t)pend.slot * shm.stride * H;
        auto t0 = Clock::now();
        vku::write_rect(main_up, slot + (size_t)y0 * shm.stride + (size_t)x0 * 4, shm.stride, x0, y0, x1 - x0, y1 - y0);
        // Electron writes frame n + 2 into this slot while the counter is still n + 1, so any newer frame can mean a mixed
        // copy. The notice for the newer frame is on its way. The fence keeps the copy above before the counter read.
        std::atomic_thread_fence(std::memory_order_acquire);
        if (shm.u64(H_COUNTER) > (uint64_t)pend.n) {
            torn++;
            need_full = true;
            return;
        }
        if (!vku::copy_rect(gpu, main_up, x0, y0, x1 - x0, y1 - y0)) {
            gave_up = true;
            logf("GPU upload failed, stopping uploads");
            return;
        }
        need_full = false;
        up_ms.push_back(std::chrono::duration<double, std::milli>(Clock::now() - t0).count());
        auto a = Clock::now();
        // At the start neither shows it yet: the tab gets a texture before it is ever opened
        vr::EVROverlayError err = tab || !floating.showing() ? vku::submit(ov, gpu, main_up) : vr::VROverlayError_None;
        tab_stale = !tab && floating.showing();
        if (floating.showing() && err == vr::VROverlayError_None) err = floating.submit();
        set_ms.push_back(std::chrono::duration<double, std::milli>(Clock::now() - a).count());
        uploads++;
        last_n = pend.n;
        if (g_debug) {
            uint32_t px0, pxc;
            memcpy(&px0, main_up.mapped, 4);
            memcpy(&pxc, main_up.mapped + ((size_t)(H / 2) * W + W / 2) * 4, 4);
            logf("frame n=%ld slot=%d rect=%u,%u %ux%u px00=%08x center=%08x", pend.n, pend.slot, x0, y0, x1 - x0, y1 - y0, px0, pxc);
        }
        if (err == vr::VROverlayError_None) {
            consec_errors = 0;
        } else {
            need_full = true;
            if (err_counts[(int)err]++ == 0) logf("SetOverlayTexture failed: %d (%s) [first occurrence of this code]", (int)err, ov->GetOverlayErrorNameFromEnum(err));
            if (++consec_errors >= MAX_CONSEC_ERRORS) {
                gave_up = true;
                logf("%d consecutive SetOverlayTexture errors (last %d); stopping uploads", consec_errors, (int)err);
            }
        }
    };

    auto run_t0 = Clock::now();
    while (!g_stop && !quit && !sock.closed && !gave_up) {
        pollfd pfd[2] = {{sock.fd, (short)(sock.out.empty() ? POLLIN : POLLIN | POLLOUT), 0}, {floating.wake_fd(), POLLIN, 0}};
        poll(pfd, 2, std::min(tab ? 11 : 100, floating.wait_ms()));
        sock.flush_out();
        for (const std::string &l : sock.read_lines()) handle_line(l);

        vr::VREvent_t e;
        while (sys->PollNextEvent(&e, sizeof e)) {
            if (e.eventType == vr::VREvent_Quit) {
                logf("Quit event received (SteamVR is shutting down)");
                quit = true;
                sys->AcknowledgeQuit_Exiting();
            } else if (floating.any()) floating.vr_event(e);
            if (e.eventType == vr::VREvent_KeyboardClosed_Global && want_tab && !kbd_hid && e.data.keyboard.overlayHandle == dash) {
                kbd_open = false;
                logf("KeyboardClosed (global)");
                sock.send_line("{\"t\":\"kbd_closed\"}");
            }
        }
        if (want_tab)
            while (ov->PollNextOverlayEvent(dash, &e, sizeof e)) handle_event(e);
        if (bar.ok)
            while (ov->PollNextOverlayEvent(bar.handle, &e, sizeof e))
                if (const int b = bar.event(e); b != strips::NONE) bar_click(b);
        floating.events();
        page.flush();
        if (quit) break;
        floating.step();
        // The page is in use where it can be seen; with both in sight, where it was pressed last
        if (tab != floating.showing()) page.on(tab ? Page::TAB : Page::WINDOW);
        update_visible();
        if (main_up.has_texture && tab && tab_stale) tab_stale = false, vku::submit(ov, gpu, main_up);
        strips::State bs = bar.state;
        bs.window_open = floating.state().window, bs.locked = floating.state().locked;
        bar.set_state(bs);
        if (floating.closing() && !ending.on) {
            logf("closing Frame Cord");
            restart_pending = false;
            ending.start(since_start());
            sock.send_line("{\"t\":\"quit_app\"}");
        }
        ending.update(since_start(), app_pid(), launcher);

        auto now = Clock::now();
        if (now - last_visible_check > std::chrono::milliseconds(500)) {  // reconcile in case an event was missed
            last_visible_check = now;
            if (process_gone(server_pid)) {  // it crashed: no Quit event, and nothing would ever end this loop
                logf("SteamVR's server (pid %d) is gone", server_pid);
                server_lost = true;
                break;
            }
            if (want_tab) set_tab(ov->IsOverlayVisible(dash), "poll");
        }
        if (bar.ok && tab && now - last_pose_check > std::chrono::milliseconds(200)) {  // the user may move the dashboard
            last_pose_check = now;
            if (bar.shown) place_bar();
            else show_bar(true);  // the pose was not known yet when the tab opened
        }
        if (bar.ok && bar.shown && bar.dirty) bar.draw(ov, gpu, g_debug);
        if (restart_pending && now - restart_at > std::chrono::milliseconds(restart_timeout_ms)) {
            restart_pending = false;
            logf("Electron did not answer the restart request within %ld ms: starting the launcher %s", restart_timeout_ms, launcher.c_str());
            if (!run_launcher(launcher)) logf("could not start the launcher");
        }
        // upload while visible, and once at the start so the overlay has a texture
        if (pend.any && !gave_up && (visible || !main_up.has_texture)) apply_frame();
    }
    if (g_stop) logf("Stop requested (signal or Electron)");
    if (sock.closed) logf("Socket closed, exiting");
    if (gave_up) logf("Uploads stopped because of errors");

    double wall = std::chrono::duration<double>(Clock::now() - run_t0).count();
    auto stats = [&](const char *label, std::vector<double> &v) {
        std::sort(v.begin(), v.end());
        double sum = 0;
        for (double x : v) sum += x;
        size_t n = v.size();
        if (n) logf("SUMMARY %s ms: avg=%.3f p95=%.3f max=%.3f (%zu calls)", label, sum / n, v[std::min(n - 1, (size_t)(0.95 * n))], v[n - 1], n);
        else logf("SUMMARY %s ms: no calls", label);
    };
    if (server_lost) floating.server_lost();
    else floating.hide_all();  // first of all: the controllers go back to the game
    floating.stop_threads();
    logf("SUMMARY call bar: %ld texture uploads", bar.uploads);
    floating.summary();
    logf("SUMMARY run %.1f s, %ld frame notices, %ld texture uploads, %ld torn copies dropped, last frame %ld (%ux%u, Vulkan %s)", wall, notices, uploads, torn, last_n,
         W, H, gpu.device_name.c_str());
    stats("SetOverlayTexture", set_ms);
    stats("GPU upload (rows + copy + fence)", up_ms);
    for (const auto &kv : err_counts) logf("SUMMARY SetOverlayTexture error %d (%s): %ld times", kv.first, ov->GetOverlayErrorNameFromEnum((vr::EVROverlayError)kv.first), kv.second);
    if (quit) {  // Electron stops painting while this waits below
        set_tab(false, "SteamVR quits");
        if (visible) sock.send_line("{\"t\":\"visible\",\"v\":0}");
    }
    sock.send_line(quit ? "{\"t\":\"bye\",\"quit\":1}" : "{\"t\":\"bye\"}");  // quit: SteamVR ends

    // Shutdown order matters (on the Frame, vrcompositor crashed reading a client's overlay
    // memory after the client left): hide, give the compositor a frame or two, clear and
    // destroy, wait again, then disconnect. Vulkan images stay alive until after VR_Shutdown.
    // Without a server there is nobody left to tell.
    if (server_lost) {
        vr::VR_Shutdown();
        gpu.destroy();
        logf("Exit without SteamVR");
        if (sock.fd >= 0) close(sock.fd);
        if (g_logfile) fclose(g_logfile);
        return 0;
    }
    if (kbd_open) ov->HideKeyboard();
    kbd_open = false;  // lines are still read while SteamVR ends, and nothing may be called after VR_Shutdown
    if (want_tab) ov->HideOverlay(dash);
    if (bar.made) ov->HideOverlay(bar.handle);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    if (want_tab) {
        ov->ClearOverlayTexture(dash);
        ov->ClearOverlayTexture(thumb);
    }
    floating.destroy_all();
    if (bar.made) {
        ov->ClearOverlayTexture(bar.handle);
        ov->DestroyOverlay(bar.handle);
    }
    if (want_tab) ov->DestroyOverlay(dash);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    vr::VR_Shutdown();
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    gpu.destroy();
    // SteamVR is quitting. Electron starts a new helper about 1 s after this one ends, and a server that is still on its
    // way out could accept it. Leave only when the server is gone (at most 20 s), so the new helper finds no SteamVR and waits.
    if (quit) {
        for (int i = 0; i < 200 && !g_stop && !sock.closed && server_pid > 0 && !process_gone(server_pid); i++) {
            pollfd pfd = {sock.fd, POLLIN, 0};
            poll(&pfd, 1, 100);
            for (const std::string &l : sock.read_lines()) handle_line(l);
        }
        if (server_pid > 0) logf("SteamVR's server is %s", process_gone(server_pid) ? "gone" : "still there");
    }
    if (sock.fd >= 0) close(sock.fd);
    logf("Clean exit");
    if (g_logfile) fclose(g_logfile);
    return gave_up ? 6 : 0;
}
