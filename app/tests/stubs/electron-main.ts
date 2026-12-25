export class WebContents {}
export const ipcMain = { handle() {}, on() {} };
/** What the app listens to, by name: a test can say that it quits. */
export const appEvents: Record<string, (() => void)[]> = {};
export const app = {
    on: (name: string, fn: () => void) => void (appEvents[name] ??= []).push(fn),
    getGPUFeatureStatus: () => ({}),
    getAppMetrics: () => []
};
