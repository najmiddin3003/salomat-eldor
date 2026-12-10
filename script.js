'use strict';

/* ====== SOZLAMALAR ====== */
const DEFAULT_DOCTORS = [
  { id: 'd1', name: 'Dr. Karimov A.',   dept: 'Terapevt',   room: '101-xona', prefix: 'T' },
  { id: 'd2', name: 'Dr. Yusupova N.',  dept: 'Pediatr',    room: '102-xona', prefix: 'P' },
  { id: 'd3', name: 'Dr. Rahimov B.',   dept: 'Kardiolog',  room: '205-xona', prefix: 'K' },
  { id: 'd4', name: 'Dr. Tursunova D.', dept: 'Nevrolog',   room: '208-xona', prefix: 'N' },
  { id: 'd5', name: 'Dr. Ergashev S.',  dept: 'Lor',        room: '110-xona', prefix: 'L' }
];
let DOCTORS = DEFAULT_DOCTORS;
const DEFAULT_MINUTES = 10;        // o'rtacha qabul vaqti (daqiqa)
const STORAGE_KEY = 'shifoxona-navbat-v1';
const STATUS = {
  waiting: 'Kutmoqda', called: 'Chaqirildi', done: 'Qabul qilindi',
  skipped: "O'tkazib yuborildi", cancelled: 'Bekor qilindi'
};
const PRIORITY = ['Oddiy', 'Imtiyozli', 'Shoshilinch'];

/* ====== YORDAMCHI ====== */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const docById = id => DOCTORS.find(d => d.id === id) || { id, name: "O'chirilgan shifokor", dept: '', room: '', prefix: '?' };
const pad = n => String(n).padStart(2, '0');
// Hamma vaqt O'zbekiston vaqtida (UTC+5, yozgi vaqt yo'q) ko'rsatiladi: kompyuter soati boshqa mintaqada bo'lsa ham.
// uzDate() qaytargan sana faqat getUTC... usullari bilan o'qiladi.
const UZ_OFFSET = 5 * 3600000;
const uzDate = (ts = Date.now()) => new Date(+ts + UZ_OFFSET);
const fmtTime = ts => { const d = uzDate(ts); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
const fmtDateTime = ts => { const d = uzDate(ts); return pad(d.getUTCDate()) + '.' + pad(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear() + ', ' + fmtTime(ts); };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
// O'zbekiston bo'yicha bugungi sana: yangi kun Toshkent vaqti bilan yarim tunda boshlanadi
function today() { const d = uzDate(); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
const boardActive = () => $('#board').classList.contains('active');

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ====== HOLAT ====== */
let auth = (() => { try { return JSON.parse(sessionStorage.getItem('shifoxona-auth')) || {}; } catch (e) { return {}; } })();
let online = false, serverVer = -1;
let state = null;
let ops = [];          // serverga hali yetib bormagan amallar: to'qnashuvda yangi ma'lumot ustiga qayta qo'llanadi
const isGuest = () => online && !auth.token;   // kirishsiz tablo: server qisqartirilgan ma'lumot beradi, u saqlanmaydi

// Yangi kun yoki tozalash: navbatlar o'chadi, shifokorlar ro'yxati va tablo xabari qoladi
function emptyState(prev) {
  return { tickets: [], counters: {}, calls: [], breaks: {}, day: today(),
    doctors: prev ? prev.doctors : undefined, notice: prev ? prev.notice : undefined };
}
// Ma'lumot faqat serverda (MongoDB) saqlanadi: brauzerda bemorlar ma'lumoti qolmaydi, holat shu oynaning xotirasida turadi
function load() { return state || emptyState(); }
function writeLocal() { /* brauzerga yozilmaydi */ }
// Eski versiya brauzerda qoldirgan ma'lumotlar o'chiriladi
try { ['shifoxona-navbat-v1', 'shifoxona-bemorlar', 'shifoxona-malumot'].forEach(k => localStorage.removeItem(k)); } catch (e) { /* e'tiborsiz */ }
const OFFLINE_MSG = "Serverga ulanib bo'lmadi. Ulanish tiklanishi bilan sahifa o'zi yangilanadi.";
function save() { writeLocal(); push(); }
function withOps(s) { ops.forEach(fn => fn(s)); return s; }
// Har bir o'zgartirishdan oldin eng so'nggi ma'lumot olinadi (boshqa oynada o'zgargan bo'lishi mumkin)
function fresh() {
  state = withOps(load());
  if (state.day !== today()) { state = emptyState(state); save(); }
  applyDoctors();
}
// Amal = holatni o'zgartiruvchi funksiya. U qayta qo'llansa ham natija o'zgarmasligi kerak.
function commit(fn) {
  fresh();
  fn(state);
  if (online && auth.token) ops.push(fn);
  save();
}
// Serverdan kelgan holatni qabul qilish: hali yuborilmagan amallar uning ustiga qo'yiladi
function adopt(s) {
  state = s && Array.isArray(s.tickets) ? s : emptyState(state);
  if (state.day !== today()) state = emptyState(state);
  withOps(state);
  writeLocal();
  applyDoctors();
}

state = load();
if (state.day !== today()) state = emptyState(state);
let lastCalled = {};               // tablo miltillashi uchun
const heard = new Set();           // e'lon qilingan chaqiruvlar
function markHeard() { (state.calls || []).forEach(c => heard.add(c.id)); }
markHeard();
let soundOn = true;
try { soundOn = localStorage.getItem('shifoxona-sound') !== '0'; } catch (e) { /* ovoz yoqilgan */ }

/* ====== OVOZ (faqat o'zbek tilida) ======
   Chaqiruv qaysi ovoz bilan aytiladi (birinchi mavjudi):
   1) Admin yozib olgan yoki yuklagan o'zbekcha ovozlar: internetsiz ishlaydi, eng aniq yo'l;
   2) Serverdagi Microsoft Azure "Madina" o'zbekcha ovozi (server AZURE_TTS_KEY bilan ishga tushirilgan bo'lsa);
   3) Brauzerning o'zbekcha ovozi (masalan, Microsoft Edge'dagi "Madina Online").
   Boshqa tildagi ovoz ishlatilmaydi: o'zbekcha ovoz bo'lmasa, faqat signal chalinadi va ogohlantirish chiqadi. */
const REPEAT = 2;                                   // chaqiruv necha marta takrorlanadi
const PAUSE = { '~': 0.15, '|': 0.5, '||': 1.2 };   // ovoz bo'laklari orasidagi pauza (soniya)

// Bitta AudioContext ishlatiladi (har safar yangisi ochilsa, brauzer ma'lum sondan keyin ovozni to'xtatadi)
let actx = null;
function audioCtx() {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
  } catch (e) { /* ovoz yo'q */ }
  return actx;
}
// Brauzer ovozga faqat foydalanuvchi sahifani bosgandan keyin ruxsat beradi
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => audioCtx()));
// "Ding-dong" signali
function beep() {
  if (!soundOn) return;
  const ctx = audioCtx();
  if (!ctx) return;
  try {
    const t0 = ctx.currentTime + .02;
    [659.25, 523.25].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = t0 + i * .45;
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.3, t + .02); g.gain.exponentialRampToValueAtTime(.001, t + .9);
      o.start(t); o.stop(t + .95);
    });
  } catch (e) { /* ovoz ishlamasa ham muammo yo'q */ }
}

/* --- O'zbekcha matn --- */
const UZ_ONES = ['', 'bir', 'ikki', 'uch', "to'rt", 'besh', 'olti', 'yetti', 'sakkiz', "to'qqiz"];
const UZ_TENS = ['', "o'n", 'yigirma', "o'ttiz", 'qirq', 'ellik', 'oltmish', 'yetmish', 'sakson', "to'qson"];
// Harflar o'zbek alifbosidagi nomi bilan aytiladi
const UZ_LETTERS = { A: 'A', B: 'Be', C: 'Se', D: 'De', E: 'E', F: 'Ef', G: 'Ge', H: 'Ha', I: 'I', J: 'Je', K: 'Ka', L: 'El', M: 'Em',
  N: 'En', O: 'O', P: 'Pe', Q: 'Qa', R: 'Er', S: 'Es', T: 'Te', U: 'U', V: 'Ve', W: 'Dubl-ve', X: 'Xa', Y: 'Ye', Z: 'Ze' };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
