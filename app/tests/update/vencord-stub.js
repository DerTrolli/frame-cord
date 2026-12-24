// Stand-ins for what the update button takes from Vencord and Discord, so that the real update.tsx and
// FrameUpdate.tsx run without Discord: a very small React (function components, state, effects; every change
// redraws everything), Button/Card/Heading/Paragraph, Modal, and the Notices API as Vencord has it
// (src/api/Notices.tsx: a queue, one current notice, a close button that pops it).

const hooks = new Map(); // component path -> slots
const roots = [];
let slots, slot, seen, effects, pending = false;

export function createElement(type, props, ...children) {
    return { type, props: { ...props, children: children.length > 1 ? children : children[0] } };
}
export const Fragment = Symbol("fragment");

function build(node, path) {
    if (node === null || node === undefined || typeof node === "boolean") return [];
    if (typeof node === "string" || typeof node === "number") return [document.createTextNode(String(node))];
    if (Array.isArray(node)) return node.flatMap((n, i) => build(n, `${path}.${i}`));
    const { type, props } = node;
    if (type === Fragment) return build(props.children, path + ".f");
    if (typeof type === "function") {
        const key = `${path}/${type.name}`;
        seen.add(key);
        if (!hooks.has(key)) hooks.set(key, []);
        slots = hooks.get(key);
        slot = 0;
        return build(type(props), key);
    }
    const el = document.createElement(type);
    for (const [name, value] of Object.entries(props)) {
        if (name === "children" || value === undefined) continue;
        if (name === "onClick") el.addEventListener("click", value);
        else if (name === "style") Object.assign(el.style, value);
        else if (name === "disabled") el.disabled = !!value;
        else el.setAttribute(name === "className" ? "class" : name, value);
    }
    el.append(...build(props.children, path + ">" + type));
    return [el];
}

function draw() {
    pending = false;
    seen = new Set();
    effects = [];
    roots.forEach(([component, container], i) => container.replaceChildren(...build(createElement(component, {}), `r${i}`)));
    for (const [key, list] of hooks) {
        if (seen.has(key)) continue;
        for (const h of list) h?.cleanup?.();
        hooks.delete(key);
    }
    effects.forEach(e => e());
}

export function redraw() {
    if (pending) return;
    pending = true;
    queueMicrotask(draw);
}

export function mount(component, container) {
    roots.push([component, container]);
    redraw();
}

function useState(initial) {
    const list = slots;
    const i = slot++;
    list[i] ??= { value: initial };
    return [
        list[i].value,
        v => {
            list[i].value = typeof v === "function" ? v(list[i].value) : v;
            redraw();
        }
    ];
}

export function useEffect(fn, deps) {
    const list = slots;
    const i = slot++;
    const old = list[i];
    if (old && deps && old.deps && deps.every((d, n) => d === old.deps[n])) return;
    list[i] = { deps, cleanup: old?.cleanup };
    effects.push(() => {
        list[i].cleanup?.();
        list[i].cleanup = fn();
    });
}

export const useForceUpdater = () => {
    const [, set] = useState(0);
    return () => set(n => n + 1);
};

export const Button = ({ variant = "primary", children, onClick, disabled }) =>
    createElement("button", { className: `vc-btn vc-btn-${variant}`, onClick, disabled }, children);
export const Card = ({ className, children }) => createElement("div", { className: `vc-card ${className ?? ""}` }, children);
export const Heading = ({ tag = "h5", children }) => createElement(tag, {}, children);
export const Paragraph = ({ className, children }) => createElement("p", { className }, children);
export const ErrorBoundary = { wrap: component => component };
export const onceReady = Promise.resolve();

export const SelectedChannelStore = { getVoiceChannelId: () => (window.__call ? "1234" : null) };

const modals = new Map();
let modalId = 0;
export function openModal(render) {
    const key = `modal-${++modalId}`;
    modals.set(key, render);
    redraw();
    return key;
}
export function closeModal(key) {
    modals.delete(key);
    redraw();
}
export const Modal = ({ title, children, actions, onClose }) =>
    createElement(
        "div",
        { className: "modal" },
        createElement("h2", {}, title),
        createElement("button", { className: "modal-x", onClick: onClose }, "×"),
        children,
        createElement(
            "div",
            { className: "modal-actions" },
            actions.map(a => createElement("button", { className: `vc-btn vc-btn-${a.variant}`, onClick: a.onClick }, a.text))
        )
    );
export function ModalLayer() {
    return [...modals].map(([key, render]) =>
        createElement("div", { className: "modal-back" }, createElement(render, { onClose: () => closeModal(key), transitionState: 1 }))
    );
}

let currentNotice;
let noticeId = 0;
const noticesQueue = [];
function nextNotice() {
    currentNotice = noticesQueue.shift();
    redraw();
}
function popNotice() {
    currentNotice = undefined;
    nextNotice();
}
function showNotice(notice) {
    const full = {
        id: ++noticeId,
        ...notice,
        buttonText: notice.buttonText || "Dismiss",
        callback() {
            const dismiss = () => currentNotice === full && popNotice();
            if (notice.callback) notice.callback({ dismiss });
            else dismiss();
        }
    };
    noticesQueue.push(full);
    if (!currentNotice) nextNotice();
}
export const Notices = {
    showNotice,
    popNotice,
    noticesQueue,
    get currentNotice() {
        return currentNotice;
    }
};
export function NoticeBar() {
    if (!currentNotice) return null;
    return createElement(
        "div",
        { className: "notice" },
        createElement("button", { className: "notice-x", onClick: popNotice }, "×"),
        currentNotice.message,
        createElement("button", { className: "notice-button", onClick: currentNotice.callback }, currentNotice.buttonText)
    );
}

window.VencordCreateElement = createElement;
window.VencordFragment = Fragment;
window.Vencord = { Api: { Notices } };
