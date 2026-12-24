// The real settings page, screen share picker and stream patches of the tree under test.
import * as cover from "frame/goLiveCover";
import * as hw from "frame/hwStream";
import * as sources from "frame/sources";
import { tellWindowOff } from "frame/windowNotice";
import "renderer/patches/screenShareFixes";
import { openScreenSharePicker } from "renderer/components/ScreenSharePicker";
import SettingsUI from "renderer/components/settings/Settings";
import { Settings, State } from "renderer/settings";

import * as React from "./react";
import { FluxDispatcher, modals, UserStore } from "./vencord";

(window as any).Vencord.Webpack = { Common: { UserStore, showToast() {} } };

let view: "settings" | "nothing" = "nothing";
function App() {
    return (
        <>
            {view === "settings" && <SettingsUI />}
            {modals.map(m => (
                <div key={String(m.key)}>{m.draw({ onClose() {} })}</div>
            ))}
        </>
    );
}

(window as any).t = {
    cover,
    FluxDispatcher,
    hw,
    sources,
    Settings,
    State,
    openScreenSharePicker,
    tellWindowOff,
    show(what: typeof view) {
        view = what;
        modals.length = 0;
        React.render(() => <App />, document.getElementById("app")!);
    }
};
