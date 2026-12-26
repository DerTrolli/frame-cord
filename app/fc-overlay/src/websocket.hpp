// Live button states from SteamVR's own web server on 127.0.0.1:27062, the way its controller binding page gets them.
// It works whatever program has the input, so also while a game runs. It is undocumented: a SteamVR update can break it,
// and then the helper reads the buttons as SteamVR actions instead (buttons.hpp).
//
// The protocol was worked out by Frametop (input/vrws.py, MIT, Copyright (c) 2026 DeeJanuz). This code is our own; the
// same client in Python is tools/game-probe.py.
//
// One thread does all of it and sleeps in poll(). Only changes of the buttons we use reach the helper: take() hands them
// over and wake_fd() becomes readable. A stick never stands still, so it wakes nobody: stick() is asked while it matters.
// Nothing here logs a device path, it can hold a serial number.
#pragma once
#include "buttons.hpp"
#include "json.hpp"

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/eventfd.h>
#include <sys/random.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

class WebButtons {
public:
    using LogFn = void (*)(const char *fmt, ...);
    struct Event {
        int side, button;
        bool down;
        double t;
    };

    // now: seconds on the clock the events are stamped with. show: the name of the button for the double press.
    bool start(int port, const std::string &show, double (*now)(), LogFn log) {
        port_ = port, show_ = show, now_ = now, log_ = log;
        origin_ = "http://127.0.0.1:" + std::to_string(port);
        referer_ = origin_ + "/dashboard/controllerbinding.html";
        stop_fd_ = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK), wake_fd_ = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
        if (stop_fd_ < 0 || wake_fd_ < 0) return false;
        thread_ = std::thread([this] { run(); });
        return true;
    }
    void stop() {
        if (thread_.joinable()) {
            signal(stop_fd_);
            thread_.join();
        }
        for (int *fd : {&stop_fd_, &wake_fd_})
            if (*fd >= 0) close(*fd), *fd = -1;
    }
    ~WebButtons() { stop(); }

    int wake_fd() const { return wake_fd_; }
    // Whether this hand's controller has said anything over the current connection
    bool live(int side) const { return live_[side]; }
    // The changes since the last call, oldest first
    std::vector<Event> take() {
        uint64_t n;
        if (wake_fd_ >= 0 && read(wake_fd_, &n, sizeof n) < 0) n = 0;
        std::lock_guard<std::mutex> l(m_);
        return std::exchange(events_, {});
    }
    // This hand's stick, as far as it is known at time t
    btn::Stick::Web stick(int side, double t) {
        std::lock_guard<std::mutex> l(m_);
        return t - heard_[side] < SILENT ? stick_[side] : btn::Stick::Web();
    }

