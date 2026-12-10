'use strict';
// Parolni unutgan bo'lsangiz: server kompyuterida parolni yangilash (ma'lumotlar MongoDB da).
//   1) Serverni to'xtating (u ishlayotgan terminalda Ctrl + C)
//   2) Shu papkada yozing:   node parol-tiklash.js admin YangiParol123
//   3) Serverni qayta yoqing: node server.js
const fs = require('fs'), path = require('path'), crypto = require('crypto'), net = require('net');
const baza = require('./baza');
const [login, pass] = process.argv.slice(2);

if (!login || !pass) {
  console.log("Ishlatish:  node parol-tiklash.js <login> <yangi parol>\nMasalan:   node parol-tiklash.js admin YangiParol123");
  process.exit(1);
}
if (pass.length < 6) { console.log("Parol kamida 6 belgi bo'lsin."); process.exit(1); }

// Server ishlab tursa, u eski parolni xotirada ushlab turadi: avval to'xtatish kerak
const port = +(process.env.PORT || 3000);
const sock = net.connect(port, '127.0.0.1');
sock.on('connect', () => {
  sock.destroy();
  console.log("Server hali ishlayapti! Avval uni to'xtating (server terminalida Ctrl + C), keyin bu buyruqni qayta yozing.");
  process.exit(1);
});
sock.on('error', async () => {
  let store;
  try { store = await baza.connect(); }
  catch (e) { console.log(`MongoDB ga ulanib bo'lmadi (${baza.URI}): ${e.message}`); process.exit(1); }
  try {
    const users = await store.col.users.find().toArray();
    const u = users.find(x => x.login === login || (x.email && x.email.toLowerCase() === login.toLowerCase()));
    if (!u) { console.log(`"${login}" foydalanuvchisi topilmadi. Bor loginlar: ` + users.map(x => x.login).join(', ')); process.exit(1); }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = 'scrypt$' + salt + '$' + crypto.scryptSync(pass, salt, 32).toString('hex');
    // Telegram xabari uchun oxirgi parol (server bilan bir xil kalit: .env dagi MAXFIY_KALIT)
    const kf = path.join(__dirname, 'maxfiy.key');
    const hex = process.env.MAXFIY_KALIT || (fs.existsSync(kf) ? fs.readFileSync(kf, 'utf8') : '');
    const key = Buffer.from(String(hex).trim(), 'hex');
    const set = { pass: hash };
    if (key.length === 32) {
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv), enc = Buffer.concat([c.update(pass, 'utf8'), c.final()]);
      set.lastPass = [iv, c.getAuthTag(), enc].map(x => x.toString('base64')).join('.');
    }
    await store.col.users.updateOne({ _id: u._id }, { $set: set });
    // Shu foydalanuvchining barcha eski sessiyalari yopiladi
    await store.col.sessions.deleteMany({ login: u.login });
    console.log(`Tayyor: "${u.login}" paroli yangilandi. Endi serverni yoqing: node server.js`);
  } finally { await store.close(); }
});
