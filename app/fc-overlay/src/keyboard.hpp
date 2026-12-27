// The floating window's text fields use SteamVR's keyboard, or the replacement that is installed and answers to the
// same request (docs/OVERLAY-WINDOW.md, step 6). Nothing of this is verified on a headset, so it trusts little:
//
//   which call   ShowKeyboard first, ShowKeyboardForOverlay with the window second. A call that was accepted may draw
//                nothing, so a keyboard counts only when one of the known keyboard overlays is visible. One that was
//                visible before we asked is somebody else's, a game's for example: not moved, pointed at or closed.
//   laser        only such a visible keyboard that we asked for is a target of the aim rules (floating.hpp). That this
//                one is thought to be open never keeps the laser on.
//   its text     the same "key", "kbd_done" and "kbd_closed" lines as the menu tab's keyboard, each event once.
//
// The keyboard overlays are found by their keys alone. Never scan overlay handles.
#pragma once
#include "window.hpp"

#include <openvr.h>

#include <cstring>
#include <functional>
#include <iterator>
#include <string>

// The keyboard's part of an event. A copy: openvr.h packs events so that it is not where its 64 bit fields want to be.
inline vr::VREvent_Keyboard_t keyboard_data(const vr::VREvent_t &e) {
    vr::VREvent_Keyboard_t k;
    memcpy(&k, &e.data, sizeof k);
    return k;
}

// The "key" line for what a keyboard typed: up to 7 bytes of UTF-8, as hex so that no escaping is needed. Empty: nothing.
inline std::string key_line(const vr::VREvent_Keyboard_t &k) {
    static const char *d = "0123456789abcdef";
    std::string o = "{\"t\":\"key\",\"h\":\"";
    size_t n = 0;
    for (; n < sizeof k.cNewInput && k.cNewInput[n]; n++) {
        o += d[(unsigned char)k.cNewInput[n] >> 4];
        o += d[(unsigned char)k.cNewInput[n] & 15];
    }
    return n ? o + "\"}" : "";
}

class WinKeyboard {
public:
    // Which event queue brought an event: PollNextEvent, the window's own, or the menu tab's
    enum Queue { GLOBAL, WINDOW, TAB };
    using LogFn = void (*)(const char *fmt, ...);
    static constexpr double WAIT = 1.5;           // seconds a call has to bring a keyboard
    static constexpr double RIGHT_AFTER = 2.0;    // a "closed" this soon may be a replacement taking over
    static constexpr double GONE = 1.0;           // no keyboard visible for this long: it is closed
    static constexpr double SETTLE = 2.0;         // one that is visible this soon after ours closed may still be ours
    static constexpr double WATCH = 5.0;          // after a call: this long the log says which keyboards are visible
    static constexpr double LATE = 3.0;           // after giving up: one that comes this late is closed again
    static constexpr int GIVE_UP = 2;             // fields without a keyboard; the first one may only have been slow
    static constexpr uint32_t MAX = 2000;         // characters, a Discord message
    static constexpr uint64_t USER = 0x46434f5244000000ull;  // ours, plus a number for each call

    void start(vr::IVROverlay *ov, vr::VROverlayHandle_t window, std::function<void(const char *)> send, LogFn log, double (*now)()) {
        ov_ = ov, window_ = window, send_ = std::move(send), log_ = log, now_ = now;
    }
    bool active() const { return state_ != IDLE; }

