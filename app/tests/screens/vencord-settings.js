// How Vencord builds its section in Discord's settings: its Settings plugin (plugins/_core/settings.tsx at commit
// 39263b0) without the pages themselves. Frame Cord wraps buildLayout and getInfoRows, so both work here like there.
const page = (key, title, panelTitle = title) => ({ key, title, panelTitle, Component() {}, Icon() {} });

window.vencordPages = [
    page("vencord_main", "Vencord", "Vencord Settings"),
    page("vencord_plugins", "Plugins"),
    page("vencord_themes", "Themes"),
    page("vencord_updater", "Updater", "Vencord Updater"),
    page("vencord_cloud", "Cloud", "Vencord Cloud"),
    page("vencord_backup_restore", "Backup & Restore")
];

window.Vencord.Plugins.plugins = {
    Settings: {
        customEntries: [],
        buildEntry({ key, title, panelTitle = title, Component }) {
            const custom = { type: 19, key: key + "_custom", Component, useSearchTerms: () => [title] };
            const category = { type: 5, key: key + "_category", buildLayout: () => [custom] };
            const panel = { type: 3, key: key + "_panel", useTitle: () => panelTitle, buildLayout: () => [category] };
            return { type: 2, key, useTitle: () => title, icon: () => null, buildLayout: () => [panel] };
        },
        buildLayout(builder) {
            const layout = builder.buildLayout();
            if (builder.key !== "$Root") return layout;
            if (!Array.isArray(layout)) return layout;
            if (layout.some(s => s?.key === "vencord_section")) return layout;
            const { buildEntry } = this;
            const entries = [...window.vencordPages, ...this.customEntries].map(buildEntry);
            const section = { type: 1, key: "vencord_section", useTitle: () => "Vencord Settings", buildLayout: () => entries };
            layout.splice(layout.findIndex(s => s?.key === "billing_section"), 0, section);
            return layout;
        },
        get additionalInfo() {
            return ` (Vesktop v${VesktopNative.app.getVersion()})`;
        },
        getInfoRows() {
            return [`Vencord 39263b0${this.additionalInfo}`, "Electron 45.8.2", "Chromium 152.0.7444.60"];
        }
    }
};

/** The settings as Discord asks for them: each section with its name and what is in it. */
window.sections = () => {
    const { Settings } = window.Vencord.Plugins.plugins;
    const own = (key, title) => ({ type: 1, key, useTitle: () => title, buildLayout: () => [] });
    const root = { key: "$Root", buildLayout: () => [own("user_section", "User Settings"), own("billing_section", "Billing Settings")] };
    return Settings.buildLayout(root).map(s => [s.useTitle(), Settings.buildLayout(s).map(e => e.useTitle())]);
};
