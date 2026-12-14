// fc-overlay: the Frame Cord SteamVR overlay helper.
//
// Owns OpenVR (VRApplication_Overlay) and one dashboard overlay "Frame Cord" (default 1280x800,
// 1.4 m wide, with a thumbnail). The Electron main process renders Discord offscreen and hands the
// frames over through shared memory; this helper uploads them into a Vulkan image created once and
// calls SetOverlayTexture. SetOverlayRaw is never used (it crashed vrcompositor on the Frame).
//
//   fc-overlay --socket PATH [--shm PATH] [--size WxH] [--width-m M] [--log FILE] [--debug]
//
// Protocol: Electron listens on the Unix socket PATH, this helper connects. Both directions are
// JSON lines (see docs/ARCHITECTURE.md). The shared memory file layout is fixed (see HDR_* below
// and src/main/frameOverlayCore.ts). The helper exits when the socket closes.
// Exit codes: 0 ok (socket closed, SIGTERM, "quit", or SteamVR quit), 2 bad option, 3 VR_Init
// failed (SteamVR not running), 4 overlay creation failed, 5 no usable Vulkan, 6 uploads stopped
// after 10 consecutive SetOverlayTexture errors, 7 cannot connect to the socket.
#include "vkup.hpp"

#include <poll.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <cerrno>
#include <csignal>
#include <cstdarg>
#include <cstdlib>
#include <map>
#include <thread>

using Clock = std::chrono::steady_clock;