// 115 -> "bir yuz o'n besh" (aniq eshitilishi uchun yuzliklar doim to'liq aytiladi)
function uzNum(n) {
  n = Number(n);
  if (!Number.isFinite(n)) return '';
  if (n === 0) return 'nol';
  if (n >= 1000 || n < 0) return String(n);
  const h = Math.floor(n / 100), t = Math.floor(n % 100 / 10), o = n % 10;
  return [h ? UZ_ONES[h] + ' yuz' : '', UZ_TENS[t], UZ_ONES[o]].filter(Boolean).join(' ');
}
// 101 -> "bir yuz birinchi", 205 -> "ikki yuz beshinchi", 110 -> "bir yuz o'ninchi"
function uzOrdinal(n) { const w = uzNum(n); return w + (/[aeiou]$/.test(w) ? 'nchi' : 'inchi'); }
const dative = w => w + (/k$/i.test(w) ? 'ka' : /q$/i.test(w) ? 'qa' : 'ga');
function splitNumber(number) {
  const s = String(number), i = s.lastIndexOf('-');
  return { letters: i < 0 ? '' : s.slice(0, i), num: parseInt(s.slice(i + 1), 10) };
}
// "101-xona" -> "Bir yuz birinchi xonaga marhamat qiling."   "Rentgen" -> "Rentgenga marhamat qiling."
function roomPhrase(room) {
  room = String(room || '').trim();
  const m = room.match(/\d+/);
  if (m && +m[0] > 0 && +m[0] < 1000) return cap(uzOrdinal(+m[0])) + ' xonaga marhamat qiling.';
  return room ? cap(dative(room)) + ' marhamat qiling.' : 'Xonaga marhamat qiling.';
}
// ["Navbat raqami: Te, o'n besh.", "Bir yuz birinchi xonaga marhamat qiling."]
function callParts(t, doc) {
  const { letters, num } = splitNumber(t.number);
  const said = [...letters].map(c => UZ_LETTERS[c] || c).join(', ');
  return ['Navbat raqami: ' + (said ? said + ', ' : '') + (num > 0 ? uzNum(num) : t.number) + '.', roomPhrase(doc.room)];
}
// Rasmiy imlo (oʻ, gʻ): sun'iy ovoz so'zni to'g'ri o'qishi uchun
const toUzSpelling = s => s.replace(/([oOgG])['‘’`]/g, '$1ʻ');

/* --- Yozib olingan ovozlar --- */
let clipVer = {}, azure = false, yandexOn = false;
function roomKey(room) {
  const s = String(room || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  let h = 0;
  for (const c of String(room || '')) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return 'xona-' + (s || h.toString(36));
}
function numberKeys(n) {
  const h = Math.floor(n / 100), t = Math.floor(n % 100 / 10), o = n % 10, k = [];
  if (h) k.push('son-' + h, 'son-100');
  if (t) k.push('son-' + t * 10);
  if (o) k.push('son-' + o);
  return k;
}
// Yozib olinishi kerak bo'lgan barcha so'z va iboralar
function clipSpecs() {
  const specs = [{ key: 'intro', text: 'Navbat raqami', group: 'Boshlanishi' }];
  const letters = [...new Set(DOCTORS.map(d => String(d.prefix)).join(''))].filter(c => /^[A-Z]$/.test(c)).sort();
  letters.forEach(c => specs.push({ key: 'harf-' + c.toLowerCase(), text: UZ_LETTERS[c], group: 'Talon harfi "' + c + '"' }));
  for (let i = 1; i <= 9; i++) specs.push({ key: 'son-' + i, text: UZ_ONES[i], group: 'Son: ' + i });
  for (let i = 1; i <= 9; i++) specs.push({ key: 'son-' + i * 10, text: UZ_TENS[i], group: 'Son: ' + i * 10 });
  specs.push({ key: 'son-100', text: 'yuz', group: "Son: 100 (\"bir yuz\", \"ikki yuz\" uchun)" });
  const rooms = {};
  DOCTORS.forEach(d => { const k = roomKey(d.room); (rooms[k] = rooms[k] || { room: d.room, who: [] }).who.push(d.name); });
  Object.keys(rooms).forEach(k => specs.push({ key: k, text: roomPhrase(rooms[k].room), group: 'Xona: ' + rooms[k].room + ' (' + rooms[k].who.join(', ') + ')' }));
  return specs;
}
// Shu chaqiruv uchun kerakli barcha ovozlar yozilgan bo'lsa, ularning ro'yxati
function clipKeysFor(t, doc) {
  if (!online) return null;
  const { letters, num } = splitNumber(t.number);
  if (!(num > 0 && num < 1000) || ![...letters].every(c => /^[A-Z]$/.test(c))) return null;
  const keys = ['intro', '~'].concat([...letters].map(c => 'harf-' + c.toLowerCase()), ['~'], numberKeys(num), ['|', roomKey(doc.room)]);
  return keys.every(k => PAUSE[k] != null || clipVer[k]) ? keys : null;
}
async function loadClips() {
  if (!online) return;
  try {
    const j = await (await fetch('/api/clips', { cache: 'no-store' })).json();
    clipVer = j.clips || {}; azure = !!j.azure; yandexOn = !!j.yandex;
  } catch (e) { /* server javob bermadi */ }
  renderVoice();
}
function decode(buf) {
  const ctx = audioCtx();
  if (!ctx) return Promise.reject(new Error('Brauzer ovozni qo\'llamaydi'));
  return new Promise((ok, no) => ctx.decodeAudioData(buf, ok, no));
}
const getAudio = url => fetch(url).then(r => { if (!r.ok) throw new Error('Ovoz topilmadi'); return r.arrayBuffer(); }).then(decode);
const clipCache = {};
function fetchClip(k) {
  const url = '/api/clips/' + k + '?v=' + clipVer[k];
  if (!clipCache[url]) clipCache[url] = getAudio(url).catch(e => { delete clipCache[url]; throw e; });
  return clipCache[url];
}
const fetchTts = text => getAudio('/api/tts?text=' + encodeURIComponent(toUzSpelling(text)));
const repeat = seq => { let out = []; for (let i = 0; i < REPEAT; i++) out = out.concat(i ? ['||'] : [], seq); return out; };
// Ovoz bo'laklarini ketma-ket, uzilishsiz chaladi
async function playSeq(items, source) {
  const ctx = audioCtx(), got = {};
  const bufs = await Promise.all(items.map(k => PAUSE[k] != null ? null : (got[k] = got[k] || source(k))));
  let t = ctx.currentTime + .05;
  items.forEach((k, i) => {
    if (PAUSE[k] != null) { t += PAUSE[k]; return; }
    const s = ctx.createBufferSource();
    s.buffer = bufs[i]; s.connect(ctx.destination); s.start(t);
    t += bufs[i].duration + .04;
  });
  window.__lastPlayed = items;   // sinov uchun
  await new Promise(ok => setTimeout(ok, (t - ctx.currentTime) * 1000 + 150));
}
function uzVoice() {
  if (!('speechSynthesis' in window)) return null;
  const vs = speechSynthesis.getVoices().filter(v => /^uz([-_]|$)/i.test(v.lang));
  const fem = v => /madina|female|ayol/i.test(v.name) ? 1 : 0;
  return vs.sort((a, b) => fem(b) - fem(a))[0] || null;
}
function browserSpeak(text, v, done) {
  speechSynthesis.cancel();
  for (let i = 0; i < REPEAT; i++) {
    const u = new SpeechSynthesisUtterance(toUzSpelling(text));
    u.voice = v; u.lang = v.lang; u.rate = .9;
    if (i === REPEAT - 1) u.onend = u.onerror = done;
    speechSynthesis.speak(u);
  }
}
function voiceSource() {
  const d = DOCTORS[0];
  if (clipKeysFor({ number: d.prefix + '-115' }, d)) return { id: 'clips', label: "Yozib olingan o'zbekcha ovoz (internetsiz ishlaydi)" };
  if (online && azure) return { id: 'azure', label: "Microsoft Azure — o'zbekcha \"Madina\" ovozi" };
  const v = uzVoice();
  if (v) return { id: 'browser', label: "Brauzerning o'zbekcha ovozi: " + v.name };
  return null;
}
let warnedAt = 0;
function warnNoVoice() {
  if (Date.now() - warnedAt < 300000) return;
  warnedAt = Date.now();
  toast("O'zbekcha ovoz sozlanmagan: Admin → «Chaqiruv ovozi» bo'limida ovozlarni yozib oling");
}
// Bitta chaqiruvni o'zbek tilida aytadi (REPEAT marta)
async function speakCall(t, doc, done) {
  let over = false;
  const finish = () => { if (!over) { over = true; clearTimeout(timer); if (done) done(); } };
  const timer = setTimeout(finish, 30000);    // nimadir osilib qolsa ham navbatdagi e'lon to'xtamaydi
  if (!soundOn) return finish();
  const parts = callParts(t, doc), keys = clipKeysFor(t, doc);
  if (keys) {
    try { await playSeq(repeat(keys), fetchClip); return finish(); } catch (e) { /* keyingi manba */ }
  }
  if (online && azure) {
    try { await playSeq(repeat([parts[0], '|', parts[1]]), fetchTts); return finish(); } catch (e) { /* internet yo'q: keyingi manba */ }
  }
  const v = uzVoice();
  if (v) return browserSpeak(parts.join(' '), v, finish);
  warnNoVoice();
  finish();
}
// Bir vaqtda bir nechta chaqiruv bo'lsa, ular ustma-ust emas, navbat bilan aytiladi
const sayQueue = [];
let saying = false;
function queueCall(t, doc) {
  if (!soundOn) return;
  sayQueue.push([t, doc]);
  if (!saying) nextSay();
}
function nextSay() {
  const item = sayQueue.shift();
  saying = !!item;
  if (!item) return;
  beep();
  setTimeout(() => speakCall(item[0], item[1], nextSay), 1000);   // signal tugagach gapiradi
}
function testVoice() {
  if (!soundOn) { toast("Ovoz o'chirilgan. Avval yoqing."); return; }
  const src = voiceSource(), d = DOCTORS[0];
  toast(src ? 'Ovoz: ' + src.label : "O'zbekcha ovoz topilmadi — Admin → «Chaqiruv ovozi»");
  queueCall({ number: d.prefix + '-115' }, d);
}

/* --- Admin: ovozlarni yozib olish --- */
let rec = null, recKey = null, recTimer = null, fileKey = null;
function renderVoice() {
  const box = $('#voiceStatus');
  if (!box) return;
  const src = voiceSource(), specs = clipSpecs(), ready = specs.filter(s => clipVer[s.key]).length;
  box.className = 'voice-status' + (src ? '' : ' bad');
  $('#autoClips').hidden = !online || !isAdminRole();
  $('#btnAutoMissing').disabled = $('#btnAutoAll').disabled = !yandexOn || !!autoBusy;
  box.innerHTML = (src ? 'Hozirgi ovoz: <b>' + esc(src.label) + '</b>' : "<b>O'zbekcha ovoz yo'q.</b> Quyidagi ovozlarni yozib oling (yoki tablo uchun Microsoft Edge brauzeridan foydalaning).")
    + '<br>Yozib olingan: <b>' + ready + ' / ' + specs.length + '</b>'
    + (online ? '' : "<br>Ovoz yozish uchun dasturni server orqali oching (node server.js).")
    + (online && !yandexOn ? "<br>Avtomatik yaratish uchun Admin → «Yandex ovozi» bo'limida API kalitni kiriting." : '')
    + (autoBusy ? '<br><b>' + esc(autoBusy) + '</b>' : '');
  $('#clipRows').innerHTML = specs.map(s => {
    const has = !!clipVer[s.key], now = recKey === s.key;
    return `<tr>
      <td><b>${esc(s.text)}</b><small>${esc(s.group)}</small></td>
      <td>${has ? '<span class="badge b-done">Tayyor</span>' : '<span class="badge b-waiting">Yozilmagan</span>'}</td>
      <td class="clipbtns">
        <button class="btn sm${now ? ' rec' : ''}" type="button" data-rec="${s.key}"${online ? '' : ' disabled'}>${now ? "To'xtatish" : 'Yozish'}</button>
        <button class="btn sm" type="button" data-play="${s.key}"${has ? '' : ' disabled'}>Eshitish</button>
        <button class="btn sm" type="button" data-file="${s.key}"${online ? '' : ' disabled'}>Fayl</button>
        <button class="btn sm warn" type="button" data-del="${s.key}"${has ? '' : ' disabled'}>O'chirish</button>
      </td></tr>`;
  }).join('');
}
async function toggleRec(key) {
  if (rec) { rec.stop(); return; }
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    toast("Mikrofon faqat server kompyuterining o'zida (http://localhost:3000) ishlaydi. Bu yerda «Fayl» tugmasidan foydalaning.");
    return;
  }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
  catch (e) { toast('Mikrofonga ruxsat berilmadi'); return; }
  const chunks = [], r = new MediaRecorder(stream);
  rec = r; recKey = key;
  r.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  r.onstop = async () => {
    clearTimeout(recTimer);
    stream.getTracks().forEach(tr => tr.stop());
    rec = null; recKey = null; renderVoice();
    try { await saveClip(key, await new Blob(chunks).arrayBuffer()); }
    catch (e) { toast(e.message || "Ovozni saqlab bo'lmadi"); }
  };
  r.start();
  recTimer = setTimeout(() => { if (r.state === 'recording') r.stop(); }, 8000);   // 8 soniyadan keyin o'zi to'xtaydi
  renderVoice();
}
// Ovozni tayyorlash: bitta kanal, 24 kHz, boshidagi va oxiridagi jimlik kesiladi, balandligi tenglashtiriladi
async function prepareClip(buf) {
  const rate = 24000, len = Math.max(1, Math.ceil(buf.duration * rate));
  const off = new OfflineAudioContext(1, len, rate), s = off.createBufferSource();
  s.buffer = buf; s.connect(off.destination); s.start();
  const d = (await off.startRendering()).getChannelData(0);
  let peak = 0;
  for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
  if (peak < .02) throw new Error("Ovoz eshitilmadi. Mikrofonni tekshirib, qayta yozing.");
  const thr = peak * .08;
  let a = 0, b = d.length - 1;
  while (a < b && Math.abs(d[a]) < thr) a++;
  while (b > a && Math.abs(d[b]) < thr) b--;
  a = Math.max(0, a - Math.round(rate * .04)); b = Math.min(d.length, b + Math.round(rate * .12));
  const out = d.slice(a, b), gain = .9 / peak, fade = Math.round(rate * .01);
  for (let i = 0; i < out.length; i++) out[i] *= gain * Math.min(1, i / fade, (out.length - 1 - i) / fade);
  return { data: out, rate };
}
function toWav({ data, rate }) {
  const b = new ArrayBuffer(44 + data.length * 2), v = new DataView(b);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + data.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, data.length * 2, true);
  for (let i = 0; i < data.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, data[i])) * 0x7fff, true);
  return new Uint8Array(b);
}
function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
async function saveClip(key, raw) {
  let buf;
  try { buf = await decode(raw); } catch (e) { throw new Error("Bu ovoz faylini o'qib bo'lmadi (mp3, wav, ogg yoki m4a bo'lsin)"); }
  const wav = toWav(await prepareClip(buf));
  const r = await fetch('/api/clips/' + key, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth.token }, body: JSON.stringify({ data: toBase64(wav) }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  clipVer = j.clips || clipVer;
  renderVoice();
  toast('Saqlandi. Tekshirish uchun eshiting.');
  playSeq([key], fetchClip).catch(() => {});
}
async function deleteClip(key) {
  const r = await fetch('/api/clips/' + key, { method: 'DELETE', headers: { Authorization: 'Bearer ' + auth.token } });
  const j = await r.json();
  if (!r.ok) { toast(j.error); return; }
  clipVer = j.clips || {};
  renderVoice();
}
// Yandex ovozi bilan avtomatik yaratish: overwrite=false - faqat yetishmaganlari, true - hammasi qaytadan
let autoBusy = '';
async function autoClips(overwrite, quiet) {
  if (!online || !yandexOn || !isAdminRole() || autoBusy) return;
  const items = clipSpecs().filter(s => overwrite || !clipVer[s.key]).map(s => ({ key: s.key, text: s.text }));
  if (!items.length) { if (!quiet) toast("Hamma ovozlar allaqachon bor"); return; }
  autoBusy = `Yandex ovozida yaratilmoqda: ${items.length} ta... (har biri 1-2 soniya)`;
  renderVoice();
  try {
    const j = await api('/api/clips/auto', { method: 'POST', body: JSON.stringify({ items, overwrite }) });
    clipVer = j.clips || clipVer;
    toast(j.made + ' ta ovoz Yandex ovozida yaratildi' + (j.errors.length ? '. Xato: ' + j.errors.join('; ') : ''));
  } catch (e) { toast(e.message); }
  finally { autoBusy = ''; renderVoice(); }
}
function updateUnlock() {
  $('#btnUnlock').hidden = !soundOn || !!(actx && actx.state === 'running');
}

/* ====== NAVBAT MANTIG'I ====== */
function avgMinutes(doctorId) {
  const done = state.tickets.filter(t => t.doctorId === doctorId && t.status === 'done' && t.calledAt && t.doneAt);
  if (!done.length) return DEFAULT_MINUTES;
  const sum = done.reduce((a, t) => a + (t.doneAt - t.calledAt), 0);
  return Math.max(3, Math.round(sum / done.length / 60000));
}
// Kutayotganlar: avval shoshilinch, keyin imtiyozli, keyin vaqt bo'yicha
function waitingFor(doctorId) {
  return state.tickets
    .filter(t => t.doctorId === doctorId && t.status === 'waiting')
    .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
}
function currentFor(doctorId) {
  return state.tickets.find(t => t.doctorId === doctorId && t.status === 'called');
}
function addCall(s, call) {
  s.calls = s.calls || [];
  if (!s.calls.some(c => c.id === call.id)) s.calls = s.calls.concat(call).slice(-30);
}
/* ====== KASSA ====== */
const PAY = { naqd: 'Naqd', karta: 'Karta', click: 'Click', payme: 'Payme' };
// To'lov summasi: shifokorning qabul narxi; narx kiritilmagan bo'lsa, summa so'raladi
function payFor(doctorId, method) {
  if (!method) return null;
  let sum = +docById(doctorId).price || 0;
  if (!sum) {
    const v = prompt("Bu shifokorga qabul narxi kiritilmagan. To'lov summasini yozing (so'm):", '');
    if (v == null) return undefined;
    sum = Math.round(+String(v).replace(/[^\d]/g, ''));
    if (!(sum > 0)) { toast("Summa noto'g'ri"); return undefined; }
  }
  return { sum, method, at: Date.now(), by: auth.login || '' };
}
function setPay(id, pay) {
  commit(s => { const t = s.tickets.find(x => x.id === id); if (t) { if (pay) t.pay = pay; else delete t.pay; } });
}
function addTicket(name, phone, doctorId, priority, pay) {
  const id = uid();
  const base = Object.assign({ id, name, phone, doctorId, priority, status: 'waiting', createdAt: Date.now(), calledAt: null, doneAt: null }, pay ? { pay } : {});
  commit(s => {
    if (s.tickets.some(x => x.id === id)) return;
    s.counters = s.counters || {};
    s.counters[doctorId] = (s.counters[doctorId] || 0) + 1;
    s.tickets.push(Object.assign({}, base, { number: docById(doctorId).prefix + '-' + String(s.counters[doctorId]).padStart(3, '0') }));
  });
  return state.tickets.find(x => x.id === id);
}
// Holat faqat kutilgan holatdan o'zgaradi (masalan, chaqirilgan bemorni registratura bekor qila olmaydi)
function setStatus(id, status, from) {
  const at = Date.now();
  commit(s => {
    const t = s.tickets.find(x => x.id === id);
    if (!t || t.status !== from) return;
    t.status = status;
    if (status === 'done') t.doneAt = at;
  });
}
function restoreTicket(id) {
  const at = Date.now();
  commit(s => {
    const t = s.tickets.find(x => x.id === id);
    if (t && t.status === 'skipped') { t.status = 'waiting'; t.createdAt = at; }
  });
}
// Chaqiruv umumiy ro'yxatga yoziladi, tablo uni o'qib ovoz chiqaradi
function markCall(t) {
  const call = { id: uid(), doctorId: t.doctorId, ticketId: t.id };
  commit(s => addCall(s, call));
  checkCall();
}
function checkCall() {
  (state.calls || []).forEach(c => {
    if (heard.has(c.id)) return;
    heard.add(c.id);
    const t = state.tickets.find(x => x.id === c.ticketId);
    if (!t) return;
    lastCalled[c.doctorId] = { id: t.id, until: Date.now() + 4000 };
    queueCall(t, docById(c.doctorId));
  });
}
function callNext(doctorId) {
  fresh();
  if ((state.breaks || {})[doctorId]) { toast('Shifokor tanaffusda. Avval tanaffusni tugating.'); return; }
  const cur = currentFor(doctorId), next = waitingFor(doctorId)[0];
  if (!cur && !next) { renderAll(); toast("Kutayotgan bemor yo'q"); return; }
  const at = Date.now(), call = next && { id: uid(), doctorId, ticketId: next.id };
  // Joriy bemorni yakunlash va keyingisini chaqirish bitta amal: serverga bir marta yuboriladi
  commit(s => {
    const c = cur && s.tickets.find(x => x.id === cur.id);
    if (c && c.status === 'called') { c.status = 'done'; c.doneAt = at; }
    const n = next && s.tickets.find(x => x.id === next.id);
    if (n && n.status === 'waiting') { n.status = 'called'; n.calledAt = at; addCall(s, call); }
  });
  if (next) checkCall();
  renderAll();
  toast(next ? next.number + ' chaqirildi' : "Kutayotgan bemor yo'q");
}

/* ====== RENDER: UMUMIY ====== */
function renderAll() {
  renderStats();
  renderTable();
  renderDoctorPanel();
  renderMisc();
  renderBoard();
  renderTicketBox();
}

function renderStats() {
  const w = state.tickets.filter(t => t.status === 'waiting').length;
  const c = state.tickets.filter(t => t.status === 'called').length;
  const d = state.tickets.filter(t => t.status === 'done').length;
  const x = state.tickets.filter(t => t.status === 'cancelled' || t.status === 'skipped').length;
  $('#stats').innerHTML = `
    <div class="stat"><b>${w}</b><span>Kutmoqda</span></div>
    <div class="stat s2"><b>${c}</b><span>Hozir qabulda</span></div>
    <div class="stat s3"><b>${d}</b><span>Qabul qilingan</span></div>
    <div class="stat s4"><b>${x}</b><span>Bekor / o'tkazilgan</span></div>`;
}

/* ====== RENDER: RO'YXAT ====== */
const tagHtml = t => t.priority ? `<span class="tag p${esc(t.priority)}">${esc(PRIORITY[t.priority])}</span>` : '';
function renderTable() {
  const q = $('#search').value.trim().toLowerCase();
  const fd = $('#filterDoctor').value;
  const fs = $('#filterStatus').value;
  const rows = state.tickets
    .filter(t => (fd === 'all' || t.doctorId === fd) && (fs === 'all' || t.status === fs))
    .filter(t => !q || [t.name, t.phone, t.number].some(v => String(v || '').toLowerCase().includes(q)))
    .sort((a, b) => b.createdAt - a.createdAt);
  const body = $('#tbody');
  if (!rows.length) {
    const msg = state.tickets.length ? "Qidiruv yoki filtr bo'yicha hech narsa topilmadi." : "Hozircha navbatlar yo'q. Formadan bemor qo'shing.";
    body.innerHTML = `<tr><td colspan="7" class="empty">${msg}</td></tr>`;
    return;
  }
  body.innerHTML = rows.map(t => {
    const doc = docById(t.doctorId);
    const cancel = t.status === 'waiting'
      ? `<button class="btn sm warn" type="button" data-cancel="${esc(t.id)}">Bekor qilish</button>`
      : t.status === 'skipped'
      ? `<button class="btn sm" type="button" data-restore="${esc(t.id)}">Navbatga qaytarish</button>` : '';
    return `<tr>
      <td data-label="Raqam"><b>${esc(t.number)}</b></td>
      <td data-label="Bemor"><span>${esc(t.name)}${tagHtml(t)}${t.src === 'telegram' ? '<span class="tag tg">Telegram</span>' : ''}<small>${esc(t.phone)}</small></span></td>
      <td data-label="Shifokor"><span>${esc(doc.name)}<small>${esc(doc.dept)}, ${esc(doc.room)}</small></span></td>
      <td data-label="Vaqt">${fmtTime(t.createdAt)}</td>
      <td data-label="Holat"><span class="badge b-${esc(t.status)}">${esc(STATUS[t.status] || t.status)}</span></td>
      <td data-label="To'lov">${t.pay ? `<span class="paid">${esc(fmtMoney(t.pay.sum) || "0 so'm")}<small>${esc(PAY[t.pay.method] || t.pay.method)}
        <button class="linkbtn" type="button" data-unpay="${esc(t.id)}" title="To'lovni bekor qilish">bekor</button></small></span>`
        : t.status === 'cancelled' ? '—' : `<select class="paysel" data-pay="${esc(t.id)}" aria-label="To'lov usuli"><option value="">To'lanmagan</option>
        ${Object.keys(PAY).map(k => `<option value="${k}">${PAY[k]}</option>`).join('')}</select>`}</td>
      <td>${cancel}</td></tr>`;
  }).join('');
}

/* ====== RENDER: SHIFOKOR PANELI ====== */
function renderDoctorPanel() {
  const id = $('#docSelect').value;
  const cur = currentFor(id);
  const list = waitingFor(id);
  const onBreak = !!(state.breaks || {})[id];
  $('#current').innerHTML = cur
    ? `<p>Hozir qabulda</p><div class="num">${esc(cur.number)}</div><p><b>${esc(cur.name)}</b></p><p>${esc(cur.phone)}</p>`
      + (cur.pay ? `<p class="payok">To'langan: ${esc(fmtMoney(cur.pay.sum) || "0 so'm")} (${esc(PAY[cur.pay.method] || '')})</p>` : `<p class="paywarn">To'lov qilinmagan</p>`)
    : `<p>Hozir qabulda hech kim yo'q</p><div class="num">&mdash;</div><p>"Keyingisini chaqirish" tugmasini bosing</p>`;
  $('#btnDone').disabled = !cur;
  $('#btnSkip').disabled = !cur;
  $('#btnRecall').disabled = !cur;
  $('#btnNext').disabled = onBreak || (!cur && !list.length);
  $('#btnBreak').textContent = onBreak ? 'Tanaffusni tugatish' : 'Tanaffusga chiqish';
  const avg = avgMinutes(id);
  $('#waitlist').innerHTML = list.length
    ? list.map((t, i) => `<li><span><b>${esc(t.number)}</b>${esc(t.name)}
        ${tagHtml(t)}</span>
        <span>~${(i + (cur ? 1 : 0)) * avg} daqiqa</span></li>`).join('')
    : `<li>Navbatda hech kim yo'q</li>`;
}

/* ====== RENDER: TABLO ====== */
function renderBoard() {
  const now = Date.now();
  $('#boardGrid').innerHTML = DOCTORS.map(d => {
    const cur = currentFor(d.id);
    const next = waitingFor(d.id).slice(0, 3).map(t => esc(t.number)).join(', ') || '—';
    const lc = lastCalled[d.id];
    const flash = cur && lc && lc.id === cur.id && now < lc.until ? ' flash' : '';
    return `<article class="bcard">
      <h3>${esc(d.name)}</h3>
      <div class="room">${esc(d.dept)}, ${esc(d.room)}</div>
      ${d.price > 0 ? `<div class="price">Qabul: ${fmtMoney(d.price)}</div>` : ''}
      <div class="big${flash}">${cur ? esc(cur.number) : '—'}</div>
      <div class="name">${(state.breaks || {})[d.id] ? 'Tanaffus' : cur ? esc(String(cur.name || '').split(' ')[0]) : 'Bo\'sh'}</div>
      <div class="next">Keyingilar: ${next}</div>
    </article>`;
  }).join('');
}

/* ====== TALON ====== */
let shown = null;   // registraturada ko'rsatilgan talon
function showTicket(t) {
  const doc = docById(t.doctorId);
  const ahead = waitingFor(t.doctorId).findIndex(x => x.id === t.id) + (currentFor(t.doctorId) ? 1 : 0);
  shown = { id: t.id, number: t.number };
  $('#ticketEmpty').hidden = true;
  const box = $('#ticket');
  box.hidden = false;
  box.innerHTML = `<div class="ticket">
      <div class="ticket-brand">${$('.logo-svg').outerHTML}<div><b>${esc(hospital.name || 'Markaziy shifoxona')}</b><span>Sog'ligingiz — markazda</span></div></div>
      <p>Sizning raqamingiz</p>
      <div class="num">${esc(t.number)}</div>
      <p><b>${esc(t.name)}</b></p>
      <p>${esc(doc.name)}, ${esc(doc.dept)}</p>
      <p>${esc(doc.room)}</p>
      ${doc.price > 0 ? `<p>Qabul narxi: <b>${fmtMoney(doc.price)}</b></p>` : ''}
      <p>Oldingizda: <b>${ahead}</b> kishi. Taxminan <b>${ahead * avgMinutes(t.doctorId)}</b> daqiqa kutasiz.</p>
      <p>${fmtDateTime(t.createdAt)}</p>
      ${online && window.qrSvg ? `<div class="ticket-qr">${qrSvg(publicBase() + '/?t=' + encodeURIComponent(t.id), 120)}
        <span>Navbatingizni telefonda kuzating: kamera bilan skanerlang (shifoxona Wi-Fi tarmog'ida)</span></div>` : ''}
      <div class="row"><button class="btn primary" type="button" id="btnPrint">Chop etish</button>
        ${online ? `<a class="btn" href="/api/ticket/${encodeURIComponent(t.id)}/chek" download>Chek (PDF)</a>` : ''}</div>
    </div>`;
  $('#btnPrint').onclick = () => window.print();
}
function hideTicket() {
  shown = null;
  $('#ticket').hidden = true;
  $('#ticketEmpty').hidden = false;
}
// Ikki registrator bir vaqtda navbat bersa, raqam serverda o'zgarishi mumkin: talon yangilanadi
function renderTicketBox() {
  if (!shown) return;
  const t = state.tickets.find(x => x.id === shown.id);
  if (t && t.number !== shown.number) { showTicket(t); toast('Talon raqami yangilandi: ' + t.number); }
}

/* ====== TELEFON ====== */
function normPhone(p) {
  const d = String(p).replace(/\D/g, '');
  if (d.length === 9) return d;
  if (d.length === 12 && d.startsWith('998')) return d.slice(3);
  return null;
}
function fmtPhone(d) { return `+998 ${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 7)} ${d.slice(7)}`; }

/* ====== EKSPORT VA OVOZ ====== */
function exportCSV() {
  // "=", "+", "-", "@" bilan boshlangan qiymatni Excel formula deb tushunadi: oldiga ' qo'yiladi
  const cell = v => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  // Telefon "+998 ..." Excelda xato (#NAME?) bo'lib ko'rinardi: matn sifatida yoziladi
  const phone = p => '"=""' + String(p || '').replace(/[^\d +]/g, '') + '"""';
  const rows = [['Raqam', 'Bemor', 'Telefon', 'Shifokor', 'Turi', 'Vaqt', 'Holat', "To'lov (so'm)", "To'lov usuli"].map(cell)];
  state.tickets.forEach(t => rows.push([cell(t.number), cell(t.name), phone(t.phone), cell(docById(t.doctorId).name),
    cell(PRIORITY[t.priority]), cell(fmtTime(t.createdAt)), cell(STATUS[t.status] || t.status), cell(t.pay ? t.pay.sum : ''), cell(t.pay ? PAY[t.pay.method] : '')]));
  const csv = '﻿' + rows.map(r => r.join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'navbatlar-' + today() + '.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);   // darhol o'chirilsa, ayrim brauzerlarda fayl yuklanmay qoladi
}
function updateSoundBtn() {
  $('#btnSound').textContent = soundOn ? 'Ovoz: yoqilgan' : "Ovoz: o'chirilgan";
}

/* ====== HODISALAR ====== */
function fillSelects() {
  const opts = DOCTORS.map(d => `<option value="${esc(d.id)}">${esc(d.name)} (${esc(d.dept)}${d.price > 0 ? ', ' + fmtMoney(d.price) : ''})</option>`).join('');
  $('#fDoctor').innerHTML = opts;
  $('#docSelect').innerHTML = opts;
  $('#filterDoctor').innerHTML = `<option value="all">Hamma shifokorlar</option>` + opts;
}

function bind() {
  $$('.tab').forEach(b => b.onclick = () => {
    setMenu(false);
    $$('.tab').forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', x === b); });
    $$('.panel').forEach(p => p.classList.toggle('active', p.id === b.dataset.tab));
    if (b.dataset.tab === 'info' && sub === 'pats') loadPatients();
    if (b.dataset.tab === 'info' && sub === 'hosp' && isAdminRole()) fillHospForm();
    if (b.dataset.tab === 'adm') loadAdmin();
    renderAll();
  });

  $('#regForm').onsubmit = e => {
    e.preventDefault();
    const name = $('#fName').value.trim().replace(/\s+/g, ' ');
    const phone = $('#fPhone').value.trim();
    const err = $('#formError');
    err.textContent = '';
    if (name.split(' ').length < 2) { err.textContent = "Ism va familiyani to'liq yozing."; return; }
    const digits = normPhone(phone);
    if (!digits) { err.textContent = "Telefon raqamini to'g'ri kiriting. Masalan: +998 90 123 45 67"; return; }
    fresh();
    const doctorId = $('#fDoctor').value;
    const dup = state.tickets.find(t => normPhone(t.phone) === digits && t.doctorId === doctorId && ['waiting', 'called'].includes(t.status));
    if (dup) { err.textContent = `Bu raqam bilan ${dup.number} navbat allaqachon bor.`; return; }
    const pay = payFor(doctorId, $('#fPay').value);
    if (pay === undefined) return;
    const t = addTicket(name, fmtPhone(digits), doctorId, +$('#fPriority').value, pay);
    showTicket(t);
    e.target.reset();
    renderAll();
    toast('Navbat berildi: ' + t.number);
  };

  ['#search', '#filterDoctor', '#filterStatus'].forEach(s => $(s).addEventListener('input', renderTable));

  // Telefon yozilganda bemor bazadan yoki oldingi tashriflaridan topiladi, ism o'zi yoziladi
  let lookTimer = null, lookFor = '';
  const hint = $('#patientHint');
  const hideHint = () => { hint.hidden = true; lookFor = ''; };
  $('#fPhone').addEventListener('input', () => {
    clearTimeout(lookTimer);
    const dg = normPhone($('#fPhone').value);
    if (!dg || !online || !auth.token) { hideHint(); return; }
    if (dg === lookFor) return;
    lookTimer = setTimeout(async () => {
      lookFor = dg;
      try {
        const j = await api('/api/patients/lookup?phone=' + dg);
        if (normPhone($('#fPhone').value) !== dg) return;
        const name = j.patient ? j.patient.name : j.lastName, age = j.patient && j.patient.birth ? ageOf(j.patient.birth) : '';
        hint.hidden = false;
        if (!name) { hint.className = 'patient-hint new'; hint.textContent = 'Yangi bemor: bu raqam bilan avval kelmagan.'; return; }
        if (!$('#fName').value.trim()) $('#fName').value = name;
        hint.className = 'patient-hint';
        hint.innerHTML = `<b>${j.patient ? 'Bazadagi bemor' : 'Avval kelgan bemor'}:</b> ${esc(name)}${age ? ', ' + esc(age) : ''}`
          + (j.visits ? `<br>Tashriflar: <b>${j.visits}</b>, oxirgisi ${esc(isoToDmy(j.last.day))}${j.last.doctor ? ' (' + esc(j.last.doctor) + ')' : ''}` : '');
      } catch (e) { hideHint(); }
    }, 300);
  });
  $('#regForm').addEventListener('reset', hideHint);

  $('#tbody').onchange = e => {
    const sel = e.target.closest('[data-pay]');
    if (!sel || !sel.value) return;
    const t = state.tickets.find(x => x.id === sel.dataset.pay);
    const pay = t && payFor(t.doctorId, sel.value);
    if (!pay) { sel.value = ''; return; }
    setPay(t.id, pay); renderAll(); toast(`${t.number}: ${fmtMoney(pay.sum) || "0 so'm"} qabul qilindi (${PAY[pay.method]})`);
  };
  const payHint = () => { const d = docById($('#fDoctor').value); $('#fPayPrice').textContent = d.price > 0 ? '(' + fmtMoney(d.price) + ')' : ''; };
  $('#fDoctor').addEventListener('change', payHint); setTimeout(payHint, 0);
  $('#tbody').onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.unpay && confirm("To'lov bekor qilinsinmi? (pul qaytarilgan bo'lsa)")) { setPay(b.dataset.unpay, null); renderAll(); return; }
    if (b.dataset.cancel && confirm('Navbatni bekor qilasizmi?')) { setStatus(b.dataset.cancel, 'cancelled', 'waiting'); renderAll(); }
    if (b.dataset.restore) { restoreTicket(b.dataset.restore); renderAll(); toast('Bemor navbat oxiriga qaytarildi'); }
  };

  $('#docSelect').onchange = renderAll;   // tanaffus tugmasi ham tanlangan shifokorga qarab yangilanadi
  $('#btnNext').onclick = () => callNext($('#docSelect').value);
  $('#btnDone').onclick = () => {
    fresh();
    const c = currentFor($('#docSelect').value);
    if (c) { setStatus(c.id, 'done', 'called'); renderAll(); toast(c.number + ' qabuli tugadi'); }
  };
  $('#btnSkip').onclick = () => {
    fresh();
    const c = currentFor($('#docSelect').value);
    if (c) { setStatus(c.id, 'skipped', 'called'); renderAll(); toast(c.number + " o'tkazib yuborildi"); }
  };
  $('#btnRecall').onclick = () => {
    fresh();
    const c = currentFor($('#docSelect').value);
    if (c) { markCall(c); renderAll(); }
  };

  $('#btnBreak').onclick = () => {
    const id = $('#docSelect').value;
    fresh();
    const on = !(state.breaks || {})[id];
    commit(s => { s.breaks = Object.assign({}, s.breaks); s.breaks[id] = on; });
    renderAll();
  };
  bindInfo();
  bindAdmin();
  $('#btnNotice').onclick = () => {
    const text = $('#notice').value.trim();
    commit(s => { s.notice = text; });
    renderAll(); toast('Tablo xabari saqlandi');
  };
  $('#loginForm').onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: $('#lLogin').value.trim(), pass: $('#lPass').value }) });
      const j = await r.json();
      if (r.status === 429 && j.wait) { lockLogin(j.wait); return; }
      if (!r.ok) { $('#loginError').textContent = j.error; return; }
      $('#lPass').value = ''; $('#loginError').textContent = '';
      if (j.mustChange) {                 // oddiy parol: avval yangisini qo'yadi
        pendingAuth = j;
        $('#loginForm').hidden = true; $('#passForm').hidden = false; $('#passError').textContent = '';
        $('#npPass').value = ''; $('#npPass2').value = ''; $('#npPass').focus();
        return;
      }
      await enterWith(j);
    } catch (err) { $('#loginError').textContent = "Serverga ulanib bo'lmadi."; }
  };
  let pendingAuth = null;
  const enterWith = async j => {
    auth = j;
    try { sessionStorage.setItem('shifoxona-auth', JSON.stringify(j)); } catch (err) { /* sahifa yangilansa qayta kirish kerak bo'ladi */ }
    serverVer = -1; ops = [];          // tablo uchun qisqartirilgan ma'lumot o'rniga to'liq ma'lumot olinadi
    await pull();
    markHeard();
    applyRole(j.role);
  };
  const closePass = () => { pendingAuth = null; $('#passForm').hidden = true; $('#loginForm').hidden = false; };
  $('#npCancel').onclick = () => {
    if (pendingAuth) fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + pendingAuth.token } }).catch(() => {});
    closePass();
  };
  $('#passForm').onsubmit = async e => {
    e.preventDefault();
    const err = $('#passError'), p1 = $('#npPass').value, p2 = $('#npPass2').value;
    if (p1.length < 6) { err.textContent = "Parol kamida 6 belgi bo'lsin."; return; }
    if (p1 !== p2) { err.textContent = 'Ikkala parol bir xil emas.'; return; }
    try {
      const r = await fetch('/api/me/password', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + pendingAuth.token }, body: JSON.stringify({ password: p1 }) });
      const j = await r.json();
      if (!r.ok) { err.textContent = j.error; return; }
      const a = Object.assign({}, pendingAuth, { mustChange: false });
      closePass(); $('#npPass').value = ''; $('#npPass2').value = '';
      await enterWith(a);
      toast('Yangi parol saqlandi');
    } catch (er) { err.textContent = "Serverga ulanib bo'lmadi."; }
  };
  // Ko'p marta xato kiritilganda: qolgan vaqt soniyama-soniya ko'rsatiladi, «Kirish» tugmasi o'chib turadi
  let lockTimer = null;
  const lockLogin = sec => {
    const btn = $('#loginForm button[type=submit]'), err = $('#loginError'), until = Date.now() + sec * 1000;
    clearInterval(lockTimer);
    const step = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(lockTimer); btn.disabled = false; btn.textContent = 'Kirish';
        err.textContent = "Endi qayta urinib ko'rishingiz mumkin."; return;
      }
      btn.disabled = true; btn.textContent = `Kuting: ${left} soniya`;
      err.textContent = `Parol 5 marta noto'g'ri kiritildi. ${left} soniyadan keyin qayta urinib ko'ring.`;
    };
    step(); lockTimer = setInterval(step, 1000);
  };
  $('#btnGuest').onclick = () => applyRole('guest');
  $('#btnLogout').onclick = logout;
  $('#btnTheme').onclick = () => {
    const d = document.documentElement;
    d.dataset.theme = d.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('shifoxona-theme', d.dataset.theme); } catch (err) { /* e'tiborsiz */ }
  };
  $('#btnTest').onclick = testVoice;
  $('#btnVoiceTest').onclick = testVoice;
  $('#btnUnlock').onclick = () => { audioCtx(); setTimeout(updateUnlock, 300); };
  $('#btnAutoMissing').onclick = () => autoClips(false);
  $('#btnAutoAll').onclick = () => {
    if (confirm("Barcha chaqiruv ovozlari (yozib olinganlari ham) Yandex ovozida qaytadan yaratiladi, shunda hammasi bir xil ovozda bo'ladi. Davom etasizmi?")) autoClips(true);
  };
  // Admin: o'zbekcha ovozlarni yozib olish
  $('#clipRows').onclick = e => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.rec) toggleRec(b.dataset.rec);
    if (b.dataset.play) playSeq([b.dataset.play], fetchClip).catch(() => toast("Ovozni chalib bo'lmadi"));
    if (b.dataset.file) { fileKey = b.dataset.file; $('#clipFile').click(); }
    if (b.dataset.del && confirm("Bu ovoz o'chirilsinmi?")) deleteClip(b.dataset.del);
  };
  $('#clipFile').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !fileKey) return;
    try { await saveClip(fileKey, await f.arrayBuffer()); } catch (err) { toast(err.message || "Ovozni saqlab bo'lmadi"); }
  };
  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = renderVoice;
  $('#btnMenu').onclick = () => setMenu(!document.body.classList.contains('menu-open'));
  $('#backdrop').onclick = () => setMenu(false);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
  $('#btnExport').onclick = exportCSV;
  $('#btnClear').onclick = () => {
    if (!confirm("Bugungi barcha navbatlar o'chiriladi. Davom etasizmi?")) return;
    fresh();
    const ids = new Set(state.tickets.map(t => t.id));
    // Shifokorlar ro'yxati va tablo xabari o'chmaydi; shu payt boshqa kompyuterda qo'shilgan navbat ham qoladi
    commit(s => {
      s.tickets = s.tickets.filter(t => !ids.has(t.id));
      s.counters = {};
      s.tickets.forEach(t => {
        const n = parseInt(String(t.number).split('-').pop(), 10) || 0;
        s.counters[t.doctorId] = Math.max(s.counters[t.doctorId] || 0, n);
      });
      s.calls = []; s.breaks = {};
    });
    hideTicket(); renderAll(); toast('Navbatlar tozalandi');
  };
  $('#btnSound').onclick = () => {
    soundOn = !soundOn;
    try { localStorage.setItem('shifoxona-sound', soundOn ? '1' : '0'); } catch (e) { /* e'tiborsiz */ }
    updateSoundBtn();
    if (soundOn) beep();
  };
  $('#btnFull').onclick = () => {
    const p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    if (p && p.catch) p.catch(() => toast("To'liq ekran rejimi ishlamadi"));
  };
  updateSoundBtn();

}

