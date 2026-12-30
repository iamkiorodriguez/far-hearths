/* Keeps the whole app and book on the device, so it opens with no connection. */
const CACHE='far-hearths-20e4a7e070e4',BOOK='far-hearths-book';
const FILES=["./", "index.html", "manifest.webmanifest", "lib/jszip.min.js", "fonts/atkinson-hyperlegible-latin-1.woff2", "fonts/atkinson-hyperlegible-latin-3.woff2", "fonts/atkinson-hyperlegible-latin-5.woff2", "fonts/atkinson-hyperlegible-latin-ext-0.woff2", "fonts/atkinson-hyperlegible-latin-ext-2.woff2", "fonts/atkinson-hyperlegible-latin-ext-4.woff2", "fonts/cormorant-garamond-latin-7.woff2", "fonts/cormorant-garamond-latin-ext-6.woff2", "fonts/eb-garamond-latin-11.woff2", "fonts/eb-garamond-latin-9.woff2", "fonts/eb-garamond-latin-ext-10.woff2", "fonts/eb-garamond-latin-ext-8.woff2", "fonts/fonts.css", "fonts/inter-latin-13.woff2", "fonts/inter-latin-ext-12.woff2", "fonts/literata-latin-15.woff2", "fonts/literata-latin-17.woff2", "fonts/literata-latin-ext-14.woff2", "fonts/literata-latin-ext-16.woff2", "fonts/lora-latin-19.woff2", "fonts/lora-latin-21.woff2", "fonts/lora-latin-ext-18.woff2", "fonts/lora-latin-ext-20.woff2", "fonts/merriweather-latin-23.woff2", "fonts/merriweather-latin-25.woff2", "fonts/merriweather-latin-ext-22.woff2", "fonts/merriweather-latin-ext-24.woff2", "icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png", "voice/voice.js", "voice/ort.wasm.min.js", "voice/piper_phonemize.js", "voice/ryan-medium.json"];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES.map(f=>new Request(f,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('far-hearths-')&&x!==CACHE&&x!==BOOK).map(x=>caches.delete(x)))).then(()=>self.clients.claim()).then(primeBook)));
/* the first visit loads before this worker is in charge, so fetch the book here too */
async function primeBook(){try{const c=await caches.open(BOOK);const r=await fetch('config.json',{cache:'no-cache'});if(!r.ok)return;const conf=await r.clone().json();if(!await c.match(conf.book)){const b=await fetch(conf.book);if(!b.ok)return;await c.put(conf.book,b)}await c.put('config.json',r)}catch(e){}}
async function config(req){const c=await caches.open(BOOK);const hit=await c.match('config.json');
const net=fetch(req).then(async r=>{if(!r.ok)throw 0;
/* only switch to a new book once it is fully saved */
const conf=await r.clone().json();if(!await c.match(conf.book)){const b=await fetch(conf.book);if(!b.ok)throw 0;await c.put(conf.book,b)}
await c.put('config.json',r.clone());for(const k of await c.keys())if(k.url.includes('/data/')&&!k.url.endsWith(conf.book))await c.delete(k);return r});
if(!hit)return net;return Promise.race([net,new Promise((ok,no)=>setTimeout(no,3000))]).catch(()=>hit)}
self.addEventListener('fetch',e=>{const q=e.request,u=new URL(q.url);if(q.method!=='GET'||u.origin!==location.origin)return;
if(u.pathname.endsWith('/config.json')){e.respondWith(config(q));return}
if(u.pathname.includes('/data/')){e.respondWith(caches.open(BOOK).then(async c=>await c.match(q)||fetch(q)));return}
e.respondWith(caches.open(CACHE).then(async c=>await c.match(q,{ignoreSearch:true})||(q.mode==='navigate'&&await c.match('index.html'))||fetch(q)))});
