'use strict';
/* Telegram bot orqali oldindan navbat olish.
   Bemor botga /start yozadi -> shifokorni tanlaydi -> ism-familiya -> telefon -> talon oladi.
   Navbatiga 2 kishi qolganda va chaqirilganda bot unga xabar yuboradi.
   Server Telegram'ga o'zi murojaat qiladi (getUpdates), shuning uchun sayt internetda bo'lishi shart emas. */

module.exports = function startBot(ctx) {
  const { db, xabar, saveDb, broadcast, archive, audit, docsOf, localDay, normPhone, fmtPhone, stamp, H, receiptPdf } = ctx;
  const BOT = { login: 'telegram-bot', role: '' };
  const chats = new Map();               // chat -> { step, doctorId, name }
  let offset = 0, running = false, lastStart = null, lastError = '';
  if (!db.tgTickets || typeof db.tgTickets !== 'object') db.tgTickets = {};

  const cfg = () => db.settings.telegram || {};
  const enabled = () => !!(cfg().token && cfg().booking);
  const api = (m, b, t) => xabar.tgApi(cfg(), m, b, t);
  const say = (chat, text, extra) => api('sendMessage', Object.assign({ chat_id: chat, text, parse_mode: 'HTML' }, extra || {})).catch(e => console.error('[bot] ' + e.message));
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const money = n => +n > 0 ? String(Math.round(+n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + " so'm" : '';
  const MENU = { keyboard: [[{ text: '🎫 Navbat olish' }, { text: '🧾 Chekni yuklab olish' }], [{ text: 'ℹ️ Mening navbatim' }, { text: '❌ Navbatni bekor qilish' }]], resize_keyboard: true };
  // PDF chekni hujjat qilib yuboradi: bemor uni telefoniga yuklab oladi yoki chop etadi
  async function sendReceipt(chat, t, caption) {
    try {
      const pdf = receiptPdf && receiptPdf(t.id);
      if (!pdf) return;
      await xabar.tgSendDocument(cfg(), chat, `chek-${String(t.number).replace(/[^A-Za-z0-9-]/g, '')}.pdf`, pdf, caption || `🧾 Talon <b>${esc(t.number)}</b> cheki. Yuklab olish uchun faylni bosing.`, { reply_markup: MENU });
    } catch (e) { console.error('[bot] chek yuborilmadi: ' + e.message); }
  }

  // Bugungi holat (hech kim ochmagan bo'lsa ham yangi kun boshlanadi)
  function today() {
    const day = localDay();
    if (!db.state || db.state.day !== day) {
      if (db.state) archive(db.state);
      const p = db.state || {};
      db.state = { tickets: [], counters: {}, calls: [], breaks: {}, day, doctors: p.doctors, notice: p.notice };
    }
    return db.state;
  }
  function changed() { db.version++; archive(db.state); saveDb(); broadcast(db.version); watch(); }
  const myTickets = chat => Object.keys(db.tgTickets).filter(id => db.tgTickets[id].chat === chat)
    .map(id => (db.state && db.state.day === db.tgTickets[id].day && db.state.tickets.find(t => t.id === id)) || null).filter(Boolean);
  function position(st, t) {
    const waiting = st.tickets.filter(x => x.doctorId === t.doctorId && x.status === 'waiting')
      .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.createdAt - b.createdAt);
    const cur = st.tickets.find(x => x.doctorId === t.doctorId && x.status === 'called');
    const done = st.tickets.filter(x => x.doctorId === t.doctorId && x.status === 'done' && x.calledAt && x.doneAt);
    const avg = done.length ? Math.max(3, Math.round(done.reduce((a, x) => a + (x.doneAt - x.calledAt), 0) / done.length / 60000)) : 10;
    const ahead = t.status === 'waiting' ? waiting.findIndex(x => x.id === t.id) + (cur ? 1 : 0) : 0;
    return { ahead, minutes: ahead * avg, current: cur ? cur.number : '' };
  }
  const STATUS = { waiting: 'Kutmoqda', called: 'Chaqirildi', done: 'Qabul qilindi', skipped: "O'tkazib yuborildi", cancelled: 'Bekor qilingan' };
  function ticketText(st, t) {
    const d = docsOf(st).find(x => x.id === t.doctorId) || {}, p = position(st, t);
    return `Talon: <b>${esc(t.number)}</b> — ${esc(STATUS[t.status] || t.status)}\n${esc(d.name || '')}${d.dept ? ', ' + esc(d.dept) : ''}, ${esc(d.room || '')}` +
      (t.status === 'waiting' ? (p.ahead ? `\nOldingizda: <b>${p.ahead}</b> kishi, taxminan <b>${p.minutes}</b> daqiqa.` : '\nOldingizda hech kim yo\'q: keyingi navbat sizniki.') : '') +
      (p.current && p.current !== t.number ? `\nHozir qabulda: ${esc(p.current)}` : '');
  }

  async function showDoctors(chat) {
    const st = today(), docs = docsOf(st).filter(d => !(st.breaks || {})[d.id]);
    if (!docs.length) return say(chat, "Hozir qabul qilayotgan shifokor yo'q. Keyinroq urinib ko'ring.");
    chats.set(chat, { step: 'doctor' });
    return say(chat, `<b>${esc(H())}</b>\nQaysi shifokorga navbat olasiz?`, {
      reply_markup: { inline_keyboard: docs.map(d => [{ text: `${d.name} — ${d.dept}${d.price ? ', ' + money(d.price) : ''}`.slice(0, 60), callback_data: 'd:' + d.id }]) }
    });
  }
  async function book(chat, s, phoneDigits) {
    const st = today(), d = docsOf(st).find(x => x.id === s.doctorId);
    if (!d) { chats.delete(chat); return say(chat, "Bu shifokor endi ro'yxatda yo'q. Qaytadan boshlang: /start", { reply_markup: MENU }); }
    const active = st.tickets.filter(t => ['waiting', 'called'].includes(t.status));
    const dup = active.find(t => normPhone(t.phone) === phoneDigits && t.doctorId === d.id);
    if (dup) { chats.delete(chat); return say(chat, `Bu raqam bilan bu shifokorga navbat bor:\n${ticketText(st, dup)}`, { reply_markup: MENU }); }
    if (myTickets(chat).filter(t => ['waiting', 'called'].includes(t.status)).length >= 2) {
      chats.delete(chat); return say(chat, "Bir kunda bot orqali 2 tadan ortiq faol navbat olib bo'lmaydi.", { reply_markup: MENU });
    }
    st.counters = st.counters || {};
    st.counters[d.id] = (st.counters[d.id] || 0) + 1;
    const t = { id: Date.now().toString(36) + '-' + require('crypto').randomBytes(4).toString('hex'), number: d.prefix + '-' + String(st.counters[d.id]).padStart(3, '0'),
      name: s.name, phone: fmtPhone(phoneDigits), doctorId: d.id, priority: 0, status: 'waiting', createdAt: Date.now(), calledAt: null, doneAt: null, src: 'telegram' };
    st.tickets.push(t);
    db.tgTickets[t.id] = { chat, day: st.day, near: position(st, t).ahead <= 2, called: false, end: false, paid: false };   // oldida kam odam bo'lsa, tasdiq xabarining o'zi yetarli
    audit(BOT, `Telegram orqali navbat olindi: ${t.number} (${t.name}, ${d.name})`);
    chats.delete(chat);
    changed();
    return say(chat, `✅ <b>Navbat olindi!</b>\n\n${ticketText(st, t)}\n\n` +
      `Shifoxonaga kelganingizda registraturaga talon raqamingizni ayting${d.price ? ' va qabul narxini (' + money(d.price) + ') to\'lang' : ''}.\n` +
      'Navbatingizga 2 kishi qolganda va sizni chaqirishganda shu yerga xabar keladi.', { reply_markup: MENU })
      .then(() => sendReceipt(chat, t));
  }
  async function receipts(chat) {
    const mine = myTickets(chat).filter(t => t.status !== 'cancelled');
    if (!mine.length) return say(chat, "Bugun sizda navbat yo'q, shuning uchun chek ham yo'q.", { reply_markup: MENU });
    for (const t of mine) await sendReceipt(chat, t);
  }
  async function cancelMine(chat) {
    const st = today(), mine = myTickets(chat).filter(t => t.status === 'waiting');
    if (!mine.length) return say(chat, "Bekor qilinadigan navbatingiz yo'q.", { reply_markup: MENU });
    mine.forEach(t => { t.status = 'cancelled'; db.tgTickets[t.id].end = true; audit(BOT, `Telegram orqali navbat bekor qilindi: ${t.number} (${t.name})`); });
    changed();
    return say(chat, `Navbat bekor qilindi: ${mine.map(t => '<b>' + esc(t.number) + '</b>').join(', ')}`, { reply_markup: MENU });
  }
  async function status(chat) {
    const st = today(), mine = myTickets(chat);
    if (!mine.length) return say(chat, "Bugun sizda navbat yo'q. Navbat olish uchun «🎫 Navbat olish» ni bosing.", { reply_markup: MENU });
    return say(chat, mine.map(t => ticketText(st, t)).join('\n\n'), { reply_markup: MENU });
  }

  async function handle(u) {
    if (u.callback_query) {
      const q = u.callback_query, chat = String(q.message.chat.id), m = /^d:(.+)$/.exec(q.data || '');
      api('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
      if (!m || !enabled()) return;
      const d = docsOf(today()).find(x => x.id === m[1]);
      if (!d) return say(chat, "Shifokor topilmadi. /start");
      chats.set(chat, { step: 'name', doctorId: d.id });
      return say(chat, `Tanlandi: <b>${esc(d.name)}</b> (${esc(d.dept)}, ${esc(d.room)}).\n\nIsm va familiyangizni yozing.\nMasalan: <i>Aliyev Vali</i>`, { reply_markup: { remove_keyboard: true } });
    }
    const msg = u.message;
    if (!msg || !msg.chat || msg.chat.type !== 'private') return;
    const chat = String(msg.chat.id), text = String(msg.text || '').trim();
    if (/^\/start\b/.test(text)) lastStart = { chatId: chat, name: msg.chat.first_name || msg.chat.username || '' };
    if (!enabled()) return;
    if (/^\/start\b/.test(text) || text === '🎫 Navbat olish' || text === '/navbat_olish') {
      if (/^\/start\b/.test(text)) await say(chat, `Assalomu alaykum! Bu <b>${esc(H())}</b> boti.\nBu yerda uydan turib navbat olishingiz mumkin.`, { reply_markup: MENU });
      return showDoctors(chat);
    }
    if (text === 'ℹ️ Mening navbatim' || text === '/navbat') return status(chat);
    if (text === '❌ Navbatni bekor qilish' || text === '/bekor') return cancelMine(chat);
    if (text === '🧾 Chekni yuklab olish' || text === '/chek') return receipts(chat);
    const s = chats.get(chat);
    if (s && s.step === 'name') {
      const name = text.replace(/\s+/g, ' ');
      if (name.split(' ').length < 2 || name.length < 5 || name.length > 60 || /[\d<>/]/.test(name)) return say(chat, "Ism va familiyani to'liq yozing. Masalan: <i>Aliyev Vali</i>");
      s.name = name; s.step = 'phone';
      return say(chat, "Telefon raqamingizni yuboring: pastdagi tugmani bosing yoki yozing.\nMasalan: <i>+998 90 123 45 67</i>", {
        reply_markup: { keyboard: [[{ text: '📱 Raqamimni yuborish', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } });
    }
    if (s && s.step === 'phone') {
      const dg = normPhone(msg.contact ? msg.contact.phone_number : text);
      if (!dg) return say(chat, "Raqam noto'g'ri. O'zbekiston raqamini yozing, masalan: <i>+998 90 123 45 67</i>");
      return book(chat, s, dg);
    }
    return say(chat, 'Quyidagi tugmalardan birini tanlang.', { reply_markup: MENU });
  }

  // Bemorga eslatma: navbatiga 2 kishi qolganda, chaqirilganda, o'tkazib yuborilganda
  function watch() {
    if (!cfg().token || !db.state) return;
    const st = db.state;
    Object.keys(db.tgTickets).forEach(id => {
      const w = db.tgTickets[id];
      if (w.day !== st.day) { if (w.day < localDay(-2)) delete db.tgTickets[id]; return; }
      if (w.end) return;
      const t = st.tickets.find(x => x.id === id);
      if (!t) { w.end = true; return; }
      const d = docsOf(st).find(x => x.id === t.doctorId) || {};
      // Registraturada to'langach, "To'landi" belgili yangi chek yuboriladi
      if (t.pay && !w.paid) { w.paid = true; sendReceipt(w.chat, t, `✅ To'lov qabul qilindi. Talon <b>${esc(t.number)}</b> uchun yangi chek.`); }
      // Chaqirilganda va shifokor qayta chaqirganda ham xabar boradi
      const calls = (st.calls || []).filter(c => c.ticketId === t.id).length;
      if (t.status === 'called' && (!w.called || calls > (w.calls || 1))) {
        const again = w.called;
        w.called = true; w.calls = Math.max(calls, 1);
        say(w.chat, `🔔 <b>${again ? 'Sizni qayta chaqirishyapti!' : 'Navbatingiz keldi! Sizni chaqirishdi!'}</b>\nTalon <b>${esc(t.number)}</b>: <b>${esc(d.room || '')}</b> ga kiring (${esc(d.name || '')}).`);
      } else if (t.status === 'waiting' && !w.near) {
        const p = position(st, t);
        if (p.ahead <= 2) { w.near = true; say(w.chat, `⏳ Navbatingizga <b>${p.ahead}</b> kishi qoldi (talon ${esc(t.number)}, ${esc(d.room || '')}). Iltimos, xona oldida bo'ling.`); }
      } else if (t.status === 'skipped') {
        w.end = true; say(w.chat, `Navbatingiz (${esc(t.number)}) o'tib ketdi. Registraturaga murojaat qiling — sizni navbatga qaytarishadi.`);
      } else if (t.status === 'done' || t.status === 'cancelled') w.end = true;
    });
  }

  async function loop() {
    if (running) return;
    running = true;
    while (true) {
      if (!enabled()) { await new Promise(r => setTimeout(r, 5000)); continue; }
      try {
        const ups = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 35000);
        lastError = '';
        for (const u of ups) {
          offset = u.update_id + 1;
          try { await handle(u); } catch (e) { console.error('[bot] ' + e.message); }
        }
      } catch (e) {
        lastError = e.message;
        await new Promise(r => setTimeout(r, 5000));
      }
    }
  }
  loop();
  return { watch, lastStart: () => lastStart, status: () => ({ on: enabled(), error: lastError }) };
};