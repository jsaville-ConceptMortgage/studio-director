/* Studio Director — static, no dependencies. v2 */
(() => {
'use strict';
const $ = (id) => document.getElementById(id);
const SAMPLE = [
  { q: "If you're a first-time buyer in the Tri-Valley, what's the very first thing you should do before you look at a single house?", note: "Give one clear step, then why it matters in 10 seconds." },
  { q: "How much do you really need for a down payment in Pleasanton, Dublin, or San Ramon?", note: "Name a real number. Bust the 20% myth." },
  { q: "What's the biggest mistake you see buyers make when they get pre-approved?", note: "Tell a quick story about a real situation, no names." },
  { q: "Why does a strong pre-approval help an offer win in this market?", note: "Talk to the buyer's agent AND the buyer." },
  { q: "What's one thing buyers can do in the next 30 days to improve their loan options?", note: "Make it simple and doable. Land it in under 30 seconds." },
  { q: "If a buyer called you right now and said 'I don't know where to start', what would you tell them?", note: "Warm, direct, look at the lens. End with your call to action." },
];
const FILLERS = /\b(um+|uh+|uhm|erm|like|you know|basically|literally|actually|kind of|sort of)\b/gi;
const NUDGE_S = 45, LONG_S = 60, MAX_SHOOT_MS = 15 * 60 * 1000;
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const SR = IS_IOS ? null : (window.SpeechRecognition || window.webkitSpeechRecognition);
const hasTTS = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
const VERSION = 'v2';

// ---------- state ----------
const S = {
  questions: [], facing: 'user', stream: null, rec: null, chunks: [], mime: '', mimeChoice: '',
  phase: 'idle', qi: 0, takes: [], cur: null, askToken: 0,
  t0: 0, pausedAt: null, pausedTotal: 0, timer: null, nudged: false, longed: false,
  recogOn: false, recog: null, buf: '', interim: '', recordedAt: null,
  result: null, speechCancel: null, wake: null, version: VERSION,
  testing: false,
};
window.SD = S;

const opts = Object.assign({ voice: '', rate: 1, mute: false, pause: true, live: false },
  safeJSON(localStorage.getItem('sd_opts')) || {});
if (IS_IOS) { opts.live = false; opts.pause = true; }
if (!SR) opts.live = false;
function saveOpts() { try { localStorage.setItem('sd_opts', JSON.stringify(opts)); } catch {} }
function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }

// ---------- helpers ----------
function show(id) { document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id)); }
function toast(msg, ms = 2600) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms); }
function fmt(s) { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function r2(ms) { return Math.round(ms / 10) / 100; }
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function errorText(e) {
  if (!e) return 'Unknown error';
  if (typeof e === 'string') return e;
  if (e.reason) return errorText(e.reason);
  return e.message || e.name || String(e);
}
function showFatal(e) {
  const msg = errorText(e);
  if (!msg || /abort/i.test(msg) || msg === 'undefined') return;
  console.error(e);
  const box = $('fatal');
  if (!box) return;
  $('fatal-msg').textContent = msg;
  box.classList.remove('hidden');
}
function resetApp() {
  S.askToken++;
  try { if (S.speechCancel) S.speechCancel(); } catch {}
  S.speechCancel = null;
  S.testing = false;
  stopRecog();
  stopMeter();
  clearInterval(S.timer); S.timer = null;
  try { if (S.rec && S.rec.state !== 'inactive') S.rec.stop(); } catch {}
  S.rec = null;
  wakeLock(false);
  stopStream();
  clearTestAudio();
  S.phase = 'idle';
  S.chunks = [];
  S.cur = null;
  const box = $('fatal'); if (box) box.classList.add('hidden');
  show('screen-setup');
}

// ---------- question loading ----------
function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str); let bin = '';
  bytes.forEach(b => bin += String.fromCharCode(b));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
  const bin = atob(s); const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
function normalize(arr) {
  const items = Array.isArray(arr) ? arr : (arr && Array.isArray(arr.questions) ? arr.questions : null);
  if (!items) throw new Error('Expected a JSON array of questions.');
  const out = items.map(x => typeof x === 'string' ? { q: x, note: '' } : { q: String(x.q ?? x.question ?? '').trim(), note: String(x.note ?? x.coaching ?? x.tip ?? '').trim() })
    .map(x => ({ q: x.q.trim(), note: x.note })).filter(x => x.q);
  if (!out.length) throw new Error('No questions found.');
  return out;
}
function parseQuestions(text) {
  text = text.trim();
  if (!text) throw new Error('Paste at least one question.');
  if (/^[\[{]/.test(text)) { let j; try { j = JSON.parse(text); } catch (e) { throw new Error('That looks like JSON but won’t parse: ' + e.message); } return normalize(j); }
  return normalize(text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    l = l.replace(/^(\d+[.)]|[-*•])\s+/, '');
    const i = l.indexOf(' | ');
    return i >= 0 ? { q: l.slice(0, i), note: l.slice(i + 3) } : { q: l, note: '' };
  }));
}
function questionsToText(qs) { return qs.map(x => x.note ? `${x.q} | ${x.note}` : x.q).join('\n'); }
function setQuestions(qs, { persist = true } = {}) {
  S.questions = qs;
  $('qcount').textContent = qs.length;
  $('qlist').innerHTML = qs.map(x => `<li>${esc(x.q)}${x.note ? `<em>${esc(x.note)}</em>` : ''}</li>`).join('');
  $('btn-start').disabled = !qs.length;
  if (persist) try { localStorage.setItem('sd_q', JSON.stringify(qs)); } catch {}
}
function loadFromURL() {
  const p = new URLSearchParams(location.search);
  let raw = p.get('q') || new URLSearchParams(location.hash.slice(1)).get('q');
  if (!raw) return false;
  try {
    let txt; try { txt = b64urlDecode(raw.trim()); } catch { txt = raw; }
    const qs = normalize(JSON.parse(txt));
    $('qinput').value = questionsToText(qs); setQuestions(qs);
    toast(`Loaded ${qs.length} questions from link`);
    return true;
  } catch (e) { showQErr('Couldn’t read the ?q= link: ' + e.message + ' — paste questions below.'); return false; }
}
function showQErr(m) { const e = $('qerror'); e.textContent = m || ''; e.classList.toggle('hidden', !m); }
function useInput() {
  try { const qs = parseQuestions($('qinput').value); showQErr(''); setQuestions(qs); toast(`${qs.length} questions ready`); return true; }
  catch (e) { showQErr(e.message); return false; }
}
function makeLink() {
  if (!useInput()) return;
  const base = location.href.split('#')[0].split('?')[0];
  return base + '?q=' + b64urlEncode(JSON.stringify(S.questions));
}

