# VPSNEW65 — Paid Provider-Aware Queue

## Tujuan revisi

Pembelian VPS maupun RDP tidak lagi ditolak hanya karena seluruh token provider sedang dipakai provisioning. Selama quota yang dapat dijual masih ada, user tetap dapat membuat invoice dan membayar. Setelah pembayaran terdeteksi, order disimpan ke antrean dan otomatis dimulai ketika token provider yang kompatibel tersedia.

## Alur baru

1. User memilih VPS atau RDP.
2. Bot memeriksa quota jual, termasuk token `READY` dan token `LOCKED` yang hanya sedang sibuk.
3. User membuat QRIS dan membayar seperti biasa.
4. AutoGoPay webhook tetap menjadi jalur utama; polling fallback tetap mulai sekitar 1 detik.
5. Jika token tersedia, provisioning langsung dimulai.
6. Jika token sedang dipakai order lain, order menjadi `provisionStatus=queued` dan posisi antrean disimpan ke MongoDB.
7. Saat token dilepas atau provisioning sebelumnya selesai, scheduler langsung mengambil order kompatibel berikutnya secara otomatis.
8. Pesan Telegram yang sama diperbarui dari pembayaran berhasil, antrean, provisioning dimulai, hingga hasil akhir.

## Perilaku satu token

Jika hanya satu token yang masih memiliki quota:

- RDP sedang provisioning → order VPS berikutnya tetap dapat dibayar lalu menunggu.
- VPS sedang provisioning → order RDP berikutnya tetap dapat dibayar lalu menunggu.
- Order kedua tidak dianggap gagal karena token `LOCKED`.
- Begitu order pertama selesai dan token kembali `READY`, order kedua otomatis dimulai.

VPS dan RDP memakai scheduler provider yang sama karena keduanya mengonsumsi token provider yang sama. Scheduler tetap resource-aware: bila tersedia token lain yang kompatibel, order tidak perlu menunggu resource yang sebenarnya tidak dibutuhkan.

## Pengaman

- Reservasi token dilakukan atomik sebelum worker provisioning dijalankan.
- Deduplikasi berdasarkan `orderId` mencegah satu order masuk antrean proses dua kali dalam satu proses bot.
- Provision lease dan atomic payment claim yang sudah ada tetap digunakan.
- Stock jual dikurangi oleh invoice/order aktif agar queue tidak menerima pembayaran melebihi quota provider yang tersisa.
- Order queued tidak dianggap worker crash oleh startup recovery.
- Queue queued dipulihkan dari MongoDB setelah restart.
- Token reservasi dilepas aman jika task batal sebelum benar-benar mengonsumsinya.
- Webhook dan polling AutoGoPay tetap idempotent.

## Konfigurasi opsional

```env
PROVISION_MAX_CONCURRENCY=5
PROVISION_QUEUE_RETRY_MS=1000
```

`PROVISION_MAX_CONCURRENCY` hanya batas proses. Jumlah provisioning nyata tetap dibatasi jumlah token `READY` yang berhasil direservasi atomik. Pelepasan token membangunkan queue secara langsung; retry 1 detik hanya fallback.

## Catatan deploy

Gunakan isi ZIP ini untuk menggantikan source lama, jalankan instalasi dependency dari lockfile, lalu restart service bot. Tidak diperlukan migrasi manual MongoDB karena field queue baru memiliki nilai default.