private:
    static constexpr double SILENT = 1.5;                      // seconds: a stick counts this long after its controller fell silent. ASK is shorter, and its answer holds the whole state
    static constexpr double ASK = 1, LOOK = 5, LOOK_SOON = 2;  // seconds: ask a silent controller again; look for other controllers, sooner while one is missing
    static constexpr size_t MOST = 4u << 20;                   // bytes of one message or answer; more is not SteamVR
    struct Device {
        int side;
        std::string type;
        double heard = -10, asked = -10;
        bool click[btn::COUNT] = {}, down[btn::COUNT] = {};
    };
    int port_ = 0, stop_fd_ = -1, wake_fd_ = -1;
    std::string show_, origin_, referer_, said_;
    double (*now_)() = nullptr;
    LogFn log_ = nullptr;
    std::thread thread_;
    std::mutex m_;
    std::vector<Event> events_;
    btn::Stick::Web stick_[2];
    double heard_[2] = {-10, -10};  // when the controller that has it last said anything
    std::atomic<bool> live_[2] = {{false}, {false}};
    std::map<std::string, Device> devices_;  // by device path
    int fd_ = -1;
    std::string in_, message_, box_;  // bytes not used yet, parts of a message, where SteamVR sends the states to

    static void signal(int fd) {
        const uint64_t one = 1;
        if (write(fd, &one, sizeof one) < 0) return;
    }
    void say(const std::string &s) {  // once per change
        if (s != said_) log_("web socket: %s", s.c_str());
        said_ = s;
    }
    // True when fd is ready; false after ms, or at once when stop() was called.
    bool ready(int fd, short what, int ms) {
        pollfd p[2] = {{fd, what, 0}, {stop_fd_, POLLIN, 0}};
        for (;;) {
            const int n = poll(p, 2, ms);
            if (n < 0 && errno == EINTR) continue;
            return n > 0 && !p[1].revents && p[0].revents;
        }
    }
    static bool is_set(int fd) {
        pollfd p = {fd, POLLIN, 0};
        return poll(&p, 1, 0) > 0;
    }

    int dial() {
        const int fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
        if (fd < 0) return -1;
        sockaddr_in a = {};
        a.sin_family = AF_INET;
        a.sin_port = htons((uint16_t)port_);
        a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        int err = 0;
        socklen_t n = sizeof err;
        if (connect(fd, (sockaddr *)&a, sizeof a) == 0 ||
            (errno == EINPROGRESS && ready(fd, POLLOUT, 3000) && getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &n) == 0 && err == 0)) {
            const int on = 1;
            setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
            return fd;
        }
        close(fd);
        return -1;
    }
    bool send_all(int fd, const std::string &s) {
        for (size_t at = 0; at < s.size();) {
            const ssize_t n = send(fd, s.data() + at, s.size() - at, MSG_NOSIGNAL);
            if (n > 0) at += (size_t)n;
            else if (n < 0 && errno == EINTR) continue;
            else if (n < 0 && errno == EAGAIN && ready(fd, POLLOUT, 3000)) continue;
            else return false;
        }
        return true;
    }
    // Appends what has arrived. False: closed or failed.
    static bool receive(int fd, std::string &to) {
        char b[16384];
        const ssize_t n = recv(fd, b, sizeof b, 0);
        if (n > 0) to.append(b, (size_t)n);
        return n > 0 || (n < 0 && (errno == EAGAIN || errno == EINTR));
    }

    // GET /input/getstate.json: the controllers SteamVR knows
    bool look() {
        const int fd = dial();
        if (fd < 0) return false;
        std::string r;
        const double until = now_() + 3;
        bool ok = send_all(fd, "GET /input/getstate.json HTTP/1.1\r\nHost: 127.0.0.1:" + std::to_string(port_) + "\r\nReferer: " + referer_ + "\r\nConnection: close\r\n\r\n");
        size_t body = std::string::npos, want = std::string::npos;
        while (ok && r.size() < MOST && now_() < until) {
            if (body == std::string::npos && (body = r.find("\r\n\r\n")) != std::string::npos) {
                std::string head = r.substr(0, body);
                body += 4;
                for (char &c : head) c = (char)(c >= 'A' && c <= 'Z' ? c + 32 : c);
                const size_t at = head.find("content-length:");
                if (at != std::string::npos) want = (size_t)strtoul(head.c_str() + at + 15, nullptr, 10);
                if (head.find(" 200") != head.find(' ')) ok = false;
                if (head.find("transfer-encoding: chunked") != std::string::npos) want = std::string::npos - 1;
                continue;
            }
            if (body != std::string::npos && want < MOST && r.size() - body >= want) break;
            if (!ready(fd, POLLIN, 1000)) {
                ok = false;
                break;
            }
            if (!receive(fd, r)) break;  // the end
        }
        close(fd);
        if (!ok || body == std::string::npos) return false;
        std::string text = r.substr(body);
        if (want == std::string::npos - 1) text = unchunk(text);
        json::Value v;
        if (!json::parse(text, v)) return false;
        const json::Value *list = v.get("devices");
        if (!list) return false;
        std::map<std::string, Device> found;
        for (const json::Value &d : list->items) {
            const std::string path = d.text("root_path"), side = d.text("side"), type = d.text("controller_type");
            const bool known = std::any_of(std::begin(btn::MAPS), std::end(btn::MAPS), [&](const btn::Map &m) { return type == m.type; });
            // the path goes into a message of ours: no quotes or control characters
            if (path.empty() || !known || (side != "left" && side != "right") ||
                std::any_of(path.begin(), path.end(), [](char c) { return c == '"' || c == '\\' || (unsigned char)c < 32; }))
                continue;
            const int s = side == "right";
            const auto old = devices_.find(path);
            if (old != devices_.end() && old->second.side == s && old->second.type == type) found[path] = old->second;
            else found[path] = Device{s, type};
        }
        for (auto &d : devices_)  // a controller that went to sleep, or changed hands, holds no button
            if (!found.count(d.first) || found[d.first].heard < 0) release(d.second);
        devices_ = found;
        show_live();
        return true;
    }
    static std::string unchunk(const std::string &s) {
        std::string out;
        for (size_t at = 0; at < s.size();) {
            const size_t eol = s.find("\r\n", at);
            if (eol == std::string::npos) break;
            const size_t n = (size_t)strtoul(s.c_str() + at, nullptr, 16);
            if (n == 0 || n > s.size() - eol - 2) break;
            out.append(s, eol + 2, n);
            at = eol + 2 + n + 2;
        }
        return out;
    }
    void show_live() {
        bool on[2] = {};
        for (const auto &d : devices_) on[d.second.side] |= d.second.heard >= 0;
        for (int s = 0; s < 2; s++) live_[s] = on[s];
    }

    bool send_frame(int op, const std::string &data) {
        std::string f(1, (char)(0x80 | op));
        const size_t n = data.size();
        if (n < 126) f += (char)(0x80 | n);
        else f += (char)(0x80 | 126), f += (char)(n >> 8), f += (char)n;  // ours are far below 64 KiB
        unsigned char mask[4] = {1, 2, 3, 4};
        if (getrandom(mask, sizeof mask, GRND_NONBLOCK) < 0) mask[0] = 7;
        f.append((const char *)mask, 4);
        for (size_t i = 0; i < n; i++) f += (char)(data[i] ^ mask[i % 4]);
        return send_all(fd_, f);
    }
    bool open_socket() {
        fd_ = dial();
        if (fd_ < 0) return say("SteamVR's web server does not answer"), false;
        // a fixed key: it only proves that the server speaks the protocol, and we do not check its answer
        if (!send_all(fd_, "GET / HTTP/1.1\r\nHost: 127.0.0.1:" + std::to_string(port_) +
                               "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: RnJhbWVDb3JkT3ZlcmxheQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: " + origin_ +
                               "\r\nReferer: " + referer_ + "\r\n\r\n"))
            return say("the connection broke"), false;
        in_.clear(), message_.clear();
        size_t end;
        while ((end = in_.find("\r\n\r\n")) == std::string::npos)
            if (in_.size() > 65536 || !ready(fd_, POLLIN, 3000) || !receive(fd_, in_)) return say("no answer to the handshake"), false;
        const std::string first = in_.substr(0, in_.find("\r\n"));
        in_.erase(0, end + 4);
        if (first.find(" 101") == std::string::npos) return say("refused"), false;
        box_ = "framecord_overlay_" + std::to_string(getpid());
        if (!send_frame(1, "mailbox_open " + box_)) return say("the connection broke"), false;
        return true;
    }

    // Handles every complete frame in in_. False: closed, or not a web socket any more.
    bool frames() {
        size_t at = 0;
        bool ok = true;
        while (ok && in_.size() - at >= 2) {
            const auto b = [&](size_t i) { return (uint64_t)(unsigned char)in_[at + i]; };
            uint64_t n = b(1) & 127;
            size_t head = 2;
            if (n == 126) {
                if (in_.size() - at < 4) break;
                n = b(2) << 8 | b(3), head = 4;
            } else if (n == 127) {
                if (in_.size() - at < 10) break;
                n = 0, head = 10;
                for (int i = 2; i < 10; i++) n = n << 8 | b((size_t)i);
            }
            if (n > MOST || (b(1) & 128)) return false;  // a server never masks
            if (in_.size() - at < head + n) break;
            const int op = (int)b(0) & 15;
            const bool final = b(0) & 128;
            const std::string data = in_.substr(at + head, (size_t)n);
            at += head + (size_t)n;
            if (op == 8) ok = false;
            else if (op == 9) ok = data.size() < 126 && send_frame(10, data);
            else if (op <= 1) {
                message_ += data;
                if (message_.size() > MOST) ok = false;
                if (final) handle(message_), message_.clear();
            }
        }
        in_.erase(0, at);
        return ok;
    }
    void handle(const std::string &text) {
        json::Value v;
        if (!json::parse(text, v)) return;
        const auto d = devices_.find(v.text("device"));
        const json::Value *parts = v.get("components");
        if (d == devices_.end() || !parts) return;
        Device &dev = d->second;
        const double t = now_();
        const bool first = dev.heard < 0;
        dev.heard = t;
        if (first) show_live(), say(dev.side ? "connected, the right controller answers" : "connected, the left controller answers");
        for (int b = 0; b < btn::COUNT; b++) {
            const std::string name = btn::input_name(dev.type, dev.side, b, show_);
            if (name.empty()) continue;
            const json::Value *click = parts->get(("/input/" + name + "/click").c_str());
            bool down = dev.down[b];
            if (click) dev.click[b] = true, down = click->num != 0;
            else if (!dev.click[b]) {  // a button without a click only says how far it is pressed
                const json::Value *far = parts->get(("/input/" + name + "/value").c_str());
                if (far && far->type == json::Value::NUMBER) down = far->num > (down ? 0.5 : 0.7);
            }
            set(dev, b, down, t);
        }
        const std::string stick = btn::stick_name(dev.type);
        if (stick.empty()) return;
        const json::Value *x = parts->get(("/input/" + stick + "/x").c_str()), *y = parts->get(("/input/" + stick + "/y").c_str());
        std::lock_guard<std::mutex> l(m_);
        heard_[dev.side] = t;
        btn::Stick::Web &w = stick_[dev.side];  // a message holds only what changed
        if (y && y->type == json::Value::NUMBER) w.y = (float)std::clamp(y->num, -1.0, 1.0);
        if (x || y) w.at = t;
    }
    void set(Device &d, int b, bool down, double t) {
        if (d.down[b] == down) return;
        d.down[b] = down;
        {
            std::lock_guard<std::mutex> l(m_);
            events_.push_back({d.side, b, down, t});
        }
        signal(wake_fd_);
    }
    void release(Device &d) {
        for (int b = 0; b < btn::COUNT; b++) set(d, b, false, now_());
        if (d.heard >= 0 && !btn::stick_name(d.type).empty()) forget_stick(d.side);
    }
    void forget_stick(int side) {
        std::lock_guard<std::mutex> l(m_);
        stick_[side] = {};
    }

    // One connection, until it breaks or stop() is called
    void session() {
        double looked = -10;
        while (!is_set(stop_fd_)) {
            double t = now_();
            const bool both = live_[0] && live_[1];
            if (t - looked >= (both ? LOOK : LOOK_SOON)) {
                looked = t;
                look();  // when it fails, what we know stays
                if (!live_[0] && !live_[1]) say("connected, no controller has answered yet");
            }
            t = now_();
            for (auto &d : devices_)  // SteamVR sometimes leaves a request unanswered
                if (t - d.second.heard >= ASK && t - d.second.asked >= ASK) {
                    d.second.asked = t;
                    if (!send_frame(1, "mailbox_send input_server {\"type\": \"request_input_state_updates\", \"device_path\": \"" + d.first + "\", \"returnAddress\": \"" + box_ + "\"}")) return;
                }
            if (!ready(fd_, POLLIN, 1000)) continue;
            if (!receive(fd_, in_) || !frames()) return;
            ready(-1, 0, 15);  // sticks and triggers send all the time: take what comes in 15 ms at once
        }
    }
    void run() {
        for (double wait = 2; !is_set(stop_fd_); wait = std::min(wait * 2, 30.0)) {
            if (open_socket()) {
                const double t0 = now_();
                session();
                if (now_() - t0 > 10) wait = 2;
                if (!is_set(stop_fd_)) say("the connection ended");
            }
            if (fd_ >= 0) close(fd_), fd_ = -1;
            devices_.clear();
            forget_stick(0), forget_stick(1);
            show_live();  // whoever reads the buttons lets go of what was held
            signal(wake_fd_);
            ready(-1, 0, (int)(wait * 1000));
        }
    }
};