// ---------- voice ----------
let voices = [];
const NATURAL = /(premium|enhanced|natural|neural|siri|samantha|ava|allison|google us english|aria|jenny|guy|evan|zoe|nicky)/i;
function refreshVoices() {
  if (!hasTTS) return;
  let list = [];
  try { list = speechSynthesis.getVoices() || []; } catch { list = []; }
  voices = list.filter(v => /^en/i.test(v.lang));
  voices.sort((a, b) => (NATURAL.test(b.name) - NATURAL.test(a.name)) || (/en[-_]US/i.test(b.lang) - /en[-_]US/i.test(a.lang)) || a.name.localeCompare(b.name));
  const sel = $('voice');
  if (!voices.length) { sel.innerHTML = '<option value="">Default system voice</option>'; return; }
  sel.innerHTML = voices.map(v => `<option value="${esc(v.voiceURI)}">${NATURAL.test(v.name) ? '★ ' : ''}${esc(v.name)} (${esc(v.lang)})</option>`).join('');
  const saved = voices.find(v => v.voiceURI === opts.voice);
  sel.value = (saved || voices[0]).voiceURI;
  opts.voice = sel.value;
}
function currentVoice() { return voices.find(v => v.voiceURI === opts.voice) || null; }
/** How long to wait before treating a silent onend as "done". Never an infinite wait. */
function estimateSpeechMs(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length || 1;
  const rate = Math.max(0.5, Number(opts.rate) || 1);
  return Math.min(20000, Math.max(1600, (words / (2.4 * rate)) * 1000 + 1400));
}
/**
 * Speak text. Resolves on onend, onerror, skip, or a length-based timeout.
 * The first speak() of a tap must happen in that tap's turn (iOS ignores it otherwise).
 * Callers invoke this before their first await.
 */
function speak(text) {
  return new Promise(resolve => {
    if (opts.mute || !hasTTS || !String(text || '').trim()) { S.speechCancel = null; resolve('muted'); return; }
    let done = false;
    let guard = 0;
    let kick = 0;
    const finish = (why) => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      clearInterval(kick);
      S.speechCancel = null;
      if (why !== 'end') { try { speechSynthesis.cancel(); } catch {} }
      S.lastSpeak = why;
      resolve(why);
    };
    S.speechCancel = () => finish('skipped');
    const utter = () => {
      if (done) return;
      try { speechSynthesis.resume(); } catch {}
      const u = new SpeechSynthesisUtterance(text);
      const v = currentVoice();
      if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-US';
      u.rate = opts.rate || 1;
      u.pitch = 1;
      u.onend = () => finish('end');
      u.onerror = () => finish('error');
      try { speechSynthesis.speak(u); } catch { finish('error'); }
    };
    let queued = false;
    try { queued = !!(speechSynthesis.speaking || speechSynthesis.pending); } catch {}
    if (queued) {
      try { speechSynthesis.cancel(); } catch {}
      setTimeout(utter, 60);
    } else {
      utter();
    }
    guard = setTimeout(() => finish('timeout'), estimateSpeechMs(text));
    // iOS pauses the queue on its own and then never fires onend.
    kick = setInterval(() => {
      if (done) return;
      try { if (speechSynthesis.paused) speechSynthesis.resume(); } catch {}
    }, 400);
  });
}
/** Call inside a tap, before speak(), so iOS will allow the utterance that follows in the same turn. */
function primeSpeech() {
  if (!hasTTS) return;
  try { speechSynthesis.resume(); } catch {}
}
/** Create/resume the audio context in the tap. iOS will not start one after an await. */
function primeAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    if (!meterCtx || meterCtx.state === 'closed') meterCtx = new AC();
    const pending = meterCtx.resume && meterCtx.resume();
    if (pending && pending.catch) pending.catch(() => {});
  } catch {}
}
/** Unlock the preview element in the tap so iOS will play the camera after getUserMedia returns. */
function primePreview() {
  const v = $('preview');
  if (!v) return;
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  try { const pending = v.play(); if (pending && pending.catch) pending.catch(() => {}); } catch {}
}

