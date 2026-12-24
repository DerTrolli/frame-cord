// SteamVR's laser during a game: the one switch that takes the controllers away from it, so it is kept in one place.
//
// VROverlayFlags_MakeOverlaysInteractiveIfVisible is on only while a hand rests on one of our panels. Whoever leaves the
// loop must call off() first. If the loop itself stops running (a driver or SteamVR call that does not return), the
// watchdog thread switches the laser off after STALL. If even that call hangs, the process ends: SteamVR removes the
// overlays of a program that is gone. The thread sleeps for as long as the laser is off.
#pragma once
#include <openvr.h>

#include <csignal>
#include <unistd.h>

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <thread>
#include <utility>

class Laser {
public:
    using LogFn = void (*)(const char *fmt, ...);
    enum Panel { WINDOW, WRIST, PANELS };
    static constexpr int HUNG = 8;  // the exit code when the laser could not be switched off any more
    static constexpr std::chrono::milliseconds STALL{500};

    void start(vr::IVROverlay *ov, vr::VROverlayHandle_t window, vr::VROverlayHandle_t wrist, LogFn log) {
        ov_ = ov, handle_[WINDOW] = window, handle_[WRIST] = wrist, log_ = log;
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
        // The mark comes first when switching on and last when switching off: the watchdog must know about a call that hangs.
        if (on) on_[p] = true, wake_.notify_one();
        change(p, on);
        if (!on) on_[p] = false;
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
    bool on_[PANELS] = {}, tripped_ = false, stop_ = false;
    Clock::time_point beat_ = Clock::now();

    // Holds m_ over the call, so nobody else can switch at the same time. alarm() ends the process when it does not return.
    void change(Panel p, bool on) {
        alarm(3);
        ov_->SetOverlayFlag(handle_[p], vr::VROverlayFlags_MakeOverlaysInteractiveIfVisible, on);
        alarm(0);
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
                if (on_[p]) change((Panel)p, false), on_[p] = false;
            tripped_ = true;
        }
    }
};
