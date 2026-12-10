'use strict';
/* MongoDB bilan ishlash qatlami.
   Server ma'lumotni xotirada (db obyektida) ushlab turadi, xuddi avvalgidek ishlaydi;
   saveDb() chaqirilganda faqat o'zgargan hujjatlar MongoDB ga yoziladi.

   Kolleksiyalar:
     meta      - { _id: 'main', state, version, hospital, settings, tgTickets, tgDelete, lastReport, ... }
     users     - foydalanuvchilar (_id: ichki identifikator)
     sessions  - { _id: token xeshi, login, role, at, mustChange, expiresAt }  (muddati o'tgani o'zi o'chadi)
     login_fails - noto'g'ri parol urinishlari (IP bo'yicha, o'zi o'chadi)
     clips     - yozib olingan chaqiruv ovozlari { _id: kalit, data (wav), mtime }
     tts       - Azure ovozi keshi { _id: sha1, data (mp3), at }
     patients  - bemorlar bazasi (_id = bemor id)
     history   - kunlik arxiv { _id: 'YYYY-MM-DD', tickets, doctors }
     audit     - amallar jurnali { at, login, role, text }

   Sozlash (.env fayli yoki muhit o'zgaruvchilari):
     MONGODB_URI=mongodb://127.0.0.1:27017
     MONGODB_DB=salomat */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { MongoClient, Binary } = require('mongodb');

// .env faylini o'qish (qo'shimcha kutubxonasiz)
function loadEnv(dir) {
  const f = path.join(dir, '.env');
  if (!fs.existsSync(f)) return;
  fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) return;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (process.env[m[1]] == null) process.env[m[1]] = v;
  });
}
loadEnv(__dirname);
const URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017';
const DB_NAME = process.env.MONGODB_DB || 'salomat';
// meta hujjatidagi maydonlar (qolganlari alohida kolleksiyalarda)
const META_KEYS = ['state', 'version', 'hospital', 'settings', 'tgTickets', 'tgDelete', 'lastReport', 'lastReportAt', 'lastReportError'];
const SESSION_MS = 30 * 864e5;   // sessiya muddati: 30 kun
const newId = () => crypto.randomBytes(12).toString('hex');
const strip = d => { if (d) delete d._id; return d; };