// ---------- mic meter (ready screen only; torn down before the real take) ----------
let meterRAF = 0;
let meterSrc = null;
let meterCtx = null;
function liveAudioTrack() {
  return S.stream && S.stream.getAudioTracks().find(t => t.readyState === 'live');
}
function audioTracks() { return S.stream ? S.stream.getAudioTracks() : []; }
function setMic(on) {
  audioTracks().forEach(t => { try { if (t.readyState === 'live') t.enabled = on; } catch {} });
}
function detachMeter() {
  if (meterRAF) cancelAnimationFrame(meterRAF);
  meterRAF = 0;
  try { if (meterSrc) meterSrc.disconnect(); } catch {}
  meterSrc = null;
}
function startMeter() {
  detachMeter();
  const track = liveAudioTrack();
  const AC = window.AudioContext || window.webkitAudioContext;
  const bar = $('mic-meter');
  if (!track || !bar) return;
  try {
    if (!meterCtx || meterCtx.state === 'closed') {
      if (!AC) return;
      meterCtx = new AC();
    }
    const resume = meterCtx.resume ? meterCtx.resume() : Promise.resolve();
    Promise.resolve(resume).catch(() => {});
    const src = meterCtx.createMediaStreamSource(new MediaStream([track]));
    const an = meterCtx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    meterSrc = src;
    const data = new Uint8Array(an.fftSize);
    const loop = () => {
      try { an.getByteTimeDomainData(data); } catch { return; }
      let sum = 0;
      for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / data.length);
      const pct = Math.min(100, Math.round(rms * 900));
      bar.style.width = pct + '%';
      const label = $('mic-meter-label');
      if (label && !S.testing) label.textContent = pct > 4 ? 'Mic is picking you up' : 'Mic level — say something and watch the bar';
      meterRAF = requestAnimationFrame(loop);
    };
    meterRAF = requestAnimationFrame(loop);
  } catch {}
}
function stopMeter() {
  detachMeter();
  if (meterCtx) {
    const ctx = meterCtx;
    meterCtx = null;
    try { ctx.close(); } catch {}
  }
  const bar = $('mic-meter');
  if (bar) bar.style.width = '0%';
}
function clearTestAudio() {
  const audio = $('mic-test-audio');
  if (!audio) return;
  try { audio.pause(); } catch {}
  if (audio.dataset.url) URL.revokeObjectURL(audio.dataset.url);
  delete audio.dataset.url;
  audio.removeAttribute('src');
  audio.classList.add('hidden');
}
function assertLiveMic() {
  const t = liveAudioTrack();
  if (t) return true;
  camErr({ name: 'NoAudio', message: 'There is no live microphone, so the video would be silent. Allow the microphone (not just the camera) and tap Try again. On iPhone, also check that the side switch isn’t silencing the phone and that Safari has mic access under AA → Website Settings.' });
  $('cam-error-title').textContent = 'Microphone needed';
  return false;
}

// ---------- camera ----------
function camErr(e) {
  const name = e && e.name || '';
  let title = 'Camera problem', msg = (e && e.message) || String(e);
  if (!window.isSecureContext || !navigator.mediaDevices) { title = 'HTTPS needed'; msg = 'Browsers only allow camera access on HTTPS pages (or localhost). Open Studio Director from its https:// address, not a file or http:// link.'; }
  else if (name === 'NotAllowedError' || name === 'SecurityError') { title = 'Camera & mic are blocked'; msg = 'Studio Director needs both camera and microphone. Allow them in your browser’s site settings, then tap Try again. iPhone: tap “AA” in Safari → Website Settings → Camera and Microphone → Allow. Android Chrome: tap the lock icon → Permissions.'; }
  else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') { title = 'No camera or mic found'; msg = 'This device doesn’t seem to have a camera and microphone available. Plug one in or try another browser.'; }
  else if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') { title = 'Camera is busy'; msg = 'Another app or browser tab is using the camera or mic. Close FaceTime, Zoom, the Camera app, or other tabs, then tap Try again.'; }
  else if (name === 'NoAudio') { title = 'Microphone needed'; }
  $('cam-error-title').textContent = title; $('cam-error-msg').textContent = msg;
  $('cam-error').classList.remove('hidden'); $('ready').classList.add('hidden');
}
async function openCamera() {
  $('cam-error').classList.add('hidden');
  detachMeter();
  stopStream();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { camErr(new Error('no mediaDevices')); return false; }
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const tries = [
    { video: { facingMode: { ideal: S.facing }, width: { ideal: 1080 }, height: { ideal: 1920 }, frameRate: { ideal: 30 } }, audio },
    { video: { facingMode: S.facing }, audio },
    { video: true, audio },
  ];
  let lastErr;
  for (const c of tries) {
    try { S.stream = await navigator.mediaDevices.getUserMedia(c); break; }
    catch (e) {
      lastErr = e;
      // Permission denials won't succeed with looser constraints. Everything else can.
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break;
    }
  }
  if (!S.stream) { camErr(lastErr); return false; }
  if (!liveAudioTrack()) {
    stopStream();
    camErr({ name: 'NoAudio', message: 'The camera started, but there is no live microphone. Allow the microphone and tap Try again, or the recording will have no sound.' });
    return false;
  }
  watchTracks();
  const v = $('preview');
  v.muted = true; v.playsInline = true; v.setAttribute('playsinline', '');
  v.srcObject = S.stream;
  const settings = S.stream.getVideoTracks()[0]?.getSettings?.() || {};
  const mirror = (settings.facingMode ? settings.facingMode === 'user' : S.facing === 'user');
  v.classList.toggle('mirror', mirror);
  // play() can reject, or on a stuck audio session never settle. Don't wait on it forever.
  try { await Promise.race([Promise.resolve(v.play()).catch(() => {}), sleep(1200)]); } catch {}
  $('ready').classList.remove('hidden');
  const msg = $('mic-test-msg'); if (msg) msg.textContent = '';
  startMeter();
  return true;
}
function stopStream() {
  if (S.stream) { S.stream.getTracks().forEach(t => { try { t.stop(); } catch {} }); S.stream = null; }
  const v = $('preview'); if (v) v.srcObject = null;
}
function watchTracks() {
  if (!S.stream) return;
  S.stream.getTracks().forEach(t => {
    t.onended = () => {
      if (S.phase === 'asking' || S.phase === 'answering' || S.phase === 'starting') {
        showFatal('The camera or microphone stopped. Keep this page in the foreground (Safari stops it if you switch apps or lock the phone), then tap Reset.');
      }
    };
  });
}
async function wakeLock(on) {
  try { if (on && navigator.wakeLock) S.wake = await navigator.wakeLock.request('screen'); else if (S.wake) { await S.wake.release(); S.wake = null; } } catch {}
}

