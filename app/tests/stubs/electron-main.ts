export class WebContents {}
export const ipcMain = { handle() {}, on() {} };
/** What the app listens to, by name: a test can say that it quits. */
export const appEvents: Record<string, (() => void)[]> = {};
/** The system's folders, by Electron's names for them. */
export const paths: Record<string, string> = {};
/** The app's own processes: a test can add one. */
export const ownPids: number[] = [];
export const app = {
    getPath: (name: string) => paths[name],
    on: (name: string, fn: () => void) => void (appEvents[name] ??= []).push(fn),
    getGPUFeatureStatus: () => ({}),
    getAppMetrics: () => ownPids.map(pid => ({ pid }))
};
