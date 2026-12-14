// Runs the main-side encoder start logic without Electron, for pdeathsig.test (unit.mjs).
// usage: node pdeathsig-child.cjs <main bundle> [stop]
const { enc } = require(process.argv[2]);
const target = { isDestroyed: () => false, send() {} };
enc.start(target, { width: 640, height: 360, fps: 30, bitrate: 1e6, scaler: "cpu" });
console.log("READY");
if (process.argv[3] === "stop") setTimeout(() => { enc.stop(); console.log("STOPPED"); }, 300);
else setInterval(() => {}, 1000);
