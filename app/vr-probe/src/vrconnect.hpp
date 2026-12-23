// Connects to SteamVR as an overlay app, but only when SteamVR already runs. Shared by vr-probe, fc-input-probe and
// fc-overlay.
//
// VR_Init(VRApplication_Overlay) may start SteamVR's server when none runs, and a server started from outside SteamVR's
// own launcher is reported to leave the headset stuck on passthrough (framecorder, MIT, README and src/openvr.rs).
// openvr.h promises "should not start SteamVR" only for VRApplication_Background. So ask as a background app first and
// connect as an overlay app only when that worked. Frame Dock (MIT, perf/headset/vr_overlay.cpp) does the same.
// SteamVR can still stop between the two calls; that gap is a few milliseconds and cannot be closed from here.
#pragma once
#include <openvr.h>

// The IVRSystem, or nullptr with the reason in err (VRInitError_Init_NoServerForBackgroundApp: SteamVR does not run).
inline vr::IVRSystem *connect_to_running_steamvr(vr::EVRInitError &err) {
    err = vr::VRInitError_None;
    vr::VR_Init(&err, vr::VRApplication_Background);
    if (err != vr::VRInitError_None) return nullptr;
    vr::VR_Shutdown();
    vr::IVRSystem *sys = vr::VR_Init(&err, vr::VRApplication_Overlay);
    return err == vr::VRInitError_None ? sys : nullptr;
}
