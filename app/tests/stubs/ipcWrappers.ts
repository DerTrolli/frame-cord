export const handlers = new Map<string, Function>();
export function handle(event: string, fn: Function) { handlers.set(event, fn); }
