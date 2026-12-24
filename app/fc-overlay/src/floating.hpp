// The floating Discord window and the wrist buttons: connects the rules of window.hpp to SteamVR.
// What it should do, and why, is in docs/OVERLAY-WINDOW.md (section 2 for the controls, 4 for the findings).
//
// Four overlays: the window (it shows the same image as the menu tab), the bar under it (Pin, Block input, X, or the
// question after the X), one corner mark that sits at the corner the laser is nearest to, and the wrist buttons.
//
// The laser takes the controllers from the game, so it is on only while a hand rests on a panel (Aim, laser.hpp), or on
// SteamVR's keyboard that a field of the window asked for (keyboard.hpp). It
// goes off when the window hides or locks, in standby, when tracking is lost, and before the helper leaves.
#pragma once
#include "buttons.hpp"
#include "keyboard.hpp"
#include "laser.hpp"
#include "strip.hpp"
#include "vkup.hpp"
#include "websocket.hpp"
#include "window.hpp"

#include <cstdio>
#include <functional>
#include <string>
#include <vector>

// Laser input on its way to Discord's page. Both the menu tab and the window show the page, and the app has to know
// which of them is in use: the keyboard differs ("surface" line).
class Page {
public:
    enum Surface { NOWHERE, TAB, WINDOW };
    explicit Page(std::function<void(const char *)> send) : send_(std::move(send)) {}
    void on(Surface s) {
        if (s == surface_ || s == NOWHERE) return;
        surface_ = s;
        send_(s == TAB ? "{\"t\":\"surface\",\"s\":\"tab\"}" : "{\"t\":\"surface\",\"s\":\"win\"}");
    }
    void move(float x, float y) { pending_ = true, x_ = x, y_ = y; }  // only the newest is sent, see flush()
    void flush() {
        if (!pending_) return;
        pending_ = false;
        line("{\"t\":\"mouse\",\"k\":\"move\",\"x\":%.1f,\"y\":%.1f,\"b\":0}", x_, y_);
    }
    void button(Surface s, bool down, float x, float y, uint32_t b) {
        flush();
        if (down) on(s), held_[s] |= b;
        else held_[s] &= ~b;
        line(down ? "{\"t\":\"mouse\",\"k\":\"down\",\"x\":%.1f,\"y\":%.1f,\"b\":%u}" : "{\"t\":\"mouse\",\"k\":\"up\",\"x\":%.1f,\"y\":%.1f,\"b\":%u}", x_ = x, y_ = y, b);
    }
    void scroll(float dx, float dy) {
        flush();
        line("{\"t\":\"scroll\",\"dx\":%.3f,\"dy\":%.3f}", dx, dy);
    }
    uint32_t held(Surface s) const { return held_[s]; }
    Surface surface() const { return surface_; }
    // Lets go of what is still pressed there: the surface went away, or the release got lost.
    void release(Surface s) {
        for (uint32_t b : {1u, 2u, 4u})
            if (held_[s] & b) button(s, false, x_, y_, b);
        held_[s] = 0;
    }

private:
    std::function<void(const char *)> send_;
    Surface surface_ = NOWHERE;
    bool pending_ = false;
    float x_ = 0, y_ = 0;
    uint32_t held_[3] = {};
    template <class... A> void line(const char *fmt, A... a) {
        char b[160];
        snprintf(b, sizeof b, fmt, a...);
        send_(b);
    }
};

class Floating {
public:
    struct Options {
        bool window = true, wrist = true, hidden = false;  // hidden: closed until it is asked for
        int wrist_side = 0;                                // 0 left, 1 right
        std::string state;                                 // where size, distance and the button are kept
        std::string manifest_dir;                          // for SteamVR's action files
        int port = 27062;
        std::string dump;  // tests: pictures of the button rows
        bool debug = false;
    };

    Floating(const Options &o, uint32_t page_w, uint32_t page_h) : o_(o), W_((float)page_w), H_((float)page_h), aspect_((float)page_h / (float)page_w) {}

    // Makes the overlays; one that cannot be made is left out. False: no Vulkan.
    bool create(vr::IVRSystem *sys, vr::IVROverlay *ov, vku::Gpu &gpu, vku::Upload &page_image, Page &page, std::function<void(const char *)> send, double (*now)()) {
        sys_ = sys, ov_ = ov, gpu_ = &gpu, image_ = &page_image, page_ = &page, send_ = std::move(send), now_ = now, log_ = gpu.log;
        if (!any()) return true;
        if (!o_.state.empty()) settings_.load(o_.state);
        open_.window = o_.window && !o_.hidden;
        if (o_.window) {
            // Without its bar the window could not be pinned or closed, without the corner not resized: all or none.
            // The corner lies behind the window, so the picture keeps its edges for Discord.
            made_ = make_panel(ov, "framecord.window", "Frame Cord Window", "window", settings_.width, (uint32_t)W_, (uint32_t)H_, window_, log_);
            if (made_) ov->SetOverlayFlag(window_, vr::VROverlayFlags_SendVRSmoothScrollEvents, true);
            const float px = BAR_H / (float)strips::H;
            if (!bar_.create(ov, gpu, "framecord.windowbar", "Frame Cord Window bar", "window bar", {strips::window_layout(), strips::confirm_layout()}, px)) return false;
            for (vku::Upload &u : mark_)
                if (!vku::init_upload(gpu, u, strips::CORNER, strips::CORNER)) return false;
            corner_made_ = make_panel(ov, "framecord.corner", "Frame Cord Corner", "corner", MARK, strips::CORNER, strips::CORNER, corner_, log_);
            for (vr::VROverlayHandle_t h : {bar_.handle, corner_})  // while the window is carried the stick may be over these
                if (h != vr::k_ulOverlayHandleInvalid) ov->SetOverlayFlag(h, vr::VROverlayFlags_SendVRSmoothScrollEvents, true);
            for (vku::Upload &u : mark_) u.overlay = corner_;
            has_window_ = made_ && bar_.ok && corner_made_;
        }
        if (o_.wrist) {
            if (!wrist_.create(ov, gpu, "framecord.wrist", "Frame Cord Wrist buttons", "wrist buttons", {strips::wrist_layout()}, WRIST_W / 256)) return false;
        }
        if (!o_.dump.empty()) bar_.dump = o_.dump + ".windowbar", wrist_.dump = o_.dump + ".wrist";
        if (!has_window_) open_.window = false;
        laser_.start(ov, has_window_ ? window_ : vr::k_ulOverlayHandleInvalid, wrist_.ok ? wrist_.handle : vr::k_ulOverlayHandleInvalid, log_);
        if (has_window_) kbd_.start(ov, window_, send_, log_, now_);
        find_hands();
        open_actions();
        if (has_window_ && !web_.start(o_.port, settings_.button, now, log_)) log_("web socket: cannot start");
        decide_until_ = now() + DECIDE;
        return true;
    }

