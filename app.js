/* Studio Director — static, no dependencies. */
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
const NUDGE_S = 45, LONG_S = 60;
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const hasTTS = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

// ---------- state ----------
const S = {
  questions: [], facing: 'user', stream: null, rec: null, chunks: [], mime: '',
  phase: 'idle', qi: 0, takes: [], cur: null, askToken: 0,
  t0: 0, pausedAt: null, pausedTotal: 0, timer: null, nudged: false, longed: false,
  recogOn: false, recog: null, buf: '', interim: '', recordedAt: null,
  result: null, speechCancel: null, wake: null,
};
window.SD = S; // handy for debugging / tests

const opts = Object.assign({ voice: '', rate: 1, mute: false, pause: true, live: false },
  safeJSON(localStorage.getItem('sd_opts')) || {});
function saveOpts() { try { localStorage.setItem('sd_opts', JSON.stringify(opts)); } catch {} }
function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }

// ---------- helpers ----------
function show(id) { document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id)); }
function toast(msg, ms = 2200) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms); }
function fmt(s) { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function r2(ms) { return Math.round(ms / 10) / 100; }
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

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
  voices = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang));
  voices.sort((a, b) => (NATURAL.test(b.name) - NATURAL.test(a.name)) || (/en[-_]US/i.test(b.lang) - /en[-_]US/i.test(a.lang)) || a.name.localeCompare(b.name));
  const sel = $('voice');
  if (!voices.length) { sel.innerHTML = '<option value="">Default system voice</option>'; return; }
  sel.innerHTML = voices.map(v => `<option value="${esc(v.voiceURI)}">${NATURAL.test(v.name) ? '★ ' : ''}${esc(v.name)} (${esc(v.lang)})</option>`).join('');
  const saved = voices.find(v => v.voiceURI === opts.voice);
  sel.value = (saved || voices[0]).voiceURI;
  opts.voice = sel.value;
}
function currentVoice() { return voices.find(v => v.voiceURI === opts.voice) || null; }
/** Speak text; resolves when finished, skipped, or a safety timeout fires. */
function speak(text) {
  return new Promise(resolve => {
    if (opts.mute || !hasTTS) { S.speechCancel = null; return resolve('muted'); }
    let done = false;
    const finish = (why) => { if (done) return; done = true; clearTimeout(guard); S.speechCancel = null; resolve(why); };
    try { speechSynthesis.cancel(); } catch {}
    const u = new SpeechSynthesisUtterance(text);
    const v = currentVoice(); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-US';
    u.rate = opts.rate; u.pitch = 1;
    u.onend = () => finish('end'); u.onerror = () => finish('error');
    const est = (text.split(/\s+/).length * 420) / opts.rate + 3500; // guards engines that never fire onend
    const guard = setTimeout(() => finish('timeout'), est);
    S.speechCancel = () => { try { speechSynthesis.cancel(); } catch {} finish('skipped'); };
    try { speechSynthesis.speak(u); } catch { finish('error'); }
  });
}

// ---------- camera ----------
function camErr(e) {
  const name = e && e.name || '';
  let title = 'Camera problem', msg = (e && e.message) || String(e);
  if (!window.isSecureContext || !navigator.mediaDevices) { title = 'HTTPS needed'; msg = 'Browsers only allow camera access on HTTPS pages (or localhost). Open Studio Director from its https:// address, not a file or http:// link.'; }
  else if (name === 'NotAllowedError' || name === 'SecurityError') { title = 'Camera & mic are blocked'; msg = 'Studio Director needs both camera and microphone. Allow them in your browser’s site settings, then tap Try again. iPhone: tap “AA” in Safari → Website Settings → Camera and Microphone → Allow. Android Chrome: tap the lock icon → Permissions.'; }
  else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') { title = 'No camera or mic found'; msg = 'This device doesn’t seem to have a camera and microphone available. Plug one in or try another browser.'; }
  else if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') { title = 'Camera is busy'; msg = 'Another app or browser tab is using the camera or mic. Close FaceTime, Zoom, the Camera app, or other tabs, then tap Try again.'; }
  $('cam-error-title').textContent = title; $('cam-error-msg').textContent = msg;
  $('cam-error').classList.remove('hidden'); $('ready').classList.add('hidden');
}
async function openCamera() {
  $('cam-error').classList.add('hidden');
  stopStream();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { camErr(new Error('no mediaDevices')); return false; }
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const tries = [
    { video: { facingMode: { ideal: S.facing }, width: { ideal: 1080 }, height: { ideal: 1920 }, frameRate: { ideal: 30 } }, audio },
    { video: { facingMode: S.facing }, audio: true },
    { video: true, audio: true },
  ];
  let lastErr;
  for (const c of tries) {
    try { S.stream = await navigator.mediaDevices.getUserMedia(c); break; }
    catch (e) { lastErr = e; if (e.name !== 'OverconstrainedError' && e.name !== 'ConstraintNotSatisfiedError') break; }
  }
  if (!S.stream) { camErr(lastErr); return false; }
  const v = $('preview'); v.srcObject = S.stream;
  const settings = S.stream.getVideoTracks()[0]?.getSettings?.() || {};
  const mirror = (settings.facingMode ? settings.facingMode === 'user' : S.facing === 'user');
  v.classList.toggle('mirror', mirror);
  try { await v.play(); } catch {}
  $('ready').classList.remove('hidden');
  return true;
}
function stopStream() { if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; } }
async function wakeLock(on) {
  try { if (on && navigator.wakeLock) S.wake = await navigator.wakeLock.request('screen'); else if (S.wake) { await S.wake.release(); S.wake = null; } } catch {}
}