function pickAudioMime() {
  if (typeof MediaRecorder === 'undefined') return '';
  const list = ['audio/mp4', 'audio/aac', 'audio/webm;codecs=opus', 'audio/webm'];
  for (const m of list) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {} }
  return '';
}
async function testMic() {
  if (S.testing || S.phase === 'asking' || S.phase === 'answering' || S.phase === 'starting') return;
  if (!assertLiveMic()) return;
  S.testing = true;
  const btn = $('btn-test-mic');
  const msg = $('mic-test-msg');
  const audio = $('mic-test-audio');
  if (btn) btn.disabled = true;
  stopMeter();
  clearTestAudio();
  if (msg) msg.textContent = 'Recording 3 seconds — say something now.';
  const audioStream = new MediaStream(S.stream.getAudioTracks());
  let rec = null;
  const mime = pickAudioMime();
  try { rec = new MediaRecorder(audioStream, mime ? { mimeType: mime } : undefined); }
  catch { try { rec = new MediaRecorder(audioStream); } catch (e) { rec = null; } }
  if (!rec) {
    S.testing = false;
    if (btn) btn.disabled = false;
    if (msg) msg.textContent = 'This browser couldn’t record a mic test. Check permission and try the real take.';
    startMeter();
    return;
  }
  const chunks = [];
  rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  try { rec.start(200); } catch { try { rec.start(); } catch (e) {
    S.testing = false; if (btn) btn.disabled = false; if (msg) msg.textContent = errorText(e); startMeter(); return;
  } }
  await sleep(3000);
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 2500);
    rec.onstop = () => { clearTimeout(timer); resolve(); };
    try { if (rec.state !== 'inactive') rec.stop(); else resolve(); } catch { resolve(); }
  });
  const type = rec.mimeType || (chunks[0] && chunks[0].type) || mime || 'audio/mp4';
  const blob = new Blob(chunks, { type });
  S.testing = false;
  if (btn) btn.disabled = false;
  if (!blob.size) {
    if (msg) msg.textContent = 'The test clip was empty. Allow the microphone and try again.';
    startMeter();
    return;
  }
  const url = URL.createObjectURL(blob);
  audio.dataset.url = url;
  audio.src = url;
  audio.classList.remove('hidden');
  if (msg) msg.textContent = 'Tap play and confirm you hear yourself. If you don’t, check the side switch and the mic permission, then test again.';
  try { await audio.play(); } catch {}
  startMeter();
}

// ---------- recording clock ----------
const recMs = () => {
  if (!S.t0) return 0;
  return (S.pausedAt ?? performance.now()) - S.t0 - S.pausedTotal;
};
function pauseRec() {
  if (!(opts.pause || IS_IOS)) return;
  if (S.rec && S.rec.state === 'recording' && typeof S.rec.pause === 'function') {
    try {
      S.rec.pause();
      if (S.pausedAt == null) S.pausedAt = performance.now();
      setBadge();
    } catch {}
  }
}
function resumeRec() {
  if (S.rec && S.rec.state === 'paused' && typeof S.rec.resume === 'function') {
    try {
      S.rec.resume();
      if (S.pausedAt != null) S.pausedTotal += performance.now() - S.pausedAt;
      S.pausedAt = null;
      setBadge();
    } catch (e) { showFatal('Recording didn’t resume after the question. Tap Reset and start again.'); }
  }
}
/** Mic off (and recorder paused) so speech synthesis can’t seize the audio session. */
function holdForSpeech() {
  setMic(false);
  pauseRec();
  return {
    arm() { setMic(true); },
    resume() { setMic(true); resumeRec(); },
  };
}
function pickMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return null;
  const list = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  for (const m of list) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {} }
  return '';
}
S.pickMime = pickMime;
function extFromMime(mime) {
  const m = (mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('avc1') || m.includes('h264') || m.includes('m4a')) return 'mp4';
  if (m.includes('webm')) return 'webm';
  return IS_IOS ? 'mp4' : 'webm';
}
function setBadge() {
  const b = $('rec-badge');
  if (!b) return;
  if (S.phase === 'idle' || S.phase === 'starting') { b.textContent = 'READY'; b.className = 'badge idle'; return; }
  const paused = S.rec && S.rec.state === 'paused';
  b.className = 'badge ' + (paused || S.phase === 'asking' ? 'paused' : 'rec');
  b.textContent = (paused || S.phase === 'asking' ? 'HOLD ' : 'REC ') + fmt(recMs() / 1000);
}

function beginRecorder() {
  let rec = null;
  let last = null;
  const mime = S.mimeChoice || '';
  const builds = [];
  // iOS is picky: a forced audio bitrate can come back as a silent track. Prefer the browser defaults there.
  if (!IS_IOS && mime) builds.push({ mimeType: mime, videoBitsPerSecond: 4_000_000, audioBitsPerSecond: 128_000 });
  if (mime) builds.push({ mimeType: mime });
  builds.push(undefined);
  for (const opt of builds) {
    try { rec = opt ? new MediaRecorder(S.stream, opt) : new MediaRecorder(S.stream); break; }
    catch (e) { last = e; }
  }
  if (!rec) { camErr(last || new Error('Could not start the recorder.')); S.phase = 'idle'; return false; }
  S.rec = rec;
  S.mime = rec.mimeType || mime || '';
  S.chunks = [];
  rec.ondataavailable = e => { if (e.data && e.data.size) S.chunks.push(e.data); };
  rec.onerror = (ev) => { showFatal((ev && ev.error) || 'The recorder hit an error. Tap Reset and try again.'); };
  try { rec.start(1000); }
  catch (e1) {
    try { rec.start(); }
    catch (e2) { camErr(e2); S.phase = 'idle'; S.rec = null; return false; }
  }
  S.t0 = performance.now();
  S.pausedAt = null;
  S.pausedTotal = 0;
  clearInterval(S.timer);
  S.timer = setInterval(tick, 250);
  return true;
}
function stopRecorder(rec) {
  return new Promise(resolve => {
    if (!rec || rec.state === 'inactive') { resolve(); return; }
    let settled = false;
    const done = () => { if (settled) return; settled = true; clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, 5000);
    rec.onstop = done;
    try {
      if (rec.state === 'paused' && typeof rec.resume === 'function') {
        try { rec.resume(); } catch {}
        if (S.pausedAt != null) { S.pausedTotal += performance.now() - S.pausedAt; S.pausedAt = null; }
      }
      try { if (typeof rec.requestData === 'function' && rec.state === 'recording') rec.requestData(); } catch {}
      if (rec.state === 'inactive') { done(); return; }
      rec.stop();
    } catch { done(); }
  });
}