    bool any() const { return o_.window || o_.wrist; }
    bool has_window() const { return has_window_; }
    bool has_wrist() const { return wrist_.ok; }
    int wake_fd() const { return web_.wake_fd(); }
    bool showing() const { return shown_; }         // the page's image has to reach the window as well
    bool seen() const { return seen_.on; }          // somebody can look at it
    bool closing() const { return closing_; }       // Yes was pressed: end the program
    vr::VROverlayHandle_t window() const { return window_; }
    const fw::Open &state() const { return open_; }

    void set_call(bool muted, bool deafened, bool in_call) {
        open_.in_call = in_call;
        strips::State s = wrist_.state;
        s.muted = muted, s.deafened = deafened, s.in_call = in_call;
        wrist_.set_state(s);
    }
    // A field in the window wants SteamVR's keyboard. A window that is hidden or locked gets none.
    void keyboard(const std::string &desc, uint32_t flags) {
        if (!has_window_) return send_("{\"t\":\"kbd_none\"}");
        if (!can_type()) return send_("{\"t\":\"kbd_closed\"}");
        kbd_.show(desc, flags, now_());
    }
    bool keyboard_active() const { return kbd_.active(); }
    void keyboard_event(const vr::VREvent_t &e, WinKeyboard::Queue q) { kbd_.event(e, q); }
    void close_keyboard(const char *why, bool tell) { kbd_.close(why, tell); }

    // The button in the menu tab: Pop out and Unlock always end with a window that can be used, Put back takes it away.
    void menu_button() {
        if (!has_window_) return;
        if (open_.controls()) fw::put_back(open_, quit_);
        else open_.show();
        why_ = "menu button";
    }

    // The app's answer to "hello": what an earlier helper told it, or that there is nothing. Nothing is shown before
    // this answer, or DECIDE seconds: a helper that starts again must not put the window in front of a running game.
    void restore(bool fresh, bool open, bool pinned, bool locked, bool block, float width, const std::string &pose) {
        if (decided_ || !has_window_) return;
        decided_ = true;
        if (fresh) return;
        fw::Settings s = settings_;
        s.width = width, s.clamp();
        settings_.width = s.width;
        float v[12];
        fw::Pose p;
        if (sscanf(pose.c_str(), "%f,%f,%f,%f,%f,%f,%f,%f,%f,%f,%f,%f", v, v + 1, v + 2, v + 3, v + 4, v + 5, v + 6, v + 7, v + 8, v + 9, v + 10, v + 11) == 12)
            p = {{v[0], v[4], v[8]}, {v[1], v[5], v[9]}, {v[2], v[6], v[10]}, {v[3], v[7], v[11]}};
        else p.p = {1e9f, 0, 0};
        open_.window = open, open_.pinned = open && pinned, open_.locked = open_.pinned && locked, open_.block = open_.pinned && block;
        if (fw::sane(p)) win_ = p, placed_ = keep_ = true;
        why_ = "as it was";
        log_("window: state restored (open=%d pinned=%d locked=%d block=%d)", open_.window, open_.pinned, open_.locked, open_.block);
    }

    void vr_event(const vr::VREvent_t &e) {
        kbd_.event(e, WinKeyboard::GLOBAL);
        if (e.eventType == vr::VREvent_TrackedDeviceRoleChanged || e.eventType == vr::VREvent_TrackedDeviceActivated || e.eventType == vr::VREvent_TrackedDeviceDeactivated) next_find_ = 0;
    }

    // Laser events of our overlays. Call it once per loop, before step().
    void events() {
        vr::VREvent_t e;
        if (has_window_) {
            while (ov_->PollNextOverlayEvent(window_, &e, sizeof e)) window_event(e);
            while (ov_->PollNextOverlayEvent(bar_.handle, &e, sizeof e)) bar_event(e);
            while (ov_->PollNextOverlayEvent(corner_, &e, sizeof e)) corner_event(e);
        }
        if (wrist_.ok)
            while (ov_->PollNextOverlayEvent(wrist_.handle, &e, sizeof e)) wrist_event(e);
    }

    // Everything that happens by itself: tracking, buttons, moving, showing. Once per loop, every wait_ms().
    void step() {
        if (!any()) return;
        const double t = now_();
        if (laser_.beat()) stalled();
        if (t >= next_find_) find_hands(), next_find_ = t + 2;
        track(t);
        read_buttons(t);
        quit_.update(t);
        if (!decided_ && t >= decide_until_) decided_ = true;
        apply();
        if (kbd_.active() && !can_type()) kbd_.close(away_ ? "standby" : page_->surface() == Page::TAB ? "the menu tab is used" : "the window is hidden or locked", true);
        if (kbd_.step(t, can_type())) kbd_.place(fw::keyboard_pose(win_, height()));
        aim(t);
        carry(t);
        place_parts();
        wrist(t);
        look(t);
        if (bar_.shown && bar_.dirty) bar_.draw(ov_, *gpu_, o_.debug);
        if (wrist_.shown && wrist_.dirty) wrist_.draw(ov_, *gpu_, o_.debug);
        report();
        last_step_ = t;
    }
    // Milliseconds until the next step(): quick while a hand is at it, slow while nothing is to be seen.
    int wait_ms() const {
        if (!any()) return 100;
        if (away_) return 100;  // nobody wears the headset
        for (const Hand &h : hands_)
            if (h.aim.on || h.aim.since >= 0 || h.wrist_aim.on || h.wrist_aim.since >= 0) return 11;
        if (grab_.on || resize_.on || quit_.asking) return 11;
        return shown_ && seen_.on ? 33 : wrist_.shown ? 33 : 50;
    }
    // The page's image was updated: hand it to SteamVR for the window too.
    vr::EVROverlayError submit() { return vku::submit_to(ov_, *gpu_, *image_, window_); }

