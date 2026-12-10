'use strict';
// Eski data.json (yoki zaxira nusxa) dagi ma'lumotlarni MongoDB ga ko'chirish.
//   node mongoga-kochirish.js                                     -> data.json + arxiv papkasi
//   node mongoga-kochirish.js zaxira/data-2026-12-08.json         -> zaxira nusxadan
//   node mongoga-kochirish.js zaxira/data-2026-12-08.json --ustidan  -> MongoDB dagi bor ma'lumot o'chirilib, qaytadan yoziladi
// Ko'chirishdan oldin serverni to'xtating.
const fs = require('fs'), path = require('path');
const baza = require('./baza');

(async () => {
  const args = process.argv.slice(2), overwrite = args.includes('--ustidan');
  const file = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, 'data.json'));
  if (!fs.existsSync(file) || !fs.statSync(file).size) { console.log(`Fayl topilmadi yoki bo'sh: ${file}`); process.exit(1); }
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { console.log(`Fayl o'qilmadi (JSON emas): ${e.message}`); process.exit(1); }

  let store;
  try { store = await baza.connect(); }
  catch (e) { console.log(`MongoDB ga ulanib bo'lmadi (${baza.URI}): ${e.message}`); process.exit(1); }
  try {
    if (!overwrite && !(await store.isEmpty())) {
      console.log(`"${baza.DB_NAME}" bazasida allaqachon ma'lumot bor. Ustidan yozish uchun oxiriga --ustidan qo'shing.`);
      process.exitCode = 1; return;
    }
    const r = await store.importData(data, baza.readArchives(path.join(__dirname, 'arxiv')), overwrite);
    console.log(`Tayyor (${baza.DB_NAME}): ${r.users} foydalanuvchi, ${r.sessions} sessiya, ${r.patients} bemor, ${r.days} kunlik arxiv, ${r.audit} jurnal yozuvi ko'chirildi.`);
    console.log("Parollar Telegram xabari uchun maxfiy.key fayli bilan qulflangan: shu faylni server.js yonida saqlang.");
  } catch (e) { console.log('Xato: ' + e.message); process.exitCode = 1; }
  finally { await store.close(); }
})();