// ---------- shoot flow ----------
function renderDots() {
  const kept = new Set(S.takes.filter(t => !t.discarded).map(t => t.index));
  $('dots').innerHTML = S.questions.map((_, i) => `<i class="${kept.has(i) ? 'done' : ''} ${i === S.qi && S.phase !== 'done' ? 'cur' : ''}"></i>`).join('');
}
function setCue(list) { $('cues').innerHTML = list.map(c => `<span class="cue ${c.cls || ''}">${esc(c.t)}</span>`).join(''); }
function setStatus(t, cls = '') { const s = $('status'); s.textContent = t; s.className = 'status ' + cls; }
function setNextLabel(main, sub) {
  const btn = $('btn-next');
  if (btn.firstChild) btn.firstChild.textContent = main;
  if (btn.lastElementChild) btn.lastElementChild.textContent = sub;
}

async function startShoot() {
  if (['starting', 'asking', 'answering', 'finishing', 'done'].includes(S.phase) || S.testing) return;
  if (!assertLiveMic()) return;
  const mime = pickMime();
  if (mime === null) {
    camErr(new Error('MediaRecorder is not supported in this browser. Use Safari 14.3 or newer, or current Chrome.'));
    $('cam-error-title').textContent = 'Recording not supported';
    return;
  }
  // Drop the meter before any speech or capture. An AnalyserNode left attached can mute iOS recording.
  stopMeter();
  clearTestAudio();
  S.mimeChoice = mime;
  S.chunks = [];
  S.takes = [];
  S.cur = null;
  S.qi = 0;
  S.result = null;
  S.rec = null;
  S.t0 = 0; S.pausedAt = null; S.pausedTotal = 0;
  S.recordedAt = new Date().toISOString();
  S.phase = 'starting';
  $('ready').classList.add('hidden');
  wakeLock(true);
  await runQuestion(0);
}
async function runQuestion(i) {
  const token = ++S.askToken;
  stopRecog();
  S.qi = i;
  S.phase = 'asking';
  S.cur = null;
  S.nudged = S.longed = false;
  const q = S.questions[i];
  $('qnum').textContent = `Question ${i + 1} of ${S.questions.length}`;
  $('qtext').textContent = q.q;
  $('qnote').textContent = q.note || '';
  $('live-caption').classList.add('hidden');
  $('live-caption').textContent = '';
  setCue([]);
  renderDots();
  setStatus(opts.mute || !hasTTS ? 'Read the question, then answer.' : '🎙 Director is asking… tap Skip if you can’t hear it');
  setNextLabel('Skip', 'to start your answer');
  setBadge();

  // Speak BEFORE this answer is captured. Mic is disabled and the recorder is paused for the duration.
  const hold = holdForSpeech();
  await speak(q.q);
  if (token !== S.askToken || (S.phase !== 'asking' && S.phase !== 'starting')) return;
  if (!liveAudioTrack()) {
    hold.arm();
    assertLiveMic();
    S.phase = 'idle';
    return;
  }
  // Settle while the mic is still off and the recorder is still paused, so this gap is not in the file.
  await sleep(IS_IOS ? 280 : 80);
  if (token !== S.askToken || S.phase !== 'asking') return;

  if (!S.rec) {
    hold.arm();
    if (!beginRecorder()) return;
  } else {
    hold.resume();
  }
  if (token !== S.askToken) return;
  if (S.rec && S.rec.state === 'paused') resumeRec();
  if (!S.rec || S.rec.state === 'inactive') {
    showFatal('Recording did not start. Tap Reset and try again.');
    return;
  }

  const n = S.takes.filter(t => t.index === i).length + 1;
  S.cur = { index: i, take: n, q: q.q, note: q.note || '', start: r2(recMs()), end: null, discarded: false, transcript: '' };
  S.buf = ''; S.interim = '';
  S.phase = 'answering';
  renderDots();
  const last = i === S.questions.length - 1;
  setNextLabel(last ? 'Finish' : 'Next', 'or swipe up');
  if (navigator.vibrate) { try { navigator.vibrate(40); } catch {} }
  startRecog();
  tick();
}
function closeTake(discarded) {
  if (!S.cur) return;
  S.cur.end = r2(recMs());
  S.cur.discarded = !!discarded;
  S.cur.transcript = (S.buf + ' ' + S.interim).replace(/\s+/g, ' ').trim();
  S.takes.push(S.cur);
  S.cur = null;
  stopRecog();
}
function advance() {
  if (S.phase === 'asking' || S.phase === 'starting') {
    if (S.speechCancel) S.speechCancel();
    return;
  }
  if (S.phase !== 'answering') return;
  closeTake(false);
  if (S.qi + 1 < S.questions.length) runQuestion(S.qi + 1).catch(showFatal);
  else finishShoot().catch(showFatal);
}
function redo() {
  if (S.phase === 'answering') {
    closeTake(true);
    toast('Take discarded, asking again');
    runQuestion(S.qi).catch(showFatal);
  } else if (S.phase === 'asking') {
    const last = S.takes[S.takes.length - 1];
    if (last && !last.discarded) {
      last.discarded = true;
      toast('Previous answer discarded');
      if (S.speechCancel) S.speechCancel();
      runQuestion(last.index).catch(showFatal);
    } else {
      if (S.speechCancel) S.speechCancel();
      runQuestion(S.qi).catch(showFatal);
    }
  }
}
async function finishShoot() {
  if (S.phase === 'done' || S.phase === 'finishing' || S.phase === 'idle') return;
  S.askToken++;
  const cancel = S.speechCancel;
  S.speechCancel = null;
  if (cancel) cancel();
  const wasAnswering = S.phase === 'answering';
  S.phase = 'finishing';
  if (wasAnswering) closeTake(false);
  stopRecog();
  clearInterval(S.timer); S.timer = null;
  wakeLock(false);
  setMic(true);
  const rec = S.rec;
  if (!rec || !S.takes.length) {
    S.phase = 'idle';
    S.rec = null;
    try { if (rec && rec.state !== 'inactive') rec.stop(); } catch {}
    stopStream();
    show('screen-setup');
    toast('No answer was recorded.');
    return;
  }
  setStatus('Wrapping up…');
  const durationMs = recMs();
  await stopRecorder(rec);
  await sleep(40);
  S.phase = 'done';
  stopMeter();
  stopStream();
  const reported = S.mime || (S.chunks[0] && S.chunks[0].type) || '';
  const type = (reported.split(';')[0] || (IS_IOS ? 'video/mp4' : 'video/webm'));
  const ext = extFromMime(reported || type);
  const blob = new Blob(S.chunks, { type });
  const stamp = (S.recordedAt || new Date().toISOString()).replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
  const base = `studio-director-${stamp}`;
  const markers = {
    recordedAt: S.recordedAt, mimeType: S.mime || type, videoFile: `${base}.${ext}`,
    durationSec: r2(durationMs), timeUnit: 'seconds from start of video file',
    pausedWhileAsking: !!(opts.pause || IS_IOS),
    questions: S.takes.slice().sort((a, b) => a.start - b.start).map(t => ({
      index: t.index, take: t.take, q: t.q, note: t.note, start: t.start, end: t.end, discarded: t.discarded, transcript: t.transcript || '',
    })),
  };
  S.result = { blob, markers, videoName: `${base}.${ext}`, markersName: `${base}.markers.json`, type };
  S.chunks = [];
  renderFinish();
  show('screen-finish');
}