    // ---- leaving, in the order SteamVR needs (fc-overlay.cpp has the pauses)
    void hide_all() {
        laser_.off();
        kbd_.close("leaving SteamVR", true);
        page_->release(Page::WINDOW), page_->flush();
        if (made_) ov_->HideOverlay(window_);
        if (bar_.made) ov_->HideOverlay(bar_.handle);
        if (corner_made_) ov_->HideOverlay(corner_);
        if (wrist_.made) ov_->HideOverlay(wrist_.handle);
        shown_ = bar_.shown = corner_shown_ = wrist_.shown = false;
    }
    void destroy_all() {
        const std::pair<bool, vr::VROverlayHandle_t> all[] = {{wrist_.made, wrist_.handle}, {corner_made_, corner_}, {bar_.made, bar_.handle}, {made_, window_}};
        for (const auto &o : all)
            if (o.first) ov_->ClearOverlayTexture(o.second);
        for (const auto &o : all)
            if (o.first) ov_->DestroyOverlay(o.second);
    }
    void server_lost() { laser_.forget(); }
    void stop_threads() { laser_.stop(), web_.stop(); }
    void summary() const {
        if (any()) log_("SUMMARY window: laser on %ld times, %.1f s in all; %ld double presses, %ld moves, %ld resizes; %ld + %ld button row uploads", laser_count_, laser_time_, doubles_, moves_, resizes_,
                        bar_.uploads, wrist_.uploads);
    }

private:
    // Sizes in metres. The numbers are from the drawings in docs/overlay-window, nobody has seen them in a headset yet.
    static constexpr float BAR_H = 0.075f, BAR_GAP = 0.015f, BAR_INSET = 0.07f;  // under the window, left of the corner mark
    static constexpr float MARK = 0.10f, MARK_IN = 22.0f / 128 * MARK;           // the corner overlay, and how far its middle is inside the window's corner
    static constexpr float REACH = 0.034f;                                       // how far outside the window a corner can be taken
    static constexpr float WRIST_W = 0.10f;
    static constexpr float EDGE = 0.03f;    // the outer band of the picture that moves the window until a grab button has worked
    static constexpr double EDGE_HOLD = 0.3;
    static constexpr double DECIDE = 1.5;   // seconds an app may take to answer hello
    static constexpr double LOST = 1.0;     // a held button counts this long while its hand is away from the window
    static constexpr float STICK = 10;      // SteamVR's scroll steps to stick deflection; not measured

    struct Hand {
        vr::TrackedDeviceIndex_t dev = vr::k_unTrackedDeviceIndexInvalid;
        std::string type;
        bool valid = false;        // the device's own pose
        fw::Pose pose;
        bool has_ray = false;      // where it points
        fw::Pose ray;
        bool model_tip = false, learned_tip = false;
        fw::Pose model, learned;   // from the device to its tip
        const char *ray_from = "";
        fw::Hit hit, wrist_hit;
        bool on_keyboard = false;  // the hit is on SteamVR's keyboard: nothing of the window is meant
        fw::Aim aim, wrist_aim;
        btn::Button button[btn::COUNT];
        bool grab_was = false;
        vr::VRActionHandle_t grab_action = vr::k_ulInvalidActionHandle, tip_action_h = vr::k_ulInvalidActionHandle;
    };
    // A mouse button on the picture, a corner or the edge
    struct Press {
        bool on = false;
        int hand = -1;             // -1: SteamVR did not say
        double near_t = 0;         // when that hand was last seen at the window
        bool trigger_seen = false; // the web socket has reported this press too, so it will also report the release
        double up_t = -1;
        bool edge = false;         // waiting to see whether this moves the window or clicks
        double t0 = 0;
        float x = 0, y = 0;
    };

    const Options o_;
    const float W_, H_, aspect_;
    vr::IVRSystem *sys_ = nullptr;
    vr::IVROverlay *ov_ = nullptr;
    vr::IVRInput *input_ = nullptr;
    vku::Gpu *gpu_ = nullptr;
    vku::Upload *image_ = nullptr;
    Page *page_ = nullptr;
    std::function<void(const char *)> send_;
    double (*now_)() = nullptr;
    vku::LogFn log_ = nullptr;

    vr::VROverlayHandle_t window_ = vr::k_ulOverlayHandleInvalid, corner_ = vr::k_ulOverlayHandleInvalid;
    bool made_ = false, corner_made_ = false, has_window_ = false;
    Strip bar_, wrist_;
    WinKeyboard kbd_;
    vku::Upload mark_[2];  // plain and lit; drawn again when it goes to another corner
    Laser laser_;
    WebButtons web_;

    fw::Settings settings_;
    fw::Open open_;
    fw::Quit quit_;
    fw::DoublePress press2_;
    fw::Grab grab_;
    fw::Resize resize_;
    int resize_hand_ = -1;
    bool grab_by_trigger_ = false, grab_works_ = false, edge_said_ = false;
    Press press_;
    fw::Room room_;
    fw::Latch seen_{0, 1.0}, raised_{0.2, 0.15};
    Hand hands_[2];
    vr::VRActionSetHandle_t set_ = vr::k_ulInvalidActionSetHandle;
    vr::VRActionHandle_t show_action_ = vr::k_ulInvalidActionHandle;

    fw::Pose head_, win_;
    bool head_valid_ = false, placed_ = false, keep_ = false;  // keep_: show it exactly where it is
    bool shown_ = false, corner_shown_ = false, corner_hot_ = false, closing_ = false, away_ = false, blocked_ = false;
    bool decided_ = false, was_window_ = false, was_locked_ = false;
    float corner_x_ = 0, corner_y_ = 0;  // which corner the mark is drawn for; 0: none yet
    fw::Pose sent_pose_[3];
    bool sent_[3] = {};
    vr::TrackedDeviceIndex_t wrist_dev_ = vr::k_unTrackedDeviceIndexInvalid;
    double decide_until_ = 0, next_find_ = 0, next_level_ = 0, last_step_ = 0, last_mouse_ = -10, laser_since_ = 0, laser_time_ = 0;
    int last_mouse_hand_ = -1;
    float stick_ = 0;
    fw::Hit mouse_hit_;
    const char *why_ = "start";
    std::string reported_, look_was_;
    long laser_count_ = 0, doubles_ = 0, moves_ = 0, resizes_ = 0;

    float height() const { return settings_.width * aspect_; }
    bool can_type() const { return shown_ && !open_.locked && !away_ && !closing_ && page_->surface() != Page::TAB; }

