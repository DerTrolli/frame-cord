export const handlers = new Map<string, Function>();
export function handle(event: string, fn: Function) { handlers.set(event, fn); }
export const syncHandlers = new Map<string, Function>();
export function handleSync(event: string, fn: Function) { syncHandlers.set(event, fn); }