async function connect() {
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const mdb = client.db(DB_NAME);
  const col = {
    meta: mdb.collection('meta'), users: mdb.collection('users'), sessions: mdb.collection('sessions'),
    patients: mdb.collection('patients'), history: mdb.collection('history'), audit: mdb.collection('audit'),
    fails: mdb.collection('login_fails'), clips: mdb.collection('clips'), tts: mdb.collection('tts')
  };
  await col.audit.createIndex({ at: 1 });
  await col.audit.createIndex({ login: 1 });
  await col.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await col.sessions.createIndex({ login: 1 });
  await col.fails.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

  // Oxirgi yozilgan holat (JSON ko'rinishida): faqat farq qilganlari qayta yoziladi
  const snap = { meta: new Map(), users: new Map(), patients: new Map(), history: new Map() };
  let auditQueue = [];

  /* ---------- Yuklash ---------- */
  async function isEmpty() { return !(await col.meta.findOne({ _id: 'main' })); }

  // historyFrom: shu kundan boshlab arxiv xotiraga olinadi (eskisi faqat MongoDB da qoladi)
  async function load(historyFrom) {
    const meta = (await col.meta.findOne({ _id: 'main' })) || {};
    const db = {};
    META_KEYS.forEach(k => { if (meta[k] !== undefined) db[k] = meta[k]; });
    db.users = (await col.users.find().toArray()).map(u => { u._id = String(u._id); return u; });
    db.patients = (await col.patients.find().toArray()).map(strip);
    db.history = {};
    (await col.history.find({ _id: { $gte: historyFrom } }).toArray()).forEach(h => { const k = h._id; db.history[k] = strip(h); });
    // Yuklangan holat "yozilgan" deb belgilanadi
    snap.meta.set('main', JSON.stringify(metaDoc(db)));
    db.users.forEach(u => snap.users.set(u._id, JSON.stringify(u)));
    db.patients.forEach(p => snap.patients.set(p.id, JSON.stringify(p)));
    Object.keys(db.history).forEach(k => snap.history.set(k, JSON.stringify(db.history[k])));
    return db;
  }
  const metaDoc = db => { const o = {}; META_KEYS.forEach(k => { if (db[k] !== undefined) o[k] = db[k]; }); return o; };

  /* ---------- Yozish ---------- */
  // entries: [kalit, obyekt]; deletes: xotirada yo'q bo'lganlari bazadan ham o'chiriladi
  async function sync(name, entries, deletes) {
    const s = snap[name], ops = [], next = new Map(), seen = new Set();
    for (const [key, obj] of entries) {
      const json = JSON.stringify(obj);
      seen.add(key);
      if (s.get(key) === json) continue;
      const doc = JSON.parse(json); doc._id = key;
      ops.push({ replaceOne: { filter: { _id: key }, replacement: doc, upsert: true } });
      next.set(key, json);
    }
    const gone = deletes ? [...s.keys()].filter(k => !seen.has(k)) : [];
    gone.forEach(k => ops.push({ deleteOne: { filter: { _id: k } } }));
    if (!ops.length) return;
    await col[name].bulkWrite(ops, { ordered: false });
    next.forEach((v, k) => s.set(k, v));
    gone.forEach(k => s.delete(k));
  }

  async function write(db) {
    (db.users || []).forEach(u => { if (!u._id) u._id = newId(); });
    await sync('meta', [['main', metaDoc(db)]], false);
    await sync('users', (db.users || []).map(u => [u._id, u]), true);
    await sync('patients', (db.patients || []).map(p => [p.id, p]), true);
    await sync('history', Object.keys(db.history || {}).map(k => [k, db.history[k]]), false);   // eski kunlar xotiradan chiqsa ham bazada qoladi
    if (auditQueue.length) {
      const batch = auditQueue; auditQueue = [];
      try { await col.audit.insertMany(batch, { ordered: true }); }
      catch (e) { auditQueue = batch.concat(auditQueue); throw e; }
    }
  }

  // saveDb(): o'zgarishlar navbat bilan, ketma-ket yoziladi. Xato bo'lsa 3 soniyadan keyin qayta urinadi.
  let current = null, dirty = false, dbRef = null, lastError = '';
  function save(db) {
    dbRef = db; dirty = true;
    if (!current) current = run();
    return current;
  }
  async function run() {
    try {
      while (dirty) {
        dirty = false;
        try { await write(dbRef); lastError = ''; }
        catch (e) {
          dirty = true;
          if (lastError !== e.message) console.error('[mongodb] yozilmadi: ' + e.message);
          lastError = e.message;
          await new Promise(r => setTimeout(r, 3000));
        }
      }
    } finally { current = null; }
  }
  const flush = () => current || Promise.resolve();
  const isSaved = (name, key, obj) => snap[name].get(key) === JSON.stringify(obj);

  /* ---------- Arxiv va jurnal ---------- */
  // Kunlar oralig'idagi arxiv: MongoDB dagisi + xotiradagi (hali yozilmagan bo'lishi mumkin) yangi holat
  async function historyRange(from, to, memory) {
    const out = {};
    (await col.history.find({ _id: { $gte: from, $lte: to } }).toArray()).forEach(h => { const k = h._id; out[k] = strip(h); });
    Object.keys(memory || {}).forEach(k => { if (k >= from && k <= to) out[k] = memory[k]; });
    return out;
  }
  function auditAdd(e) { auditQueue.push(e); }
  async function auditFind({ from, to, login, q, limit }) {
    await flush();
    const f = { at: { $gte: from, $lt: to } };
    if (login) f.login = login;
    if (q) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      f.$or = [{ login: re }, { text: re }];
    }
    return col.audit.find(f, { projection: { _id: 0 } }).sort({ at: -1 }).limit(limit || 2000).toArray();
  }
  async function auditLogins() { await flush(); return (await col.audit.distinct('login')).sort(); }

  /* ---------- To'liq nusxa (zaxira, yuklab olish): eski data.json bilan bir xil ko'rinishda ---------- */
  async function dump(db) {
    await flush();
    const out = metaDoc(db);
    out.users = db.users; out.patients = db.patients;
    out.sessions = {};
    (await col.sessions.find().toArray()).forEach(x => { const k = x._id; delete x._id; delete x.expiresAt; out.sessions[k] = x; });
    out.history = await historyRange('0000-00-00', '9999-99-99', db.history);
    out.audit = (await col.audit.find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(10000).toArray()).reverse();
    return out;
  }

  /* ---------- Eski data.json (yoki zaxira nusxa) dan ko'chirish ---------- */
  // data: data.json mazmuni; archives: arxiv/YYYY-MM.json fayllari mazmuni (ixtiyoriy)
  async function importData(data, archives, overwrite) {
    if (!(await isEmpty()) && !overwrite) throw new Error("MongoDB bazasida allaqachon ma'lumot bor");
    if (overwrite) await Promise.all(['meta', 'users', 'sessions', 'patients', 'history', 'audit'].map(n => col[n].deleteMany({})));   // ovozlar o'chmaydi
    const meta = { _id: 'main' };
    META_KEYS.forEach(k => { if (data[k] !== undefined) meta[k] = data[k]; });
    await col.meta.replaceOne({ _id: 'main' }, meta, { upsert: true });
    const users = (Array.isArray(data.users) ? data.users : []).map(u => Object.assign({}, u, { _id: newId() }));
    if (users.length) await col.users.insertMany(users);
    const ses = Object.keys(data.sessions || {}).map(k => Object.assign({}, data.sessions[k], { _id: k, expiresAt: new Date((+data.sessions[k].at || Date.now()) + SESSION_MS) }))
      .filter(x => x.expiresAt > new Date());
    if (ses.length) await col.sessions.insertMany(ses);
    const pats = (Array.isArray(data.patients) ? data.patients : []).filter(p => p && p.id).map(p => Object.assign({}, p, { _id: p.id }));
    if (pats.length) await col.patients.insertMany(pats);
    const hist = {};
    (archives || []).forEach(a => Object.assign(hist, a));
    Object.assign(hist, data.history || {});
    const hd = Object.keys(hist).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).map(k => Object.assign({}, hist[k], { _id: k }));
    if (hd.length) await col.history.insertMany(hd);
    const au = (Array.isArray(data.audit) ? data.audit : []).map(e => ({ at: e.at, login: e.login, role: e.role || '', text: e.text }));
    if (au.length) await col.audit.insertMany(au);
    return { users: users.length, sessions: ses.length, patients: pats.length, days: hd.length, audit: au.length };
  }

  /* ---------- Sessiyalar: har so'rovda to'g'ridan-to'g'ri MongoDB dan o'qiladi ---------- */
  const sessions = {
    async get(key) {
      const x = await col.sessions.findOne({ _id: key });
      if (!x || !(x.expiresAt > new Date())) return null;   // TTL o'chirishi 1 daqiqagacha kechikishi mumkin
      return x;
    },
    create: (key, doc) => col.sessions.insertOne(Object.assign({}, doc, { _id: key, expiresAt: new Date(doc.at + SESSION_MS) })),
    remove: key => col.sessions.deleteOne({ _id: key }),
    removeByLogin: (login, exceptKey) => col.sessions.deleteMany(exceptKey ? { login, _id: { $ne: exceptKey } } : { login }),
    rename: (oldLogin, newLogin) => col.sessions.updateMany({ login: oldLogin }, { $set: { login: newLogin } }),
    clearMustChange: key => col.sessions.updateOne({ _id: key }, { $unset: { mustChange: '' } })
  };
  /* ---------- Parolni taxmin qilishdan himoya (IP bo'yicha) ---------- */
  const fails = {
    get: async ip => (await col.fails.findOne({ _id: ip })) || { n: 0, until: 0 },
    set: (ip, f) => col.fails.replaceOne({ _id: ip }, { n: f.n, until: f.until, expiresAt: new Date(Math.max(f.until, Date.now()) + 15 * 60000) }, { upsert: true }),
    clear: ip => col.fails.deleteOne({ _id: ip })
  };
  /* ---------- Chaqiruv ovozlari (wav) va Azure keshi (mp3) ---------- */
  const toBuf = d => !d ? null : Buffer.isBuffer(d) ? d : d._bsontype === 'Binary' ? Buffer.from(d.buffer.subarray(0, d.position)) : Buffer.from(d);
  const clips = {
    async index() { const o = {}; (await col.clips.find({}, { projection: { mtime: 1 } }).toArray()).forEach(x => { o[x._id] = x.mtime; }); return o; },
    get: async key => toBuf(((await col.clips.findOne({ _id: key })) || {}).data),
    async put(key, buf) { const mtime = Date.now(); await col.clips.replaceOne({ _id: key }, { data: new Binary(buf), mtime }, { upsert: true }); return mtime; },
    remove: key => col.clips.deleteOne({ _id: key }),
    count: () => col.clips.countDocuments()
  };
  const tts = {
    get: async key => toBuf(((await col.tts.findOne({ _id: key })) || {}).data),
    put: (key, buf) => col.tts.replaceOne({ _id: key }, { data: new Binary(buf), at: Date.now() }, { upsert: true })
  };
  const ping = () => mdb.command({ ping: 1 });

  return { client, col, isEmpty, load, save, flush, isSaved, historyRange, auditAdd, auditFind, auditLogins, dump, importData,
    sessions, fails, clips, tts, ping,
    close: async () => { await flush(); await client.close(); } };
}

// Eski arxiv papkasidagi (arxiv/YYYY-MM.json) fayllarni o'qish
function readArchives(dir) {
  try {
    return fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}\.json$/.test(f)).map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  } catch (e) { return []; }
}

module.exports = { connect, readArchives, URI, DB_NAME, SESSION_MS };
