// A row of buttons (strips.hpp) as its own overlay: drawn, uploaded and clicked in one place for the call bar in the
// menu tab, the bar under the floating window and the wrist buttons.
#pragma once
#include "strips.hpp"
#include "vkup.hpp"

#include <cstdio>
#include <string>
#include <vector>

// Makes an overlay that takes the laser's mouse events, scale_x x scale_y pixels large and width metres wide. It starts
// with a place in the room, also when it is attached to a hand later: Touch skips overlays that never had one.
inline bool make_panel(vr::IVROverlay *ov, const char *key, const char *name, const char *log_name, float width, uint32_t scale_x, uint32_t scale_y, vr::VROverlayHandle_t &h, vku::LogFn log) {
    const vr::EVROverlayError e = ov->CreateOverlay(key, name, &h);
    log("%s overlay create=%d handle=%llu", log_name, (int)e, (unsigned long long)h);
    if (e != vr::VROverlayError_None) return h = vr::k_ulOverlayHandleInvalid, false;
    const vr::HmdVector2_t scale = {{(float)scale_x, (float)scale_y}};
    ov->SetOverlayWidthInMeters(h, width);
    ov->SetOverlayInputMethod(h, vr::VROverlayInputMethod_Mouse);
    ov->SetOverlayMouseScale(h, &scale);
    ov->SetOverlayFlag(h, vr::VROverlayFlags_VisibleInDashboard, true);
    ov->SetOverlayFlag(h, vr::VROverlayFlags_EnableClickStabilization, true);
    return true;
}

struct Strip {
    const char *name = "";
    float px_m = 0;  // metres per pixel
    vr::VROverlayHandle_t handle = vr::k_ulOverlayHandleInvalid;
    bool made = false;   // the overlay exists and must be hidden and destroyed
    bool ok = false;     // and it can be used
    bool shown = false, dirty = true;
    std::vector<strips::Layout> layouts;  // one is shown at a time
    size_t at = 0;
    strips::State state;
    int hover = strips::NONE, pressed = strips::NONE;
    long uploads = 0;
    std::string dump;  // tests: a picture of every new look

    bool create(vr::IVROverlay *ov, vku::Gpu &gpu, const char *key, const char *label, const char *log_name, std::vector<strips::Layout> l, float metres_per_px) {
        name = log_name, px_m = metres_per_px, layouts = std::move(l), up_.resize(layouts.size());
        for (size_t i = 0; i < layouts.size(); i++)
            if (!vku::init_upload(gpu, up_[i], (uint32_t)strips::width(layouts[i]), strips::H)) return false;
        made = ok = make_panel(ov, key, label, log_name, width_m(), (uint32_t)width(), strips::H, handle, gpu.log);
        for (vku::Upload &u : up_) u.overlay = handle;
        return true;
    }
    int width() const { return strips::width(layouts[at]); }
    float width_m() const { return (float)width() * px_m; }
    float height_m() const { return (float)strips::H * px_m; }
    bool has_texture() const { return drawn_; }

    void set_state(const strips::State &s) {
        if (!(s == state)) state = s, dirty = true;
    }
    void set_layout(vr::IVROverlay *ov, size_t i) {
        if (i == at) return;
        at = i, dirty = true, drawn_ = false;
        leave();
        const vr::HmdVector2_t scale = {{(float)width(), (float)strips::H}};
        ov->SetOverlayWidthInMeters(handle, width_m());
        ov->SetOverlayMouseScale(handle, &scale);
    }
    void leave() {  // the laser is elsewhere
        if (hover != strips::NONE || pressed != strips::NONE) dirty = true;
        hover = pressed = strips::NONE;
    }
    void draw(vr::IVROverlay *ov, vku::Gpu &gpu, bool debug) {
        dirty = false;
        vku::Upload &u = up_[at];
        strips::Canvas c(width(), strips::H);
        strips::render(c, layouts[at], state, hover, pressed);
        vku::write_rect(gpu, u, c.px.data(), (size_t)c.w * 4, 0, 0, (uint32_t)c.w, strips::H);
        if (!vku::copy_rect(gpu, u, 0, 0, (uint32_t)c.w, strips::H)) {
            gpu.log("%s: upload failed, it is not used any more", name);
            ok = false;
            show(ov, gpu, false, debug);  // or it stays up, with the laser on
            return;
        }
        const vr::EVROverlayError e = vku::submit(ov, gpu, u);
        uploads++;
        drawn_ = true;
        if (e != vr::VROverlayError_None) gpu.log("%s: SetOverlayTexture failed: %d", name, (int)e);
        if (!dump.empty()) save(c);
        if (debug) gpu.log("%s n=%ld hover=%s pressed=%s", name, uploads, strips::id_name(hover), strips::id_name(pressed));
    }
    void show(vr::IVROverlay *ov, vku::Gpu &gpu, bool on, bool debug) {
        if (on && (!ok || shown)) return;
        if (!on && !shown) return;
        if (on) {
            if (dirty || !drawn_) draw(ov, gpu, debug);
            if (!ok) return;
            ov->ShowOverlay(handle);
        } else {
            ov->HideOverlay(handle);
            leave();
        }
        shown = on;
    }
    // Takes one event of this overlay. Returns the button that was clicked: pressed and let go on the same one.
    int event(const vr::VREvent_t &e) {
        const auto button = [&] { return strips::hit(layouts[at], e.data.mouse.x, (float)strips::H - e.data.mouse.y); };
        const auto over = [&](int h) {
            if (h != hover) hover = h, dirty = true;
        };
        switch (e.eventType) {
            case vr::VREvent_MouseMove: over(button()); break;
            case vr::VREvent_MouseButtonDown:
                if (e.data.mouse.button != vr::VRMouseButton_Left) break;
                over(button());
                if (hover != pressed) pressed = hover, dirty = true;
                break;
            case vr::VREvent_MouseButtonUp: {
                if (e.data.mouse.button != vr::VRMouseButton_Left) break;
                const int was = pressed;
                pressed = strips::NONE, dirty = true;
                if (was != strips::NONE && button() == was) return was;
                break;
            }
            case vr::VREvent_MouseLeave:
            case vr::VREvent_OverlayHidden: leave(); break;
            default: break;
        }
        return strips::NONE;
    }

private:
    std::vector<vku::Upload> up_;
    bool drawn_ = false;

    void save(const strips::Canvas &c) const {
        FILE *f = fopen(dump.c_str(), "wb");
        if (!f) return;
        fprintf(f, "P6\n%d %d\n255\n", c.w, c.h);
        for (size_t i = 0; i < c.px.size(); i += 4) {
            const uint8_t rgb[3] = {c.px[i + 2], c.px[i + 1], c.px[i]};
            fwrite(rgb, 1, 3, f);
        }
        fclose(f);
    }
};