// ---------- recording clock ----------
const recMs = () => (S.pausedAt ?? performance.now()) - S.t0 - S.pausedTotal;
function pauseRec() { if (S.rec && S.rec.state === 'recording' && opts.pause) { S.rec.pause(); S.pausedAt = performance.now(); setBadge(); } }
function resumeRec() { if (S.rec && S.rec.state === 'paused') { S.rec.resume(); if (S.pausedAt != null) S.pausedTotal += performance.now() - S.pausedAt; S.pausedAt = null; setBadge(); } }
function pickMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const list = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return list.find(m => MediaRecorder.isTypeSupported(m)) || '';
}
function setBadge() {
  const b = $('rec-badge');
  if (S.phase === 'idle') { b.textContent = 'READY'; b.className = 'badge idle'; return; }
  const paused = S.rec && S.rec.state === 'paused';
  b.className = 'badge ' + (paused ? 'paused' : 'rec');
  b.textContent = (paused ? 'PAUSED ' : 'REC ') + fmt(recMs() / 1000);
}

// ---------- shoot flow ----------
function renderDots() {
  const kept = new Set(S.takes.filter(t => !t.discarded).map(t => t.index));
  $('dots').innerHTML = S.questions.map((_, i) => `<i class="${kept.has(i) ? 'done' : ''} ${i === S.qi && S.phase !== 'done' ? 'cur' : ''}"></i>`).join('');
}
function setCue(list) { $('cues').innerHTML = list.map(c => `<span class="cue ${c.cls || ''}">${esc(c.t)}</span>`).join(''); }
function setStatus(t, cls = '') { const s = $('status'); s.textContent = t; s.className = 'status ' + cls; }