    // ---- controllers and hands

    std::string text(vr::TrackedDeviceIndex_t i, vr::ETrackedDeviceProperty p) const {
        char b[256] = {};
        vr::ETrackedPropertyError e = vr::TrackedProp_Success;
        sys_->GetStringTrackedDeviceProperty(i, p, b, sizeof b, &e);
        return e == vr::TrackedProp_Success ? b : "";
    }
    void find_hands() {
        vr::TrackedDeviceIndex_t dev[2] = {vr::k_unTrackedDeviceIndexInvalid, vr::k_unTrackedDeviceIndexInvalid};
        for (vr::TrackedDeviceIndex_t i = 0; i < vr::k_unMaxTrackedDeviceCount; i++) {
            if (sys_->GetTrackedDeviceClass(i) != vr::TrackedDeviceClass_Controller || !sys_->IsTrackedDeviceConnected(i)) continue;
            const vr::ETrackedControllerRole r = sys_->GetControllerRoleForTrackedDeviceIndex(i);
            if (r == vr::TrackedControllerRole_LeftHand) dev[0] = i;
            if (r == vr::TrackedControllerRole_RightHand) dev[1] = i;
        }
        for (int s = 0; s < 2; s++) {
            Hand &h = hands_[s];
            const bool there = dev[s] != vr::k_unTrackedDeviceIndexInvalid;
            const std::string type = there ? text(dev[s], vr::Prop_ControllerType_String) : h.type;
            if (dev[s] != h.dev || type != h.type) {
                h.learned_tip = h.model_tip = false, h.ray_from = "";
                if (there) log_("%s hand: device %u, type %s", btn::SIDE[s], dev[s], type.c_str());  // no serial number: people share these logs
            }
            h.dev = dev[s], h.type = type;
            // SteamVR's laser starts at the "tip". GetComponentState works while a game runs, GetComponentStateForDevicePath does not.
            if (!there || h.model_tip || !vr::VRRenderModels()) continue;
            vr::RenderModel_ControllerMode_State_t mode = {};
            vr::RenderModel_ComponentState_t cs = {};
            vr::VRControllerState_t none = {};
            const std::string model = text(dev[s], vr::Prop_RenderModelName_String);
            if (!model.empty() && vr::VRRenderModels()->GetComponentState(model.c_str(), vr::k_pch_Controller_Component_Tip, &none, &mode, &cs))
                h.model = fw::from_vr(cs.mTrackingToComponentLocal), h.model_tip = fw::sane(h.model);
        }
    }
    // The manifest has to be set before the first PollNextEvent.
    void open_actions() {
        input_ = vr::VRInput();
        if (!input_) return log_("SteamVR actions: not available");
        const std::string path = o_.manifest_dir.empty() ? "" : btn::write_manifest(o_.manifest_dir, settings_.button);
        if (path.empty()) return input_ = nullptr, log_("SteamVR actions: cannot write the manifest");
        const vr::EVRInputError e = input_->SetActionManifestPath(path.c_str());
        input_->GetActionSetHandle("/actions/framecord", &set_);
        input_->GetActionHandle(btn::action(btn::SHOW, 0).c_str(), &show_action_);
        for (int s = 0; s < 2; s++) {
            input_->GetActionHandle(btn::action(btn::GRAB, s).c_str(), &hands_[s].grab_action);
            input_->GetActionHandle(btn::tip_action(s).c_str(), &hands_[s].tip_action_h);
        }
        log_("SteamVR actions: manifest -> %d", (int)e);
    }

    void track(double t) {
        if (t >= next_level_) {
            next_level_ = t + 0.2;
            const vr::EDeviceActivityLevel l = sys_->GetTrackedDeviceActivityLevel(vr::k_unTrackedDeviceIndex_Hmd);
            const bool away = l == vr::k_EDeviceActivityLevel_Standby || l == vr::k_EDeviceActivityLevel_Idle_Timeout;
            if (away != away_) log_("headset %s", away ? "in standby" : "in use");
            away_ = away;
        }
        vr::TrackedDevicePose_t poses[vr::k_unMaxTrackedDeviceCount];
        sys_->GetDeviceToAbsoluteTrackingPose(vr::TrackingUniverseStanding, 0, poses, vr::k_unMaxTrackedDeviceCount);
        head_valid_ = poses[0].bPoseIsValid;
        if (head_valid_) head_ = fw::from_vr(poses[0].mDeviceToAbsoluteTracking);
        if (input_) {
            vr::VRActiveActionSet_t as = {};
            as.ulActionSet = set_;  // priority 0: nothing is taken from the game
            input_->UpdateActionState(&as, sizeof as, 1);
        }
        for (Hand &h : hands_) {
            h.valid = h.dev != vr::k_unTrackedDeviceIndexInvalid && poses[h.dev].bPoseIsValid;
            if (h.valid) h.pose = fw::from_vr(poses[h.dev].mDeviceToAbsoluteTracking);
            vr::InputPoseActionData_t p = {};
            const char *from = "";
            h.has_ray = false;
            if (input_ && input_->GetPoseActionDataRelativeToNow(h.tip_action_h, vr::TrackingUniverseStanding, 0, &p, sizeof p, vr::k_ulInvalidInputValueHandle) == vr::VRInputError_None &&
                p.bActive && p.pose.bPoseIsValid && fw::sane(fw::from_vr(p.pose.mDeviceToAbsoluteTracking))) {
                h.ray = fw::from_vr(p.pose.mDeviceToAbsoluteTracking), h.has_ray = true, from = "pose action";
                if (h.valid) h.learned = fw::inverse(h.pose) * h.ray, h.learned_tip = true;
            } else if (h.valid && (h.model_tip || h.learned_tip)) {
                // Hands have no model with a tip. Should the action fall silent while the laser is on, the last offset is close.
                h.ray = h.pose * (h.model_tip ? h.model : h.learned), h.has_ray = true, from = h.model_tip ? "render model" : "last known offset";
            }
            if (*from && from != h.ray_from) log_("aim: the %s hand points with the %s", btn::SIDE[&h - hands_], h.ray_from = from);
        }
        const fw::Pose *fix = room_.update(fw::from_vr(sys_->GetRawZeroPoseToStandingAbsoluteTrackingPose()), head_valid_, head_, t);
        if (fix && placed_) {
            win_ = *fix * win_;
            grab_.on = resize_.on = false;
            log_("window: the room has a new origin, the window stays where it is");
        }
    }