    // A field wants text. While a keyboard is on its way or visible it stays as it is, and is not placed again. It
    // serves the next field too, so it is always asked for with several lines and room for a whole message.
    // One press asks twice, with the trigger going down and coming up. In between a replacement may have closed SteamVR's
    // and not be there itself yet, and asking again would bring SteamVR's back. press: which one this is, 0: none yet.
    // game: for the log.
    void show(const std::string &desc, uint32_t flags, double t, uint32_t press, const char *game) {
        if (state_ == ASKED || (state_ == OPEN && visible_ != vr::k_ulOverlayHandleInvalid)) return;
        if (state_ == OPEN && press && press == press_) return log_("window keyboard: +%.2f s the same press asks again, not passed on", t - call_t_);
        if (none_) return send_(NONE_LINE);
        if (!active() && t - ours_t_ >= SETTLE && find() != vr::k_ulOverlayHandleInvalid) {
            log_("window keyboard: another one is open (%s), not asked", seen_key_);
            return send_(ONCE_LINE);
        }
        log_("window keyboard: wanted, before it: %s; game: %s, Steam menu %s", (looked_ = look()).c_str(), game, ov_->IsDashboardVisible() ? "open" : "closed");
        desc_ = desc, flags_ = flags, press_ = press, tried_ = 0, busy_ = accepted_ = false, late_until_ = 0;
        attempt(works_ == NOTHING ? PLAIN : works_, t);
    }
    // Once per loop. True: SteamVR's keyboard has just appeared, put it in its place. in_use: the window can take text, so a
    // late keyboard is not the menu's.
    bool step(double t, bool in_use) {
        watch(t);
        if (!active()) {
            if (t < late_until_ && in_use && find() != vr::k_ulOverlayHandleInvalid) {
                late_until_ = 0;
                ov_->HideKeyboard();
                log_("window keyboard: came too late (%s), closed", seen_key_);
            }
            return false;
        }
        visible_ = find();
        const bool there = visible_ != vr::k_ulOverlayHandleInvalid;
        if (there) seen_t_ = t;
        if (state_ == ASKED) {
            if (there) {
                state_ = OPEN, works_ = way_, from_ = -1, fails_ = 0;
                log_("window keyboard: there (%s, %s)", name(way_), seen_key_);
                return seen_key_ != REPLACEMENT;  // it has its own place, and SteamVR's behind it could appear again
            }
            if (t - t0_ >= WAIT) log_("window keyboard: %s brought none", name(way_)), next(t, true);
        } else if (!there && t - seen_t_ >= GONE) close("no keyboard is visible any more", true);
        return false;
    }
    void place(const fw::Pose &p) {
        const vr::HmdMatrix34_t m = fw::to_vr(p);
        ov_->SetKeyboardTransformAbsolute(vr::TrackingUniverseStanding, &m);
        log_("window keyboard: +%.2f s placed", now_() - call_t_);
    }
    // Does this laser meet the keyboard that we asked for, and how far is it?
    bool hit(const fw::Pose &ray, float &dist) const {
        if (state_ != OPEN || visible_ == vr::k_ulOverlayHandleInvalid) return false;
        const fw::V3 d = ray.z * -1;
        const vr::VROverlayIntersectionParams_t p = {{{ray.p.x, ray.p.y, ray.p.z}}, {{d.x, d.y, d.z}}, vr::TrackingUniverseStanding};
        vr::VROverlayIntersectionResults_t r = {};
        if (!ov_->ComputeOverlayIntersection(visible_, &p, &r)) return false;
        dist = r.fDistance;
        return true;
    }

    void event(const vr::VREvent_t &e, Queue q) {
        const uint32_t type = e.eventType;
        log_event(e);
        const bool closed = type == vr::VREvent_KeyboardClosed || type == vr::VREvent_KeyboardClosed_Global;
        if (!active() || (!closed && type != vr::VREvent_KeyboardCharInput && type != vr::VREvent_KeyboardDone)) return;
        const vr::VREvent_Keyboard_t k = keyboard_data(e);
        // Another program's keyboard is none of ours. What comes to the window's own queue was asked for by us.
        if (q != WINDOW && k.uUserValue != uv_ && !(type == vr::VREvent_KeyboardClosed_Global && k.overlayHandle == window_)) return;
        if (closed) {
            // Before it is there, and right after, a replacement may be hiding SteamVR's: what is visible decides, and
            // SteamVR's own does not count as visible any more, whatever SteamVR says about it.
            if (state_ == ASKED) return;
            if (now_() - t0_ < RIGHT_AFTER) {
                if (k.uUserValue == uv_ && !closed_key_) closed_key_ = seen_key_ != REPLACEMENT ? seen_key_ : first_visible(1);
                return;
            }
            state_ = IDLE, ours_t_ = now_();
            log_("window keyboard: closed");
            return send_("{\"t\":\"kbd_closed\"}");
        }
        // SteamVR may tell the same thing in two queues: the one that spoke first counts
        if (from_ < 0) from_ = q;
        if (from_ != q) return;
        if (type == vr::VREvent_KeyboardDone) return send_("{\"t\":\"kbd_done\"}");
        const std::string line = key_line(k);
        if (!line.empty()) send_(line.c_str());
    }

    void close(const char *why, bool tell) {
        if (!active()) return;
        state_ = IDLE, ours_t_ = now_();
        ov_->HideKeyboard();
        log_("window keyboard: closed (%s)", why);
        if (tell) send_("{\"t\":\"kbd_closed\"}");
    }

private:
    static constexpr const char *REPLACEMENT = "org.framekeyboard.panel";  // Full Keyboard, by its public overlay name
    enum State { IDLE, ASKED, OPEN };
    enum Way { NOTHING, PLAIN, OVERLAY };
    static constexpr const char *NONE_LINE = "{\"t\":\"kbd_none\"}", *ONCE_LINE = "{\"t\":\"kbd_none\",\"once\":1}";
    static const char *name(Way w) { return w == PLAIN ? "ShowKeyboard" : "ShowKeyboardForOverlay"; }