async function startShoot() {
  const mime = pickMime();
  if (mime === null) { camErr(new Error('MediaRecorder is not supported in this browser. Use Safari 14.1+ or current Chrome.')); $('cam-error-title').textContent = 'Recording not supported'; return; }
  S.mime = mime; S.chunks = []; S.takes = []; S.cur = null; S.qi = 0; S.result = null; S.askToken++;
  let rec;
  try { rec = new MediaRecorder(S.stream, Object.assign(mime ? { mimeType: mime } : {}, { videoBitsPerSecond: 5_000_000, audioBitsPerSecond: 128_000 })); }
  catch { rec = new MediaRecorder(S.stream); }
  S.rec = rec; S.mime = rec.mimeType || mime || 'video/webm';
  rec.ondataavailable = e => { if (e.data && e.data.size) S.chunks.push(e.data); };
  S.t0 = performance.now(); S.pausedAt = null; S.pausedTotal = 0; S.recordedAt = new Date().toISOString();
  rec.start(1000);
  $('ready').classList.add('hidden');
  S.phase = 'asking';
  wakeLock(true);
  clearInterval(S.timer); S.timer = setInterval(tick, 250);
  askQuestion(0);
}
async function askQuestion(i) {
  const token = ++S.askToken;
  stopRecog();
  S.qi = i; S.phase = 'asking'; S.cur = null; S.nudged = S.longed = false;
  const q = S.questions[i];
  $('qnum').textContent = `Question ${i + 1} of ${S.questions.length}`;
  $('qtext').textContent = q.q; $('qnote').textContent = q.note || '';
  $('live-caption').classList.add('hidden'); $('live-caption').textContent = '';
  setCue([]); renderDots();
  setStatus(opts.mute ? 'Read the question…' : '🎙 Director is asking…');
  $('btn-next').firstChild.textContent = 'Skip'; $('btn-next').lastElementChild.textContent = 'tap to start answer';
  pauseRec();
  await speak(q.q);
  if (token !== S.askToken || S.phase !== 'asking') return; // redo / finish interrupted
  resumeRec();
  const n = S.takes.filter(t => t.index === i).length + 1;
  S.cur = { index: i, take: n, q: q.q, note: q.note || '', start: r2(recMs()), end: null, discarded: false, transcript: '' };
  S.buf = ''; S.interim = '';
  S.phase = 'answering'; renderDots();
  $('btn-next').firstChild.textContent = i === S.questions.length - 1 ? 'Finish' : 'Next'; $('btn-next').lastElementChild.textContent = 'or swipe up';
  if (navigator.vibrate) navigator.vibrate(40);
  startRecog(); tick();
}
function closeTake(discarded) {
  if (!S.cur) return;
  S.cur.end = r2(recMs()); S.cur.discarded = !!discarded;
  S.cur.transcript = (S.buf + ' ' + S.interim).replace(/\s+/g, ' ').trim();
  S.takes.push(S.cur); S.cur = null; stopRecog();
}
function advance() {
  if (S.phase === 'asking') { if (S.speechCancel) S.speechCancel(); else { /* nothing speaking; askQuestion will continue */ } return; }
  if (S.phase !== 'answering') return;
  closeTake(false);
  if (S.qi + 1 < S.questions.length) askQuestion(S.qi + 1); else finishShoot();
}
function redo() {
  if (S.phase === 'answering') { closeTake(true); toast('Take discarded, asking again'); askQuestion(S.qi); }
  else if (S.phase === 'asking') {
    const last = S.takes[S.takes.length - 1];
    if (last && !last.discarded) { last.discarded = true; toast('Previous answer discarded'); if (S.speechCancel) { S.askToken++; S.speechCancel(); } askQuestion(last.index); }
    else { if (S.speechCancel) { S.askToken++; S.speechCancel(); } askQuestion(S.qi); }
  }
}
async function finishShoot() {
  if (S.phase === 'done' || S.phase === 'idle') return;
  S.askToken++; if (S.speechCancel) S.speechCancel();
  if (S.phase === 'answering') closeTake(false);
  S.phase = 'done'; stopRecog(); clearInterval(S.timer); wakeLock(false);
  const durationMs = recMs();
  setStatus('Wrapping up…');
  const rec = S.rec;
  await new Promise(res => { rec.onstop = res; try { rec.stop(); } catch { res(); } });
  await sleep(50);
  stopStream();
  const type = (S.mime || 'video/webm').split(';')[0];
  const ext = type.includes('mp4') ? 'mp4' : 'webm';
  const blob = new Blob(S.chunks, { type });
  const stamp = S.recordedAt.replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
  const base = `studio-director-${stamp}`;
  const markers = {
    recordedAt: S.recordedAt, mimeType: S.mime, videoFile: `${base}.${ext}`,
    durationSec: r2(durationMs), timeUnit: 'seconds from start of video file',
    pausedWhileAsking: !!opts.pause,
    questions: S.takes.slice().sort((a, b) => a.start - b.start).map(t => ({
      index: t.index, take: t.take, q: t.q, note: t.note, start: t.start, end: t.end, discarded: t.discarded, transcript: t.transcript,
    })),
  };
  S.result = { blob, markers, videoName: `${base}.${ext}`, markersName: `${base}.markers.json`, type };
  renderFinish();
  show('screen-finish');
}