    void read_buttons(double t) {
        if (!has_window_) return;
        const std::vector<WebButtons::Event> events = web_.take();
        const bool live[2] = {web_.live(0), web_.live(1)};  // after take(): a first event makes it live
        for (const WebButtons::Event &e : events) {
            btn::Button &b = hands_[e.side].button[e.button];
            b.on_web(e.down, e.t);
            if (e.button == btn::SHOW && e.side == 0) show_button(b, e.t);
            if (e.button == btn::GRAB) grab_button(e.side, t);
        }
        for (int s = 0; s < 2; s++) {
            Hand &h = hands_[s];
            for (int b = 0; b < btn::COUNT; b++) {
                if (!live[s]) h.button[b].web_gone();
                const vr::VRActionHandle_t a = b == btn::GRAB ? h.grab_action : b == btn::SHOW && s == 0 ? show_action_ : vr::k_ulInvalidActionHandle;
                if (input_ && a != vr::k_ulInvalidActionHandle) {
                    vr::InputDigitalActionData_t d = {};
                    const bool ok = input_->GetDigitalActionData(a, &d, sizeof d, vr::k_ulInvalidInputValueHandle) == vr::VRInputError_None;
                    h.button[b].on_action(ok && d.bActive && d.bState, live[s], t);
                }
                if (b == btn::SHOW && s == 0) show_button(h.button[b], t);
                if (b == btn::GRAB) grab_button(s, t);
            }
        }
    }
    void say_source(const char *what, const btn::Button &b, btn::Button::From &said) {
        if (b.from == said) return;
        said = b.from;
        if (said != btn::Button::NONE) log_("buttons: %s comes from %s", what, said == btn::Button::WEB ? "the web socket" : "a SteamVR action");
    }
    btn::Button::From said_show_ = btn::Button::NONE, said_grab_ = btn::Button::NONE;
    void show_button(const btn::Button &b, double t) {
        if (b.down()) say_source("the double press", b, said_show_);
        if (!press2_.update(b.down(), t) || !decided_ || closing_) return;
        doubles_++;
        fw::double_press(open_, quit_);
        why_ = "double press";
    }
    void grab_button(int s, double t) {
        Hand &h = hands_[s];
        const bool down = h.button[btn::GRAB].down();
        if (down && !h.grab_was) {
            say_source("the grab button", h.button[btn::GRAB], said_grab_);
            // Only a press with the laser already on the window: something held in the game does not take it along.
            if (h.aim.on && h.hit.on && !h.on_keyboard && !grab_.on && !covered()) grab_works_ = true, start_grab(s, false, t);
        } else if (!down && grab_.on && grab_.hand == s && !grab_by_trigger_) end_grab();
        h.grab_was = down;
    }
    // The open Steam menu is in front of the window: then the laser may be on the menu although it points here
    bool covered() const { return ov_->IsDashboardVisible() && !ov_->IsHoverTargetOverlay(window_) && !ov_->IsHoverTargetOverlay(bar_.handle) && !ov_->IsHoverTargetOverlay(corner_); }
    void start_grab(int s, bool by_trigger, double t) {
        if (!open_.controls() || !shown_) return;
        if (!hands_[s].has_ray) return;
        end_resize();
        if (!by_trigger) let_go();
        grab_by_trigger_ = by_trigger;
        grab_.start(s, hands_[s].ray, win_, hands_[s].hit, win_.p, t);
        moves_++;
    }
    void remember_place() {  // for the next time it opens
        const fw::V3 d = win_.p - head_.p;
        settings_.dist = std::hypot(d.x, d.z), settings_.up = d.y;
        save();
    }
    void save() {
        settings_.clamp();
        if (!settings_.save(o_.state)) log_("window: cannot save %s", o_.state.c_str());
    }
    void end_grab() {
        const bool moved = grab_.moving;
        grab_.on = grab_.moving = false;
        if (moved && head_valid_) remember_place();
    }
    void end_resize() {
        if (!resize_.on) return;
        resize_.on = false;
        save();
    }
    // Lets go of the picture: Discord gets its release, a pending edge press is dropped.
    void let_go() {
        page_->release(Page::WINDOW);
        press_ = Press();
    }

    // ---- laser events

