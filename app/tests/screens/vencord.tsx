// Stand-ins for the parts of @vencord/types (and so of Discord) that the settings page and the
// screen share picker draw with. Their look here only approximates Discord's dark theme.
import * as React from "./react";

export { React };
export const { useState, useEffect, useReducer } = React;

export const classNameFactory =
    (prefix: string) =>
    (...names: any[]) =>
        names
            .filter(Boolean)
            .map(n => prefix + n)
            .join(" ");

const cls = (...names: any[]) => names.filter(Boolean).join(" ");

export const Margins = { top8: "mt8", top16: "mt16", bottom8: "mb8", bottom16: "mb16" };

export const Button = ({ children, variant = "primary", size, className, ...props }: any) => (
    <button className={cls("vc-button", `vc-button-${variant}`, size && `vc-button-${size}`, className)} {...props}>
        {children}
    </button>
);
export const TextButton = ({ children, onClick }: any) => <a onClick={onClick}>{children}</a>;
export const Card = ({ children, className, variant }: any) => (
    <div className={cls("vc-card", variant && `vc-card-${variant}`, className)}>{children}</div>
);
export const Heading = ({ tag = "h5", children, className }: any) =>
    React.createElement(tag, { className: cls("vc-heading", className) }, children);
export const Paragraph = ({ children, className }: any) => <p className={cls("vc-paragraph", className)}>{children}</p>;
export const Text = ({ tag = "div", size = "md", weight, children, className, style }: any) =>
    React.createElement(
        tag,
        { className: cls("vc-text", `vc-text-${size}`, weight && `vc-${weight}`, className), style },
        children
    );
export const Span = ({ children }: any) => <span>{children}</span>;
export const Divider = ({ className }: any) => <hr className={cls("vc-divider", className)} />;
export const Switch = ({ checked, onChange, disabled }: any) => (
    <input
        type="checkbox"
        className="vc-switch"
        checked={!!checked}
        disabled={disabled}
        onChange={(e: any) => onChange(e.target.checked)}
    />
);
export const FormSwitch = ({ title, description, value, onChange, disabled, className }: any) => (
    <label className={cls("vc-form-switch", className)}>
        <span>
            <span className="vc-form-title">{title}</span>
            {description && <span className="vc-form-description">{description}</span>}
        </span>
        <Switch checked={value} onChange={onChange} disabled={disabled} />
    </label>
);
export const CodeBlock = ({ content }: any) => <pre className="vc-code">{content}</pre>;
export const InlineCode = ({ children }: any) => <code>{children}</code>;
export const CogWheel = () => <span />;
export const RestartIcon = () => <span />;
export const DeleteIcon = () => <span />;
export const ErrorBoundary: any = ({ children }: any) => children;
ErrorBoundary.wrap = (component: any) => component;

export const Select = ({ options, isSelected, placeholder }: any) => (
    <div className="vc-select" data-options={options.map((o: any) => o.label).join("|")}>
        {options.find((o: any) => isSelected(o.value))?.label ?? placeholder ?? "Select"}
    </div>
);

// ---- @vencord/types/utils and /webpack ----
export class Logger {
    constructor(public name: string) {}
    info() {}
    warn() {}
    error() {}
    log() {}
}
export function useAwaiter(factory: () => Promise<any>, o: { fallbackValue?: any; deps?: any[] } = {}) {
    const [value, setValue] = useState(o.fallbackValue);
    useEffect(() => void factory().then(setValue), o.deps ?? []);
    return [value, null, false] as const;
}
export function useForceUpdater() {
    const [n, update] = useReducer((x: number) => x + 1, 0);
    return [n, update] as any;
}
export const identity = (x: any) => x;
export const promptToRestart = () => {};
export const onceReady: Promise<void> = (window as any).ready ?? Promise.resolve();

// ---- @vencord/types/webpack/common ----
export const modals: Array<{ key: number; draw: (props: any) => any }> = [];
let nextKey = 1;
export function openModal(draw: (props: any) => any) {
    const key = nextKey++;
    modals.push({ key, draw });
    React.rerender();
    return key;
}
export function closeModal(key: number) {
    const at = modals.findIndex(m => m.key === key);
    if (at >= 0) modals.splice(at, 1);
    React.rerender();
}
export const Modal = ({ title, actions = [], children }: any) => (
    <div className="vc-modal">
        <header>{title}</header>
        <div className="vc-modal-content">{children}</div>
        <footer>
            {actions.map((a: any) => (
                <Button variant={a.variant} disabled={a.disabled} onClick={a.onClick}>
                    {a.text}
                </Button>
            ))}
        </footer>
    </div>
);
export const toasts: any[] = [];
export const showToast = (t: any) => void toasts.push(t);
const listeners: Array<[string, (e: any) => void]> = [];
export const FluxDispatcher = {
    subscribe: (type: string, listener: (e: any) => void) => void listeners.push([type, listener]),
    dispatch: (e: any) => listeners.forEach(([type, listener]) => type === e.type && listener(e))
};
export const SelectedChannelStore = { getVoiceChannelId: () => undefined, addChangeListener() {}, removeChangeListener() {} };
export const UserStore = { getCurrentUser: () => ({ id: "1", premiumType: (window as any).premiumType ?? 0 }) };
export const onIpcCommand = () => {};

// ---- only needed to load the files ----
export const filters = { byProps: () => () => false, byStoreName: () => () => false };
export const waitFor = () => {};
export const RelationshipStore = {};
export const wordsFromCamel = (s: string) => [s];
export const wordsToTitle = (words: string[]) => words.join(" ");
export const InviteActions: any = {};
