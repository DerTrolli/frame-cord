// Stands in for Discord's own encryption worker: defines the webpack chunk array the Vesktop
// wrapper pushes to, and passes encoded frames through like the real one does.
self.webpackChunkdiscord_app = [];
self.addEventListener("rtctransform", ({ transformer }) => {
    transformer.readable.pipeTo(transformer.writable);
});
