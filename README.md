# Salomat: elektron navbat tizimi (Node.js + MongoDB)

Barcha ma'lumot MongoDB da saqlanadi. Serverda va brauzerda ma'lumot saqlanmaydi.
Brauzerda faqat kirish tokeni (`sessionStorage`, oyna yopilganda o'chadi), mavzu va ovoz sozlamasi qoladi.

| Kolleksiya | Nima saqlanadi |
|---|---|
| `meta` | bugungi navbat holati, shifokorlar, sozlamalar, shifoxona ma'lumotlari |
| `users` | foydalanuvchilar (parollar scrypt bilan xeshlangan) |
| `sessions` | kirish sessiyalari (token xeshi; 30 kundan keyin MongoDB o'zi o'chiradi) |
| `login_fails` | noto'g'ri parol urinishlari (IP bo'yicha, o'zi o'chadi) |
| `patients` | bemorlar bazasi |
| `history` | kunlik arxiv (hisobot va statistika) |
| `audit` | amallar jurnali |
| `clips`, `tts` | chaqiruv ovozlari va Azure ovozi keshi |

## Prodga chiqarish

### Docker bilan (server + MongoDB)
1. `.env.example` ni `.env` ga nusxalang va to'ldiring: `MAXFIY_KALIT`, `ADMIN_PAROL`, `PUBLIC_URL`.
2. `docker compose up -d`
3. Oldiga HTTPS beradigan nginx qo'ying: `nginx.conf.example` ga qarang (`TRUST_PROXY=1`).

### Dockersiz
1. Node.js 20.19+ (tavsiya: 22) va MongoDB 4.2+ (yoki MongoDB Atlas).
2. `npm ci --omit=dev`
3. `.env` ni to'ldiring (`.env.example` ga qarang).
4. `node server.js` ni pm2 yoki systemd orqali ishga tushiring.

Server holatini tekshirish: `GET /api/health` (MongoDB ishlamasa 503 qaytaradi).

## Eski ma'lumotni ko'chirish (bir marta)
- MongoDB bo'sh bo'lsa, server birinchi ishga tushganda `data.json`, `arxiv/` va `ovozlar/` ni o'zi ko'chiradi.
- Zaxira nusxadan ko'chirish: `node mongoga-kochirish.js zaxira/data-YYYY-MM-DD.json` (bazani almashtirish uchun oxiriga `--ustidan`).
- `MAXFIY_KALIT` ga eski `maxfiy.key` faylining mazmunini yozing, aks holda eski parollar Telegram xabarida ko'rinmaydi (kirishga ta'sir qilmaydi).
- Ko'chirib bo'lgach `data.json`, `maxfiy.key` va `zaxira/` ni serverdan olib tashlang.

## Muhim
- Server **bitta nusxada** ishlashi kerak. Navbat holati tezlik uchun server xotirasida ham turadi va jonli yangilanishlar (SSE) shu jarayondan yuboriladi. Bir nechta nusxa (cluster, bir necha konteyner) ishga tushirmang.
- Muhim o'zgarishlar (navbat, foydalanuvchilar, bemorlar, sozlamalar) MongoDB ga yozilgandan keyingina tasdiqlanadi.
- Zaxira: Atlas backup yoki `mongodump` dan foydalaning. Ixtiyoriy ravishda `ZAXIRA_PAPKA` berilsa, server har kuni JSON nusxa ham yozadi.

## Parolni tiklash
Serverni to'xtatib: `node parol-tiklash.js <login> <yangi parol>`