// ---------- timer + live director ----------
function tick() {
  setBadge();
  if (S.rec && S.t0 && recMs() > MAX_SHOOT_MS && (S.phase === 'answering' || S.phase === 'asking')) {
    toast('Stopping at 15 minutes so the phone doesn’t run out of memory.');
    finishShoot().catch(showFatal);
    return;
  }
  if (S.phase !== 'answering' || !S.cur) return;
  const el = (recMs() - S.cur.start * 1000) / 1000;
  const over = el >= NUDGE_S;
  setStatus(`Your answer · ${fmt(el)}` + (over ? ' · wrap it up' : ''), over ? 'over' : '');
  if (el >= NUDGE_S && !S.nudged) { S.nudged = true; if (navigator.vibrate) { try { navigator.vibrate([120, 60, 120]); } catch {} } }
  if (el >= LONG_S && !S.longed) { S.longed = true; if (navigator.vibrate) { try { navigator.vibrate(300); } catch {} } }
  if (opts.live && S.recogOn) updateCues(el);
  else if (over) setCue([{ t: el >= LONG_S ? 'Too long — land the hook' : 'Good length — land it now', cls: 'warn' }]);
}
function countFillers(t) { return (t.match(FILLERS) || []).length; }
function updateCues(el) {
  const text = (S.buf + ' ' + S.interim).trim(); const words = text ? text.split(/\s+/).length : 0;
  const f = countFillers(text); const cues = [];
  if (el >= LONG_S) cues.push({ t: 'Too long — land the hook', cls: 'warn' });
  else if (el >= NUDGE_S) cues.push({ t: 'Wrap it up', cls: 'warn' });
  if (f >= 3) cues.push({ t: `Fillers: ${f}`, cls: 'warn' }); else if (words > 15) cues.push({ t: `Fillers: ${f}`, cls: 'ok' });
  if (el > 8 && words / (el / 60) > 190) cues.push({ t: 'Slow down a touch', cls: 'warn' });
  setCue(cues);
  const cap = $('live-caption'); cap.textContent = text.split(/\s+/).slice(-18).join(' '); cap.classList.toggle('hidden', !text);
}
function startRecog() {
  if (IS_IOS || !opts.live || !SR || S.recogOn) return;
  try {
    const r = new SR(); r.continuous = true; r.interimResults = true; r.lang = 'en-US';
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) S.buf += ' ' + t; else interim += t;
      }
      S.interim = interim;
    };
    r.onend = () => { if (S.recogOn && S.phase === 'answering') { try { r.start(); } catch {} } };
    r.onerror = (e) => { if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) { S.recogOn = false; setCue([{ t: 'Live cues unavailable — recording continues', cls: 'warn' }]); } };
    S.recog = r; S.recogOn = true; r.start();
  } catch { S.recogOn = false; }
}
function stopRecog() {
  S.recogOn = false;
  if (S.recog) { const r = S.recog; S.recog = null; r.onend = null; try { r.stop(); } catch {} }
}

