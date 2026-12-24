// A small stand-in for React, enough to draw Vesktop's settings page and screen picker once per
// state change: function components, useState, useReducer, useEffect, no diffing (the page is
// rebuilt). Discord brings the real React; it is not part of Frame Cord's sources.

type Child = VNode | string | number | boolean | null | undefined | Child[];
interface VNode {
    type: any;
    props: any;
    key?: any;
}

export const Fragment = Symbol("Fragment");

export function createElement(type: any, props: any, ...children: Child[]): VNode {
    const all = { ...(props ?? {}) };
    if (children.length) all.children = children.length === 1 ? children[0] : children;
    return { type, props: all, key: props?.key };
}

const slots = new Map<string, any>();
let path = "";
let index = 0;
let effects: Array<() => void> = [];
let root: (() => VNode) | null = null;
let container: Element;
let queued = false;

export function rerender() {
    if (queued) return;
    queued = true;
    queueMicrotask(draw);
}

export function useReducer(reducer: (s: any, a?: any) => any, initial: any) {
    const id = `${path}#${index++}`;
    if (!slots.has(id)) slots.set(id, typeof initial === "function" ? initial() : initial);
    const dispatch = (action?: any) => {
        slots.set(id, reducer(slots.get(id), action));
        rerender();
    };
    return [slots.get(id), dispatch] as const;
}

export const useState = (initial: any) =>
    useReducer((old, next) => (typeof next === "function" ? next(old) : next), initial);

export function useEffect(effect: () => any, deps?: any[]) {
    const id = `${path}#${index++}`;
    const old = slots.get(id);
    if (old && deps && old.deps.length === deps.length && deps.every((d, i) => d === old.deps[i])) return;
    const entry = { deps: deps ?? [], cleanup: old?.cleanup };
    slots.set(id, entry);
    effects.push(() => {
        entry.cleanup?.();
        const cleanup = effect();
        entry.cleanup = typeof cleanup === "function" ? cleanup : undefined;
    });
}

const SVG_TAGS = new Set(["svg", "path", "circle", "rect"]);

function build(node: Child, at: string, into: Node) {
    if (node === null || node === undefined || typeof node === "boolean") return;
    if (Array.isArray(node)) {
        node.forEach((n: any, i) => build(n, `${at}/${n?.key ?? i}`, into));
        return;
    }
    if (typeof node !== "object") {
        into.appendChild(document.createTextNode(String(node)));
        return;
    }
    const { type, props } = node;
    if (type === Fragment) return build(props.children, `${at}/f`, into);
    if (typeof type === "function") {
        const outer = [path, index] as const;
        path = `${at}/${type.name}`;
        index = 0;
        const result = type(props);
        const own = path;
        [path, index] = outer;
        return build(result, own, into);
    }
    const el: any = SVG_TAGS.has(type)
        ? document.createElementNS("http://www.w3.org/2000/svg", type)
        : document.createElement(type);
    for (const [name, value] of Object.entries<any>(props)) {
        if (name === "children" || name === "key" || value === undefined || value === null) continue;
        if (name === "className") el.setAttribute("class", value);
        else if (name === "style") Object.assign(el.style, value);
        else if (name.startsWith("on")) el.addEventListener(name.slice(2).toLowerCase(), value);
        else if (name === "checked" || name === "value") el[name] = value;
        else if (name.startsWith("data-")) el.setAttribute(name, String(value));
        else if (value !== false) el.setAttribute(name, value === true ? "" : String(value));
    }
    build(props.children, `${at}/${type}`, el);
    into.appendChild(el);
}

function draw() {
    queued = false;
    if (!root) return;
    const fresh = document.createDocumentFragment();
    build(root(), "root", fresh);
    container.replaceChildren(fresh);
    effects.splice(0).forEach(run => run());
}

export function render(view: () => VNode, into: Element) {
    slots.clear();
    root = view;
    container = into;
    draw();
}
