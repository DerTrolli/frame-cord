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

#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dirent.h>

// The IVRSystem, or nullptr with the reason in err (VRInitError_Init_NoServerForBackgroundApp: SteamVR does not run).
inline vr::IVRSystem *connect_to_running_steamvr(vr::EVRInitError &err) {
    err = vr::VRInitError_None;
    vr::VR_Init(&err, vr::VRApplication_Background);
    if (err != vr::VRInitError_None) return nullptr;
    vr::VR_Shutdown();
    vr::IVRSystem *sys = vr::VR_Init(&err, vr::VRApplication_Overlay);
    return err == vr::VRInitError_None ? sys : nullptr;
}

// The process id of SteamVR's server, 0 when it is not found. Frame Dock (MIT) looks it up the same way on the Frame.
inline int find_vrserver() {
    int found = 0;
    DIR *proc = opendir("/proc");
    if (!proc) return 0;
    while (const dirent *e = readdir(proc)) {
        if (e->d_name[0] < '1' || e->d_name[0] > '9') continue;
        char path[300], comm[32] = {};
        snprintf(path, sizeof path, "/proc/%s/comm", e->d_name);
        FILE *f = fopen(path, "r");
        if (!f) continue;
        bool match = fgets(comm, sizeof comm, f) && !strcmp(comm, "vrserver\n");
        fclose(f);
        if (match) {
            found = atoi(e->d_name);
            break;
        }
    }
    closedir(proc);
    return found;
}

inline bool process_gone(int pid) { return pid > 0 && kill(pid, 0) != 0 && errno == ESRCH; }