    int hand_of(const vr::VREvent_t &e) const {
        for (int s = 0; s < 2; s++)
            if (hands_[s].dev == e.trackedDeviceIndex && hands_[s].dev != vr::k_unTrackedDeviceIndexInvalid) return s;
        for (int s = 0; s < 2; s++)  // SteamVR did not say: the hand that points here
            if (hands_[s].aim.on && !hands_[1 - s].aim.on) return s;
        return -1;
    }
    // Where on the window's plane a pixel of one of its overlays is
    void mouse_at(const vr::VREvent_t &e, float x, float y) {
        last_mouse_ = now_(), last_mouse_hand_ = hand_of(e);
        mouse_hit_.on = true, mouse_hit_.x = x, mouse_hit_.y = y;
    }
    // Discord's page has its origin at the top left, SteamVR's mouse at the bottom left
    void window_event(const vr::VREvent_t &e) {
        const float x = e.data.mouse.x, y = H_ - e.data.mouse.y, w = settings_.width;
        switch (e.eventType) {
            case vr::VREvent_MouseMove:
                mouse_at(e, (x / W_ - 0.5f) * w, (0.5f - y / H_) * height());
                if (grab_.on || resize_.on || !open_.clicks() || !shown_) break;
                if (press_.on && press_.edge) {
                    if (std::hypot(x - press_.x, y - press_.y) < 12) break;
                    press_.edge = false;  // it is a drag in the page
                    page_->button(Page::WINDOW, true, press_.x, press_.y, vr::VRMouseButton_Left);
                }
                page_->move(x, y);
                break;
            case vr::VREvent_MouseButtonDown: {
                mouse_at(e, (x / W_ - 0.5f) * w, (0.5f - y / H_) * height());
                if (grab_.on || resize_.on || !open_.clicks() || !shown_) break;
                const bool left = e.data.mouse.button == vr::VRMouseButton_Left;
                if (!press_.on) press_ = Press(), press_.on = true, press_.hand = hand_of(e), press_.near_t = press_.t0 = now_(), press_.x = x, press_.y = y;
                if (left && edge_moves() && on_edge(x, y) && page_->held(Page::WINDOW) == 0) press_.edge = true;
                else page_->button(Page::WINDOW, true, x, y, e.data.mouse.button);
                break;
            }
            case vr::VREvent_MouseButtonUp:
                if (e.data.mouse.button == vr::VRMouseButton_Left && trigger_up()) break;
                if (page_->held(Page::WINDOW) & e.data.mouse.button) page_->button(Page::WINDOW, false, x, y, e.data.mouse.button);
                if (page_->held(Page::WINDOW) == 0) press_ = Press();
                break;
            case vr::VREvent_ScrollSmooth:
                if (!carry_stick(e) && open_.clicks() && shown_ && !resize_.on) page_->scroll(e.data.scroll.xdelta, e.data.scroll.ydelta);
                break;
            case vr::VREvent_ImageFailed: log_("window: ImageFailed"); break;
            default: kbd_.event(e, WinKeyboard::WINDOW); break;
        }
    }
    // The trigger was let go. True: it was moving or resizing the window, or this was a short click on the edge.
    bool trigger_up() {
        if (resize_.on) return end_resize(), press_ = Press(), true;
        if (grab_.on && grab_by_trigger_) return end_grab(), press_ = Press(), true;
        if (press_.on && press_.edge) {
            page_->button(Page::WINDOW, true, press_.x, press_.y, vr::VRMouseButton_Left);
            page_->button(Page::WINDOW, false, press_.x, press_.y, vr::VRMouseButton_Left);
            return press_ = Press(), true;
        }
        return false;
    }
    // Until a grab button has moved the window once, holding the trigger on its edge does it too: a source that answers
    // may still not know this button.
    bool edge_moves() const { return open_.controls() && !grab_works_; }
    bool on_edge(float x, float y) const {
        const float m = EDGE / settings_.width * W_;
        return x < m || y < m || x > W_ - m || y > H_ - m;
    }
    bool carry_stick(const vr::VREvent_t &e) {
        if (!grab_.on) return false;
        const int s = hand_of(e);
        if (s < 0 || s == grab_.hand) stick_ += e.data.scroll.ydelta;
        return true;
    }
    void bar_event(const vr::VREvent_t &e) {
        if (e.eventType == vr::VREvent_ScrollSmooth) return void(carry_stick(e));
        if (e.eventType == vr::VREvent_MouseMove || e.eventType == vr::VREvent_MouseButtonDown)
            mouse_at(e, settings_.width / 2 - BAR_INSET - bar_.width_m() + e.data.mouse.x * bar_.px_m, -height() / 2 - BAR_GAP - ((float)strips::H - e.data.mouse.y) * bar_.px_m);
        if (e.eventType == vr::VREvent_MouseButtonUp && e.data.mouse.button == vr::VRMouseButton_Left && trigger_up()) return;
        if (grab_.on || resize_.on) return;
        const double t = now_();
        // A double click on the X must answer nothing: neither Yes nor No takes a press that soon
        if (e.eventType == vr::VREvent_MouseButtonDown && quit_.asking && t - quit_.t0 < fw::Quit::SETTLE) return;
        const int b = bar_.event(e);
        if (b == strips::NONE || !open_.controls()) return;
        log_("window: %s clicked", strips::id_name(b));
        why_ = "window bar";
        if (b == strips::PIN) open_.pin();
        else if (b == strips::BLOCK) open_.block_input();
        else if (b == strips::CLOSE) quit_.ask(t);
        else if (b == strips::NO) quit_.no();
        else if (b == strips::YES && quit_.yes(t)) closing_ = true, quit_.no(), why_ = "closing";
    }
    void corner_event(const vr::VREvent_t &e) {
        if (e.eventType == vr::VREvent_ScrollSmooth) return void(carry_stick(e));
        if (e.eventType == vr::VREvent_MouseMove || e.eventType == vr::VREvent_MouseButtonDown) {
            const float px = MARK / (float)strips::CORNER;
            mouse_at(e, corner_x_ * (settings_.width / 2 - MARK_IN) + (e.data.mouse.x - strips::CORNER / 2.0f) * px, corner_y_ * (height() / 2 - MARK_IN) + (e.data.mouse.y - strips::CORNER / 2.0f) * px);
        }
        if (e.data.mouse.button != vr::VRMouseButton_Left) return;
        if (e.eventType == vr::VREvent_MouseButtonUp) trigger_up();
        if (e.eventType != vr::VREvent_MouseButtonDown || !open_.controls() || !shown_ || grab_.on || resize_.on) return;
        const int s = hand_of(e);
        if (s < 0 || !hands_[s].has_ray) return;
        const fw::Hit h = fw::hit_panel(hands_[s].ray, win_, 100, 100, 0);
        if (!h.on) return;
        let_go();
        resize_.start(win_, settings_.width, aspect_, h, corner_x_, corner_y_);
        resize_hand_ = s, resizes_++;
        press_.on = true, press_.hand = s, press_.near_t = press_.t0 = now_();
    }
    void wrist_event(const vr::VREvent_t &e) {
        // The hand that wears the buttons cannot press them
        if (e.eventType != vr::VREvent_MouseLeave && hands_[o_.wrist_side].dev == e.trackedDeviceIndex && e.trackedDeviceIndex != vr::k_unTrackedDeviceIndexInvalid) return;
        const int b = wrist_.event(e);
        if (b == strips::NONE || !wrist_.shown) return;
        log_("wrist buttons: %s clicked", strips::id_name(b));
        send_(b == strips::MUTE ? "{\"t\":\"bar_click\",\"id\":\"mute\"}" : "{\"t\":\"bar_click\",\"id\":\"deafen\"}");
    }

    // ---- the window

