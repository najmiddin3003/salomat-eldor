'use strict';
// Kutubxonasiz xabar yuborish: Gmail (SMTP), Telegram bot va Yandex SpeechKit (o'zbekcha ovoz yaratish).
const net = require('net'), tls = require('tls'), http = require('http'), https = require('https'), crypto = require('crypto');

// Sinov uchun manzillarni almashtirish mumkin (oddiy ishlatishda kerak emas)
const TELEGRAM_URL = process.env.TELEGRAM_URL || 'https://api.telegram.org';
const YANDEX_TTS_URL = process.env.YANDEX_TTS_URL || 'https://tts.api.cloud.yandex.net';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = +(process.env.SMTP_PORT || 465);
const SMTP_TLS = process.env.SMTP_TLS !== '0';

// Oddiy HTTP(S) so'rov -> { status, json }
function request(url, { method = 'GET', headers = {}, body, timeout = 15000 } = {}) {
  return new Promise((ok, no) => {
    const u = new URL(url), lib = u.protocol === 'http:' ? http : https;
    const data = body == null ? null : Buffer.from(body);
    const r = lib.request(u, { method, headers: Object.assign({ 'User-Agent': 'shifoxona-navbat' }, headers, data ? { 'Content-Length': data.length } : {}) }, res => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* JSON emas */ }
        ok({ status: res.statusCode, json, text });
      });
      res.on('error', no);
    });
    r.on('error', () => no(new Error("Internetga ulanib bo'lmadi")));
    r.setTimeout(timeout, () => r.destroy(new Error('Xizmat javob bermadi (vaqt tugadi)')));
    r.end(data);
  });
}

/* ---------- Telegram ---------- */
// html=true bo'lsa matnda <b>, <tg-spoiler> ishlatiladi. Natija: xabar raqami (keyin o'chirish uchun)
async function sendTelegram(cfg, text, html) {
  if (!cfg || !cfg.token || !cfg.chatId) throw new Error('Telegram sozlanmagan');
  const body = Object.assign({ chat_id: cfg.chatId, text }, html ? { parse_mode: 'HTML' } : {});
  const r = await request(`${TELEGRAM_URL}/bot${cfg.token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!(r.json && r.json.ok)) throw new Error('Telegram: ' + ((r.json && r.json.description) || 'xabar yuborilmadi'));
  return r.json.result && r.json.result.message_id;
}
// Istalgan Telegram bot so'rovi (navbat olish boti uchun). Natija: result yoki xato
async function tgApi(cfg, method, body, timeout) {
  const r = await request(`${TELEGRAM_URL}/bot${cfg.token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), timeout: timeout || 15000 });
  if (!(r.json && r.json.ok)) throw new Error('Telegram: ' + ((r.json && r.json.description) || 'javob yo\'q'));
  return r.json.result;
}
// Faylni (masalan, PDF chekni) Telegram'ga hujjat qilib yuborish: bemor uni yuklab oladi
async function tgSendDocument(cfg, chatId, filename, buf, caption, extra) {
  const b = '----shifoxona' + crypto.randomBytes(8).toString('hex'), parts = [];
  const field = (k, v) => parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  field('chat_id', chatId);
  if (caption) { field('caption', caption); field('parse_mode', 'HTML'); }
  if (extra && extra.reply_markup) field('reply_markup', JSON.stringify(extra.reply_markup));
  parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="document"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`), buf, Buffer.from(`\r\n--${b}--\r\n`));
  const body = Buffer.concat(parts);
  const r = await request(`${TELEGRAM_URL}/bot${cfg.token}/sendDocument`, { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + b }, body, timeout: 30000 });
  if (!(r.json && r.json.ok)) throw new Error('Telegram: ' + ((r.json && r.json.description) || 'fayl yuborilmadi'));
  return r.json.result;
}
// Bot o'zi yuborgan xabarni o'chiradi (Telegram 48 soatgacha ruxsat beradi)
async function deleteTelegram(cfg, chatId, messageId) {
  const r = await request(`${TELEGRAM_URL}/bot${cfg.token}/deleteMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, message_id: messageId }) });
  return !!(r.json && r.json.ok);
}
// Botga oxirgi yozgan odamning chat ID si (admin botga /start yozgach)
async function telegramChatId(token) {
  const r = await request(`${TELEGRAM_URL}/bot${token}/getUpdates`);
  if (!(r.json && r.json.ok)) throw new Error("Telegram: bot tokeni noto'g'ri");
  const ups = r.json.result || [];
  for (let i = ups.length - 1; i >= 0; i--) {
    const m = ups[i].message || ups[i].my_chat_member || ups[i].channel_post;
    if (m && m.chat) return { chatId: String(m.chat.id), name: m.chat.first_name || m.chat.title || m.chat.username || '' };
  }
  throw new Error("Avval Telegram'da botingizga /start deb yozing, keyin qayta bosing");
}

