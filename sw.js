// iPhone のアプリの部品を端末に保存し、通信なしでも開けるようにする。
// VERSION と FILES は `gp app` が中身から作って埋める。中身が変わると版も変わり、新しい一式が保存される。
const VERSION = "e6727e4999b8";
const FILES = {"./": "sha256-wA6VcsmH48wvZWqlkqDS5Wyi6acH8a+P7gRH5K6ijZk=", "app.js": "sha256-xGsQk3s7eMoOqjSl1Jg7wrF0CRHy6NcDgxLiKJZGmMw=", "editor.js": "sha256-9kRUAY6afvk0lwChiIBQh6Ged4tuGZBg64DCl849sWI=", "fretboard.js": "sha256-rI9YH3/cepXwNNuRwSygiVkcxx6Cy9U6L7ld9UFrCr4=", "icon-180.png": "sha256-Xgrxu7dfHj4sSlv4ef/L6ytjC5UDKZUcRPd5L7PV4qo=", "icon-512.png": "sha256-q/c6p9KwvnIPMei/EAVT8yGqEy8A8TnSlLUFq82J4Fs=", "library.js": "sha256-oGy/POedmKxS1ZvBw9BneqEPOf4zqJCT1YZHRG8vL1U=", "manifest.webmanifest": "sha256-BEEYDTRAsZI4rVjrAYkponjB8dv5TDisYkpLlZn4Cks=", "pack.js": "sha256-XK65QtU0z/q7jxMikHJm1Qd4tg3DG92+e9EMFthOkUQ=", "phone.js": "sha256-w2nPoQNAgq1ZqJ0jF7f+iwqKx8IXQQwLP9Fv634R/34=", "player.js": "sha256-clAbgaU8Dy67cDoBojVK9IU2pyyekuAzh04INF63nt8=", "strings.js": "sha256-anp+tr2gnPcONzMzoI5dgYGBYOw7L8YpIxtUAivpcFc=", "style.css": "sha256-RXR/0gQee5tUA4CEfenH0VjsVdyu71ZxPsTlqZ9/1sw=", "tab.js": "sha256-o9SnQN6BrrNHko5CwAIuCVuE7fgHPOUrXob7KiGIBK4=", "tone.js": "sha256-HlIU1bmVSCjq2I07R4e+85yMITJ3hORHd3bZZDHmC9g=", "util.js": "sha256-fmSk9YCTVJHZcVR9VxDSfEspYRAG+BFqVRBwmGwneac="};
const CACHE = `guitar-practice-${VERSION}`;

self.addEventListener("install", (e) => {
  // 控え（integrity）と合わない部品が 1 つでもあれば全体をやめ、新旧の部品が混ざらないようにする
  e.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(
    Object.entries(FILES).map(([name, integrity]) => new Request(name, { cache: "reload", integrity })),
  )));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((names) => Promise.all(
    names.filter((n) => n.startsWith("guitar-practice-") && n !== CACHE).map((n) => caches.delete(n)),
  )));
});

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  const wanted = request.mode === "navigate" ? "./" : request;
  e.respondWith(caches.open(CACHE).then((c) => c.match(wanted)).then((saved) => saved ?? fetch(request)));
});