function tick() {
  if (state.day !== today()) { fresh(); renderAll(); }   // yarim tunda yangi kun boshlanadi
  updateUnlock();
  const d = uzDate();
  $('#clock').textContent = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  $('#boardClock').textContent = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}


/* ====== MA'LUMOTLAR ======
   Shifokorlar (narx, ish vaqti va h.k.) hammaga ko'rinadi; bemorlar bazasi faqat admin va shifokorlarga.
   Ma'lumotni faqat admin kiritadi va o'zgartiradi (server ham buni tekshiradi). */
const DAYS = ['Du', 'Se', 'Ch', 'Pa', 'Ju', 'Sh', 'Ya'];
let role = 'guest';                               // joriy foydalanuvchi vazifasi
const isAdminRole = () => role === 'admin';
const canSeePatients = () => role === 'admin' || role === 'doctor';
const fmtMoney = n => +n > 0 ? String(Math.round(+n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + " so'm" : '';
let editId = null, sub = 'hosp', patients = [], patEdit = null;

/* --- Shifoxona ma'lumotlari va nosozlik uchun admin telefoni --- */
let hospital = { name: 'Markaziy shifoxona' }, adminPhone = '';
const supportPhone = () => adminPhone || hospital.phone || '';
const telLink = p => `<a href="tel:+${String(p).replace(/\D/g, '')}">${esc(p)}</a>`;
let lanUrl = '';
// Talondagi QR-kod uchun manzil: kompyuterda localhost ochilgan bo'lsa, telefon uni ocholmaydi, tarmoq manzili olinadi
const publicBase = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) ? (lanUrl || location.origin) : location.origin;
async function loadHospital() {
  if (online) {
    try { const j = await (await fetch('/api/hospital', { cache: 'no-store' })).json(); hospital = j.hospital || hospital; adminPhone = j.adminPhone || ''; lanUrl = j.lanUrl || ''; $('#lanUrl').textContent = lanUrl || "Kompyuter tarmoqqa ulanmagan"; }
    catch (e) { /* server javob bermadi */ }
  }
  applyHospital();
  if (document.activeElement && document.activeElement.closest && !document.activeElement.closest('#hospForm')) fillHospForm();
}
function applyHospital() {
  const name = hospital.name || 'Markaziy shifoxona', ph = supportPhone();
  $$('.hname').forEach(e => { e.textContent = name; });
  document.title = name + ': navbat tizimi';
  $('#support').hidden = !ph;
  $('#support').innerHTML = ph ? 'Nosozlik bo\'lsa, admin:<br>' + telLink(ph) : '';
  $('#loginSupport').hidden = !ph;
  $('#loginSupport').innerHTML = ph ? 'Kira olmasangiz yoki nosozlik bo\'lsa, admin bilan bog\'laning: ' + telLink(ph) : '';
  if ($('#info').classList.contains('active')) renderInfo();
}
function fillHospForm() {
  const h = hospital, set = (sel, v) => { $(sel).value = v == null ? '' : v; };
  set('#hName', h.name); set('#hAddress', h.address); set('#hFloors', h.floors); set('#hRooms', h.rooms);
  set('#hDoctors', h.doctors); set('#hPhone', h.phone); set('#hHours', h.hours); set('#hAbout', h.about);
  set('#hAdminPhone', adminPhone);
  $('#hDoctors').placeholder = String(DOCTORS.length);
}
function renderHospital() {
  const h = hospital, auto = h.doctors === '' || h.doctors == null, ph = supportPhone();
  $('#hospTitle').textContent = h.name || 'Markaziy shifoxona';
  const tile = (n, label, small) => `<div class="hstat"><b>${n === '' || n == null ? '—' : esc(n)}</b><span>${label}${small ? '<small>' + small + '</small>' : ''}</span></div>`;
  $('#hospStats').innerHTML = tile(h.floors, 'qavat') + tile(h.rooms, 'xona') + tile(auto ? DOCTORS.length : h.doctors, 'shifokor', auto ? "ro'yxat bo'yicha" : '');
  const rows = [['Manzil', h.address], ['Registratura', h.phone ? telLink(h.phone) : ''], ['Ish vaqti', h.hours]].filter(r => r[1]);
  $('#hospDetails').innerHTML = rows.map(r => `<dt>${r[0]}</dt><dd>${r[0] === 'Registratura' ? r[1] : esc(r[1])}</dd>`).join('')
    + (h.about ? `<dt>Ma'lumot</dt><dd class="pre">${esc(h.about)}</dd>` : '')
    + (!rows.length && !h.about ? `<dd class="muted">${isAdminRole() ? "Chapdagi formadan shifoxona ma'lumotlarini kiriting." : "Ma'lumot hali kiritilmagan."}</dd>` : '');
  $('#hospSupport').className = 'support-box' + (ph ? '' : ' bad');
  $('#hospSupport').innerHTML = ph
    ? `<b>Nosozlik yoki muammo bo'lsa</b>, admin bilan bog'laning: ${telLink(ph)}`
    : (isAdminRole() ? "Admin telefoni kiritilmagan: <b>Admin → Foydalanuvchilar</b> bo'limida admin telefonini kiriting, u nosozlik uchun hammaga ko'rinadi."
      : "Nosozlik bo'lsa, registraturaga murojaat qiling.");
}

function renderInfo() {
  const admin = isAdminRole();
  if (sub === 'pats' && !canSeePatients()) sub = 'hosp';
  $('#subtabs [data-sub=pats]').hidden = !canSeePatients();
  $$('#subtabs button').forEach(b => b.classList.toggle('active', b.dataset.sub === sub));
  $('#hospArea').hidden = sub !== 'hosp';
  $('#docArea').hidden = sub !== 'docs';
  $('#patArea').hidden = sub !== 'pats';
  $('#hospForm').hidden = $('#infoForm').hidden = $('#patForm').hidden = !admin;   // kiritish paneli faqat adminga
  ['#hospArea', '#docArea', '#patArea'].forEach(a => $(a).classList.toggle('solo', !admin));
  if (sub === 'hosp') renderHospital(); else if (sub === 'docs') renderDoctors(); else renderPatients();
}
function renderDoctors() {
  const admin = isAdminRole(), q = $('#infoSearch').value.trim().toLowerCase();
  const list = DOCTORS.filter(d => !q || [d.name, d.dept, d.room, d.prefix, d.category].some(v => String(v || '').toLowerCase().includes(q)));
  $('#infoList').innerHTML = list.length ? list.map(d => {
    const ts = state.tickets.filter(t => t.doctorId === d.id), wait = ts.filter(t => t.status === 'waiting').length;
    const rows = [
      ['Xona', d.room],
      ['Ish vaqti', d.from && d.to ? d.from + ' – ' + d.to : ''],
      ['Ish kunlari', (d.days || []).join(', ')],
      ['Telefon', d.phone],
      ['Tajriba', d.exp ? d.exp + ' yil' : ''],
      ['Navbatda', wait + ' kishi']
    ].filter(r => r[1]);
    return `<article class="doccard${editId === d.id ? ' editing' : ''}">
      <div class="dc-head">
        <span class="dc-prefix">${esc(d.prefix)}</span>
        <div><b>${esc(d.name)}</b><small>${esc(d.dept)}${d.category ? ' · ' + esc(d.category) : ''}</small></div>
      </div>
      <div class="dc-price">${d.price > 0 ? 'Qabul narxi: <b>' + fmtMoney(d.price) + '</b>' : 'Qabul narxi kiritilmagan'}</div>
      <dl>${rows.map(r => `<dt>${r[0]}</dt><dd>${esc(r[1])}</dd>`).join('')}</dl>
      ${d.note ? `<p class="dc-note">${esc(d.note)}</p>` : ''}
      ${admin ? `<div class="actions">
        <button class="btn sm" type="button" data-edit="${esc(d.id)}">Tahrirlash</button>
        <button class="btn sm warn" type="button" data-del="${esc(d.id)}">O'chirish</button>
      </div>` : ''}
    </article>`;
  }).join('') : `<p class="empty">Hech narsa topilmadi.</p>`;
}
function resetInfoForm() {
  editId = null;
  $('#infoForm').reset();
  $('#infoTitle').textContent = "Yangi shifokor qo'shish";
  $('#iSave').textContent = "Qo'shish";
  $('#iCancel').hidden = true;
  $('#infoError').textContent = '';
  $$('#iDays input').forEach(c => { c.checked = DAYS.indexOf(c.value) < 5; });   // odatda Du–Ju
  renderInfo();
}
function editDoctor(id) {
  const d = DOCTORS.find(x => x.id === id);
  if (!d) return;
  editId = id;
  const set = (sel, v) => { $(sel).value = v == null ? '' : v; };
  set('#iName', d.name); set('#iDept', d.dept); set('#iRoom', d.room); set('#iPrefix', d.prefix); set('#iPrice', d.price || '');
  set('#iCat', d.category || ''); set('#iPhone', d.phone); set('#iExp', d.exp); set('#iFrom', d.from || '08:00'); set('#iTo', d.to || '17:00'); set('#iNote', d.note);
  $$('#iDays input').forEach(c => { c.checked = d.days ? d.days.includes(c.value) : DAYS.indexOf(c.value) < 5; });
  $('#infoTitle').textContent = 'Tahrirlash: ' + d.name;
  $('#iSave').textContent = 'Saqlash';
  $('#iCancel').hidden = false;
  $('#infoError').textContent = '';
  renderInfo();
  $('#infoForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function deleteDoctor(id) {
  fresh();
  if (DOCTORS.length <= 1) { toast('Kamida bitta shifokor qolishi kerak.'); return; }
  if (state.tickets.some(t => t.doctorId === id && ['waiting', 'called'].includes(t.status))) { toast('Bu shifokorda faol navbat bor. Avval ularni yakunlang.'); return; }
  const d = DOCTORS.find(x => x.id === id);
  if (!confirm(`${d ? d.name : 'Shifokor'} ro'yxatdan o'chiriladi. Davom etasizmi?`)) return;
  commit(s => { s.doctors = (s.doctors && s.doctors.length ? s.doctors : DEFAULT_DOCTORS).filter(x => x.id !== id); });
  applyDoctors();
  if (editId === id) resetInfoForm();
  renderAll(); toast("Shifokor o'chirildi");
}

/* --- Bemorlar bazasi --- */
async function loadPatients() {
  if (!canSeePatients()) { patients = []; return; }
  if (online) {
    try { patients = (await api('/api/patients')).patients || []; } catch (e) { toast(e.message); }
  } else patients = [];
  if ($('#info').classList.contains('active')) renderInfo();
}
const ageOf = birth => {
  if (!birth) return '';
  const n = today();   // 'YYYY-MM-DD' (O'zbekiston vaqti)
  let a = +n.slice(0, 4) - +birth.slice(0, 4);
  if (n.slice(5) < birth.slice(5)) a--;
  return a >= 0 && a < 130 ? a + ' yosh' : '';
};
function renderPatients() {
  const admin = isAdminRole(), q = $('#patSearch').value.trim().toLowerCase();
  const list = patients.filter(p => !q || [p.name, p.phone, p.address, p.note].some(v => String(v || '').toLowerCase().includes(q)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  $('#patNote').textContent = admin ? `Jami: ${patients.length} ta bemor.` : `Jami: ${patients.length} ta bemor. Ma'lumotlarni faqat admin o'zgartira oladi.`;
  $('#patRows').innerHTML = list.length ? list.map(p => `<tr${patEdit === p.id ? ' class="editing"' : ''}>
      <td data-label="Bemor"><span><b>${esc(p.name)}</b><small>${esc([p.gender, ageOf(p.birth)].filter(Boolean).join(', '))}</small></span></td>
      <td data-label="Telefon">${esc(p.phone || '—')}</td>
      <td data-label="Tug'ilgan sana">${p.birth ? esc(p.birth.split('-').reverse().join('.')) : '—'}</td>
      <td data-label="Manzil">${esc(p.address || '—')}</td>
      <td data-label="Izoh">${esc(p.note || '—')}</td>
      <td><span class="rowbtns">${p.phone && online ? `<button class="btn sm" type="button" data-pvis="${esc(p.id)}">Tarix</button>` : ''}${admin ? `<button class="btn sm" type="button" data-pedit="${esc(p.id)}">Tahrirlash</button>
        <button class="btn sm warn" type="button" data-pdel="${esc(p.id)}">O'chirish</button>` : ''}</span></td></tr>`).join('')
    : `<tr><td colspan="6" class="empty">${patients.length ? 'Hech narsa topilmadi.' : "Bazada hali bemor yo'q."}</td></tr>`;
}
function resetPatForm() {
  patEdit = null;
  $('#patForm').reset();
  $('#patTitle').textContent = 'Yangi bemor kiritish';
  $('#pSave').textContent = "Qo'shish";
  $('#pCancel').hidden = true;
  $('#patError').textContent = '';
  renderInfo();
}
function editPatient(id) {
  const p = patients.find(x => x.id === id);
  if (!p) return;
  patEdit = id;
  $('#pName').value = p.name || ''; $('#pPhone').value = p.phone || ''; dateSet('#pBirth', p.birth || '');
  $('#pGender').value = p.gender || ''; $('#pAddress').value = p.address || ''; $('#pNote').value = p.note || '';
  $('#patTitle').textContent = 'Tahrirlash: ' + p.name;
  $('#pSave').textContent = 'Saqlash';
  $('#pCancel').hidden = false;
  renderInfo();
  $('#patForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function savePatient(p) {
  if (online) {
    const j = await api('/api/patients' + (patEdit ? '/' + patEdit : ''), { method: patEdit ? 'PUT' : 'POST', body: JSON.stringify({ patient: p }) });
    patients = j.patients || [];
  } else throw new Error(OFFLINE_MSG);
}
async function showVisits(p) {
  if (!p) return;
  try {
    const j = await api('/api/patients/visits?phone=' + encodeURIComponent(p.phone));
    $('#visitsTitle').textContent = `${p.name}: tashriflar tarixi (${j.visits.length} ta, oxirgi 2 oy)`;
    $('#visitRows').innerHTML = j.visits.length ? j.visits.map(v => `<tr>
      <td>${esc(v.at ? fmtDateTime(v.at) : isoToDmy(v.day))}</td><td><b>${esc(v.number)}</b></td><td>${esc(v.doctor)}</td>
      <td><span class="badge b-${esc(v.status)}">${esc(STATUS[v.status] || v.status)}</span></td></tr>`).join('')
      : `<tr><td colspan="4" class="empty">Bu bemor navbat orqali hali kelmagan.</td></tr>`;
    $('#visitsBox').hidden = false;
    $('#visitsBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) { toast(e.message); }
}
async function deletePatient(id) {
  const p = patients.find(x => x.id === id);
  if (!p || !confirm(`${p.name} bazadan o'chirilsinmi?`)) return;
  try {
    if (online) patients = (await api('/api/patients/' + id, { method: 'DELETE' })).patients || [];
    else throw new Error(OFFLINE_MSG);
    if (patEdit === id) resetPatForm(); else renderInfo();
    toast("Bemor o'chirildi");
  } catch (e) { toast(e.message); }
}

function bindInfo() {
  $('#iDays').insertAdjacentHTML('beforeend', DAYS.map((d, i) =>
    `<label><input type="checkbox" value="${d}"${i < 5 ? ' checked' : ''}> ${d}</label>`).join(''));
  $('#subtabs').onclick = e => {
    const b = e.target.closest('[data-sub]');
    if (!b) return;
    sub = b.dataset.sub;
    if (sub === 'pats') loadPatients();
    if (sub === 'hosp' && isAdminRole()) fillHospForm();
    renderInfo();
  };
  $('#infoSearch').addEventListener('input', renderDoctors);
  $('#patSearch').addEventListener('input', renderPatients);
  $('#iCancel').onclick = resetInfoForm;
  $('#pCancel').onclick = resetPatForm;
  $('#infoList').onclick = e => {
    const b = e.target.closest('button');
    if (!b || !isAdminRole()) return;
    if (b.dataset.edit) editDoctor(b.dataset.edit);
    if (b.dataset.del) deleteDoctor(b.dataset.del);
  };
  $('#visitsClose').onclick = () => { $('#visitsBox').hidden = true; };
  $('#patRows').onclick = e => {
    const b = e.target.closest('button');
    if (b && b.dataset.pvis) { showVisits(patients.find(x => x.id === b.dataset.pvis)); return; }
    if (!b || !isAdminRole()) return;
    if (b.dataset.pedit) editPatient(b.dataset.pedit);
    if (b.dataset.pdel) deletePatient(b.dataset.pdel);
  };
  $('#infoForm').onsubmit = e => {
    e.preventDefault();
    if (!isAdminRole()) return;
    fresh();
    const v = sel => $(sel).value.trim(), err = $('#infoError');
    err.textContent = '';
    const d = { name: v('#iName').replace(/\s+/g, ' '), dept: v('#iDept'), room: v('#iRoom'), prefix: v('#iPrefix').toUpperCase(),
      price: v('#iPrice') ? Math.round(+v('#iPrice')) : 0, category: v('#iCat'), exp: v('#iExp'), from: v('#iFrom'), to: v('#iTo'),
      phone: v('#iPhone'), days: $$('#iDays input:checked').map(c => c.value), note: v('#iNote') };
    if (!d.name || !d.dept || !d.room) { err.textContent = "Ism, mutaxassislik va xonani to'ldiring."; return; }
    if (!/^[A-Z]{1,2}$/.test(d.prefix)) { err.textContent = "Talon harfi 1-2 ta lotin harfi bo'lsin (masalan: X yoki XA)."; return; }
    if (DOCTORS.some(x => x.prefix === d.prefix && x.id !== editId)) { err.textContent = `"${d.prefix}" harfi boshqa shifokorda bor. Boshqa harf tanlang.`; return; }
    if (!(d.price >= 0 && d.price <= 100000000)) { err.textContent = "Qabul narxini to'g'ri kiriting."; return; }
    if (d.phone) {
      const dg = normPhone(d.phone);
      if (!dg) { err.textContent = "Telefon raqamini to'g'ri kiriting. Masalan: +998 90 123 45 67"; return; }
      d.phone = fmtPhone(dg);
    }
    if (d.exp && !(+d.exp >= 0 && +d.exp <= 70)) { err.textContent = "Ish tajribasini to'g'ri kiriting (0–70 yil)."; return; }
    if (d.from && d.to && d.from >= d.to) { err.textContent = "Ish tugash vaqti boshlanishidan keyin bo'lishi kerak."; return; }
    const wasEdit = !!editId, id = editId || 'd' + uid();
    commit(s => {
      const list = (s.doctors && s.doctors.length ? s.doctors : DEFAULT_DOCTORS).map(x => Object.assign({}, x));
      const i = list.findIndex(x => x.id === id);
      if (i >= 0) Object.assign(list[i], d); else list.push(Object.assign({ id }, d));
      s.doctors = list;
    });
    applyDoctors();
    resetInfoForm(); renderAll();
    toast(wasEdit ? "Ma'lumotlar saqlandi" : "Shifokor qo'shildi");
    // Yangi harf yoki xona bo'lsa, chaqiruv ovozi Yandex ovozida avtomatik yaratiladi
    if (yandexOn) setTimeout(() => autoClips(false, true), 600);
  };
  $('#hospForm').onsubmit = async e => {
    e.preventDefault();
    if (!isAdminRole()) return;
    const v = sel => $(sel).value.trim(), err = $('#hospError');
    err.textContent = '';
    const h = { name: v('#hName') || 'Markaziy shifoxona', address: v('#hAddress'), phone: v('#hPhone'), floors: v('#hFloors'), rooms: v('#hRooms'),
      doctors: v('#hDoctors'), hours: v('#hHours'), about: v('#hAbout') };
    let aPhone = v('#hAdminPhone');
    if (aPhone) {
      const dg = normPhone(aPhone);
      if (!dg) { err.textContent = "Admin telefonini to'g'ri kiriting. Masalan: +998 94 123 45 67"; return; }
      aPhone = fmtPhone(dg);
    }
    for (const [k, max, nm] of [['floors', 200, 'Qavatlar'], ['rooms', 20000, 'Xonalar'], ['doctors', 20000, 'Shifokorlar']]) {
      if (h[k] !== '' && !(+h[k] >= 0 && +h[k] <= max && Number.isInteger(+h[k]))) { err.textContent = `${nm} sonini to'g'ri kiriting (butun son).`; return; }
      if (h[k] !== '') h[k] = +h[k];
    }
    if (h.phone) {
      const dg = normPhone(h.phone);
      if (!dg) { err.textContent = "Telefon raqamini to'g'ri kiriting. Masalan: +998 71 123 45 67"; return; }
      h.phone = fmtPhone(dg);
    }
    try {
      if (online) { const j = await api('/api/hospital', { method: 'PUT', body: JSON.stringify({ hospital: h, adminPhone: aPhone }) }); hospital = j.hospital; adminPhone = j.adminPhone || ''; }
      else throw new Error(OFFLINE_MSG);
    } catch (er) { err.textContent = er.message; return; }
    applyHospital(); fillHospForm(); renderInfo();
    toast("Shifoxona ma'lumotlari saqlandi");
  };
  $('#patForm').onsubmit = async e => {
    e.preventDefault();
    if (!isAdminRole()) return;
    const v = sel => $(sel).value.trim(), err = $('#patError');
    err.textContent = '';
    const p = { name: v('#pName').replace(/\s+/g, ' '), phone: v('#pPhone'), birth: dateGet('#pBirth'), gender: v('#pGender'), address: v('#pAddress'), note: v('#pNote') };
    if (p.name.split(' ').length < 2) { err.textContent = "Ism va familiyani to'liq yozing."; return; }
    if (p.phone) {
      const dg = normPhone(p.phone);
      if (!dg) { err.textContent = "Telefon raqamini to'g'ri kiriting. Masalan: +998 90 123 45 67"; return; }
      p.phone = fmtPhone(dg);
    }
    if ($('#pBirth').dataset.bad || (p.birth && (p.birth > today() || p.birth < '1900-01-01'))) { err.textContent = "Tug'ilgan sanani to'g'ri kiriting (kk.oo.yyyy, masalan 20.05.1985)."; return; }
    const wasEdit = !!patEdit;
    try { await savePatient(p); } catch (er) { err.textContent = er.message; return; }
    resetPatForm();
    toast(wasEdit ? "Bemor ma'lumotlari saqlandi" : "Bemor bazaga qo'shildi");
  };
}

/* ====== ADMIN: FOYDALANUVCHILAR VA XABARNOMA (faqat server rejimida) ====== */
async function api(path, opts = {}) {
  const r = await fetch(path, Object.assign({ cache: 'no-store' }, opts, {
    headers: Object.assign({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth.token }, opts.headers)
  }));
  const j = await r.json().catch(() => null);
  if (r.status === 401) { logout(); throw new Error('Qayta kiring'); }
  // JSON emas (masalan, 404 "Topilmadi"): eski server.js ishlayapti
  if (!j) throw new Error("Server eski versiyada ishlayapti. Terminalda Ctrl + C bosib, qayta «node server.js» deb ishga tushiring.");
  if (!r.ok) throw new Error(j.error || "Server xatosi");
  return j;
}
let users = [], userEdit = null, settings = null;
async function loadStats() {
  if (!online || !isAdminRole()) return;
  const n = +$('#stPeriod').value, iso = d => { const x = uzDate(Date.now() - d * 864e5); return x.getUTCFullYear() + '-' + String(x.getUTCMonth() + 1).padStart(2, '0') + '-' + String(x.getUTCDate()).padStart(2, '0'); };
  try {
    const j = await api(`/api/stats?from=${iso(n)}&to=${iso(0)}`), m = v => v == null ? '—' : v + ' daq';
    $('#stTotal').innerHTML = `<div class="hstat"><b>${j.total.total}</b><span>Jami bemor</span></div><div class="hstat"><b>${j.total.done}</b><span>Qabul qilindi</span></div>`
      + `<div class="hstat"><b>${j.total.lost}</b><span>Bekor / o'tkazildi</span></div><div class="hstat"><b>${m(j.total.wait)}</b><span>O'rtacha kutish</span></div><div class="hstat"><b>${m(j.total.visit)}</b><span>O'rtacha qabul</span></div>`
      + `<div class="hstat wide"><b>${esc(fmtMoney(j.total.money) || "0 so'm")}</b><span>Kassa${Object.keys(j.total.methods || {}).length ? ': ' + Object.keys(j.total.methods).map(k => esc(PAY[k] || k) + ' ' + esc(fmtMoney(j.total.methods[k]))).join(', ') : ''}</span></div>`;
    $('#stDocs').innerHTML = j.doctors.length ? j.doctors.map(d => `<tr>
      <td data-label="Shifokor"><b>${esc(d.name)}</b><small class="muted"> ${esc(d.dept)}</small></td>
      <td data-label="Bemorlar">${d.total}</td><td data-label="Qabul qilindi">${d.done}</td><td data-label="Bekor / o'tkazildi">${d.lost}</td>
      <td data-label="O'rtacha kutish">${m(d.wait)}</td><td data-label="O'rtacha qabul">${m(d.visit)}</td>
      <td data-label="Kassa (to'langan)">${d.money ? esc(fmtMoney(d.money)) : '—'}</td></tr>`).join('')
      : `<tr><td colspan="7" class="empty">Bu davrda bemor bo'lmagan.</td></tr>`;
    const max = Math.max(1, ...j.days.map(d => d.total));
    $('#stDays').innerHTML = j.days.length > 1 ? `<h3>Kunlar bo'yicha bemorlar soni</h3>` + j.days.slice(-31).map(d => `<div class="strow"><span>${esc(isoToDmy(d.day))}</span>
      <i style="width:${Math.max(2, d.total / max * 100)}%"></i><b>${d.total}</b></div>`).join('') + (j.days.length > 31 ? '<p class="muted">Oxirgi 31 kun ko\'rsatildi.</p>' : '') : '';
  } catch (e) { $('#stDocs').innerHTML = `<tr><td colspan="7" class="empty">${esc(e.message)}</td></tr>`; }
}
let auTimer = null;
async function loadAudit() {
  if (!online || !isAdminRole()) { $('#auRows').innerHTML = `<tr><td colspan="3" class="empty">Jurnal faqat server rejimida ishlaydi.</td></tr>`; return; }
  const qs = new URLSearchParams({ day: dateGet('#auDay') || today(), login: $('#auLogin').value || '', q: $('#auSearch').value.trim() });
  try {
    const j = await api('/api/audit?' + qs), keep = $('#auLogin').value;
    $('#auLogin').innerHTML = `<option value="">Hamma foydalanuvchilar</option>` + j.logins.map(l => `<option${l === keep ? ' selected' : ''}>${esc(l)}</option>`).join('');
    $('#auRows').innerHTML = j.entries.length ? j.entries.map(e => `<tr>
      <td data-label="Vaqt">${esc(e.time)}</td>
      <td data-label="Foydalanuvchi"><span><b>${esc(e.login)}</b><small>${esc(e.role)}</small></span></td>
      <td data-label="Amal">${esc(e.text)}</td></tr>`).join('') : `<tr><td colspan="3" class="empty">Bu kunda hech qanday amal yozilmagan.</td></tr>`;
  } catch (e) { $('#auRows').innerHTML = `<tr><td colspan="3" class="empty">${esc(e.message)}</td></tr>`; }
}
async function loadAdmin() {
  if (online && isAdminRole()) {
    try { users = (await api('/api/users')).users || []; settings = (await api('/api/settings')).settings; }
    catch (e) { toast(e.message); }
  }
  renderUsers(); renderSettings(); loadAudit(); loadStats();
}
function renderUsers() {
  if (!online) { $('#userRows').innerHTML = `<tr><td colspan="6" class="empty">Foydalanuvchilar faqat server rejimida ishlaydi (node server.js).</td></tr>`; return; }
  $('#userRows').innerHTML = users.map(u => `<tr>
    <td data-label="Login"><b>${esc(u.login)}</b></td>
    <td data-label="Vazifasi">${esc(u.roleName)}</td>
    <td data-label="Shifokor">${esc(u.doctorName || '—')}</td>
    <td data-label="Email">${esc(u.email || '—')}</td>
    <td data-label="Telefon">${esc(u.phone || '—')}</td>
    <td data-label="Oxirgi o'zgarish">${esc(u.changedAt || '—')}</td>
    <td><button class="btn sm" type="button" data-user="${esc(u.login)}">O'zgartirish</button></td></tr>`).join('');
}
function renderSettings() {
  const box = $('#reportStatus');
  if (!online || !settings) {
    box.className = 'voice-status bad';
    box.textContent = online ? "Sozlamalarni serverdan olib bo'lmadi. Serverni qayta ishga tushirib, sahifani yangilang."
      : 'Xabarnoma va hisobot faqat server rejimida ishlaydi (node server.js).';
    return;
  }
  const s = settings, ok = s.mail.user && s.mail.hasPass, bk = s.backup || {};
  $('#backupStatus').className = 'voice-status' + (bk.count ? '' : ' bad');
  $('#backupStatus').innerHTML = bk.count ? `Oxirgi avtomatik zaxira: <b>${esc(isoToDmy(bk.last))}</b>. Saqlangan nusxalar: <b>${bk.count}</b> ta (zaxira papkasida).`
    : "Hali zaxira olinmagan. Server ishga tushgach bir necha soniyada birinchi nusxa olinadi.";
  box.className = 'voice-status' + (ok ? '' : ' bad');
  box.innerHTML = (ok ? `Kunlik PDF hisobot har kuni soat <b>00:00</b> dan keyin <b>${esc(s.reportTo)}</b> ga yuboriladi.`
    : "<b>Gmail sozlanmagan:</b> kunlik PDF hisobot yuborilmaydi. Quyida Gmail manzili va App password ni kiriting.")
    + '<br>Oxirgi avtomatik hisobot: <b>' + (s.lastReport ? esc(s.lastReport.split('-').reverse().join('.')) + ' kungi' + (s.lastReportAt ? ' (yuborildi ' + esc(s.lastReportAt) + ')' : '') : "hali yo'q") + '</b>'
    + "<br>«Emailga yuborish» tugmasi tanlangan kunning hisobotini har bosganda alohida xat qilib yuboradi."
    + (s.lastReportError ? '<br>Oxirgi xato: ' + esc(s.lastReportError) : '');
  const secret = (sel, has) => { $(sel).value = ''; $(sel).placeholder = has ? "Saqlangan (o'zgartirish uchun yangisini yozing)" : ''; };
  $('#sMailUser').value = s.mail.user; secret('#sMailPass', s.mail.hasPass);
  secret('#sTgToken', s.telegram.hasToken); $('#sTgChat').value = s.telegram.chatId; $('#sTgPass').value = s.telegram.passMode || 'hide10'; $('#sTgBooking').checked = !!s.telegram.booking;
  $('#botHint').innerHTML = s.telegram.booking
    ? (s.telegram.botError ? '<b>Bot ishlamayapti:</b> ' + esc(s.telegram.botError) : "<b>Bot ishlayapti.</b> Bemorlarga botingiz manzilini bering (masalan, @shifoxona_bot): ular /start yozib navbat oladi. Bot orqali olingan talonlar ro'yxatda «Telegram» belgisi bilan chiqadi.")
    : "Yoqilsa, bemor botga /start yozib shifokorni tanlaydi va talon oladi. Navbati yaqinlashganda va chaqirilganda bot xabar beradi.";
  secret('#sYaKey', s.yandex.hasKey); $('#sYaVoice').value = s.yandex.voice; $('#sYaSpeed').value = String(s.yandex.speed); $('#sYaFolder').value = s.yandex.folder;
  yandexOn = s.yandex.hasKey;
}
function bindAdmin() {
  dateSet('#pdfDay', today());
  dateSet('#auDay', today());
  $('#auDay').addEventListener('change', loadAudit);
  $('#auLogin').onchange = loadAudit;
  $('#stPeriod').onchange = loadStats;
  $('#auSearch').addEventListener('input', () => { clearTimeout(auTimer); auTimer = setTimeout(loadAudit, 300); });
  $('#btnBackup').onclick = async () => {
    try {
      const r = await fetch('/api/backup', { headers: { Authorization: 'Bearer ' + auth.token } });
      if (!r.ok) throw new Error((await r.json()).error);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await r.blob());
      a.download = 'shifoxona-zaxira-' + today() + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast("Zaxira yuklab olindi. Uni fleshka yoki boshqa joyga saqlang.");
    } catch (er) { toast(er.message || "Zaxirani olib bo'lmadi"); }
  };
  const openUser = u => {
    userEdit = u ? u.login : null;
    $('#uDoctor').innerHTML = `<option value="">Hamma shifokorlar (bosh shifokor)</option>` + DOCTORS.map(d => `<option value="${esc(d.id)}">${esc(d.name)} (${esc(d.dept)})</option>`).join('');
    $('#userTitle').textContent = u ? `«${u.login}» (${u.roleName}) ma'lumotlarini o'zgartirish` : 'Yangi foydalanuvchi';
    $('#uRole').value = u ? u.role : 'doctor';
    $('#uDoctor').value = u ? (u.doctorId || '') : (DOCTORS[0] ? DOCTORS[0].id : '');
    $('#uLogin').value = u ? u.login : ''; $('#uEmail').value = u ? u.email || '' : ''; $('#uPhone').value = u ? u.phone || '' : ''; $('#uPass').value = '';
    $('#uPassLabel').textContent = u ? "Yangi parol (kamida 6 belgi; o'zgartirmaslik uchun bo'sh qoldiring)" : 'Parol (kamida 6 belgi)';
    $('#uPass').type = 'password'; $('#uShow').textContent = "Ko'rsatish";
    $('#uDelete').hidden = !u || u.login === auth.login;
    $('#uDoctorWrap').hidden = $('#uRole').value !== 'doctor';
    $('#userError').textContent = '';
    $('#userForm').hidden = false;
    $('#userForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $(u ? '#uLogin' : '#uRole').focus({ preventScroll: true });
  };
  $('#userRows').onclick = e => {
    const b = e.target.closest('[data-user]');
    if (b) openUser(users.find(x => x.login === b.dataset.user));
  };
  $('#btnNewUser').onclick = () => openUser(null);
  $('#uRole').onchange = () => { $('#uDoctorWrap').hidden = $('#uRole').value !== 'doctor'; };
  $('#uDelete').onclick = async () => {
    if (!userEdit || !confirm(`«${userEdit}» foydalanuvchisi o'chirilsinmi? U boshqa tizimga kira olmaydi.`)) return;
    try { await api('/api/users/' + encodeURIComponent(userEdit), { method: 'DELETE' }); $('#userForm').hidden = true; userEdit = null; await loadAdmin(); toast("Foydalanuvchi o'chirildi"); }
    catch (er) { $('#userError').textContent = er.message; }
  };
  $('#uShow').onclick = () => {
    const show = $('#uPass').type === 'password';
    $('#uPass').type = show ? 'text' : 'password';
    $('#uShow').textContent = show ? 'Yashirish' : "Ko'rsatish";
  };
  $('#uCancel').onclick = () => { $('#userForm').hidden = true; userEdit = null; };
  $('#userForm').onsubmit = async e => {
    e.preventDefault();
    const err = $('#userError'), login = $('#uLogin').value.trim(), pass = $('#uPass').value;
    err.textContent = '';
    if (login.length < 5 || /\s/.test(login)) { err.textContent = "Login kamida 5 belgi bo'lsin, bo'shliqsiz (masalan: eldor)."; return; }
    if ((pass || !userEdit) && pass.length < 6) { err.textContent = "Parol kamida 6 belgi bo'lsin."; return; }
    const em = $('#uEmail').value.trim();
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { err.textContent = "Email noto'g'ri. Masalan: ism@gmail.com"; return; }
    try {
      const body = JSON.stringify({ login, role: $('#uRole').value, doctorId: $('#uDoctor').value, email: $('#uEmail').value.trim(), phone: $('#uPhone').value.trim(), password: pass });
      const j = userEdit ? await api('/api/users/' + encodeURIComponent(userEdit), { method: 'PUT', body }) : await api('/api/users', { method: 'POST', body });
      if (userEdit === auth.login) { auth.login = login; try { sessionStorage.setItem('shifoxona-auth', JSON.stringify(auth)); } catch (x) { /* e'tiborsiz */ } }
      $('#userForm').hidden = true; userEdit = null;
      await loadAdmin();
      toast((j.sent ? 'Saqlandi' : "Foydalanuvchi qo'shildi") + (j.sent && j.sent.length ? '. ' + j.sent.join('. ') : ''));
    } catch (er) { err.textContent = er.message; }
  };
  const saveSettings = async () => {
    const v = sel => $(sel).value.trim();
    settings = (await api('/api/settings', { method: 'PUT', body: JSON.stringify({ settings: {
      mail: { user: v('#sMailUser'), pass: v('#sMailPass') },
      telegram: { token: v('#sTgToken'), chatId: v('#sTgChat'), passMode: $('#sTgPass').value, booking: $('#sTgBooking').checked },
      yandex: { key: v('#sYaKey'), voice: v('#sYaVoice'), speed: v('#sYaSpeed'), folder: v('#sYaFolder') } } }) })).settings;
    renderSettings(); renderVoice();
  };
  $('#setForm').onsubmit = async e => {
    e.preventDefault();
    $('#setError').textContent = '';
    try { await saveSettings(); toast('Sozlamalar saqlandi'); } catch (er) { $('#setError').textContent = er.message; }
  };
  const test = async (kind, btn) => {
    btn.disabled = true;
    $('#setError').textContent = '';
    try {
      // Maydonlarga yangi narsa yozilgan bo'lsa, sinashdan oldin o'zi saqlaydi
      if ($('#sTgToken').value.trim() || $('#sMailPass').value.trim() || $('#sYaKey').value.trim() || (settings && ($('#sMailUser').value.trim() !== settings.mail.user || $('#sTgChat').value.trim() !== settings.telegram.chatId || $('#sTgPass').value !== settings.telegram.passMode || $('#sTgBooking').checked !== !!settings.telegram.booking))) await saveSettings();
      const j = await api('/api/settings/test', { method: 'POST', body: JSON.stringify({ kind, day: dateGet('#pdfDay') || today() }) }); toast(j.message); if (j.chatId) $('#sTgChat').value = j.chatId; await loadAdmin(); }
    catch (er) { $('#setError').textContent = er.message; }
    finally { btn.disabled = false; }
  };
  $$('#setForm [data-test]').forEach(b => { b.onclick = () => test(b.dataset.test, b); });
  $('#btnChatId').onclick = e => test('chatid', e.currentTarget);
  $('#btnYaSample').onclick = async e => {
    const btn = e.currentTarget;
    btn.disabled = true; $('#setError').textContent = '';
    try {
      await saveSettings();
      const r = await fetch('/api/yandex/sample', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth.token }, body: '{}' });
      if (!r.ok) throw new Error((await r.json()).error);
      const ctx = audioCtx(), src = ctx.createBufferSource();
      src.buffer = await decode(await r.arrayBuffer()); src.connect(ctx.destination); src.start();
      toast("Yandex ovozi ishlayapti");
    } catch (er) { $('#setError').textContent = er.message; }
    finally { btn.disabled = false; }
  };
  $('#btnPdf').onclick = async () => {
    if (!online) { toast('PDF hisobot faqat server rejimida ishlaydi'); return; }
    if ($('#pdfDay').dataset.bad) { toast("Sanani kk.oo.yyyy shaklida kiriting, masalan 04.12.2026"); return; }
    const day = dateGet('#pdfDay') || today();
    try {
      const r = await fetch('/api/report?day=' + day, { headers: { Authorization: 'Bearer ' + auth.token } });
      if (!r.ok) throw new Error((await r.json()).error);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await r.blob());
      a.download = 'bemorlar-' + day + '.pdf';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (er) { toast(er.message || "PDF olib bo'lmadi"); }
  };
}

/* ====== O'ZBEKCHA SANA TANLAGICH ======
   Brauzerning o'z kalendari kompyuter tilida (masalan, ruscha) chiqadi, shuning uchun o'zimiznikini ishlatamiz.
   Maydonda kk.oo.yyyy ko'rinadi, ichkarida esa YYYY-MM-DD saqlanadi (dateGet / dateSet). */
const UZ_MONTHS = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];
const UZ_WEEK = ['Du', 'Se', 'Ch', 'Pa', 'Ju', 'Sh', 'Ya'];
const isoToDmy = iso => iso ? iso.split('-').reverse().join('.') : '';
function dmyToIso(s) {
  const m = String(s).trim().match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})$/);
  if (!m) return null;
  const d = +m[1], mo = +m[2], y = +m[3], dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return y + '-' + pad(mo) + '-' + pad(d);
}
function dateGet(sel) { const el = typeof sel === 'string' ? $(sel) : sel; return el.dataset.iso || ''; }
function dateSet(sel, iso) {
  const el = typeof sel === 'string' ? $(sel) : sel, changed = (el.dataset.iso || '') !== (iso || '');
  if (changed) setTimeout(() => el.dispatchEvent(new Event('change')), 0);
  el.dataset.iso = iso || '';
  delete el.dataset.bad;
  el.classList.remove('bad');
  el.value = isoToDmy(iso);
}
let dpEl = null, dpInput = null, dpY = 0, dpM = 0;
function dpRender() {
  const sel = dateGet(dpInput), now = today(), first = new Date(Date.UTC(dpY, dpM, 1));
  const minY = +(dpInput.dataset.minYear || 1900), maxY = +now.slice(0, 4) + 1;
  const start = (first.getUTCDay() + 6) % 7;     // dushanbadan boshlanadi
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(Date.UTC(dpY, dpM, 1 - start + i)), iso = d.toISOString().slice(0, 10);
    const cls = ['dp-day', d.getUTCMonth() !== dpM ? 'out' : '', iso === now ? 'today' : '', iso === sel ? 'sel' : ''].filter(Boolean).join(' ');
    cells += `<button type="button" class="${cls}" data-iso="${iso}">${d.getUTCDate()}</button>`;
  }
  let years = '';
  for (let y = maxY; y >= minY; y--) years += `<option${y === dpY ? ' selected' : ''}>${y}</option>`;
  dpEl.innerHTML = `<div class="dp-head">
      <button type="button" class="dp-nav" data-step="-1" aria-label="Oldingi oy">‹</button>
      <select class="dp-month" aria-label="Oy">${UZ_MONTHS.map((m, i) => `<option value="${i}"${i === dpM ? ' selected' : ''}>${m}</option>`).join('')}</select>
      <select class="dp-year" aria-label="Yil">${years}</select>
      <button type="button" class="dp-nav" data-step="1" aria-label="Keyingi oy">›</button>
    </div>
    <div class="dp-grid">${UZ_WEEK.map(w => `<span class="dp-wd">${w}</span>`).join('')}${cells}</div>
    <div class="dp-foot"><button type="button" data-act="clear">Tozalash</button><button type="button" data-act="today">Bugun</button></div>`;
}
function dpOpen(input) {
  dpInput = input;
  const base = dateGet(input) || today();
  dpY = +base.slice(0, 4); dpM = +base.slice(5, 7) - 1;
  if (!dpEl) {
    dpEl = document.createElement('div');
    dpEl.className = 'datepicker';
    document.body.appendChild(dpEl);
    dpEl.addEventListener('mousedown', e => { if (!e.target.closest('select')) e.preventDefault(); });   // maydondan fokus ketmasin
    dpEl.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.step) { dpM += +b.dataset.step; if (dpM < 0) { dpM = 11; dpY--; } if (dpM > 11) { dpM = 0; dpY++; } dpRender(); return; }
      if (b.dataset.iso) { dateSet(dpInput, b.dataset.iso); dpClose(); return; }
      if (b.dataset.act === 'clear') { dateSet(dpInput, ''); dpClose(); }
      if (b.dataset.act === 'today') { dateSet(dpInput, today()); dpClose(); }
    });
    dpEl.addEventListener('change', e => {
      if (e.target.classList.contains('dp-month')) dpM = +e.target.value;
      if (e.target.classList.contains('dp-year')) dpY = +e.target.value;
      dpRender();
    });
  }
  dpRender();
  const r = input.getBoundingClientRect();
  dpEl.style.left = Math.max(8, Math.min(r.left + scrollX, scrollX + innerWidth - 300)) + 'px';
  dpEl.style.top = (r.bottom + scrollY + 4) + 'px';
  dpEl.hidden = false;
}
function dpClose() { if (dpEl) dpEl.hidden = true; dpInput = null; }
function setupDates() {
  $$('input.uzdate').forEach(el => {
    el.type = 'text';
    el.placeholder = 'kk.oo.yyyy';
    el.inputMode = 'numeric';
    el.autocomplete = 'off';
    el.maxLength = 10;
    el.addEventListener('focus', () => dpOpen(el));
    el.addEventListener('click', () => { if (!dpInput) dpOpen(el); });
    // Qo'lda yozish: raqamlar avtomatik kk.oo.yyyy ko'rinishiga keltiriladi
    el.addEventListener('input', () => {
      const d = el.value.replace(/\D/g, '').slice(0, 8);
      el.value = [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('.');
      const iso = dmyToIso(el.value);
      el.dataset.iso = iso || '';
      if (iso) { delete el.dataset.bad; el.classList.remove('bad'); dpY = +iso.slice(0, 4); dpM = +iso.slice(5, 7) - 1; if (dpInput === el) dpRender(); }
    });
    el.addEventListener('blur', () => {
      const bad = el.value.trim() && !dmyToIso(el.value);
      el.classList.toggle('bad', !!bad);
      if (bad) el.dataset.bad = '1'; else delete el.dataset.bad;
      setTimeout(() => { if (dpInput === el && document.activeElement !== el && !(dpEl && dpEl.contains(document.activeElement))) dpClose(); }, 150);
    });
    el.addEventListener('keydown', e => { if (e.key === 'Escape' || e.key === 'Tab') dpClose(); });
    if (el.form) el.form.addEventListener('reset', () => setTimeout(() => dateSet(el, ''), 0));
  });
  document.addEventListener('mousedown', e => {
    if (dpEl && !dpEl.hidden && !dpEl.contains(e.target) && e.target !== dpInput) dpClose();
  });
}

/* ====== SERVER, ROLLAR, ADMIN ====== */
const ROLE_TABS = { admin: ['reg', 'doc', 'board', 'info', 'adm'], registrator: ['reg', 'board', 'info'], doctor: ['doc', 'board', 'info'], guest: ['board', 'info'] };
const SEL = ['#fDoctor', '#docSelect', '#filterDoctor'];

function applyDoctors() {
  const list = state.doctors && state.doctors.length ? state.doctors : DEFAULT_DOCTORS;
  if (JSON.stringify(list) === JSON.stringify(DOCTORS)) return;
  const keep = SEL.map(s => $(s).value);
  DOCTORS = list;
  fillSelects();
  if (typeof lockDoctor === 'function' && $('#docSelect')) lockDoctor();
  SEL.forEach((s, i) => { if ([...$(s).options].some(o => o.value === keep[i])) $(s).value = keep[i]; });
}
// O'zgarishlar ketma-ket yuboriladi (avval bir nechta so'rov parallel ketib, eskisi yangisining ustidan yozib qo'yardi)
let pushing = false, dirty = false;
async function push() {
  if (!online || !auth.token || state.public) return;
  dirty = true;
  if (pushing) return;
  pushing = true;
  try {
    for (let i = 0; dirty && i < 10; i++) {
      dirty = false;
      const n = ops.length;
      const r = await fetch('/api/state', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth.token }, body: JSON.stringify({ state, base: serverVer }) });
      if (r.status === 401) { try { sessionStorage.setItem('shifoxona-msg', "Parolingiz o'zgartirildi yoki kirish muddati tugadi. Qayta kiring."); } catch (e) { /* e'tiborsiz */ } logout(); return; }
      const j = await r.json();
      // Boshqa kompyuter oldinroq yozgan: uning ma'lumotini olib, o'z amallarimizni ustiga qo'yamiz va qayta yuboramiz
      if (r.status === 403 && j.state) {   // server ruxsat bermadi: o'zgarish bekor, serverdagi to'g'ri holat olinadi
        ops = []; serverVer = j.version; adopt(j.state);
        if (boardActive()) checkCall(); else markHeard();
        renderAll(); toast(j.error); dirty = false; break;
      }
      if (r.status === 409) {
        serverVer = j.version; adopt(j.state);
        if (boardActive()) checkCall(); else markHeard();
        renderAll(); dirty = true; continue;
      }
      if (!r.ok) throw new Error(j.error);
      serverVer = Math.max(serverVer, j.version);
      ops.splice(0, n);
    }
  } catch (e) { toast("Server bilan aloqa yo'q. O'zgarishlar keyinroq yuboriladi." + (supportPhone() ? ' Nosozlik bo\'lsa, admin: ' + supportPhone() : '')); }
  finally { pushing = false; }
}
let pulling = false, pullAgain = false;
async function pull() {
  if (pulling) { pullAgain = true; return; }
  pulling = true;
  try {
    do {
      pullAgain = false;
      const tok = auth.token;
      const r = await fetch('/api/state', { cache: 'no-store', headers: tok ? { Authorization: 'Bearer ' + tok } : {} });
      if (!r.ok) throw new Error('server yo\'q');
      const j = await r.json();
      online = true;
      if (tok !== auth.token) { pullAgain = true; continue; }     // so'rov paytida tizimga kirildi: qaytadan olinadi
      if (tok && j.state && j.state.public) {   // sessiya tugagan (parol o'zgartirilgan yoki foydalanuvchi o'chirilgan)
        try { sessionStorage.setItem('shifoxona-msg', "Parolingiz o'zgartirildi yoki kirish muddati tugadi. Qayta kiring."); } catch (e) { /* e'tiborsiz */ }
        logout(); return;
      }
      if (tok && j.me) applyMe(j.me);
      if (j.version !== serverVer || (tok && state.public)) {
        serverVer = j.version;
        if (j.state || !tok) {
          adopt(j.state);
          if (boardActive()) checkCall(); else markHeard();
          renderAll();
          if ($('#adm').classList.contains('active') && isAdminRole()) { clearTimeout(auTimer); auTimer = setTimeout(loadAudit, 500); }
        }
      }
      if (tok && (!j.state || ops.length)) push();   // server bo'sh yoki yuborilmay qolgan o'zgarish bor
    } while (pullAgain);
  } catch (e) { /* server vaqtincha javob bermadi: keyingi xabarda qayta urinadi */ }
  finally { pulling = false; }
}
function logout() {
  const t = auth.token;
  try { sessionStorage.removeItem('shifoxona-auth'); } catch (e) { /* e'tiborsiz */ }
  const reload = () => location.reload();
  if (t && online) fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + t } }).then(reload, reload);
  else reload();
}
function applyRole(r) {
  role = ROLE_TABS[r] ? r : 'guest';
  const ok = ROLE_TABS[role];
  if (canSeePatients()) loadPatients();
  $$('.tab').forEach(b => { b.hidden = !ok.includes(b.dataset.tab); });
  $('#login').hidden = true;
  $('#btnLogout').hidden = !online;
  lockDoctor();
  $(`.tab[data-tab="${ok[0]}"]`).click();
}
// Shifokorga alohida login berilgan bo'lsa, u faqat o'z panelini ko'radi
function lockDoctor() {
  const sel = $('#docSelect'), id = role === 'doctor' ? (auth.doctorId || '') : '';
  if (id && [...sel.options].some(o => o.value === id)) sel.value = id;
  sel.disabled = !!id;
}
// Admin vazifani yoki shifokorni o'zgartirsa, keyingi yangilanishda kuchga kiradi
function applyMe(me) {
  const changed = me.role !== auth.role;
  auth.role = me.role; auth.doctorId = me.doctorId || ''; auth.login = me.login;
  try { sessionStorage.setItem('shifoxona-auth', JSON.stringify(auth)); } catch (e) { /* e'tiborsiz */ }
  if (changed && $('#login').hidden) applyRole(me.role); else lockDoctor();
}
async function startup() {
  if ('speechSynthesis' in window) speechSynthesis.getVoices();   // ovozlar ro'yxatini oldindan yuklaydi
  let th = null;
  try { th = localStorage.getItem('shifoxona-theme'); } catch (e) { /* e'tiborsiz */ }
  document.documentElement.dataset.theme = th || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  await pull();
  markHeard();                                             // ochilishdan oldingi chaqiruvlar qayta e'lon qilinmaydi
  await loadClips();
  await loadHospital();
  applyDoctors(); renderAll();
  if (!online) {                                           // server yo'q: kirish oynasi xabar bilan ko'rsatiladi, server tiklanganda sahifa yangilanadi
    $('#login').hidden = false; $('#loginError').textContent = OFFLINE_MSG;
    const retry = setInterval(() => fetch('/api/health', { cache: 'no-store' }).then(r => { if (r.ok) { clearInterval(retry); location.reload(); } }).catch(() => {}), 5000);
    return;
  }
  if (auth.token && auth.role) applyRole(auth.role);
  else {
    $('#login').hidden = false; $('#lLogin').focus();
    try { const m = sessionStorage.getItem('shifoxona-msg'); if (m) { $('#loginError').textContent = m; sessionStorage.removeItem('shifoxona-msg'); } } catch (e) { /* e'tiborsiz */ }
  }
  const es = new EventSource('/api/events');
  es.onmessage = e => {
    if (e.data === 'clips') loadClips();
    else if (e.data === 'patients') loadPatients();
    else if (e.data === 'hospital') loadHospital();
    else pull();
  };   // admin ovoz yozsa, tablo ham yangilaydi
  es.onopen = () => { pull(); loadClips(); };              // uzilishdan keyin o'tkazib yuborilgan o'zgarishlar olinadi
}