namespace {

constexpr int MAX_CONSEC_ERRORS = 10;
constexpr int THUMB = 256;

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
        char line[400];
        va_list ap;
        va_start(ap, fmt);
        int n = vsnprintf(line, sizeof line - 1, fmt, ap);
        va_end(ap);
        if (n <= 0 || n >= (int)sizeof line - 1) return;
        line[n++] = '\n';
        ssize_t w = send(fd, line, (size_t)n, MSG_NOSIGNAL);
        if (w < 0 && errno != EAGAIN && errno != EINTR) closed = true;
        else if (w < n && !warned) {  // slow reader: drop (only input events are sent, never critical ones twice)
            warned = true;
            logf("socket write blocked, dropping messages");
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

// ---- thumbnail --------------------------------------------------------------------------------------

struct Glyph {
    char c;
    unsigned char rows[7];
};
const Glyph GLYPHS[] = {
    {'F', {0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10}},
    {'C', {0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E}},
};

// 256x256 BGRA: dark blue gradient with a white "FC"
std::vector<uint8_t> make_thumbnail() {
    std::vector<uint8_t> px((size_t)THUMB * THUMB * 4);
    for (int y = 0; y < THUMB; y++)
        for (int x = 0; x < THUMB; x++) {
            uint8_t *p = &px[((size_t)y * THUMB + x) * 4];
            p[0] = (uint8_t)(0x90 + y / 4);  // B
            p[1] = (uint8_t)(0x30 + x / 8);  // G
            p[2] = 0x40;                     // R
            p[3] = 0xFF;
        }
    const int scale = 14, adv = 6 * scale;
    const int x0 = (THUMB - (2 * adv - scale)) / 2, y0 = (THUMB - 7 * scale) / 2;
    int gi = 0;
    for (char c : {'F', 'C'}) {
        for (const Glyph &g : GLYPHS)
            if (g.c == c)
                for (int r = 0; r < 7; r++)
                    for (int col = 0; col < 5; col++)
                        if (g.rows[r] & (0x10 >> col))
                            for (int yy = 0; yy < scale; yy++)
                                for (int xx = 0; xx < scale; xx++) {
                                    uint8_t *p = &px[((size_t)(y0 + r * scale + yy) * THUMB + x0 + gi * adv + col * scale + xx) * 4];
                                    p[0] = p[1] = p[2] = 0xFF;
                                }
        gi++;
    }
    return px;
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
        else if (a == "--size" && i + 1 < argc) {
            unsigned w = 0, h = 0;
            if (sscanf(argv[++i], "%ux%u", &w, &h) != 2 || w < 64 || h < 64 || w > 4096 || h > 4096) {
                fprintf(stderr, "bad --size\n");
                return 2;
            }
            W = w;
            H = h;
        } else {
            fprintf(stderr, "usage: %s --socket PATH [--shm PATH] [--size WxH] [--width-m M] [--log FILE] [--debug]\n", argv[0]);
            return a == "-h" || a == "--help" ? 0 : 2;
        }
    }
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
    signal(SIGPIPE, SIG_IGN);
    prctl(PR_SET_PDEATHSIG, SIGTERM);  // the socket close is the main signal; this covers a hung peer thread

    logf("fc-overlay starting (pid %d), %ux%u, %.2f m", (int)getpid(), W, H, width_m);
    Sock sock;
    if (!sock.connect_to(sock_path, 100)) {
        logf("cannot connect to %s", sock_path.c_str());
        return 7;
    }

    vr::EVRInitError ierr = vr::VRInitError_None;
    vr::IVRSystem *sys = vr::VR_Init(&ierr, vr::VRApplication_Overlay);
    if (!sys || ierr != vr::VRInitError_None) {
        logf("VR_Init failed: %s (%s)", vr::VR_GetVRInitErrorAsSymbol(ierr), vr::VR_GetVRInitErrorAsEnglishDescription(ierr));
        sock.send_line("{\"t\":\"error\",\"code\":3,\"msg\":\"VR_Init failed\"}");
        return 3;
    }
    logf("VR_Init ok (VRApplication_Overlay), runtime %s", sys->GetRuntimeVersion());
    vr::IVROverlay *ov = vr::VROverlay();
    vr::IVRCompositor *vrcomp = vr::VRCompositor();
    if (!ov || !vrcomp) {
        logf("IVROverlay/IVRCompositor not available");
        vr::VR_Shutdown();
        return 3;
    }
    vku::Gpu gpu;  // destroyed on every return path, i.e. after VR_Shutdown
    gpu.log = logf;
    vku::Upload main_up, thumb_up;
    if (!vku::init_device(gpu, sys, vrcomp) || !vku::init_upload(gpu, main_up, W, H) || !vku::init_upload(gpu, thumb_up, THUMB, THUMB)) {
        logf("No usable Vulkan device; cannot submit overlay textures (exit 5)");
        sock.send_line("{\"t\":\"error\",\"code\":5,\"msg\":\"no Vulkan\"}");
        vr::VR_Shutdown();
        return 5;
    }

    vr::VROverlayHandle_t dash = vr::k_ulOverlayHandleInvalid, thumb = vr::k_ulOverlayHandleInvalid;
    vr::EVROverlayError ce = ov->CreateDashboardOverlay("framecord.dashboard", "Frame Cord", &dash, &thumb);
    logf("dashboard overlay create=%d handle=%llu thumbnail=%llu", (int)ce, (unsigned long long)dash, (unsigned long long)thumb);
    if (ce != vr::VROverlayError_None) {
        sock.send_line("{\"t\":\"error\",\"code\":4,\"msg\":\"overlay creation failed\"}");
        vr::VR_Shutdown();
        return 4;
    }
    main_up.overlay = dash;
    thumb_up.overlay = thumb;
    const vr::HmdVector2_t scale = {{(float)W, (float)H}};
    ov->SetOverlayWidthInMeters(dash, width_m);
    ov->SetOverlayInputMethod(dash, vr::VROverlayInputMethod_Mouse);
    ov->SetOverlayMouseScale(dash, &scale);
    ov->SetOverlayFlag(dash, vr::VROverlayFlags_SendVRSmoothScrollEvents, true);
    ov->SetOverlayFlag(dash, vr::VROverlayFlags_EnableClickStabilization, true);

    {  // thumbnail, once
        std::vector<uint8_t> t = make_thumbnail();
        vku::write_rect(gpu, thumb_up, t.data(), (size_t)THUMB * 4, 0, 0, THUMB, THUMB);
        if (vku::copy_rect(gpu, thumb_up, 0, 0, THUMB, THUMB)) {
            vr::EVROverlayError te = vku::submit(ov, gpu, thumb_up);
            logf("thumbnail submitted result=%d", (int)te);
        }
    }

    Shm shm;
    Pending pend;
    bool need_full = true;  // the staging buffer does not hold a complete frame yet
    bool visible = false;
    bool gave_up = false, shm_warned = false;
    int consec_errors = 0;
    long uploads = 0, torn = 0, notices = 0, last_n = 0;
    std::map<int, long> err_counts;
    std::vector<double> set_ms, up_ms;
    auto last_visible_check = Clock::now();

    sock.send_line("{\"t\":\"hello\",\"pid\":%d,\"w\":%u,\"h\":%u,\"dashboard\":%llu}", (int)getpid(), W, H, (unsigned long long)dash);

    auto set_visible = [&](bool v, const char *why) {
        if (v == visible) return;
        visible = v;
        logf("dashboard overlay %s (%s)", v ? "visible" : "hidden", why);
        sock.send_line("{\"t\":\"visible\",\"v\":%d}", v ? 1 : 0);
    };

    // A pending mouse move is sent just before the next other event or at the end of a poll batch
    bool move_pending = false;
    float move_x = 0, move_y = 0;
    auto flush_move = [&]() {
        if (!move_pending) return;
        move_pending = false;
        sock.send_line("{\"t\":\"mouse\",\"k\":\"move\",\"x\":%.1f,\"y\":%.1f,\"b\":0}", move_x, move_y);
    };

    bool quit = false;
    auto handle_event = [&](const vr::VREvent_t &e) {
        switch (e.eventType) {
            case vr::VREvent_MouseMove: {
                move_pending = true;
                move_x = e.data.mouse.x;
                move_y = (float)H - e.data.mouse.y;  // OpenVR has the origin at the bottom left
                break;
            }
            case vr::VREvent_MouseButtonDown:
            case vr::VREvent_MouseButtonUp: {
                flush_move();
                sock.send_line("{\"t\":\"mouse\",\"k\":\"%s\",\"x\":%.1f,\"y\":%.1f,\"b\":%u}", e.eventType == vr::VREvent_MouseButtonDown ? "down" : "up",
                               e.data.mouse.x, (float)H - e.data.mouse.y, e.data.mouse.button);
                break;
            }
            case vr::VREvent_ScrollSmooth:
                flush_move();
                sock.send_line("{\"t\":\"scroll\",\"dx\":%.3f,\"dy\":%.3f}", e.data.scroll.xdelta, e.data.scroll.ydelta);
                break;
            case vr::VREvent_OverlayShown:
                set_visible(true, "OverlayShown");
                break;
            case vr::VREvent_OverlayHidden:
                set_visible(false, "OverlayHidden");
                break;
            case vr::VREvent_ImageFailed:
                logf("ImageFailed");
                break;
            default:
                break;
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
        vku::write_rect(gpu, main_up, slot + (size_t)y0 * shm.stride + (size_t)x0 * 4, shm.stride, x0, y0, x1 - x0, y1 - y0);
        uint64_t counter_after = shm.u64(H_COUNTER);
        if (counter_after >= (uint64_t)pend.n + 2) {  // Electron came around to this slot again while we copied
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
        vr::EVROverlayError err = vku::submit(ov, gpu, main_up);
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
        pollfd pfd = {sock.fd, POLLIN, 0};
        poll(&pfd, 1, visible ? 11 : 100);
        for (const std::string &l : sock.read_lines()) handle_line(l);

        vr::VREvent_t e;
        while (sys->PollNextEvent(&e, sizeof e))
            if (e.eventType == vr::VREvent_Quit) {
                logf("Quit event received (SteamVR is shutting down)");
                quit = true;
                sys->AcknowledgeQuit_Exiting();
            }
        while (ov->PollNextOverlayEvent(dash, &e, sizeof e)) handle_event(e);
        flush_move();
        if (quit) break;

        auto now = Clock::now();
        if (now - last_visible_check > std::chrono::milliseconds(500)) {  // reconcile in case an event was missed
            last_visible_check = now;
            set_visible(ov->IsOverlayVisible(dash), "poll");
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
    logf("SUMMARY run %.1f s, %ld frame notices, %ld texture uploads, %ld torn copies dropped, last frame %ld (%ux%u, Vulkan %s)", wall, notices, uploads, torn, last_n,
         W, H, gpu.device_name.c_str());
    stats("SetOverlayTexture", set_ms);
    stats("GPU upload (rows + copy + fence)", up_ms);
    for (const auto &kv : err_counts) logf("SUMMARY SetOverlayTexture error %d (%s): %ld times", kv.first, ov->GetOverlayErrorNameFromEnum((vr::EVROverlayError)kv.first), kv.second);
    sock.send_line("{\"t\":\"bye\"}");

    // Shutdown order matters (on the Frame, vrcompositor crashed reading a client's overlay
    // memory after the client left): hide, give the compositor a frame or two, clear and
    // destroy, wait again, then disconnect. Vulkan images stay alive until after VR_Shutdown.
    ov->HideOverlay(dash);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    ov->ClearOverlayTexture(dash);
    ov->ClearOverlayTexture(thumb);
    ov->DestroyOverlay(dash);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    vr::VR_Shutdown();
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    gpu.destroy();
    if (sock.fd >= 0) close(sock.fd);
    logf("Clean exit");
    if (g_logfile) fclose(g_logfile);
    return gave_up ? 6 : 0;
}
