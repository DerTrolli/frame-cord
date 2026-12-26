// SteamVR's laser during a game: the one switch that takes the controllers away from it, so it is kept in one place.
//
// VROverlayFlags_MakeOverlaysInteractiveIfVisible is on only while a hand rests on one of our panels. Whoever leaves the
// loop must call off() first. If the loop itself stops running (a driver or SteamVR call that does not return), the
// watchdog thread switches the laser off after STALL. If even that call hangs, the process ends: SteamVR removes the
// overlays of a program that is gone. The thread sleeps for as long as the laser is off.
//
// The flag is not the only thing that counts: SteamVR may send its own laser to any overlay that is shown and takes the
// mouse, and the game loses the controllers to that one too (docs/OVERLAY-WINDOW.md, section 9). So while a game runs our
// panels take no mouse at all, except for as long as our laser is on. For the game they are pictures then.
#pragma once
#include <openvr.h>

#include <csignal>
#include <unistd.h>

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <thread>
#include <utility>
#include <vector>

class Laser {
public:
    using LogFn = void (*)(const char *fmt, ...);
    enum Panel { WINDOW, WRIST, PANELS };
    static constexpr int HUNG = 8;  // the exit code when the laser could not be switched off any more
    static constexpr std::chrono::milliseconds STALL{500};

    // parts: what else takes the mouse. All of them were made to take it.
    void start(vr::IVROverlay *ov, vr::VROverlayHandle_t window, vr::VROverlayHandle_t wrist, const std::vector<vr::VROverlayHandle_t> &parts, LogFn log) {
        ov_ = ov, handle_[WINDOW] = window, handle_[WRIST] = wrist, log_ = log;
        for (vr::VROverlayHandle_t h : {window, wrist}) mouse_.push_back({h, true});
        for (vr::VROverlayHandle_t h : parts) mouse_.push_back({h, true});
        ::signal(SIGALRM, [](int) { _exit(HUNG); });
        thread_ = std::thread([this] { watch(); });
    }
    // Once per loop. True: the watchdog had to step in since the last call, the laser is off now.
    bool beat() {
        std::lock_guard<std::mutex> l(m_);
        beat_ = Clock::now();
        return std::exchange(tripped_, false);
    }
    void set(Panel p, bool on) {
        std::lock_guard<std::mutex> l(m_);
        if (on == on_[p] || handle_[p] == vr::k_ulOverlayHandleInvalid) return;
        change(p, on);
    }
    // A game runs and has the controllers
    void game(bool on) {
        std::lock_guard<std::mutex> l(m_);
        game_ = on;
        alarm(3), mouse(), alarm(0);  // the watchdog cannot get past m_ either
    }
    // Block input: the laser of an open menu passes the window by too, and Touch can see that it takes nothing
    void block(bool on) {
        std::lock_guard<std::mutex> l(m_);
        blocked_ = on;
        alarm(3), mouse(), alarm(0);
    }
    bool on(Panel p) {
        std::lock_guard<std::mutex> l(m_);
        return on_[p];
    }
    void off() {
        for (int p = 0; p < PANELS; p++) set((Panel)p, false);
    }
    // SteamVR is gone: nobody to tell
    void forget() {
        std::lock_guard<std::mutex> l(m_);
        on_[WINDOW] = on_[WRIST] = false;
    }
    void stop() {
        if (!thread_.joinable()) return;
        {
            std::lock_guard<std::mutex> l(m_);
            stop_ = true;
        }
        wake_.notify_one();
        thread_.join();
    }
    ~Laser() { stop(); }

private:
    using Clock = std::chrono::steady_clock;
    vr::IVROverlay *ov_ = nullptr;
    vr::VROverlayHandle_t handle_[PANELS] = {vr::k_ulOverlayHandleInvalid, vr::k_ulOverlayHandleInvalid};
    LogFn log_ = nullptr;
    std::mutex m_;
    std::condition_variable wake_;
    std::thread thread_;
    bool on_[PANELS] = {}, tripped_ = false, stop_ = false, game_ = false, blocked_ = false;
    std::vector<std::pair<vr::VROverlayHandle_t, bool>> mouse_;  // whether each of our panels takes the mouse, as SteamVR was told
    Clock::time_point beat_ = Clock::now();

    // Holds m_ over the call, so nobody else can switch at the same time. alarm() ends the process when it does not return.
    // The mark comes first when switching on and after the flag when switching off: it says that the game may be without
    // controllers.
    void change(Panel p, bool on) {
        alarm(3);
        if (on) on_[p] = true, wake_.notify_one(), mouse();
        ov_->SetOverlayFlag(handle_[p], vr::VROverlayFlags_MakeOverlaysInteractiveIfVisible, on);
        if (!on) on_[p] = false, mouse();
        alarm(0);
    }
    void mouse() {
        const bool any = !game_ || on_[WINDOW] || on_[WRIST];
        for (auto &m : mouse_) {
            const bool takes = any && !(blocked_ && m.first == handle_[WINDOW]);
            if (m.second == takes || m.first == vr::k_ulOverlayHandleInvalid) continue;
            // Refused: tried again with the next call
            if (ov_->SetOverlayInputMethod(m.first, takes ? vr::VROverlayInputMethod_Mouse : vr::VROverlayInputMethod_None) == vr::VROverlayError_None) m.second = takes;
        }
    }
    void watch() {
        std::unique_lock<std::mutex> l(m_);
        while (!stop_) {
            if (!on_[WINDOW] && !on_[WRIST]) {
                wake_.wait(l);
                continue;
            }
            if (Clock::now() - beat_ < STALL) {
                wake_.wait_for(l, STALL / 4);
                continue;
            }
            log_("laser: the helper's loop does not answer, giving the controllers back to the game");
            for (int p = 0; p < PANELS; p++)
                if (on_[p]) change((Panel)p, false);
            tripped_ = true;
        }
    }
};
