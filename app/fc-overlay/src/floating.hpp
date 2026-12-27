// The floating Discord window and the wrist buttons: connects the rules of window.hpp to SteamVR.
// What it should do, and why, is in docs/OVERLAY-WINDOW.md (section 2 for the controls, 4 for the findings).
//
// Five overlays: the window (it shows the same image as the menu tab), the bar under it (Pin, Block input, X, or the
// question after the X), one corner mark that sits at the corner the laser is nearest to, the wrist buttons, and the
// frame around the window that a tracked hand moves it by.
//
// The laser takes the controllers from the game, so it is on only while a hand rests on a panel (Aim, laser.hpp), or on
// SteamVR's keyboard that a field of the window asked for (keyboard.hpp). It
// goes off when the window hides or locks, in standby, when tracking is lost, and before the helper leaves.
// While a game runs, hands that play never get it, and without it our panels take no mouse at all (Playing, laser.hpp).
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
        if (down) on(s), held_[s] |= b, presses_++;
        else held_[s] &= ~b;
        line(down ? "{\"t\":\"mouse\",\"k\":\"down\",\"x\":%.1f,\"y\":%.1f,\"b\":%u}" : "{\"t\":\"mouse\",\"k\":\"up\",\"x\":%.1f,\"y\":%.1f,\"b\":%u}", x_ = x, y_ = y, b);
    }
    void scroll(float dx, float dy) {
        flush();
        line("{\"t\":\"scroll\",\"dx\":%.3f,\"dy\":%.3f}", dx, dy);
    }
    uint32_t held(Surface s) const { return held_[s]; }
    uint32_t presses() const { return presses_; }  // so far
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
    uint32_t held_[3] = {}, presses_ = 0;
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
        if (has_window_) {
            // Behind the window and the corner mark, so it gets only what misses both. Its size goes with the window's.
            const int fh = (int)std::lround(strips::FRAME * (aspect_ + 2 * FRAME) / (1 + 2 * FRAME));
            frame_made_ = make_panel(ov, "framecord.frame", "Frame Cord Frame", "frame", settings_.width * (1 + 2 * FRAME), strips::FRAME, (uint32_t)fh, frame_, log_);
            for (int k = 0; k < 2; k++) {
                strips::Canvas cv(strips::FRAME, fh);
                strips::render_frame(cv, strips::FRAME * FRAME / (1 + 2 * FRAME), k);
                if (!vku::init_upload(gpu, frame_image_[k], strips::FRAME, (uint32_t)fh)) return false;
                vku::write_rect(frame_image_[k], cv.px.data(), (size_t)cv.w * 4, 0, 0, strips::FRAME, (uint32_t)fh);
                if (!vku::copy_rect(gpu, frame_image_[k], 0, 0, strips::FRAME, (uint32_t)fh)) log_("window: the frame's upload failed");
                frame_image_[k].overlay = frame_;
            }
        }
        if (!o_.dump.empty()) bar_.dump = o_.dump + ".windowbar", wrist_.dump = o_.dump + ".wrist";
        if (!has_window_) open_.window = false;
        laser_.start(ov, has_window_ ? window_ : vr::k_ulOverlayHandleInvalid, wrist_.ok ? wrist_.handle : vr::k_ulOverlayHandleInvalid,
                     has_window_ ? std::vector<vr::VROverlayHandle_t>{bar_.handle, corner_, frame_} : std::vector<vr::VROverlayHandle_t>{}, log_);
        if (has_window_) kbd_.start(ov, window_, send_, log_, now_);
        find_hands();
        open_actions();
        if ((has_window_ || wrist_.ok) && !web_.start(o_.port, settings_.button, now, log_)) log_("web socket: cannot start");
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
        if (!can_type()) {
            // Locked but still clickable: SteamVR's keyboard stays away, and the page opens its own
            const bool own = shown_ && !away_ && !closing_ && open_.locked && open_.clicks() && page_->surface() != Page::TAB;
            return send_(own ? "{\"t\":\"kbd_none\",\"once\":1}" : "{\"t\":\"kbd_closed\"}");
        }
        kbd_.show(desc, flags, now_(), page_->presses(), game_was_);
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
    // The same two from the app's settings, for when there is no tab. Separate, so that a settings page that is out of
    // date cannot do the opposite of what its button says.
    void show_window() {
        if (has_window_) open_.show(), why_ = "settings";
    }
    void put_back_window() {
        if (has_window_) fw::put_back(open_, quit_), why_ = "settings";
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
        for (vr::EVREventType game : {vr::VREvent_SceneApplicationChanged, vr::VREvent_SceneApplicationStateChanged, vr::VREvent_DashboardActivated, vr::VREvent_DashboardDeactivated})
            if (e.eventType == game) next_level_ = 0;
        if (e.eventType == vr::VREvent_TrackedDeviceRoleChanged || e.eventType == vr::VREvent_TrackedDeviceActivated || e.eventType == vr::VREvent_TrackedDeviceDeactivated) next_find_ = 0;
    }

    // Laser events of our overlays. Call it once per loop, before step().
    void events() {
        vr::VREvent_t e;
        if (has_window_) {
            while (ov_->PollNextOverlayEvent(window_, &e, sizeof e)) window_event(e);
            while (ov_->PollNextOverlayEvent(bar_.handle, &e, sizeof e)) bar_event(e);
            while (ov_->PollNextOverlayEvent(corner_, &e, sizeof e)) corner_event(e);
            while (frame_made_ && ov_->PollNextOverlayEvent(frame_, &e, sizeof e)) frame_event(e);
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
        end_all(fw::Why::LEAVING);
        wrist_gone(fw::Why::LEAVING);
        laser_.off();
        kbd_.close("leaving SteamVR", true);
        page_->release(Page::WINDOW), page_->flush();
        if (made_) ov_->HideOverlay(window_);
        if (bar_.made) ov_->HideOverlay(bar_.handle);
        if (corner_made_) ov_->HideOverlay(corner_);
        if (wrist_.made) ov_->HideOverlay(wrist_.handle);
        if (frame_made_) ov_->HideOverlay(frame_);
        shown_ = bar_.shown = corner_shown_ = wrist_.shown = frame_shown_ = false;
    }
    void destroy_all() {
        const std::pair<bool, vr::VROverlayHandle_t> all[] = {{frame_made_, frame_}, {wrist_.made, wrist_.handle}, {corner_made_, corner_}, {bar_.made, bar_.handle}, {made_, window_}};
        for (const auto &o : all)
            if (o.first) ov_->ClearOverlayTexture(o.second);
        for (const auto &o : all)
            if (o.first) ov_->DestroyOverlay(o.second);
    }
    void server_lost() {
        laser_.forget();  // nobody left to tell, only the log
        end_all(fw::Why::SERVER_GONE);
        wrist_gone(fw::Why::SERVER_GONE);
    }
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
    static constexpr float FRAME = 0.08f;                                        // how far around the window a hand can take it, in widths of the window
    static constexpr float WRIST_W = 0.10f;
    // What the ray comes from, as the log calls it
    static constexpr const char *ACTION = "pose action", *MODEL = "render model", *OFFSET = "last known offset";
    static constexpr const char *PLAYED = "a game runs and the hands moved fast a moment ago";
    static constexpr double DECIDE = 1.5;   // seconds an app may take to answer hello
    static constexpr double LOST = 1.0;     // a held button counts this long while its hand is away from the window
    // After a move or a resize the window lags behind the hand or stops short of it: the laser waits this much longer
    static constexpr double AFTER = 0.7;
    static constexpr double TELL = 0.6, AGAIN = 10;  // seconds without a laser before the log says why; least time between two such lines
    static constexpr double GAME_TELL = 2;           // while a game runs, where the laser takes longer

    struct Hand {
        vr::TrackedDeviceIndex_t dev = vr::k_unTrackedDeviceIndexInvalid;
        std::string type;
        bool valid = false;        // the device's own pose
        fw::Pose pose;
        bool has_ray = false;      // where it points
        fw::Pose ray;
        bool model_tip = false, model_grip = false, last_tip = false;
        fw::Pose model, grip, last;  // from the device: the model's tip and handgrip, the pose action's last offset
        fw::Offset steady;           // the pose action's offset that a controller is pointed with when the action is silent
        int model_said = -1;         // what of the model the log knows of
        const char *ray_from = "";
        bool changed = false, had_ray = false;  // another controller since the last ray; aimed_z is one
        fw::V3 aimed_z;                         // where the ray pointed last
        double grace = 0;                       // the laser stays this long after the ray jumped to another source
        double jumped = -100;
        float jump = 0;                         // when and by how many degrees, for the log
        fw::Sparse aim_said[3], grab_refused;
        fw::Hit hit, wrist_hit;
        bool on_keyboard = false;  // the hit is on SteamVR's keyboard: nothing of the window is meant
        fw::Aim aim, wrist_aim;
        btn::Button button[btn::COUNT];
        bool grab_was = false;
        double keep = 0;  // the laser stays this long after a move, wherever the hand points
        // for the log: how long something has been wrong for this hand, and when it was last said
        struct Trouble {
            double since = -1, said = -100;
            bool told = false;  // once for as long as it lasts
            bool now(bool wrong, double t, double after = TELL) {
                if (!wrong) return since = -1, told = false;
                if (since < 0) since = t;
                if (told || t - since < after || t - said < AGAIN) return false;
                said = t;
                return told = true;
            }
        } no_laser, unseen, no_ray, no_wrist_laser;
        vr::VRActionHandle_t grab_action = vr::k_ulInvalidActionHandle, tip_action_h = vr::k_ulInvalidActionHandle;
    };
    // A mouse button on the picture or a corner
    struct Press {
        bool on = false;
        int hand = -1;             // -1: SteamVR did not say
        double near_t = 0;         // when that hand was last seen at the window
        bool trigger_seen = false; // the web socket has reported this press too, so it will also report the release
        double up_t = -1;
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

    vr::VROverlayHandle_t window_ = vr::k_ulOverlayHandleInvalid, corner_ = vr::k_ulOverlayHandleInvalid, frame_ = vr::k_ulOverlayHandleInvalid;
    bool made_ = false, corner_made_ = false, frame_made_ = false, has_window_ = false;
    Strip bar_, wrist_;
    WinKeyboard kbd_;
    vku::Upload mark_[2];  // plain and lit; drawn again when it goes to another corner
    vku::Upload frame_image_[2];  // the same two, drawn once
    Laser laser_;
    WebButtons web_;

    fw::Settings settings_;
    fw::Open open_;
    fw::Quit quit_;
    fw::DoublePress press2_;
    fw::Grab grab_;
    fw::Resize resize_;
    int resize_hand_ = -1;
    double resize_t0_ = 0, laser_on_[Laser::PANELS] = {-1, -1};  // when each laser came on, below 0: off
    bool lock_changed_ = false, laser_keyboard_ = false;       // for the log: why the window's laser went
    int wrist_quarter_ = -1;
    fw::Pose wrist_rel_;  // as SteamVR was told last
    std::string wrist_said_;
    fw::Sparse wrist_moved_said_;
    Press press_;
    fw::Room room_;
    fw::Latch seen_{0, 1.0}, raised_{0.2, 0.15};
    Hand hands_[2];
    vr::VRActionSetHandle_t set_ = vr::k_ulInvalidActionSetHandle;
    vr::VRActionHandle_t show_action_ = vr::k_ulInvalidActionHandle;

    fw::Pose head_, win_;
    bool head_valid_ = false, placed_ = false, keep_ = false;  // keep_: show it exactly where it is
    bool frame_shown_ = false, frame_hot_ = false, frame_lit_ = false;  // hot: SteamVR's laser is on it; lit: drawn that way
    bool pinched_ = false;                                              // the grab is a pinch on the frame, not the grab button
    bool shown_ = false, corner_shown_ = false, corner_hot_ = false, closing_ = false, away_ = false;
    bool game_ = false;  // a game runs and has the controllers
    const char *game_was_ = "none";
    fw::Playing playing_;
    bool decided_ = false, was_window_ = false, was_locked_ = false;
    float corner_x_ = 0, corner_y_ = 0;  // which corner the mark is drawn for; 0: none yet
    fw::Pose sent_pose_[4];
    bool sent_[4] = {};
    vr::TrackedDeviceIndex_t wrist_dev_ = vr::k_unTrackedDeviceIndexInvalid;
    double decide_until_ = 0, next_find_ = 0, next_level_ = 0, last_step_ = 0, last_mouse_ = -10, wrist_mouse_ = -10, laser_time_ = 0;
    int last_mouse_hand_ = -1, laser_hand_ = 0;
    bool carried_ = false;  // a grab that the log knows of
    Hand::Trouble wrist_told_;
    btn::Stick stick_;
    // for the log: what the stick did to the window while it was held
    struct {
        double time = 0, stopped = 0;  // seconds pushed, and those of them in which the window could go no further
        float away = 0, closer = 0, limit = 0;
        bool now = false;
    } pushed_;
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
                h.changed |= h.had_ray;
                h.model_tip = h.model_grip = h.last_tip = h.had_ray = false, h.ray_from = "", h.model_said = -1;
                h.steady = fw::Offset();
                if (pinched_ && grab_.hand == s && btn::rigid(type)) end_grab(fw::Why::HAND_LOST), let_go();  // no fingers any more that could let go
                if (there) log_("%s hand: device %u, type %s", btn::SIDE[s], dev[s], type.c_str());  // no serial number: people share these logs
            }
            h.dev = dev[s], h.type = type;
            if (there && (!h.model_tip || !h.model_grip)) read_model(s);
        }
    }
    // SteamVR's laser starts at the "tip", a hand holds the controller at the "handgrip". GetComponentState works while a
    // game runs, GetComponentStateForDevicePath does not.
    void read_model(int s) {
        Hand &h = hands_[s];
        if (!vr::VRRenderModels()) return;
        const std::string model = text(h.dev, vr::Prop_RenderModelName_String);
        if (model.empty()) return;
        auto part = [&](const char *name, fw::Pose &p, float reach) {
            vr::RenderModel_ControllerMode_State_t mode = {};
            vr::RenderModel_ComponentState_t cs = {};
            vr::VRControllerState_t none = {};
            if (!vr::VRRenderModels()->GetComponentState(model.c_str(), name, &none, &mode, &cs)) return false;
            p = fw::from_vr(cs.mTrackingToComponentLocal);
            return fw::sane(p) && fw::len(p.p) < reach;
        };
        if (!h.model_tip) h.model_tip = part(vr::k_pch_Controller_Component_Tip, h.model, 100);
        if (!h.model_grip) h.model_grip = part(vr::k_pch_Controller_Component_HandGrip, h.grip, 0.15f);  // further off is no hand
        const int now = h.model_tip + 2 * h.model_grip;
        if (now == h.model_said) return;
        h.model_said = now;
        auto where = [](bool have, const fw::Pose &p) {
            if (!have) return std::string("none");
            char b[96];
            snprintf(b, sizeof b, "%.1f,%.1f,%.1f cm, %.0f degrees off forward", p.p.x * 100, p.p.y * 100, p.p.z * 100, fw::angle(p.z, {0, 0, 1}));
            return std::string(b);
        };
        log_("%s controller model: tip %s; handgrip %s", btn::SIDE[s], where(h.model_tip, h.model).c_str(), where(h.model_grip, h.grip).c_str());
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
            find_game();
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
            // A hand that carries or resizes the window moves as fast as it likes: the game does not have it then
            playing_.update((int)(&h - hands_), h.valid && !grab_.on && !resize_.on, h.pose, t);
            vr::InputPoseActionData_t p = {};
            const char *from = "";
            h.has_ray = false;
            if (input_ && input_->GetPoseActionDataRelativeToNow(h.tip_action_h, vr::TrackingUniverseStanding, 0, &p, sizeof p, vr::k_ulInvalidInputValueHandle) == vr::VRInputError_None &&
                p.bActive && p.pose.bPoseIsValid && fw::sane(fw::from_vr(p.pose.mDeviceToAbsoluteTracking))) {
                h.ray = fw::from_vr(p.pose.mDeviceToAbsoluteTracking), h.has_ray = true, from = ACTION;
                if (h.valid) {
                    h.last = fw::inverse(h.pose) * h.ray, h.last_tip = true;
                    if (btn::rigid(h.type)) h.steady.update(h.pose, h.last, t);
                }
            } else if (h.valid && (h.steady.known || h.model_tip || h.last_tip)) {
                // SteamVR silences the action while its laser is on. A controller's own offset stays true then; the model's
                // tip can point elsewhere, so it only serves until there is one. Hands have no model with a tip.
                from = h.steady.known || !h.model_tip ? OFFSET : MODEL;
                h.ray = h.pose * (h.steady.known ? h.steady.off : h.model_tip ? h.model : h.last), h.has_ray = true;
            }
            if (*from && from != h.ray_from) new_source(h, from, t);
            if (h.has_ray) h.had_ray = true, h.aimed_z = h.ray.z;
        }
        const fw::Pose *fix = room_.update(fw::from_vr(sys_->GetRawZeroPoseToStandingAbsoluteTrackingPose()), head_valid_, head_, t);
        if (fix && placed_) {
            win_ = *fix * win_;
            end_grab(fw::Why::ROOM_MOVED), end_resize(fw::Why::ROOM_MOVED);
            log_("window: the room has a new origin, the window stays where it is");
        }
    }
    // With the Steam menu open the game has lost the controllers already, and the window is used like the menu. The home
    // that SteamVR shows without a game counts as none on the Frame (measured by others, see the document's section 9).
    void find_game() {
        const bool runs = vr::VRApplications() && vr::VRApplications()->GetCurrentSceneProcessId() != 0, menu = runs && ov_->IsDashboardVisible();
        const char *now = !runs ? "none" : menu ? "running, the Steam menu is open" : "running";
        if (now != game_was_) log_("game: %s", now), game_was_ = now;
        const bool had = game_;
        laser_.game(game_ = runs && !menu);
        if (!game_ || had) return;
        // What was enough without the game, or with the menu open, is not enough to keep the controllers from it
        for (int s = 0; s < 2; s++)
            if (!busy(s)) hands_[s].aim.reset(), hands_[s].wrist_aim.reset();
        if (!busy(0) && !busy(1)) laser_off(Laser::WINDOW, fw::Why::GAME_BACK);
        laser_off(Laser::WRIST, fw::Why::GAME_BACK);
    }
    // What the game means for a hand that points at this place
    fw::Game game(fw::V3 at, double t) const { return game_ ? playing_.now(head_, head_valid_, at, t) : fw::Game::NONE; }
    // A ray that jumps must not cost the laser: it gets a moment, in which the hand can follow.
    void new_source(Hand &h, const char *from, double t) {
        const float moved = h.had_ray ? fw::angle(h.aimed_z, h.ray.z) : 0;
        if (moved > 1) h.grace = t + AFTER, h.jumped = t, h.jump = moved;
        const bool back = from == ACTION && *h.ray_from, silent = h.ray_from == ACTION;
        const char *why = h.changed ? "the controller changed" : back ? "the pose action is back" : !silent ? (*h.ray_from ? "the render model knows its tip now" : "")
                          : from == MODEL ? "the pose action is silent, no steady offset yet" : "the pose action is silent";
        h.ray_from = from, h.changed = false;
        fw::Sparse &said = h.aim_said[back ? 1 : silent ? 0 : 2];
        if (!said.say(t)) return;
        char turn[64] = "";
        if (h.had_ray) snprintf(turn, sizeof turn, ", the ray moved %.1f degrees", moved);
        log_("aim: the %s hand points with the %s%s%s%s%s%s", btn::SIDE[&h - hands_], from, *why ? " (" : "", why, *why ? ")" : "", turn, said.more().c_str());
    }

    void read_buttons(double t) {
        if (!has_window_ && !wrist_.ok) return;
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
        if (!has_window_) return;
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
            // The wrist buttons are fixed to the hand, and in front of whatever is behind them: a press on them does nothing.
            if (s == o_.wrist_side || !wrist_.shown || !h.wrist_aim.on || !h.wrist_hit.on) {
                // Only a press with the laser already on the window: something held in the game does not take it along.
                if (h.aim.on && h.hit.on && !h.on_keyboard && !grab_.on && !covered())
                    start_grab(s, h.hit, h.button[btn::GRAB].from == btn::Button::WEB ? "grab button, from the web socket" : "grab button, from a SteamVR action", t);
                // Said only for a hand that points at the window: games use the button all the time
                if (!grab_.on && shown_ && h.has_ray && combined(h, 0).on && h.grab_refused.say(t))
                    log_("window: the %s grab button does not move it: %s%s", btn::SIDE[s],
                         !open_.controls()           ? "it is locked"
                         : h.on_keyboard             ? "the hand is on the keyboard"
                         : !h.aim.on || !h.hit.on    ? "the laser was not on it yet, point first and then press"
                                                     : "the open Steam menu is in front",
                         h.grab_refused.more().c_str());
            }
        } else if (!down && grab_.on && grab_.hand == s && !pinched_) end_grab(fw::Why::LET_GO);
        h.grab_was = down;
    }
    // The open Steam menu is in front of the window: then the laser may be on the menu although it points here
    bool covered() const { return ov_->IsDashboardVisible() && !ov_->IsHoverTargetOverlay(window_) && !ov_->IsHoverTargetOverlay(bar_.handle) && !ov_->IsHoverTargetOverlay(corner_) && !ov_->IsHoverTargetOverlay(frame_); }
    // Whether this hand can take the window by its frame: everything but a controller, which has a grab button for that.
    // With a hand the fist is that button, but nothing shows it, and of a type we do not know we cannot read it.
    static bool by_frame(const Hand &h) { return !btn::rigid(h.type); }
    // The grab button moves the window, and a pinch on the frame around it. The trigger or a pinch in the picture clicks
    // and drags in Discord's page, everywhere in it.
    void start_grab(int s, const fw::Hit &hit, const char *how, double t) {
        if (!open_.controls() || !shown_) return;
        if (!hands_[s].has_ray) return;
        end_resize(fw::Why::TAKEN_OVER);
        let_go();
        grab_.start(s, hands_[s].ray, win_, hit, win_.p, t);
        moves_++;
        carried_ = true;
        stick_ = {}, pushed_ = {};
        log_("window: held by the %s hand (%s)", btn::SIDE[s], how);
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
    void end_grab(fw::Why why) {
        const bool moved = grab_.moving;
        grab_.on = grab_.moving = pinched_ = false;
        if (carried_) {
            carried_ = false;
            if (moved) hands_[grab_.hand].keep = now_() + AFTER;
            log_("window: let go after %.1f s: %s, %.1f m from the head", now_() - grab_.t0, fw::why_text(why), fw::len(win_.p - head_.p));
            say_stick();
        }
        if (moved && head_valid_) remember_place();
    }
    bool has_stick(int s) const { return !btn::stick_name(hands_[s].type).empty(); }
    // A tracked hand has none, also while the controller of that side lies on a table and still answers
    btn::Stick::Web web_stick(int s, double t) { return has_stick(s) ? web_.stick(s, t) : btn::Stick::Web(); }
    // Once for each grab: where the stick came from and how far it moved the window. "The stick does nothing" can be a
    // stick that nobody hears, or a window that is as near or as far as it goes.
    void say_stick() {
        if (!has_stick(grab_.hand) && !stick_.events) return;
        char did[200] = " was not pushed", end[64] = "";
        if (stick_.from != btn::Stick::NONE) {
            if (pushed_.stopped > 0.05) snprintf(end, sizeof end, ", %.1f s of it at a limit, %.1f m from the hand", pushed_.stopped, pushed_.limit);
            snprintf(did, sizeof did, " (from %s) was pushed for %.1f s: %.2f m away, %.2f m closer%s%s", stick_.from == btn::Stick::WEB ? "the web socket" : "SteamVR's scroll events", pushed_.time,
                     pushed_.away, pushed_.closer, end, pushed_.now ? ", still pushed at the end" : "");
        } else if (web_stick(grab_.hand, now_()).at < 0) snprintf(did, sizeof did, " was not seen, the web socket does not know it");
        log_("window: the stick%s; %s scroll event%s came", did, stick_.events ? std::to_string(stick_.events).c_str() : "no", stick_.events == 1 ? "" : "s");
    }
    void end_resize(fw::Why why) {
        if (!resize_.on) return;
        resize_.on = false;
        hands_[resize_hand_].keep = now_() + AFTER;
        log_("window: resize ended after %.1f s: %s, %.2f m wide", now_() - resize_t0_, fw::why_text(why), settings_.width);
        save();
    }
    void end_all(fw::Why why) {
        laser_off(Laser::WINDOW, why), laser_off(Laser::WRIST, why);  // first: the controllers go back to the game
        end_grab(why), end_resize(why);
    }
    void wrist_gone(fw::Why why) {
        if (wrist_.shown) log_("wrist buttons: hidden: %s", fw::why_text(why));
    }
    // The one place where a laser of ours is switched off and the log hears of it
    void laser_off(Laser::Panel p, fw::Why why) {
        laser_.set(p, false);
        if (laser_on_[p] < 0) return;
        if (game_) (p == Laser::WINDOW ? bar_ : wrist_).leave();  // it takes no mouse now, so SteamVR may not say that the laser left
        const double t = now_(), on = t - laser_on_[p];
        laser_on_[p] = -1;
        if (p == Laser::WRIST) return log_("laser off: wrist buttons, after %.1f s: %s", on, fw::why_text(why));
        laser_time_ += on;
        const Hand &h = hands_[laser_hand_];
        char jumped[96] = "";
        if (why == fw::Why::LEFT && t - h.jumped < 2) snprintf(jumped, sizeof jumped, " (%.1f s after the aim jumped %.0f degrees)", t - h.jumped, h.jump);
        // the changes of aim are said now and then only: here is the one that counted
        log_("laser off after %.1f s: %s%s%s%s", on, fw::why_text(why), jumped, *h.ray_from ? ", aimed with the " : "", h.ray_from);
    }
    // Lets go of the picture: Discord gets its release.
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
        last_mouse_ = now_(), last_mouse_hand_ = hand_of(e), frame_hot_ = false;  // frame_event() knows better
        mouse_hit_.on = true, mouse_hit_.x = x, mouse_hit_.y = y;
    }
    // Discord's page has its origin at the top left, SteamVR's mouse at the bottom left
    void window_event(const vr::VREvent_t &e) {
        const float x = e.data.mouse.x, y = H_ - e.data.mouse.y, w = settings_.width;
        switch (e.eventType) {
            case vr::VREvent_MouseMove:
                mouse_at(e, (x / W_ - 0.5f) * w, (0.5f - y / H_) * height());
                if (grab_.on || resize_.on || !open_.clicks() || !shown_) break;
                page_->move(x, y);
                break;
            case vr::VREvent_MouseButtonDown: {
                mouse_at(e, (x / W_ - 0.5f) * w, (0.5f - y / H_) * height());
                if (grab_.on || resize_.on || !open_.clicks() || !shown_) break;
                if (!press_.on) press_ = Press(), press_.on = true, press_.hand = hand_of(e), press_.near_t = now_();
                page_->button(Page::WINDOW, true, x, y, e.data.mouse.button);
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
    // The trigger was let go. True: it was moving or resizing the window.
    bool trigger_up() {
        if (pinched_) return end_grab(fw::Why::TRIGGER_UP), press_ = Press(), true;
        if (!resize_.on) return false;
        return end_resize(fw::Why::TRIGGER_UP), press_ = Press(), true;
    }
    bool carry_stick(const vr::VREvent_t &e) {
        if (!grab_.on) return false;
        const int s = hand_of(e);
        if (s < 0 || s == grab_.hand) stick_.scroll(e.data.scroll.ydelta);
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
        resize_t0_ = now_();
        log_("window: resizing with the %s hand (trigger on a corner)", btn::SIDE[s]);
        press_.on = true, press_.hand = s, press_.near_t = now_();
    }
    // The frame is there only for a hand that can take the window by it (place_parts), and never under the picture: a
    // press that begins in the picture stays Discord's.
    void frame_event(const vr::VREvent_t &e) {
        if (e.eventType == vr::VREvent_MouseLeave) frame_hot_ = false;
        if (e.eventType == vr::VREvent_MouseMove || e.eventType == vr::VREvent_MouseButtonDown) {
            const float w = settings_.width * (1 + 2 * FRAME);
            mouse_at(e, (e.data.mouse.x / strips::FRAME - 0.5f) * w, (e.data.mouse.y - frame_image_[0].h / 2.0f) * w / strips::FRAME);
            frame_hot_ = true;
        }
        if (e.data.mouse.button != vr::VRMouseButton_Left) return;
        if (e.eventType == vr::VREvent_MouseButtonUp) trigger_up();
        if (e.eventType != vr::VREvent_MouseButtonDown || grab_.on || resize_.on) return;
        const int s = hand_of(e);
        if (s < 0 || !by_frame(hands_[s]) || !hands_[s].has_ray) return;
        const fw::Hit h = fw::hit_panel(hands_[s].ray, win_, 100, 100, 0);
        if (h.on) start_grab(s, h, "pinch on the frame", now_());
        if (!grab_.on) return;
        pinched_ = true;
        press_.on = true, press_.hand = s, press_.near_t = now_();
    }
    void wrist_event(const vr::VREvent_t &e) {
        // The hand that wears the buttons cannot press them
        if (e.eventType != vr::VREvent_MouseLeave && hands_[o_.wrist_side].dev == e.trackedDeviceIndex && e.trackedDeviceIndex != vr::k_unTrackedDeviceIndexInvalid) return;
        if (e.eventType == vr::VREvent_MouseMove || e.eventType == vr::VREvent_MouseButtonDown) wrist_mouse_ = now_();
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
        const fw::Why gone = closing_ ? fw::Why::CLOSING : !window ? fw::Why::HIDDEN : fw::Why::LOCKED;
        if (!window || !open_.controls()) end_grab(gone), end_resize(gone);
        if (window != was_window_ || open_.locked != was_locked_) {
            lock_changed_ = window && was_window_;
            for (Hand &h : hands_) h.aim.reset();
            if (!window) keep_ = false;
        }
        const char *look = !window ? "hidden" : open_.locked ? (open_.block ? "locked, input blocked" : "locked") : open_.pinned ? (open_.block ? "open, pinned, will block input" : "open, pinned") : "open";
        if (look_was_ != look && decided_) log_("window: %s (%s)", look, why_), look_was_ = look;
        was_window_ = window, was_locked_ = open_.locked;
        laser_.block(window && !open_.clicks());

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
            laser_off(Laser::WINDOW, gone);  // before it hides
            ov_->HideOverlay(window_);
            shown_ = false;
        }
        strips::State s = bar_.state;
        s.pinned = open_.pinned, s.blocked = open_.block, s.locked = open_.locked, s.window_open = open_.window;
        bar_.set_state(s);
        bar_.set_layout(ov_, quit_.asking ? 1 : 0);
    }

    // What a hand's ray meets on the window's plane: one hit for the picture, the corners, the bar and a hand's frame.
    // parts: false for the picture alone.
    fw::Hit combined(const Hand &hand, float margin, bool parts = true) const {
        fw::Hit h = fw::hit_panel(hand.ray, win_, 100, 100, 0);
        if (!h.on) return h;
        const float w = settings_.width, hh = height(), around = margin + (parts && open_.controls() && by_frame(hand) ? w * FRAME : 0);
        h.on = std::fabs(h.x) <= w / 2 + around && std::fabs(h.y) <= hh / 2 + around;
        if (h.on || !parts || !open_.controls()) return h;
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
        const bool can = shown_ && open_.takes_laser(game_) && !away_;
        bool on = false;
        for (int s = 0; s < 2; s++) {
            Hand &h = hands_[s];
            h.hit = fw::Hit();
            h.on_keyboard = false;
            if (!can) {
                h.aim.reset();
                continue;
            }
            // In a game what lies around the picture is there once the laser is on, but does not turn it on
            if (h.has_ray) h.hit = combined(h, h.aim.margin(), !game_ || h.aim.on);
            // No ray any more or only a guessed one, but SteamVR's laser is still on the window
            if (h.aim.on && !h.hit.on && guessed(h) && t - last_mouse_ < (h.has_ray ? SEEN : 1) && (last_mouse_hand_ == s || last_mouse_hand_ < 0)) {
                h.hit = mouse_hit_;
                h.hit.dist = fw::len(win_.p + win_.x * h.hit.x + win_.y * h.hit.y - h.ray.p);
            }
            // The keyboard is one more target of the same rules, with x and y in the window's plane like the others
            float far = 0;
            if (h.has_ray && kbd_.hit(h.ray, far) && (!h.hit.on || far < h.hit.dist)) h.hit.on = h.on_keyboard = true;
            if (press_.on && (press_.hand == s || press_.hand < 0)) {
                // A window that cannot get any larger or smaller lets the laser run ahead of its corner
                if (!h.has_ray) press_.near_t = std::max(press_.near_t, last_mouse_);
                else if (pinched_ || combined(h, resize_.on ? 1.0f : 0.3f).on) press_.near_t = t;  // held close, the window can turn away from the laser
            }
            on |= h.aim.update(h.hit, (busy(s) && (!press_.on || t - press_.near_t < LOST)) || t < h.keep || t < h.grace, t,
                               game(win_.p + win_.x * h.hit.x + win_.y * h.hit.y, t));
        }
        if (press_.on) check_release(t);
        if (!on && laser_on_[Laser::WINDOW] >= 0) laser_off(Laser::WINDOW, why_off(t));
        lock_changed_ = false;
        if (on) {
            // The hand that has it: for the line when it goes
            if (laser_on_[Laser::WINDOW] < 0 || !hands_[laser_hand_].aim.on) laser_hand_ = hands_[0].aim.on ? 0 : 1;
            laser_keyboard_ = hands_[laser_hand_].on_keyboard || (laser_keyboard_ && !hands_[laser_hand_].hit.on);
        }
        if (on && laser_on_[Laser::WINDOW] < 0) {
            laser_.set(Laser::WINDOW, true);
            laser_count_++, laser_on_[Laser::WINDOW] = t;
            log_("laser on: the %s hand is at the window", btn::SIDE[laser_hand_]);
        }
        explain(t);
    }
    // While SteamVR silences the pose action, a tracked hand is pointed with its last offset, and it is not rigid: the ray
    // drifts off what the hand points at. SteamVR's own laser knows better, and says where it is with every move.
    static constexpr double SEEN = 0.5;
    static bool guessed(const Hand &h) { return h.ray_from != ACTION && !h.steady.known; }
    fw::Why why_off(double t) const {
        const Hand &h = hands_[laser_hand_];
        if (away_) return fw::Why::STANDBY;
        if (closing_) return fw::Why::CLOSING;
        if (!shown_) return fw::Why::HIDDEN;
        if (!open_.clicks()) return fw::Why::BLOCKED;
        if (!open_.takes_laser(game_)) return fw::Why::LOCKED;
        if (lock_changed_) return fw::Why::LOCK_CHANGED;
        if (t - last_step_ > fw::Aim::LINGER) return fw::Why::PAUSED;
        if (h.dev == vr::k_unTrackedDeviceIndexInvalid) return fw::Why::CONTROLLER_LOST;
        if (!h.has_ray) return h.valid ? fw::Why::NO_RAY : fw::Why::NOT_TRACKED;
        if (h.hit.on && game_) return fw::Why::PLAYING;
        if (laser_keyboard_) return kbd_.active() ? fw::Why::LEFT_KEYBOARD : fw::Why::KEYBOARD_CLOSED;
        return fw::Why::LEFT;
    }
    // For the next headset log: why a hand that points at the window has no laser. At most one line per cause and
    // AGAIN seconds for each hand.
    void explain(double t) {
        for (int s = 0; s < 2; s++) {
            Hand &h = hands_[s];
            const char *side = btn::SIDE[s];
            if (h.no_ray.now(shown_ && !away_ && h.valid && !h.has_ray, t, 2))
                log_("no laser: nothing says where the %s hand points (no pose action, no tip)", side);
            const bool there = shown_ && h.has_ray && combined(h, 0).on;
            const bool on = laser_.on(Laser::WINDOW);
            if (h.no_laser.now(there && !on, t, game_ ? GAME_TELL : TELL)) {
                char fast[48];
                snprintf(fast, sizeof fast, "the hand moves too fast (%.1f m/s)", h.aim.speed);
                log_("no laser: the %s hand points at the window, but %s", side,
                     away_                               ? "the headset is in standby"
                     : !open_.clicks()                   ? "it is locked with Block input"
                     : !open_.takes_laser(game_)         ? "it is locked and a game runs"
                     : !h.hit.on                         ? "during a game only the picture turns it on"
                     : h.aim.wait == fw::Aim::PLAYED     ? PLAYED
                     : h.aim.wait == fw::Aim::LOOKS_AWAY ? "a game runs and the head looks elsewhere"
                     : h.aim.wait == fw::Aim::FAST       ? fast
                     : h.aim.wait == fw::Aim::SLIPPED    ? "it keeps slipping off the edge"
                                                         : "it has not rested there yet");
            }
            // Our switch is on, but SteamVR draws one laser only, and maybe not from this hand
            const bool drawn = ov_->IsHoverTargetOverlay(window_) || ov_->IsHoverTargetOverlay(bar_.handle) || ov_->IsHoverTargetOverlay(corner_) || ov_->IsHoverTargetOverlay(frame_);
            if (h.unseen.now(there && on && h.aim.on && !h.on_keyboard && !drawn, t))
                log_("laser is switched on and the %s hand points at the window, but SteamVR's laser is not on it%s", side,
                     ov_->IsDashboardVisible() ? " (the Steam menu is open)" : " (it may be the other hand's: pull this trigger once)");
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
        end_resize(fw::Why::RELEASE_LOST);
        if (pinched_) end_grab(hands_[grab_.hand].has_ray ? fw::Why::RELEASE_LOST : fw::Why::HAND_LOST);
        let_go();
    }

    void carry(double t) {
        if (!grab_.on && carried_) end_grab(fw::Why::HAND_LOST);  // ended without a release
        if (grab_.on) {
            const Hand &h = hands_[grab_.hand];
            const bool alive = grab_.alive(h.has_ray, t);
            if (alive && h.has_ray && !away_) {
                float dt = (float)std::min(t - last_step_, 0.05);
                const float push = stick_.update(web_stick(grab_.hand, t), dt, t), was = grab_.dist;
                if (push != 0) grab_.stick(push, dt);
                win_ = grab_.carry(h.ray, win_, head_.p, t);
                pushed_.now = push != 0;
                if (push != 0) {
                    const float by = grab_.dist - was;
                    pushed_.time += dt, (by > 0 ? pushed_.away : pushed_.closer) += std::fabs(by);
                    if (std::fabs(by) < 0.04f * dt) pushed_.stopped += dt, pushed_.limit = grab_.dist;  // it never goes that slowly
                }
            }
            if (!grab_.on || away_) end_grab(away_ ? fw::Why::STANDBY : alive ? fw::Why::NO_FOLLOW : fw::Why::HAND_LOST);
        }
        if (resize_.on) {
            const Hand &h = hands_[resize_hand_];
            if (h.has_ray) settings_.width = resize_.pull(h.ray, win_, settings_.width, aspect_, fw::Settings::MIN_W, fw::Settings::MAX_W);
            if (away_) end_resize(fw::Why::STANDBY);
        }
    }

    // Tells SteamVR a new place, if it is one. slot: which of our overlays
    void put(int slot, vr::VROverlayHandle_t h, const fw::Pose &p) {
        if (sent_[slot] && fw::len(p.p - sent_pose_[slot].p) < 1e-4f && fw::len(p.x - sent_pose_[slot].x) + fw::len(p.y - sent_pose_[slot].y) < 1e-4f) return;
        sent_[slot] = true, sent_pose_[slot] = p;
        const vr::HmdMatrix34_t m = fw::to_vr(p);
        ov_->SetOverlayTransformAbsolute(h, vr::TrackingUniverseStanding, &m);
    }
    float sent_width_ = 0, frame_width_ = 0;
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
                    vku::write_rect(mark_[k], cv.px.data(), (size_t)cv.w * 4, 0, 0, strips::CORNER, strips::CORNER);
                    if (!vku::copy_rect(*gpu_, mark_[k], 0, 0, strips::CORNER, strips::CORNER)) log_("window: the corner mark's upload failed");
                }
                vku::submit(ov_, *gpu_, mark_[hot]), corner_hot_ = hot;
            } else if (hot != corner_hot_) vku::submit(ov_, *gpu_, mark_[hot]), corner_hot_ = hot;
        }
        if (mark != corner_shown_) mark ? ov_->ShowOverlay(corner_) : ov_->HideOverlay(corner_), corner_shown_ = mark;

        // The frame, while a hand that can take the window by it is there. A pinch holds it, so it stays until that ends.
        const bool frame = controls && frame_made_ && (pinched_ || (!grab_.on && near && by_frame(*near)));
        if (frame) {
            fw::Pose f = win_;
            f.p = win_.p - win_.z * 0.008f;
            put(3, frame_, f);
            if (!frame_shown_ || frame_width_ != w) ov_->SetOverlayWidthInMeters(frame_, (frame_width_ = w) * (1 + 2 * FRAME));
            const bool lit = pinched_ || frame_hot_;
            if (!frame_shown_ || lit != frame_lit_) vku::submit(ov_, *gpu_, frame_image_[lit]), frame_lit_ = lit;
        } else frame_hot_ = false;
        if (frame != frame_shown_) frame ? ov_->ShowOverlay(frame_) : ov_->HideOverlay(frame_), frame_shown_ = frame;
    }

    // ---- the wrist buttons

    // Where the buttons are, from the controller that wears them: on the back of the hand, and nothing moves them there
    fw::V3 wrist_at() const {
        const Hand &arm = hands_[o_.wrist_side];
        return fw::wrist_place(o_.wrist_side, arm.model_grip ? arm.grip.p : arm.type == "frame_controller" ? fw::FRAME_GRIP : fw::V3{});
    }
    void wrist(double t) {
        if (!wrist_.ok) return;
        const Hand &arm = hands_[o_.wrist_side];
        Hand &other = hands_[1 - o_.wrist_side];
        const fw::V3 place = wrist_at();
        fw::Pose chip = arm.pose * fw::wrist_pose(o_.wrist_side, place, 0);  // its middle and face, whichever side is up
        const bool may = open_.wrist() && !away_ && !closing_;
        const bool tracked = arm.valid && head_valid_;
        const bool up = may && tracked && fw::wrist_seen(head_, chip, wrist_.shown);
        if (!may) raised_.on = false, raised_.since = -1;
        const bool show = may && raised_.update(up, t) && arm.dev != vr::k_unTrackedDeviceIndexInvalid;
        if (show) {
            if (tracked) wrist_quarter_ = fw::wrist_quarter(arm.pose, head_.y, wrist_.shown ? wrist_quarter_ : -1);
            const fw::Pose rel = fw::wrist_pose(o_.wrist_side, place, wrist_quarter_);
            const bool fresh = !wrist_.shown || arm.dev != wrist_dev_;
            if (fresh || fw::turned(rel, wrist_rel_) > 1 || fw::len(rel.p - wrist_rel_.p) > 0.001f) {
                const vr::HmdMatrix34_t here = fw::to_vr(arm.pose * rel), on_arm = fw::to_vr(rel);
                if (fresh) ov_->SetOverlayTransformAbsolute(wrist_.handle, vr::TrackingUniverseStanding, &here);
                ov_->SetOverlayTransformTrackedDeviceRelative(wrist_.handle, arm.dev, &on_arm);
                wrist_dev_ = arm.dev, wrist_rel_ = rel;
            }
        }
        if (!open_.in_call) wrist_said_.clear();  // said again in the next call
        if (!show && wrist_.shown) {
            const fw::Why why = !open_.in_call ? fw::Why::NO_CALL : away_ ? fw::Why::STANDBY : closing_ ? fw::Why::CLOSING
                                : !arm.valid || arm.dev == vr::k_unTrackedDeviceIndexInvalid ? fw::Why::CONTROLLER_LOST
                                : !head_valid_ ? fw::Why::HEAD_LOST : fw::wrist_why(head_, chip, true);
            laser_off(Laser::WRIST, fw::Why::BUTTONS_HIDDEN), other.wrist_aim.reset();
            log_("wrist buttons: hidden: %s%s", fw::why_text(why), measured(why, chip).c_str());
        }
        if (show && !wrist_.shown) log_("wrist buttons: shown: in a call, the %s wrist is raised, turned to the face and looked at", btn::SIDE[o_.wrist_side]);
        if (show) say_wrist(t);
        wrist_.show(ov_, *gpu_, show, o_.debug);
        explain_wrist(arm, chip, t);
        other.wrist_hit = fw::Hit();
        bool on = false;
        if (wrist_.shown) {
            chip = arm.pose * fw::wrist_pose(o_.wrist_side, place, wrist_quarter_);
            if (other.has_ray && arm.valid) other.wrist_hit = fw::hit_panel(other.ray, chip, WRIST_W, wrist_.height_m(), other.wrist_aim.margin());
            if (other.wrist_aim.on && !other.wrist_hit.on && guessed(other) && t - wrist_mouse_ < SEEN)
                other.wrist_hit.on = true, other.wrist_hit.dist = fw::len(chip.p - other.ray.p);
            on = other.wrist_aim.update(other.wrist_hit, t < other.grace, t, game(chip.p, t));
        } else other.wrist_aim.reset();
        if (on && laser_on_[Laser::WRIST] < 0) {
            laser_.set(Laser::WRIST, true), laser_on_[Laser::WRIST] = t;
            log_("laser on: wrist buttons");
        } else if (!on) laser_off(Laser::WRIST, game_ && other.wrist_hit.on ? fw::Why::PLAYING : other.has_ray ? fw::Why::LEFT_WRIST : other.valid ? fw::Why::NO_RAY : fw::Why::NOT_TRACKED);
        if (other.no_wrist_laser.now(wrist_.shown && other.wrist_hit.on && !on, t, game_ ? GAME_TELL : TELL))
            log_("no laser: the %s hand points at the wrist buttons, but %s", btn::SIDE[1 - o_.wrist_side], other.wrist_aim.wait == fw::Aim::PLAYED ? PLAYED : "it has not rested there");
    }
    // Where on the arm they are, when they first show in a call and when that changes
    void say_wrist(double t) {
        const int side = o_.wrist_side;
        char b[240];
        snprintf(b, sizeof b, "on the %s hand, %.1f,%.1f,%.1f cm from the controller (right, up, back), face turned %+d degrees about up, top turned %d degrees, %s",
                 btn::SIDE[side], wrist_rel_.p.x * 100, wrist_rel_.p.y * 100, wrist_rel_.p.z * 100, side ? 90 : -90, wrist_quarter_ * 90,
                 hands_[side].model_grip                   ? "from the model's handgrip"
                 : hands_[side].type == "frame_controller" ? "from the grip's usual place"
                                                           : "from the device pose");
        if (wrist_said_ == b) return;
        const bool first = wrist_said_.empty();
        if (!first && !wrist_moved_said_.say(t)) return;
        wrist_said_ = b;
        log_("wrist buttons: %s%s", b, first ? "" : wrist_moved_said_.more().c_str());
    }
    // The number behind a reason
    std::string measured(fw::Why why, const fw::Pose &chip) const {
        const fw::V3 to = chip.p - head_.p;
        char b[64] = "";
        if (why == fw::Why::TOO_LOW) snprintf(b, sizeof b, " (%.0f cm under the eyes)", -to.y * 100);
        else if (why == fw::Why::TOO_HIGH) snprintf(b, sizeof b, " (%.0f cm over the eyes)", to.y * 100);
        else if (why == fw::Why::TOO_FAR) snprintf(b, sizeof b, " (%.0f cm away)", fw::len(to) * 100);
        else if (why == fw::Why::TURNED_AWAY) snprintf(b, sizeof b, " (%.0f degrees off)", fw::angle(chip.z, to * -1));
        else if (why == fw::Why::NOT_LOOKED_AT) snprintf(b, sizeof b, " (%.0f degrees off)", fw::angle(head_.z * -1, to));
        return b;
    }
    // Why the buttons stay away from a wrist that is held up in front of the eyes
    void explain_wrist(const Hand &arm, const fw::Pose &chip, double t) {
        const fw::V3 to = chip.p - head_.p;
        const float look = fw::angle(head_.z * -1, to), turned = fw::angle(chip.z, to * -1);
        const bool tried = !wrist_.shown && !away_ && arm.valid && head_valid_ && fw::len(to) < 0.8f && to.y > -0.45f && look < fw::LOOK_KEEP;
        if (!wrist_told_.now(tried, t, 1.5)) return;
        char why[96];
        if (!open_.in_call) snprintf(why, sizeof why, "they are only there during a call");
        else if (to.y < fw::RAISED) snprintf(why, sizeof why, "the wrist is too low (%.0f cm under the eyes)", -to.y * 100);
        else if (turned >= fw::TURN_SHOW) snprintf(why, sizeof why, "the wrist is not turned to the face (%.0f degrees off, %.0f allowed)", turned, fw::TURN_SHOW);
        else snprintf(why, sizeof why, "it is not looked at (%.0f degrees off, %.0f allowed)", look, fw::LOOK_SHOW);
        log_("wrist buttons: not shown: %s", why);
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
        end_all(fw::Why::STALLED), let_go();
    }
};
