// The page of the update tests: the real notice and settings card (bundled from the patched source) on the
// stand-ins of vencord-stub.js.
import { mount, ModalLayer, NoticeBar, redraw } from "./vencord-stub";
import { FrameUpdateCard } from "renderer/components/settings/FrameUpdate";
import "renderer/components/settings/settings.css";

mount(NoticeBar, document.getElementById("notice"));
mount(FrameUpdateCard, document.getElementById("settings"));
mount(ModalLayer, document.getElementById("modal"));
window.__redraw = redraw;