    vr::IVROverlay *ov_ = nullptr;
    vr::VROverlayHandle_t window_ = vr::k_ulOverlayHandleInvalid, visible_ = vr::k_ulOverlayHandleInvalid;
    std::function<void(const char *)> send_;
    LogFn log_ = nullptr;
    double (*now_)() = nullptr;
    const char *seen_key_ = "";             // which overlay is visible
    const char *closed_key_ = nullptr;      // one that was closed right after it came
    State state_ = IDLE;
    Way way_ = NOTHING, works_ = NOTHING;  // works_: what brought a keyboard before, tried first
    bool none_ = false;                    // given up: not tried again
    bool busy_ = false, accepted_ = false;  // for this field: a call was refused because of another keyboard, was accepted
    int tried_ = 0, from_ = -1, fails_ = 0;
    double t0_ = 0, seen_t_ = 0, ours_t_ = -1e9, late_until_ = 0, call_t_ = -1e9;
    std::string looked_;                   // what the log said last about the keyboards
    uint64_t calls_ = 0, uv_ = 0;
    uint32_t flags_ = 0, press_ = 0;
    std::string desc_;

    // The replacement first: SteamVR's may still count as visible behind it, and the laser is measured against one
    static constexpr const char *KEYS[] = {REPLACEMENT, "valve.steam.gamepadui.keyboard", "system.keyboard", "valve.steam.keyboard"};
    // For the log: which keyboards there are, and which of them SteamVR calls visible
    std::string look() {
        std::string s;
        for (const char *key : KEYS) {
            vr::VROverlayHandle_t h = vr::k_ulOverlayHandleInvalid;
            if (ov_->FindOverlay(key, &h) == vr::VROverlayError_None) s += std::string(s.empty() ? "" : ", ") + key + (ov_->IsOverlayVisible(h) ? " visible" : " hidden");
        }
        return s.empty() ? "none is known" : s;
    }
    void watch(double t) {
        if (t - call_t_ >= WATCH) return;
        const std::string s = look();
        if (s != looked_) log_("window keyboard: +%.2f s %s", t - call_t_, s.c_str());
        looked_ = s;
    }
    void log_event(const vr::VREvent_t &e) {
        const uint32_t type = e.eventType;
        const char *what = type == vr::VREvent_KeyboardOpened_Global                                          ? "opened"
                           : type == vr::VREvent_KeyboardClosed || type == vr::VREvent_KeyboardClosed_Global ? "closed"
                                                                                                             : nullptr;
        if (!what || !now_ || now_() - call_t_ >= WATCH) return;
        const vr::VREvent_Keyboard_t k = keyboard_data(e);
        log_("window keyboard: +%.2f s SteamVR says %s, for %s, %s", now_() - call_t_, what,
             k.overlayHandle == vr::k_ulOverlayHandleInvalid ? "no overlay" : k.overlayHandle == window_ ? "our window" : "another overlay",
             k.uUserValue == uv_ ? "with our value" : "without our value");
    }
    // The first visible one, 1: of SteamVR's own. Null: none
    const char *first_visible(size_t from, vr::VROverlayHandle_t *handle = nullptr) {
        for (size_t i = from; i < std::size(KEYS); i++) {
            if (KEYS[i] == closed_key_) continue;
            vr::VROverlayHandle_t h = vr::k_ulOverlayHandleInvalid;
            if (ov_->FindOverlay(KEYS[i], &h) != vr::VROverlayError_None || !ov_->IsOverlayVisible(h)) continue;
            if (handle) *handle = h;
            return KEYS[i];
        }
        return nullptr;
    }
    vr::VROverlayHandle_t find() {
        vr::VROverlayHandle_t h = vr::k_ulOverlayHandleInvalid;
        if (const char *key = first_visible(0, &h)) seen_key_ = key;
        return h;
    }
    void attempt(Way way, double t) {
        way_ = way, state_ = ASKED, t0_ = t, from_ = -1, closed_key_ = nullptr, tried_++;
        visible_ = vr::k_ulOverlayHandleInvalid;
        uv_ = USER + ++calls_;
        call_t_ = now_();
        const auto line = vr::k_EGamepadTextInputLineModeMultipleLines;
        const vr::EVROverlayError e =
            way == PLAIN ? ov_->ShowKeyboard(vr::k_EGamepadTextInputModeNormal, line, flags_, desc_.c_str(), MAX, "", uv_)
                         : ov_->ShowKeyboardForOverlay(window_, vr::k_EGamepadTextInputModeNormal, line, flags_, desc_.c_str(), MAX, "", uv_);
        log_("window keyboard: %s result=%d after %.0f ms", name(way), (int)e, (now_() - call_t_) * 1000);
        if (e == vr::VROverlayError_KeyboardAlreadyInUse) busy_ = true;
        if (e != vr::VROverlayError_None) next(t, false);
    }
    // This call brought none. accepted: SteamVR took it, so there may be something to close; a refused one left nothing.
    void next(double t, bool accepted) {
        if (accepted) ov_->HideKeyboard(), accepted_ = true;
        if (tried_ < 2) return attempt(way_ == PLAIN ? OVERLAY : PLAIN, t);
        state_ = IDLE;
        if (accepted_) late_until_ = t + LATE;
        none_ = !busy_ && ++fails_ >= GIVE_UP;
        log_("window keyboard: SteamVR brought none, the app uses its own %s", none_ ? "from now on" : "for this field");
        send_(none_ ? NONE_LINE : ONCE_LINE);
    }
};