    // Follows every change of what is open and what can be touched, whoever made it.
    void apply() {
        if (!has_window_) return;
        const bool window = open_.window && !closing_;
        if (!window || !open_.clicks()) let_go();
        if (!window || !open_.controls()) end_grab(), end_resize();
        if (window != was_window_ || open_.locked != was_locked_) {
            for (Hand &h : hands_) h.aim.reset();
            if (!window) keep_ = false;
        }
        const char *look = !window ? "hidden" : open_.locked ? (open_.block ? "locked, input blocked" : "locked") : open_.pinned ? (open_.block ? "open, pinned, will block input" : "open, pinned") : "open";
        if (look_was_ != look && decided_) log_("window: %s (%s)", look, why_), look_was_ = look;
        was_window_ = window, was_locked_ = open_.locked;
        // Blocked: the laser of an open menu passes it by too, and Touch can see that it takes nothing
        const bool blocked = !open_.clicks() && window;
        if (blocked != blocked_) ov_->SetOverlayInputMethod(window_, blocked ? vr::VROverlayInputMethod_None : vr::VROverlayInputMethod_Mouse), blocked_ = blocked;

        if (window && !shown_ && decided_ && head_valid_ && !away_ && image_->has_texture) {
            if (!keep_) win_ = fw::open_pose(head_, placed_ ? &win_ : nullptr, settings_);
            placed_ = true;
            put(0, window_, win_);
            ov_->SetOverlayWidthInMeters(window_, settings_.width);
            const vr::EVROverlayError e = submit();
            if (e != vr::VROverlayError_None) log_("window: SetOverlayTexture failed: %d", (int)e);
            ov_->ShowOverlay(window_);
            shown_ = true;
            log_("window: shown at %.2f,%.2f,%.2f, %.2f m wide", win_.p.x, win_.p.y, win_.p.z, settings_.width);
        } else if (!window && shown_) {
            laser_.set(Laser::WINDOW, false);  // before it hides
            ov_->HideOverlay(window_);
            shown_ = false;
        }
        strips::State s = bar_.state;
        s.pinned = open_.pinned, s.blocked = open_.block, s.locked = open_.locked, s.window_open = open_.window;
        bar_.set_state(s);
        bar_.set_layout(ov_, quit_.asking ? 1 : 0);
    }

    // What a ray meets on the window's plane: one hit for the picture, the corners and the bar.
    fw::Hit combined(const fw::Pose &ray, float margin) const {
        fw::Hit h = fw::hit_panel(ray, win_, 100, 100, 0);
        if (!h.on) return h;
        const float w = settings_.width, hh = height();
        h.on = std::fabs(h.x) <= w / 2 + margin && std::fabs(h.y) <= hh / 2 + margin;
        if (h.on || !open_.controls()) return h;
        float sx, sy;
        const float right = w / 2 - BAR_INSET, top = -hh / 2 - BAR_GAP;
        h.on = fw::Resize::corner_at(h, w, hh, REACH + margin, sx, sy) ||
               (h.x <= right + margin && h.x >= right - bar_.width_m() - margin && h.y <= top + margin && h.y >= top - BAR_H - margin);
        return h;
    }
    bool busy(int s) const {
        return (grab_.on && grab_.hand == s) || (resize_.on && resize_hand_ == s) || (press_.on && (press_.hand == s || press_.hand < 0));
    }
    void aim(double t) {
        const bool can = shown_ && open_.clicks() && !away_;
        bool on = false;
        for (int s = 0; s < 2; s++) {
            Hand &h = hands_[s];
            h.hit = fw::Hit();
            h.on_keyboard = false;
            if (!can) {
                h.aim.reset();
                continue;
            }
            if (h.has_ray) h.hit = combined(h.ray, h.aim.margin());
            else if (h.aim.on && t - last_mouse_ < 1 && (last_mouse_hand_ == s || last_mouse_hand_ < 0)) h.hit = mouse_hit_;  // no ray any more, but SteamVR's laser is still on it
            // The keyboard is one more target of the same rules, with x and y in the window's plane like the others
            float far = 0;
            if (h.has_ray && kbd_.hit(h.ray, far) && (!h.hit.on || far < h.hit.dist)) h.hit.on = h.on_keyboard = true;
            if (press_.on && (press_.hand == s || press_.hand < 0)) {
                // A window that cannot get any larger or smaller lets the laser run ahead of its corner
                if (!h.has_ray) press_.near_t = std::max(press_.near_t, last_mouse_);
                else if (combined(h.ray, resize_.on ? 1.0f : 0.3f).on) press_.near_t = t;
            }
            on |= h.aim.update(h.hit, busy(s) && (!press_.on || t - press_.near_t < LOST), t);
        }
        if (press_.on) check_release(t);
        const bool was = laser_.on(Laser::WINDOW);
        if (on != was) {
            laser_.set(Laser::WINDOW, on);
            if (on) laser_count_++, laser_since_ = t, log_("laser on: the %s hand is at the window", hands_[0].aim.on ? "left" : "right");
            else laser_time_ += t - laser_since_, log_("laser off after %.1f s", t - laser_since_);
        }
    }
    // A release can get lost when the laser slips off. Without this the laser would stay on and the game without controllers.
    void check_release(double t) {
        bool gone = t - press_.near_t >= LOST;
        if (press_.hand >= 0) {
            const btn::Button &b = hands_[press_.hand].button[btn::TRIGGER];
            if (b.web) press_.trigger_seen = true, press_.up_t = -1;
            else if (press_.trigger_seen && press_.up_t < 0) press_.up_t = t;
            gone |= press_.up_t >= 0 && t - press_.up_t > 0.2;
        }
        if (!gone) return;
        if (o_.debug) log_("window: a release got lost");
        end_resize();
        if (grab_.on && grab_by_trigger_) end_grab();
        let_go();
    }

    void carry(double t) {
        const float dt = (float)std::min(t - last_step_, 0.05);
        if (press_.on && press_.edge && t - press_.t0 >= EDGE_HOLD && press_.hand >= 0) {
            if (!edge_said_) log_("window: moved by its edge, no grab button has worked yet");
            edge_said_ = true, press_.edge = false;
            start_grab(press_.hand, true, t);
        }
        if (grab_.on) {
            const Hand &h = hands_[grab_.hand];
            if (grab_.alive(h.has_ray, t) && h.has_ray && !away_) {
                if (stick_ != 0) grab_.stick((stick_ > 0 ? 1.0f : -1.0f) * std::clamp(std::fabs(stick_) * STICK, 0.3f, 1.0f), dt);
                win_ = grab_.carry(h.ray, win_, head_.p, t);
            }
            if (!grab_.on || away_) end_grab();
        }
        stick_ = 0;
        if (resize_.on) {
            const Hand &h = hands_[resize_hand_];
            if (h.has_ray) settings_.width = resize_.pull(h.ray, win_, settings_.width, aspect_, fw::Settings::MIN_W, fw::Settings::MAX_W);
            if (away_) end_resize();
        }
    }

