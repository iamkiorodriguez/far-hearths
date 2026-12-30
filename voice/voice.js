/* Narrator voice worker for the reader.
   Generates speech on the reader's own device (Piper "ryan-medium" voice, ONNX Runtime Web, espeak-ng phonemes).
   Nothing is recorded or stored except the voice files themselves, which are cached so later visits skip the download.
   main -> worker: {t:'init'} | {t:'job', gen, paras:[text], from} | {t:'hold', on} | {t:'stop'}
   worker -> main: {t:'progress', loaded, total} | {t:'ready'} | {t:'audio', gen, pi, end, sr, pcm} | {t:'done', gen} | {t:'error', msg} */
const BASE = self.location.href.replace(/[^/]*$/, '');
const FILES = {
  model: { parts: ['model-0.wasm', 'model-1.wasm', 'model-2.wasm'], size: 70606504, type: 'application/octet-stream' },
  ortWasm: { parts: ['ort-wasm-simd.wasm'], size: 10595041, type: 'application/wasm' },
  phData: { parts: ['piper_phonemize-data.wasm'], size: 18077249, type: 'application/octet-stream' },
  phWasm: { parts: ['piper_phonemize.wasm'], size: 635212, type: 'application/wasm' },
};
const CACHE_VER = 'ryan-medium-1';
let phUrls = null, phCalls = 0;
/* the phonemizer leaks a little on every call and eventually aborts, so it is rebuilt every 25 calls and after any failure */
async function newPh() {
  phCalls = 0;
  ph = await self.createPiperPhonemize({
    print: d => phOut.push(d), printErr: () => {},
    locateFile: u => u.endsWith('.wasm') ? phUrls.wasm : u.endsWith('.data') ? phUrls.data : u,
  });
}
let session = null, cfg = null, ph = null, phOut = [], gen = 0, holding = false, running = false;
const TOTAL = Object.values(FILES).reduce((s, f) => s + f.size, 0);
let loaded = 0;

/* ---- small IndexedDB cache; every failure just means "download again" ---- */
function idb() {
  return new Promise(res => {
    try {
      const r = indexedDB.open('reader-voice', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch (e) { res(null); }
  });
}
function idbGet(db, k) { return new Promise(res => { try { const q = db.transaction('files').objectStore('files').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); } catch (e) { res(null); } }); }
function idbPut(db, k, v) { return new Promise(res => { try { const tx = db.transaction('files', 'readwrite'); tx.objectStore('files').put(v, k); tx.oncomplete = () => res(true); tx.onerror = () => res(false); tx.onabort = () => res(false); } catch (e) { res(false); } }); }

async function fetchParts(f) {
  const out = new Uint8Array(f.size); let off = 0;
  for (const p of f.parts) {
    const r = await fetch(BASE + p);
    if (!r.ok) throw new Error('Could not download ' + p + ' (' + r.status + ')');
    const rd = r.body.getReader();
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      out.set(value, off); off += value.length; loaded += value.length;
      postMessage({ t: 'progress', loaded, total: TOTAL });
    }
  }
  return out.buffer;
}
async function getFile(db, name) {
  const f = FILES[name], key = CACHE_VER + ':' + name;
  if (db) { const hit = await idbGet(db, key); if (hit && hit.byteLength === f.size) { loaded += f.size; postMessage({ t: 'progress', loaded, total: TOTAL }); return hit; } }
  const buf = await fetchParts(f);
  if (db) await idbPut(db, key, buf);
  return buf;
}
const blobUrl = (buf, type) => URL.createObjectURL(new Blob([buf], { type }));

async function init() {
  const db = await idb();
  cfg = await (await fetch(BASE + 'ryan-medium.json')).json();
  const ortWasm = await getFile(db, 'ortWasm');
  const phWasm = await getFile(db, 'phWasm');
  const phData = await getFile(db, 'phData');
  const model = await getFile(db, 'model');
  importScripts(BASE + 'ort.wasm.min.js');
  const ort = self.ort;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = { 'ort-wasm-simd.wasm': blobUrl(ortWasm, 'application/wasm') };
  session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'] });
  importScripts(BASE + 'piper_phonemize.js');
  phUrls = { wasm: blobUrl(phWasm, 'application/wasm'), data: blobUrl(phData, 'application/octet-stream') };
  await newPh();
  postMessage({ t: 'ready' });
}

