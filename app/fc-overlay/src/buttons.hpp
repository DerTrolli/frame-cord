// Which buttons call and carry the floating window, and where they are read from. No OpenVR calls in here.
//
// Two ways exist to see a button while a game runs, and which one works on the Frame is only known from a headset:
// SteamVR's local web socket (websocket.hpp) and SteamVR actions. Button takes whichever answers, web socket first.
// Why: docs/OVERLAY-WINDOW.md, findings B, C and G.
#pragma once
#include <cstdio>
#include <string>
#include <vector>

namespace btn {

enum { SHOW, GRAB, TRIGGER, COUNT };
inline const char *const SIDE[2] = {"left", "right"};

// SteamVR's names per controller type; empty: not there. "show" is on the left hand only. The first four are the same
// as MAPS in app/vr-probe/src/game-probe.cpp and INPUTS in tools/game-probe.py. ft_pointer is the pointer of our Touch
// and Gaze select: it aims, but its buttons are not known here, so it gets none.
struct Map {
    const char *type, *show_left, *grab, *trigger;
};
inline const Map MAPS[] = {
    {"frame_controller", "dpad_down", "grip", "trigger"},
    {"fht_hand", "ring_pinch", "grip", "index_pinch"},
    {"knuckles", "a", "grip", "trigger"},
    {"oculus_touch", "x", "grip", "trigger"},
    {"ft_pointer", "", "", ""},
};
// A controller is one rigid thing: where it points follows from where it is. The "tip" of a tracked hand or of the Touch
// and Gaze pointer is moved by gaze or touch.
inline bool rigid(const std::string &type) { return type != "fht_hand" && type != "ft_pointer"; }

// SteamVR's name of button b on that hand. show: what the owner chose for the Frame's own controller.
inline std::string input_name(const std::string &type, int side, int b, const std::string &show) {
    for (const Map &m : MAPS)
        if (type == m.type) {
            if (b == SHOW) return side ? "" : type == "frame_controller" ? show : m.show_left;
            return b == GRAB ? m.grab : m.trigger;
        }
    return "";
}

// One button of one hand from two sources. A press seen by both may arrive a moment apart, so only one of them counts at
// a time: adding them up would turn one short press into a double press.
struct Button {
    static constexpr double LATE = 0.3;  // the web socket may be this much behind before it counts as deaf for this button
    enum From { NONE, WEB, ACTION };
    From from = NONE;
    bool web = false, act = false;
    double web_t = -10, act_t = -10;  // last press
    bool waiting = false;             // an action press that the web socket has not reported yet
    void on_web(bool down, double t) {
        if (down && !web) web_t = t, from = WEB, waiting = false;
        web = down;
    }
    // web_live: the web socket is connected and has said something about this hand
    void on_action(bool down, bool web_live, double t) {
        if (down && !act) {
            act_t = t;
            if (!web_live) from = ACTION;
            else if (from != ACTION) waiting = t - web_t > LATE;
        }
        act = down;
        if (waiting && t - act_t > LATE) waiting = false, from = ACTION;
    }
    void web_gone() {
        web = waiting = false;
        if (from == WEB) from = NONE;
    }
    bool down() const { return from == ACTION ? act : web; }
};

inline bool write_file(const std::string &path, const std::string &text) {
    FILE *f = fopen(path.c_str(), "w");
    if (!f) return false;
    const bool ok = fwrite(text.data(), 1, text.size(), f) == text.size();
    return fclose(f) == 0 && ok;
}

inline std::string action(int b, int side) {
    return std::string("/actions/framecord/in/") + (b == SHOW ? "show_" : "grab_") + SIDE[side];
}
inline std::string tip_action(int side) { return std::string("/actions/framecord/in/tip_") + SIDE[side]; }

// SteamVR's action manifest and one file of default bindings per controller type. The trigger is not among them: clicks
// come from SteamVR's laser. Returns the path of the manifest, or "" when a file could not be written.
inline std::string write_manifest(const std::string &dir, const std::string &show) {
    std::string defaults;
    for (const Map &m : MAPS) {
        std::string sources, poses;
        for (int s = 0; s < 2; s++) {
            for (int b : {SHOW, GRAB}) {
                const std::string in = input_name(m.type, s, b, show);
                if (!in.empty())
                    sources += std::string(sources.empty() ? "" : ",\n") + "      { \"path\": \"/user/hand/" + SIDE[s] + "/input/" + in +
                               "\", \"mode\": \"button\", \"inputs\": { \"click\": { \"output\": \"" + action(b, s) + "\" } } }";
            }
            poses += std::string(s ? ",\n" : "") + "      { \"output\": \"" + tip_action(s) + "\", \"path\": \"/user/hand/" + SIDE[s] + "/pose/tip\" }";
        }
        const std::string file = std::string("bindings_") + m.type + ".json";
        if (!write_file(dir + "/" + file, std::string("{\n  \"controller_type\": \"") + m.type + "\",\n  \"description\": \"Frame Cord\",\n  \"bindings\": { \"/actions/framecord\": {\n    \"poses\": [\n" + poses +
                                              "\n    ],\n    \"sources\": [\n" + sources + "\n    ]\n  } }\n}\n"))
            return "";
        defaults += std::string(defaults.empty() ? "" : ",\n") + "    { \"controller_type\": \"" + m.type + "\", \"binding_url\": \"" + file + "\" }";
    }
    std::string actions, names;
    auto add = [&](const std::string &name, const char *type, const char *text) {
        actions += std::string(actions.empty() ? "" : ",\n") + "    { \"name\": \"" + name + "\", \"type\": \"" + type + "\", \"requirement\": \"optional\" }";
        names += ", \"" + name + "\": \"" + text + "\"";
    };
    add(action(SHOW, 0), "boolean", "Show or hide the window (press twice)");
    add(action(GRAB, 0), "boolean", "Move the window (left hand)");
    add(action(GRAB, 1), "boolean", "Move the window (right hand)");
    add(tip_action(0), "pose", "Pointer (left hand)");
    add(tip_action(1), "pose", "Pointer (right hand)");
    const std::string path = dir + "/actions.json";
    return write_file(path, "{\n  \"default_bindings\": [\n" + defaults + "\n  ],\n  \"actions\": [\n" + actions +
                                "\n  ],\n  \"action_sets\": [ { \"name\": \"/actions/framecord\", \"usage\": \"leftright\" } ],\n"
                                "  \"localization\": [ { \"language_tag\": \"en_US\", \"/actions/framecord\": \"Frame Cord\"" + names + " } ]\n}\n")
               ? path
               : "";
}

}  // namespace btn