function renderMisc() {
  $('#ticker').hidden = !state.notice;
  $('#tickerText').textContent = state.notice || '';
  renderAdmin();
  if ($('#adm').classList.contains('active')) renderVoice();
  if ($('#info').classList.contains('active')) renderInfo();
}
function renderAdmin() {
  const rows = DOCTORS.map(d => {
    const ts = state.tickets.filter(t => t.doctorId === d.id);
    const waits = ts.filter(t => t.calledAt).map(t => t.calledAt - t.createdAt);
    return { d, total: ts.length, done: ts.filter(t => t.status === 'done').length,
      wait: waits.length ? Math.max(0, Math.round(waits.reduce((a, b) => a + b, 0) / waits.length / 60000)) : 0, avg: avgMinutes(d.id) };
  });
  const max = Math.max(1, ...rows.map(r => r.total));
  $('#statRows').innerHTML = rows.map(r => `<tr>
    <td>${esc(r.d.name)}<small>${esc(r.d.dept)}, ${esc(r.d.room)}</small></td>
    <td><span class="bar"><i style="width:${r.total / max * 100}%"></i></span>${r.total}</td>
    <td>${r.done}</td><td>${r.wait} daq.</td><td>${r.avg} daq.</td></tr>`).join('');
  if (document.activeElement !== $('#notice')) $('#notice').value = state.notice || '';
}