// ---------- finish screen ----------
function mb(n) { return n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.round(n / 1e3) + ' KB'; }
function bindDownload(el, blob, name) {
  if (!el) return;
  if (el.dataset.url) URL.revokeObjectURL(el.dataset.url);
  const url = URL.createObjectURL(blob);
  el.dataset.url = url;
  el.href = url;
  el.download = name;
  el.setAttribute('download', name);
}
function renderFinish() {
  const { blob, markers } = S.result;
  const v = $('result-video');
  if (v.dataset.url) URL.revokeObjectURL(v.dataset.url);
  v.dataset.url = URL.createObjectURL(blob);
  v.src = v.dataset.url;
  v.playsInline = true;
  const kept = markers.questions.filter(q => !q.discarded).length, disc = markers.questions.length - kept;
  const fmtLabel = extFromMime(S.result.type);
  $('stats').innerHTML = [[fmt(markers.durationSec), 'length'], [kept, 'kept'], [disc, 'discarded'], [mb(blob.size), fmtLabel]]
    .map(([b, l]) => `<div class="stat"><b>${b}</b><span>${l}</span></div>`).join('');
  $('stats').style.gridTemplateColumns = 'repeat(4,1fr)';
  $('markers-text').value = JSON.stringify(markers, null, 2);
  $('finish-sub').textContent = `${kept} answer${kept === 1 ? '' : 's'} recorded. Now send it to Studio.`;
  bindDownload($('btn-dl-video'), blob, S.result.videoName);
  bindDownload($('btn-dl-markers'), markersBlob(), S.result.markersName);
  const m = $('finish-msg'); m.classList.add('hidden');
  if (extFromMime(S.result.type) === 'webm') finishMsg('This browser recorded WebM, not MP4. Studio can read it. iPhone plays the download better through the Share button.', false);
  if (!blob.size) finishMsg('The recording file is empty. Tap Reset and try again.', true);
}
function finishMsg(t, bad) { const m = $('finish-msg'); m.textContent = t; m.className = 'inline-note' + (bad ? ' bad' : ''); m.classList.remove('hidden'); }
function file(blob, name, type) { return new File([blob], name, { type, lastModified: Date.now() }); }
const markersBlob = () => new Blob([JSON.stringify(S.result.markers, null, 2)], { type: 'application/json' });
async function shareBoth() {
  const r = S.result; if (!r) return;
  const vf = file(r.blob, r.videoName, r.type);
  const mf = file(markersBlob(), r.markersName, 'application/json');
  const txt = file(markersBlob(), r.markersName.replace(/\.json$/i, '.txt'), 'text/plain');
  const tries = [[vf, mf], [vf, txt], [vf]];
  if (!navigator.share) {
    finishMsg('Sharing isn’t available in this browser. Tap the Video and Markers download links, then attach both in the Grok Bot app.', true);
    return;
  }
  for (const files of tries) {
    try {
      if (navigator.canShare && !navigator.canShare({ files })) continue;
      await navigator.share({ files, title: 'Studio Director shoot', text: 'Studio Director video + markers for Studio - Content' });
      S.result.sent = true;
      finishMsg(files.length === 2 ? 'Shared. Drop both files into your Studio - Content chat.' : 'Shared the video. Also tap “Share markers as text” (or Copy) and send that to Studio.', false);
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  finishMsg('Your browser wouldn’t share those files. Tap the Video and Markers links below to download them.', true);
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {}
  const ta = $('markers-text'); ta.removeAttribute('readonly'); ta.focus(); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.setAttribute('readonly', '');
  return ok;
}

// ---------- wire up ----------
function bind() {
  $('btn-use').onclick = useInput;
  $('btn-sample').onclick = () => { $('qinput').value = questionsToText(SAMPLE); setQuestions(SAMPLE); showQErr(''); };
  $('btn-paste').onclick = async () => {
    try { const t = await navigator.clipboard.readText(); if (!t.trim()) return toast('Clipboard is empty'); $('qinput').value = t; useInput(); }
    catch { toast('Can’t read the clipboard here — long-press the box and paste'); $('qinput').focus(); }
  };
  $('btn-link').onclick = async () => { const l = makeLink(); if (l) toast((await copyText(l)) ? 'Link copied' : 'Couldn’t copy link'); };
  $('qinput').addEventListener('input', () => showQErr(''));

  $('rate').value = opts.rate; $('rate-val').textContent = Number(opts.rate).toFixed(2) + '×';
  $('rate').oninput = e => { opts.rate = +e.target.value; $('rate-val').textContent = opts.rate.toFixed(2) + '×'; saveOpts(); };
  $('voice').onchange = e => { opts.voice = e.target.value; saveOpts(); };
  $('opt-mute').checked = !!opts.mute;
  $('opt-mute').onchange = e => { opts.mute = e.target.checked; saveOpts(); syncMute(); };
  $('opt-pause').checked = !!opts.pause || IS_IOS;
  $('opt-pause').onchange = e => { opts.pause = e.target.checked; saveOpts(); };
  if (IS_IOS) {
    opts.pause = true;
    $('opt-pause').checked = true;
    $('opt-pause').disabled = true;
    const label = $('pause-label');
    if (label) label.textContent = 'Questions are spoken before each answer (required on iPhone)';
  }
  const liveRow = $('live-row');
  if (IS_IOS || !SR) {
    opts.live = false;
    if (liveRow) liveRow.classList.add('hidden');
    $('live-warn').classList.add('hidden');
    if (IS_IOS && $('live-ios')) $('live-ios').classList.remove('hidden');
    if (!IS_IOS && !SR) { /* no recognition on this desktop browser */ }
  } else {
    $('opt-live').checked = !!opts.live;
    $('opt-live').onchange = e => { opts.live = e.target.checked; saveOpts(); $('live-warn').classList.toggle('hidden', !opts.live); };
    $('live-warn').classList.toggle('hidden', !opts.live);
  }
  saveOpts();
  if (!hasTTS) { $('voice').innerHTML = '<option>Voice not supported — questions show as text</option>'; $('voice').disabled = true; $('rate').disabled = true; $('btn-test-voice').disabled = true; }
  $('btn-test-voice').onclick = () => {
    // The question itself is the unlock utterance, spoken in this tap.
    primeSpeech();
    speak('What is the biggest mistake first-time buyers make?');
  };

  $('btn-start').onclick = () => {
    if (!useInput()) return;
    primeSpeech();
    primeAudio();
    primePreview();
    show('screen-shoot');
    S.phase = 'idle';
    setBadge();
    renderDots();
    $('qnum').textContent = `${S.questions.length} questions`;
    $('qtext').textContent = 'Get in frame';
    $('qnote').textContent = '';
    setStatus('');
    setCue([]);
    openCamera().catch(showFatal);
  };
  $('btn-flip').onclick = () => { S.facing = S.facing === 'user' ? 'environment' : 'user'; primeAudio(); primePreview(); openCamera().catch(showFatal); };
  $('btn-rec').onclick = () => {
    // Unlock speech in this tap, then speak question 1 before the recorder starts.
    primeSpeech();
    startShoot().catch(showFatal);
  };
  $('btn-test-mic').onclick = () => { testMic().catch(showFatal); };
  const back = () => { stopMeter(); clearTestAudio(); stopStream(); S.phase = 'idle'; show('screen-setup'); };
  $('btn-back').onclick = back;
  $('btn-back2').onclick = back;
  $('btn-retry').onclick = () => { primeAudio(); primePreview(); openCamera().catch(showFatal); };
  $('btn-next').onclick = advance;
  $('btn-redo').onclick = redo;
  $('btn-finish').onclick = () => {
    if (S.phase === 'idle' || S.phase === 'starting') return;
    if (confirm('End the shoot now and keep what you have?')) finishShoot().catch(showFatal);
  };
  $('btn-mute').onclick = () => {
    opts.mute = !opts.mute;
    $('opt-mute').checked = opts.mute;
    saveOpts();
    syncMute();
    if (opts.mute && S.speechCancel) S.speechCancel();
  };
  $('btn-reset').onclick = resetApp;

  let sx = 0, sy = 0, st = 0, track = false;
  const stage = $('stage');
  stage.addEventListener('touchstart', e => { track = !e.target.closest('button,.overlay,a'); const t = e.touches[0]; sx = t.clientX; sy = t.clientY; st = Date.now(); }, { passive: true });
  stage.addEventListener('touchend', e => {
    if (!track) return; const t = e.changedTouches[0]; const dx = t.clientX - sx, dy = t.clientY - sy;
    if (Date.now() - st < 800 && ((dy < -80 && Math.abs(dx) < 70) || (dx < -90 && Math.abs(dy) < 70))) advance();
  }, { passive: true });
  window.addEventListener('keydown', e => {
    if (!$('screen-shoot').classList.contains('active')) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); advance(); }
    else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey) redo();
  });

  $('btn-share').onclick = () => { shareBoth().catch(err => { if (!err || err.name !== 'AbortError') finishMsg('Couldn’t open the share sheet. Tap the download links instead.', true); }); };
  $('btn-dl-video').addEventListener('click', (e) => {
    if (!S.result || $('btn-dl-video').getAttribute('href') === '#') { e.preventDefault(); return; }
    S.result.sent = true;
  });
  $('btn-dl-markers').addEventListener('click', (e) => {
    if (!S.result || $('btn-dl-markers').getAttribute('href') === '#') e.preventDefault();
  });
  $('btn-copy').onclick = async () => finishMsg((await copyText($('markers-text').value)) ? 'Markers copied. Paste them into the Studio chat.' : 'Couldn’t copy — open “Markers JSON” below and copy by hand.', false);
  $('btn-share-text').onclick = async () => {
    const text = $('markers-text').value;
    if (navigator.share) {
      try { await navigator.share({ title: 'Studio Director markers', text }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const ok = await copyText(text);
    finishMsg(ok ? 'Sharing isn’t available here — markers were copied instead. Paste them into the Studio chat.' : 'Couldn’t share or copy. Open “Markers JSON” below and copy by hand.', !ok);
  };
  $('btn-again').onclick = () => {
    primeAudio();
    primePreview();
    show('screen-shoot');
    S.phase = 'idle';
    S.rec = null;
    setBadge();
    renderDots();
    $('qnum').textContent = `${S.questions.length} questions`;
    $('qtext').textContent = 'Get in frame';
    $('qnote').textContent = '';
    setStatus('');
    setCue([]);
    openCamera().catch(showFatal);
  };
  $('btn-new').onclick = () => { S.phase = 'idle'; show('screen-setup'); };

  window.addEventListener('beforeunload', e => {
    if (S.phase === 'asking' || S.phase === 'answering' || S.phase === 'starting' || (S.result && !S.result.sent)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (S.phase === 'asking' || S.phase === 'answering' || S.phase === 'starting') {
        setStatus('Keep this page open — the phone stops the camera if you leave.');
      }
      return;
    }
    try { if (hasTTS && speechSynthesis.paused) speechSynthesis.resume(); } catch {}
    if (S.wake === null && (S.phase === 'asking' || S.phase === 'answering')) wakeLock(true);
    if ((S.phase === 'asking' || S.phase === 'answering' || S.phase === 'starting') && S.stream && !liveAudioTrack()) {
      showFatal('The microphone stopped while the page was in the background. Tap Reset, then start again without switching apps.');
    }
  });
  window.addEventListener('pageshow', () => { try { if (hasTTS) speechSynthesis.resume(); } catch {} });
  window.addEventListener('error', (e) => showFatal(e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => { e.preventDefault(); showFatal(e.reason); });
}
function syncMute() { $('btn-mute').textContent = opts.mute ? '🔇' : '🔊'; }

function init() {
  bind();
  syncMute();
  if (hasTTS) { refreshVoices(); try { speechSynthesis.onvoiceschanged = refreshVoices; } catch {} setTimeout(refreshVoices, 600); }
  if (!window.isSecureContext || !navigator.mediaDevices) {
    const b = $('insecure'); b.classList.remove('hidden');
    b.textContent = 'Camera access needs HTTPS. Open this page from its https:// address (GitHub Pages, Netlify, etc.) — you can still load questions here.';
  }
  const fromURL = loadFromURL();
  if (!fromURL) {
    const saved = safeJSON(localStorage.getItem('sd_q'));
    const qs = saved && saved.length ? saved : SAMPLE;
    $('qinput').value = questionsToText(qs); setQuestions(qs, { persist: false });
  }
}
init();
})();
