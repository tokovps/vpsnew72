# Revisi VPSNEW63 — QRIS Otomatis ke Provisioning

Patokan revisi: `vpsnew63-main (1).zip`.

## Alur baru

1. User memilih VPS/RDP dan membuat invoice AutoGoPay.
2. User scan dan membayar QRIS.
3. AutoGoPay mengirim webhook bertanda tangan ke `POST /webhook`.
4. Bot memverifikasi `X-Signature`, mencocokkan transaction ID dan nominal.
5. Order diklaim secara atomik dari `waiting_payment` ke `processing`.
6. Provisioning VPS/RDP langsung dimulai tanpa tombol **Cek Status**.
7. Kredensial dikirim oleh alur provisioning yang sudah ada.

## Pengaman yang ditambahkan

- Tombol **Cek Status** dihapus dari tampilan pembayaran baru.
- Webhook tetap menjadi jalur tercepat.
- Background watcher memeriksa status invoice otomatis sebagai fallback jika webhook terlambat atau terlewat saat Render cold start.
- Satu invoice dijadwalkan diperiksa otomatis sesaat setelah QRIS dibuat.
- MongoDB conditional claim mencegah webhook dan watcher membuat VPS/RDP dua kali.
- Payload webhook/status dinormalisasi untuk bentuk `transaction`, `data.transaction`, atau `data`.
- Nominal webhook hanya dibandingkan jika field amount benar-benar tersedia.
- Metode pembayaran dikunci setelah invoice gateway dibuat agar transaction ID tidak terlepas dari order.
- Pembatalan AutoGoPay selalu memeriksa status gateway lebih dahulu:
  - jika sudah lunas, provisioning langsung dimulai;
  - jika masih pending, QRIS dibatalkan di AutoGoPay lebih dahulu;
  - jika status berubah saat proses cancel, bot mengecek ulang agar pembayaran tidak hilang.
- Invoice AutoGoPay aktif tidak dibatalkan secara buta oleh cron lokal.
- Status `expire/cancel` dari gateway otomatis menutup order lokal.
- Halaman `/payment/success` sekarang menjelaskan bahwa provisioning berjalan otomatis.

## File utama yang berubah

- `src/webhooks/index.js`
- `src/payments/autogopay.js`
- `src/services/autogopayPaymentWatcher.js` (baru)
- `src/services/paymentProcessor.js`
- `src/services/orderService.js`
- `src/handlers/userHandler.js`
- `src/handlers/orderHandler.js`
- `src/keyboards/user.js`
- `src/models/Order.js`
- `src/app.js`
- `src/Bot.js`

## Pengujian

- Syntax check seluruh JavaScript: PASS
- Revision 56: PASS
- Revision 59: PASS
- Revision 60: PASS
- Revision 61: PASS
- Revision 62: PASS
- Revision 63 automatic QRIS watcher: PASS
- Revision 63 atomic payment claim/idempotency: PASS
- USDT TRC20 regression: PASS
- Provision queue isolation: PASS
- Selective loading policy: PASS

Catatan: smoke test runtime penuh membutuhkan dependency npm terpasang dan kredensial eksternal aktif. ZIP tidak menyertakan `node_modules`; Render akan menjalankan instalasi dependency dari `package-lock.json` saat deployment.