function setMenu(open) {
  document.body.classList.toggle('menu-open', open);
  $('#btnMenu').setAttribute('aria-expanded', open);
}

/* ====== BEMOR TELEFONI: talondagi QR-kod orqali o'z navbatini kuzatish ====== */
async function myTicketView(id) {
  document.body.classList.add('mt-mode');
  const box = $('#myTicket'); box.hidden = false;
  let last = '';
  const draw = async () => {
    try {
      const r = await fetch('/api/ticket/' + encodeURIComponent(id), { cache: 'no-store' }), j = await r.json();
      if (!r.ok) { box.innerHTML = `<div class="mt-card"><h1>Talon topilmadi</h1><p>${esc(j.error || '')}</p></div>`; return; }
      const big = { waiting: j.ahead === 0 ? 'Keyingi navbat sizniki!' : `Oldingizda ${j.ahead} kishi`, called: 'Sizni chaqirishdi! Xonaga kiring',
        done: 'Qabul tugadi. Sog\'ayib keting!', skipped: "Navbatingiz o'tib ketdi. Registraturaga murojaat qiling", cancelled: 'Navbat bekor qilingan' }[j.status] || j.status;
      box.innerHTML = `<div class="mt-card s-${esc(j.status)}">
        <div class="mt-brand">${$('.logo-svg').outerHTML}<b>${esc(j.hospital)}</b></div>
        <p class="mt-lbl">Sizning raqamingiz</p><div class="mt-num">${esc(j.number)}</div>
        <div class="mt-big">${esc(big)}</div>
        ${j.status === 'waiting' && j.ahead ? `<p>Taxminan <b>${j.minutes}</b> daqiqa kutasiz.</p>` : ''}
        ${j.onBreak && j.status === 'waiting' ? '<p class="mt-warn">Shifokor hozir tanaffusda.</p>' : ''}
        <p><b>${esc(j.doctor)}</b>${j.dept ? ', ' + esc(j.dept) : ''}<br>${esc(j.room)}</p>
        ${j.current && j.current !== j.number ? `<p>Hozir qabulda: <b>${esc(j.current)}</b></p>` : ''}
        ${j.status !== 'cancelled' ? `<a class="btn primary mt-dl" href="/api/ticket/${encodeURIComponent(id)}/chek" download>🧾 Chekni yuklab olish (PDF)</a>` : ''}
        <p class="mt-time">Yangilandi: ${esc(j.time)} · sahifa o'zi yangilanib turadi</p></div>`;
      if (j.status === 'called' && last && last !== 'called') {
        try { navigator.vibrate && navigator.vibrate([400, 200, 400]); } catch (e) { /* e'tiborsiz */ }
        try { beep(); } catch (e) { /* ovoz ruxsati yo'q */ }
      }
      last = j.status;
    } catch (e) { /* tarmoq uzildi: keyingi urinishda */ }
  };
  await draw();
  setInterval(draw, 10000);
}

/* ====== BOSHLASH ====== */
const myT = new URLSearchParams(location.search).get('t');
if (myT) myTicketView(myT);
else {
  setupDates();
  applyDoctors();
  fillSelects();
  bind();
  renderAll();
  tick();
  setInterval(tick, 1000);
  startup();
}