// ---------- timer + live director ----------
function tick() {
  setBadge();
  if (S.phase !== 'answering' || !S.cur) return;
  const el = (recMs() - S.cur.start * 1000) / 1000;
  const over = el >= NUDGE_S;
  setStatus(`Your answer · ${fmt(el)}` + (over ? ' · wrap it up' : ''), over ? 'over' : '');
  if (el >= NUDGE_S && !S.nudged) { S.nudged = true; if (navigator.vibrate) navigator.vibrate([120, 60, 120]); }
  if (el >= LONG_S && !S.longed) { S.longed = true; if (navigator.vibrate) navigator.vibrate(300); }
  if (opts.live && S.recogOn) updateCues(el); else if (over) setCue([{ t: el >= LONG_S ? 'Too long — land the hook' : 'Good length — land it now', cls: 'warn' }]);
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
  if (!opts.live || !SR || S.recogOn) return;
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
function renderFinish() {
  const { blob, markers } = S.result;
  const v = $('result-video'); if (v.dataset.url) URL.revokeObjectURL(v.dataset.url);
  v.dataset.url = URL.createObjectURL(blob); v.src = v.dataset.url;
  const kept = markers.questions.filter(q => !q.discarded).length, disc = markers.questions.length - kept;
  const fmtLabel = S.result.type.includes('mp4') ? 'mp4' : 'webm';
  $('stats').innerHTML = [[fmt(markers.durationSec), 'length'], [kept, 'kept'], [disc, 'discarded'], [mb(blob.size), fmtLabel]]
    .map(([b, l]) => `<div class="stat"><b>${b}</b><span>${l}</span></div>`).join('');
  $('stats').style.gridTemplateColumns = 'repeat(4,1fr)';
  $('markers-text').value = JSON.stringify(markers, null, 2);
  $('finish-sub').textContent = `${kept} answer${kept === 1 ? '' : 's'} recorded. Now send it to Studio.`;
  const m = $('finish-msg'); m.classList.add('hidden');
  if (S.result.type.includes('webm')) finishMsg('Heads up: this browser recorded WebM, not MP4. Studio can read it fine.', false);
}
function finishMsg(t, bad) { const m = $('finish-msg'); m.textContent = t; m.className = 'inline-note' + (bad ? ' bad' : ''); }
function file(blob, name, type) { return new File([blob], name, { type }); }
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
const markersBlob = () => new Blob([JSON.stringify(S.result.markers, null, 2)], { type: 'application/json' });
async function shareBoth() {
  const r = S.result; if (!r) return;
  const vf = file(r.blob, r.videoName, r.type), mf = file(markersBlob(), r.markersName, 'application/json');
  const tries = [[vf, mf], [vf, file(markersBlob(), r.markersName.replace('.json', '.txt'), 'text/plain')], [vf]];
  if (!navigator.share || !navigator.canShare) { finishMsg('Sharing isn’t available in this browser. Use the download buttons, then attach both files in the Grok Bot app.', true); return; }
  for (const files of tries) {
    if (!navigator.canShare({ files })) continue;
    try {
      await navigator.share({ files, title: 'Studio Director shoot', text: 'Studio Director video + markers for Studio - Content' });
      S.result.sent = true; finishMsg(files.length === 2 ? 'Shared. Drop both files into your Studio - Content chat.' : 'Shared the video. Also tap “Share markers as text” and send that to Studio.', false); return;
    } catch (e) { if (e.name === 'AbortError') return; }
  }
  finishMsg('Your browser wouldn’t share those files. Use the download buttons instead.', true);
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {}
  const ta = $('markers-text'); ta.select(); try { return document.execCommand('copy'); } catch { return false; }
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

  $('rate').value = opts.rate; $('rate-val').textContent = opts.rate.toFixed(2) + '×';
  $('rate').oninput = e => { opts.rate = +e.target.value; $('rate-val').textContent = opts.rate.toFixed(2) + '×'; saveOpts(); };
  $('voice').onchange = e => { opts.voice = e.target.value; saveOpts(); };
  $('opt-mute').checked = opts.mute; $('opt-mute').onchange = e => { opts.mute = e.target.checked; saveOpts(); syncMute(); };
  $('opt-pause').checked = opts.pause; $('opt-pause').onchange = e => { opts.pause = e.target.checked; saveOpts(); };
  $('opt-live').checked = opts.live && !!SR;
  $('opt-live').onchange = e => { opts.live = e.target.checked; saveOpts(); $('live-warn').classList.toggle('hidden', !opts.live); };
  if (!SR) { $('opt-live').disabled = true; opts.live = false; $('live-note').textContent = '(not supported in this browser)'; }
  $('live-warn').classList.toggle('hidden', !opts.live);
  if (!hasTTS) { $('voice').innerHTML = '<option>Voice not supported — questions show as text</option>'; $('voice').disabled = true; $('rate').disabled = true; $('btn-test-voice').disabled = true; }
  $('btn-test-voice').onclick = () => speak('Hey James. What is the biggest mistake first-time buyers make?');

  $('btn-start').onclick = async () => {
    if (!useInput()) return;
    if (hasTTS) { try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch {} } // unlock audio inside the tap (iOS)
    show('screen-shoot'); S.phase = 'idle'; setBadge(); renderDots();
    $('qnum').textContent = `${S.questions.length} questions`; $('qtext').textContent = 'Get in frame'; $('qnote').textContent = ''; setStatus(''); setCue([]);
    await openCamera();
  };
  $('btn-flip').onclick = async () => { S.facing = S.facing === 'user' ? 'environment' : 'user'; await openCamera(); };
  $('btn-rec').onclick = startShoot;
  const back = () => { stopStream(); show('screen-setup'); };
  $('btn-back').onclick = back; $('btn-back2').onclick = back;
  $('btn-retry').onclick = openCamera;
  $('btn-next').onclick = advance; $('btn-redo').onclick = redo;
  $('btn-finish').onclick = () => { if (S.phase === 'idle') return; if (confirm('End the shoot now and keep what you have?')) finishShoot(); };
  $('btn-mute').onclick = () => { opts.mute = !opts.mute; $('opt-mute').checked = opts.mute; saveOpts(); syncMute(); if (opts.mute && S.speechCancel) S.speechCancel(); };

  // swipe up / left to advance
  let sx = 0, sy = 0, st = 0, track = false;
  const stage = $('stage');
  stage.addEventListener('touchstart', e => { track = !e.target.closest('button,.overlay'); const t = e.touches[0]; sx = t.clientX; sy = t.clientY; st = Date.now(); }, { passive: true });
  stage.addEventListener('touchend', e => {
    if (!track) return; const t = e.changedTouches[0]; const dx = t.clientX - sx, dy = t.clientY - sy;
    if (Date.now() - st < 800 && ((dy < -80 && Math.abs(dx) < 70) || (dx < -90 && Math.abs(dy) < 70))) advance();
  }, { passive: true });
  window.addEventListener('keydown', e => {
    if (!$('screen-shoot').classList.contains('active')) return;
    if (e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); advance(); } else if (e.key.toLowerCase() === 'r') redo();
  });

  $('btn-share').onclick = shareBoth;
  $('btn-dl-video').onclick = () => { if (S.result) { download(S.result.blob, S.result.videoName); S.result.sent = true; } };
  $('btn-dl-markers').onclick = () => S.result && download(markersBlob(), S.result.markersName);
  $('btn-copy').onclick = async () => finishMsg((await copyText($('markers-text').value)) ? 'Markers copied. Paste them into the Studio chat.' : 'Couldn’t copy — open “Markers JSON” below and copy by hand.', false);
  $('btn-share-text').onclick = async () => {
    if (!navigator.share) return finishMsg('Sharing isn’t available here — use Copy markers text.', true);
    try { await navigator.share({ title: 'Studio Director markers', text: $('markers-text').value }); } catch (e) { if (e.name !== 'AbortError') finishMsg('Couldn’t share text — use Copy markers text.', true); }
  };
  $('btn-again').onclick = async () => { show('screen-shoot'); S.phase = 'idle'; setBadge(); renderDots(); $('qnum').textContent = `${S.questions.length} questions`; $('qtext').textContent = 'Get in frame'; $('qnote').textContent = ''; setStatus(''); setCue([]); await openCamera(); };
  $('btn-new').onclick = () => show('screen-setup');

  window.addEventListener('beforeunload', e => { if (S.phase === 'asking' || S.phase === 'answering' || (S.result && !S.result.sent)) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.wake === null && (S.phase === 'asking' || S.phase === 'answering')) wakeLock(true); });
}
function syncMute() { $('btn-mute').textContent = opts.mute ? '🔇' : '🔊'; }

function init() {
  bind(); syncMute();
  if (hasTTS) { refreshVoices(); speechSynthesis.onvoiceschanged = refreshVoices; setTimeout(refreshVoices, 600); }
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