/* ---------- Gmail (SMTP) ---------- */
const b64 = s => Buffer.from(s).toString('base64');
const wrap = s => s.replace(/.{1,76}/g, '$&\r\n');
const enc = s => '=?UTF-8?B?' + b64(s) + '?=';
function buildMail({ from, fromName, to, subject, text, attachments = [] }) {
  const bd = 'b' + crypto.randomBytes(12).toString('hex');
  const lines = [
    `From: ${enc(fromName || from)} <${from}>`, `To: <${to}>`, `Subject: ${enc(subject)}`, `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomBytes(10).toString('hex')}@shifoxona>`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${bd}"`, '',
    `--${bd}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(text))
  ];
  attachments.forEach(a => lines.push(`--${bd}`, `Content-Type: ${a.type}; name="${a.filename}"`, `Content-Disposition: attachment; filename="${a.filename}"`,
    'Content-Transfer-Encoding: base64', '', wrap(a.content.toString('base64'))));
  lines.push(`--${bd}--`, '');
  return lines.join('\r\n');
}
function sendMail(cfg, mail) {
  if (!cfg || !cfg.user || !cfg.pass) return Promise.reject(new Error('Gmail sozlanmagan'));
  return new Promise((resolve, reject) => {
    const sock = SMTP_TLS ? tls.connect({ host: SMTP_HOST, port: SMTP_PORT, servername: SMTP_HOST }) : net.connect({ host: SMTP_HOST, port: SMTP_PORT });
    let pending = '', lines = [], waiter = null, done = false;
    const queue = [];
    const finish = err => { if (done) return; done = true; err ? sock.destroy() : sock.end(); err ? reject(err) : resolve(); };
    sock.setTimeout(30000, () => finish(new Error('Pochta serveri javob bermadi')));
    sock.on('error', e => finish(new Error("Pochta serveriga ulanib bo'lmadi: " + e.message)));
    sock.on('data', d => {
      pending += d.toString('utf8');
      let i;
      while ((i = pending.indexOf('\r\n')) >= 0) {
        const line = pending.slice(0, i);
        pending = pending.slice(i + 2);
        lines.push(line);
        if (/^\d{3}(?: |$)/.test(line)) { queue.push({ code: +line.slice(0, 3), text: lines.join(' ') }); lines = []; }
      }
      if (waiter && queue.length) { const w = waiter; waiter = null; w(queue.shift()); }
    });
    const read = () => new Promise(ok => { if (queue.length) ok(queue.shift()); else waiter = ok; });
    const step = async (cmd, codes, msg) => {
      if (cmd != null) sock.write(cmd + '\r\n');
      const r = await read();
      if (!codes.includes(r.code)) throw new Error(msg || 'Pochta serveri: ' + r.text);
      return r;
    };
    (async () => {
      await step(null, [220]);
      await step('EHLO shifoxona', [250]);
      await step('AUTH LOGIN', [334]);
      await step(b64(cfg.user), [334]);
      await step(b64(cfg.pass), [235], "Gmail: email yoki App password noto'g'ri");
      await step(`MAIL FROM:<${cfg.user}>`, [250]);
      await step(`RCPT TO:<${mail.to}>`, [250, 251], "Qabul qiluvchi email noto'g'ri: " + mail.to);
      await step('DATA', [354]);
      const body = buildMail(Object.assign({ from: cfg.user }, mail)).replace(/^\./gm, '..');
      await step(body + '\r\n.', [250]);
      await step('QUIT', [221]).catch(() => {});   // xat allaqachon qabul qilingan
      finish();
    })().catch(finish);
  });
}

/* ---------- Yandex SpeechKit: o'zbekcha ovoz (zamira, yulduz, nigora) ---------- */
const RATE = 24000;
// Matnni ovozga aylantirib, tayyor WAV (24 kHz, mono) qaytaradi: boshidagi va oxiridagi jimlik kesiladi, balandlik tenglashtiriladi
async function yandexWav(cfg, text) {
  if (!cfg || !cfg.key) throw new Error('Yandex ovozi sozlanmagan');
  const hints = [{ voice: cfg.voice || 'zamira' }, { speed: String(cfg.speed || 0.9) }];
  if ((cfg.voice || 'zamira') !== 'nigora') hints.push({ role: 'neutral' });
  const r = await request(YANDEX_TTS_URL + '/tts/v3/utteranceSynthesis', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json', Authorization: 'Api-Key ' + cfg.key }, cfg.folder ? { 'x-folder-id': cfg.folder } : {}),
    body: JSON.stringify({ text, hints, outputAudioSpec: { rawAudio: { audioEncoding: 'LINEAR16_PCM', sampleRateHertz: String(RATE) } }, loudnessNormalizationType: 'LUFS' })
  });
  if (r.status === 401 || r.status === 403) throw new Error("Yandex: API kalit noto'g'ri yoki SpeechKit ruxsati yo'q");
  if (r.status !== 200) {
    const m = r.text.match(/"message"\s*:\s*"([^"]+)"/);
    throw new Error('Yandex: ' + (m ? m[1] : 'ovoz yaratilmadi (' + r.status + ')'));
  }
  // Javob bir nechta JSON bo'lakdan iborat bo'lishi mumkin: hamma audio bo'laklari ketma-ket qo'shiladi
  const parts = [...r.text.matchAll(/"data"\s*:\s*"([A-Za-z0-9+/=]+)"/g)].map(m => Buffer.from(m[1], 'base64'));
  if (!parts.length) throw new Error("Yandex: javobda ovoz yo'q");
  return toWav(trimPcm(Buffer.concat(parts)));
}
function trimPcm(buf) {
  const n = Math.floor(buf.length / 2), s = i => buf.readInt16LE(i * 2);
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(s(i)));
  if (!peak) return buf;
  const thr = peak * 0.05;
  let a = 0, b = n - 1;
  while (a < b && Math.abs(s(a)) < thr) a++;
  while (b > a && Math.abs(s(b)) < thr) b--;
  a = Math.max(0, a - Math.round(RATE * 0.04)); b = Math.min(n - 1, b + Math.round(RATE * 0.12));
  const out = Buffer.alloc((b - a + 1) * 2), g = 0.9 * 32767 / peak;
  for (let i = a; i <= b; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s(i) * g))), (i - a) * 2);
  return out;
}
function toWav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

module.exports = { sendTelegram, deleteTelegram, tgApi, tgSendDocument, telegramChatId, sendMail, yandexWav };