    // Tells SteamVR a new place, if it is one. slot: which of our overlays
    void put(int slot, vr::VROverlayHandle_t h, const fw::Pose &p) {
        if (sent_[slot] && fw::len(p.p - sent_pose_[slot].p) < 1e-4f && fw::len(p.x - sent_pose_[slot].x) + fw::len(p.y - sent_pose_[slot].y) < 1e-4f) return;
        sent_[slot] = true, sent_pose_[slot] = p;
        const vr::HmdMatrix34_t m = fw::to_vr(p);
        ov_->SetOverlayTransformAbsolute(h, vr::TrackingUniverseStanding, &m);
    }
    float sent_width_ = 0;
    void place_parts() {
        if (!has_window_) return;
        const float w = settings_.width, hh = height();
        if (shown_) {
            put(0, window_, win_);
            if (std::fabs(w - sent_width_) > 1e-4f) ov_->SetOverlayWidthInMeters(window_, sent_width_ = w);
        }
        const bool controls = shown_ && open_.controls();
        if (controls) {
            fw::Pose b = fw::below(win_, hh, BAR_GAP, BAR_H);
            b.p = b.p + win_.x * (w / 2 - BAR_INSET - bar_.width_m() / 2);
            put(1, bar_.handle, b);
        }
        bar_.show(ov_, *gpu_, controls, o_.debug);

        // The corner mark: only while a hand is at the window, at the corner nearest to its laser
        const Hand *near = nullptr;
        for (const Hand &h : hands_)
            if (h.aim.on && h.hit.on && !h.on_keyboard && !near) near = &h;
        const bool mark = controls && !grab_.on && (resize_.on || near);
        if (mark) {
            float sx = resize_.on ? resize_.sx : near->hit.x > 0 ? 1.0f : -1.0f, sy = resize_.on ? resize_.sy : near->hit.y > 0 ? 1.0f : -1.0f;
            float cx, cy;
            const bool hot = resize_.on || fw::Resize::corner_at(near->hit, w, hh, REACH, cx, cy);
            fw::Pose c = win_;
            c.p = win_.p + win_.x * (sx * (w / 2 - MARK_IN)) + win_.y * (sy * (hh / 2 - MARK_IN)) - win_.z * 0.004f;
            put(2, corner_, c);
            if (sx != corner_x_ || sy != corner_y_) {
                corner_x_ = sx, corner_y_ = sy;
                for (int k = 0; k < 2; k++) {
                    strips::Canvas cv(strips::CORNER, strips::CORNER);
                    strips::render_corner(cv, sx > 0, sy < 0, k);
                    vku::write_rect(*gpu_, mark_[k], cv.px.data(), (size_t)cv.w * 4, 0, 0, strips::CORNER, strips::CORNER);
                    if (!vku::copy_rect(*gpu_, mark_[k], 0, 0, strips::CORNER, strips::CORNER)) log_("window: the corner mark's upload failed");
                }
                vku::submit(ov_, *gpu_, mark_[hot]), corner_hot_ = hot;
            } else if (hot != corner_hot_) vku::submit(ov_, *gpu_, mark_[hot]), corner_hot_ = hot;
        }
        if (mark != corner_shown_) mark ? ov_->ShowOverlay(corner_) : ov_->HideOverlay(corner_), corner_shown_ = mark;
    }

    // ---- the wrist buttons

    void wrist(double t) {
        if (!wrist_.ok) return;
        const Hand &arm = hands_[o_.wrist_side];
        Hand &other = hands_[1 - o_.wrist_side];
        const fw::Pose chip = arm.pose * fw::wrist_offset();
        const bool may = open_.wrist() && !away_ && !closing_;
        const bool up = may && arm.valid && head_valid_ && fw::wrist_seen(head_, chip, wrist_.shown);
        if (!may) raised_.on = false, raised_.since = -1;
        const bool show = may && raised_.update(up, t) && arm.dev != vr::k_unTrackedDeviceIndexInvalid;
        if (show && (!wrist_.shown || arm.dev != wrist_dev_)) {
            const vr::HmdMatrix34_t here = fw::to_vr(chip), rel = fw::to_vr(fw::wrist_offset());
            ov_->SetOverlayTransformAbsolute(wrist_.handle, vr::TrackingUniverseStanding, &here);
            ov_->SetOverlayTransformTrackedDeviceRelative(wrist_.handle, arm.dev, &rel);
            wrist_dev_ = arm.dev;
        }
        if (!show && wrist_.shown) laser_.set(Laser::WRIST, false), other.wrist_aim.reset();
        wrist_.show(ov_, *gpu_, show, o_.debug);
        other.wrist_hit = fw::Hit();
        bool on = false;
        if (wrist_.shown) {
            if (other.has_ray && arm.valid) other.wrist_hit = fw::hit_panel(other.ray, chip, WRIST_W, wrist_.height_m(), other.wrist_aim.margin());
            on = other.wrist_aim.update(other.wrist_hit, false, t);
        } else other.wrist_aim.reset();
        if (on != laser_.on(Laser::WRIST)) laser_.set(Laser::WRIST, on), log_(on ? "laser on: wrist buttons" : "laser off: wrist buttons");
    }

    // ---- who sees it, and what the app has to know

    void look(double t) {
        const bool can = shown_ && !away_;
        const bool visible = can && (head_valid_ ? fw::in_view(head_, win_, settings_.width, seen_.on) : seen_.on);
        if (!can) seen_.on = false, seen_.since = -1;  // no picture for nobody: at once
        else seen_.update(visible, t);
    }
    void report() {
        if (!has_window_ || !decided_ || grab_.on || resize_.on || closing_) return;
        char b[300];
        int n = snprintf(b, sizeof b, "{\"t\":\"win\",\"open\":%d,\"pin\":%d,\"lock\":%d,\"block\":%d,\"w\":%.3f", open_.window, open_.pinned, open_.locked, open_.block, settings_.width);
        if (placed_) {
            const vr::HmdMatrix34_t m = fw::to_vr(win_);
            for (int i = 0; i < 12; i++) n += snprintf(b + n, sizeof b - (size_t)n, "%s%.4f", i ? "," : ",\"pose\":\"", m.m[i / 4][i % 4]);
            n += snprintf(b + n, sizeof b - (size_t)n, "\"");
        }
        snprintf(b + n, sizeof b - (size_t)n, "}");
        if (b == reported_) return;
        reported_ = b;
        send_(b);
    }
    void stalled() {
        for (Hand &h : hands_) h.aim.reset(), h.wrist_aim.reset();
        end_grab(), end_resize(), let_go();
    }
};
