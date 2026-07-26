# Revisi VPSNEW64 — AutoGoPay QRIS Deteksi 1 Detik

## Tujuan

Menghilangkan jeda lama setelah user membayar QRIS agar pembayaran tidak dianggap gagal dan user tidak perlu menekan tombol status atau menghubungi admin.

## Perubahan utama

1. Invoice AutoGoPay mulai diperiksa **1 detik setelah QRIS dibuat**.
2. Selama status masih `pending`, watcher menjadwalkan pemeriksaan berikutnya setiap **1 detik**.
3. Webhook bertanda tangan tetap menjadi jalur utama dan dapat memproses pembayaran lebih cepat daripada polling.
4. Recovery sweep berjalan tiap 5 detik untuk mengaktifkan kembali watcher invoice setelah restart/cold start.
5. Request status untuk invoice yang sama tidak dibiarkan overlap dalam satu proses.
6. Jika gateway mengirim `429` atau jaringan gagal, watcher melakukan backoff singkat agar tidak memperparah rate limit.
7. Transisi `waiting_payment -> processing` tetap atomik di MongoDB sehingga webhook dan watcher tidak dapat membuat VPS/RDP dua kali.
8. Setelah pembayaran diklaim, pesan invoice langsung berubah menjadi **PEMBAYARAN TERDETEKSI** sebelum pekerjaan provisioning masuk atau menunggu antrean.
9. Teks pembayaran menjelaskan bahwa pengecekan otomatis berjalan tiap ±1 detik, user tidak perlu membayar ulang atau menghubungi admin.

## Environment

```env
AUTOGOPAY_POLL_MS=1000
AUTOGOPAY_SWEEP_MS=5000
AUTOGOPAY_BATCH_LIMIT=100
AUTOGOPAY_CONCURRENCY=8
```

`AUTOGOPAY_POLL_MS` memiliki batas minimum 1000 ms.

## Catatan operasional

Target aplikasi adalah mendeteksi status gateway pada siklus sekitar satu detik dalam kondisi normal. Waktu aktual tetap dipengaruhi oleh waktu AutoGoPay menerima settlement, latensi webhook/API, jaringan, cold start, dan rate limit provider.

## Verifikasi

```bash
npm run test:revision64
npm run lint
```