/* split a paragraph into pieces of at most ~350 characters at sentence ends */
function pieces(text) {
  const s = text.replace(/\s+/g, ' ').trim(); if (!s) return [];
  const sent = s.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g) || [s];
  const out = []; let buf = '';
  for (const x of sent) { if (buf && (buf + x).length > 350) { out.push(buf.trim()); buf = ''; } buf += x; }
  if (buf.trim()) out.push(buf.trim());
  return out;
}
async function phonemize(list) {
  if (phCalls >= 25) await newPh();
  try { return phonemizeOnce(list); } catch (e) { await newPh(); try { return phonemizeOnce(list); } catch (e2) { await newPh(); return []; } }
}
function phonemizeOnce(list) {
  phCalls++; phOut = [];
  ph.callMain(['-l', (cfg.espeak && cfg.espeak.voice) || 'en-us', '--input', JSON.stringify(list.map(text => ({ text }))), '--espeak_data', '/espeak-ng-data']);
  // map phonemes with this voice's own table (the phonemizer's built-in ids are for newer voices)
  const map = cfg.phoneme_id_map, id = c => map[c] ? map[c][0] : -1, PAD = id('_'), BOS = id('^'), EOS = id('$');
  if (phOut.length !== list.length) throw new Error('phonemizer gave ' + phOut.length + ' of ' + list.length);
  return phOut.map(o => {
    const ids = [BOS, PAD];
    for (const ch of JSON.parse(o).phonemes || []) { for (const c of Array.from(ch)) { const v = id(c); if (v >= 0) ids.push(v, PAD); } }
    ids.push(EOS);
    return ids.length > 3 ? ids : null;
  }).filter(Boolean);
}
const tick = () => new Promise(r => setTimeout(r, 0));

async function run(myGen, paras, from) {
  const ort = self.ort, inf = cfg.inference || {}, sr = cfg.audio.sample_rate;
  for (let pi = from; pi < paras.length; pi++) {
    const ps = pieces(paras[pi]);
    let ids = [];
    try { ids = ps.length ? await phonemize(ps) : []; } catch (e) { ids = []; }
    if (!ids.length) { postMessage({ t: 'audio', gen: myGen, pi, end: true, sr, pcm: new Float32Array(0) }); continue; }
    for (let j = 0; j < ids.length; j++) {
      while (holding && myGen === gen) await new Promise(r => setTimeout(r, 300));
      if (myGen !== gen) return;
      const id = ids[j];
      const feeds = {
        input: new ort.Tensor('int64', BigInt64Array.from(id.map(BigInt)), [1, id.length]),
        input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(id.length)]), [1]),
        scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, inf.length_scale ?? 1, inf.noise_w ?? 0.8]), [3]),
      };
      const out = await runSerial(feeds);
      const pcm = new Float32Array(out.output.data);
      let peak = 0; for (let k = 0; k < pcm.length; k++) { const a = Math.abs(pcm[k]); if (a > peak) peak = a; }
      const g = Math.min(4, 0.95 / Math.max(peak, 0.01)); for (let k = 0; k < pcm.length; k++) pcm[k] *= g;
      if (myGen !== gen) return;
      postMessage({ t: 'audio', gen: myGen, pi, end: j === ids.length - 1, sr, pcm }, [pcm.buffer]);
      await tick();
    }
  }
  if (myGen === gen) postMessage({ t: 'done', gen: myGen });
}

let ready = null, lock = Promise.resolve();
function runSerial(feeds) { const p = lock.then(() => session.run(feeds)); lock = p.catch(() => {}); return p; }
onmessage = async e => {
  const m = e.data;
  if (m.t === 'init') { if (!ready) ready = init().catch(err => { ready = null; postMessage({ t: 'error', msg: String(err && err.message || err) }); throw err; }); return; }
  if (m.t === 'hold') { holding = !!m.on; return; }
  if (m.t === 'stop') { gen++; holding = false; return; }
  if (m.t === 'job') {
    gen = m.gen; holding = false;
    try { await ready; } catch (err) { return; }
    if (m.gen !== gen) return;
    run(m.gen, m.paras, m.from).catch(err => postMessage({ t: 'error', msg: String(err && err.message || err) }));
  }
};
