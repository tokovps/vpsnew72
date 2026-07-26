# 🚀 Telegram VPS & RDP Store Bot (Premium)

Bot Telegram untuk jualan VPS, RDP, AWS, Digital Ocean & produk digital lainnya.
Modular, realtime, anti double transaksi, dan siap deploy ke Render.

## ✨ Fitur

- 🛒 Katalog produk dinamis dengan **pagination** (admin dapat add/edit/delete realtime)
- 📸 Upload gambar produk via **foto Telegram** atau URL
- 👥 **Multi-admin** via `/addadmin`, `/removeadmin`, `/listadmins` (super-admin only)
- 💳 Pembayaran QRIS (gambar dapat diganti admin via foto/URL kapan saja)
- 📤 Upload bukti transfer
- 🔔 Notifikasi admin lengkap dengan tombol Approve / Reject
- 📦 Menu "Pesanan Saya" — hanya menampilkan order aktif (waiting_payment / waiting_review / processing)
- 👑 Admin panel tersembunyi (`/admin`)
- 📊 Dashboard realtime (total user, order, revenue, dll)
- 📢 Broadcast bilingual otomatis: Indonesian → English, preview/edit sebelum kirim, dan routing sesuai bahasa user
- 🔒 Anti double order / double click / double invoice / spam callback
- 🖼 Banner & caption dinamis
- ✏️ Semua menu pakai `editMessage` — chat tetap bersih

## 🛠 Tech Stack

- Node.js 18+ (LTS)
- Telegraf 4
- MongoDB + Mongoose
- Express (health endpoint + webhook)
- dotenv, axios, moment, Node.js crypto

## 📁 Struktur Folder

```
src/
├── commands/      # /start, /admin
├── handlers/      # user, order, admin flow
├── middlewares/   # auth, anti-spam
├── models/        # mongoose schemas
├── services/      # business logic
├── utils/         # format, invoice, safeEdit, locks
├── keyboards/     # inline keyboards
├── config/        # env + db
├── Bot.js         # registrasi handler
└── app.js         # entry point
```

## 🚀 Setup Lokal (VS Code)

```bash
git clone <repo-url>
cd telegram-vps-rdp-store
cp .env.example .env
# isi BOT_TOKEN, ADMIN_ID, ADMIN_USERNAME, MONGODB_URI
npm install
npm start
```

## 🔑 Cara mendapatkan credentials

| Variable | Cara Dapat |
|---|---|
| `BOT_TOKEN` | Chat [@BotFather](https://t.me/BotFather) → `/newbot` |
| `ADMIN_ID` | Chat [@userinfobot](https://t.me/userinfobot) → copy ID |
| `ADMIN_USERNAME` | Username Telegram admin (tanpa `@`) |
| `MONGODB_URI` | [MongoDB Atlas](https://cloud.mongodb.com) → Free cluster → Connect → Drivers |

## ☁️ Deploy ke Render

1. Push repo ke GitHub.
2. Di [Render](https://render.com): **New +** → **Web Service** → connect repo.
3. **Build Command**: `npm ci --omit=dev`
4. **Start Command**: `npm start`
5. **Environment Variables**: tambahkan semua dari `.env.example`.
6. (Opsional) Set `WEBHOOK_URL` ke URL Render Anda (misal `https://yourapp.onrender.com`) untuk mode webhook. Kosongkan untuk long polling.
7. Deploy. Cek `/health` endpoint untuk memastikan service hidup.

> 💡 Untuk Render Free Tier, set cron-job.org ping ke `/health` setiap 5 menit agar bot tidak sleep.

### ⚡ Deteksi QRIS AutoGoPay 1 Detik

Webhook AutoGoPay tetap menjadi jalur utama. Sebagai fallback, setiap invoice QRIS aktif diperiksa mulai 1 detik setelah dibuat dan dilanjutkan setiap 1 detik sampai status berubah menjadi lunas, expired, atau dibatalkan.

```env
AUTOGOPAY_POLL_MS=1000
AUTOGOPAY_SWEEP_MS=5000
AUTOGOPAY_BATCH_LIMIT=100
AUTOGOPAY_CONCURRENCY=8
```

Nilai polling tidak dapat diturunkan di bawah 1000 ms. Jika gateway mengirim HTTP 429 atau terjadi gangguan jaringan, watcher melakukan backoff singkat dan webhook tetap dapat memproses pembayaran lebih dahulu.

## 🧪 Verifikasi

```bash
# Validate dependencies
npm install --dry-run

# Lint
npm run lint
```

## 📜 Lisensi

MIT

## 🪙 Pembayaran USDT TRC20 Otomatis

Binance Pay telah diganti dengan pembayaran ke alamat wallet publik USDT TRC20. Bot membuat nominal invoice unik, memantau transaksi terkonfirmasi melalui TronGrid, lalu otomatis menjalankan provisioning VPS/RDP tanpa approval admin.

Atur wallet di **Admin Panel → Payment Center → USDT TRC20** atau gunakan:

```env
CRYPTO_TRC20_WALLET=alamat_wallet_tron_anda
TRONGRID_API_KEY=api_key_read_only_opsional
USDT_TRC20_CONTRACT=TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t
CRYPTO_POLL_MS=15000
```

Harga produk tetap diedit satu kali dalam IDR dan ditampilkan otomatis sebagai `Rp ... / $...`. Perubahan harga dan diskon admin langsung memengaruhi kedua nilai.


## 🌐 Broadcast Indonesian → English

Broadcast Admin mendukung teks, foto, dan video. Admin cukup menulis caption/pesan dalam Bahasa Indonesia; bot membuat satu terjemahan English, menampilkan preview kedua bahasa, lalu mengirim versi yang sesuai dengan pengaturan bahasa masing-masing user.

Konfigurasi paling sederhana menggunakan Google Cloud Translation:

```env
BROADCAST_TRANSLATION_PROVIDER=google
GOOGLE_TRANSLATE_API_KEY=your_api_key
BROADCAST_TRANSLATION_TIMEOUT_MS=15000
```

DeepL dan LibreTranslate juga didukung. Lihat `BROADCAST-AUTO-TRANSLATION.md` untuk konfigurasi lengkap. Jika API belum tersedia atau gagal, bot memakai terjemahan English fallback dan tombol Send Broadcast tetap aktif. Admin tetap dapat mengedit English secara manual bila diperlukan.
