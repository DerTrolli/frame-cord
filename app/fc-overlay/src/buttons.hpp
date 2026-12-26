// Which buttons call and carry the floating window, and where they are read from. No OpenVR calls in here.
//
// Two ways exist to see a button while a game runs, and which one works on the Frame is only known from a headset:
// SteamVR's local web socket (websocket.hpp) and SteamVR actions. Button takes whichever answers, web socket first.
// Why: docs/OVERLAY-WINDOW.md, findings B, C and G.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <utility>
#include <vector>

namespace btn {

enum { SHOW, GRAB, TRIGGER, COUNT };
inline const char *const SIDE[2] = {"left", "right"};

// SteamVR's names per controller type; empty: not there. "show" is on the left hand only. The buttons of the first four
// are the same as MAPS in app/vr-probe/src/game-probe.cpp and INPUTS in tools/game-probe.py. ft_pointer is the 3D mouse
// of the Frametop desktop: it aims and clicks, but has no button for the first two. A tracked hand has no stick.
struct Map {
    const char *type, *show_left, *grab, *trigger, *stick;
};
inline const Map MAPS[] = {
    {"frame_controller", "dpad_down", "grip", "trigger", "thumbstick"},
    {"fht_hand", "ring_pinch", "grip", "index_pinch", ""},
    {"knuckles", "a", "grip", "trigger", "thumbstick"},
    {"oculus_touch", "x", "grip", "trigger", "joystick"},
    {"ft_pointer", "", "", "", ""},
};
// A controller is one rigid thing: where it points follows from where it is. The "tip" of a tracked hand moves with its
// fingers, or with gaze and touch. A type that is not known here counts as a hand: the Frame's controllers are known.
inline bool rigid(const std::string &type) { return type == "frame_controller" || type == "knuckles" || type == "oculus_touch"; }

// SteamVR's name of button b on that hand. show: what the owner chose for the Frame's own controller.
inline std::string input_name(const std::string &type, int side, int b, const std::string &show) {
    for (const Map &m : MAPS)
        if (type == m.type) {
            if (b == SHOW) return side ? "" : type == "frame_controller" ? show : m.show_left;
            return b == GRAB ? m.grab : m.trigger;
        }
    return "";
}

// SteamVR's name of the stick, or "": its place along "forward" is the component /input/NAME/y, from -1 (back) to 1.
inline std::string stick_name(const std::string &type) {
    for (const Map &m : MAPS)
        if (type == m.type) return m.stick;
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

// The stick of the hand that holds the window, from two sources as well. SteamVR's laser turns a stick into scroll events
// for the overlay it is on. There is one laser for both hands, and it can be beside the window or on something in front of
// it: then they stay away, and the stick did nothing. The web socket knows the stick all the time, so it comes first. Only
// one of them counts at a time: both together would move the window twice as fast.
struct Stick {
    static constexpr float REST = 0.15f;   // a stick at rest is never exactly 0
    static constexpr float LEAST = 0.3f;   // however little it is pushed, it moves the window this fast (1: all the way)
    static constexpr float STEPS = 10;     // SteamVR's scroll steps to deflection; not measured
    static constexpr double LATE = 0.3;    // scroll events for this long and not a word from the web socket: it is deaf for the stick
    static constexpr double GAP = 0.06;    // a scroll event stands for the time since the last one, up to this
    struct Web {
        float y = 0;
        double at = -1;  // when the web socket last said something about it, forward or sideways; below 0: it does not know it
    };
    enum From { NONE, WEB, SCROLL };
    From from = NONE;      // what the last push came from
    int events = 0;        // scroll events so far
    float steps = 0;       // the ones since the last loop
    double first = -1, last = -1;
    void scroll(float dy) { steps += dy, events++; }
    // Once per loop. How far it is pushed, 0 at rest. dt: the time since the last loop; becomes the time this push stands for.
    float update(const Web &web, float &dt, double t) {
        const float s = std::exchange(steps, 0.0f);
        const double before = last;
        if (s != 0) first = first < 0 ? t : first, last = t;
        const bool pushed = web.at >= 0 && std::fabs(web.y) > REST;
        const bool deaf = !pushed && first >= 0 && web.at < first - LATE && t - first > LATE;
        if (web.at >= 0 && !deaf) return pushed ? from = WEB, how_far(web.y) : 0;
        if (s == 0) return 0;
        if (before >= 0) dt = (float)std::min(t - before, GAP);
        return from = SCROLL, how_far(s * STEPS);
    }
    static float how_far(float y) { return std::copysign(std::clamp(std::fabs(y), LEAST, 1.0f), y); }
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
