# Revision 68 — Antrean, Syarat Pembelian, dan Progress RDP

Perubahan ini dibatasi pada permintaan berikut.

## 1. Antrean provisioning maksimal 10 pengguna

- Invoice pembayaran hanya dibuat setelah sistem berhasil mengambil satu slot antrean secara atomik.
- Slot mencakup invoice yang masih menunggu pembayaran dan order berbayar yang masih menunggu provider. Ini mencegah lebih dari 10 pembayaran masuk secara bersamaan.
- Webhook pembayaran mengubah order langsung menjadi `provisionStatus: queued` dan mengisi waktu masuk antrean.
- Ketika provider/token masih `LOCKED`, order tetap menunggu dan otomatis dijalankan saat token kembali `READY`.
- Slot dilepas saat provisioning benar-benar mulai, saat order dibatalkan, kedaluwarsa, gagal terminal, atau selesai.
- Reservasi aktif dipulihkan dari MongoDB saat aplikasi restart.

## 2. Syarat dan ketentuan sebelum pembelian

Tombol **Buy VPS** dan **Buy RDP** sekarang membuka halaman syarat dan ketentuan lengkap dengan tombol:

- `✅ Saya Setuju` — lanjut memilih paket.
- `❌ Saya Tidak Setuju` — kembali ke menu utama.

Persetujuan disimpan selama alur pembelian berjalan. Tombol spesifikasi lama tidak dapat melewati halaman persetujuan.

## 3. Estimasi dan progress Windows RDP

Profil waktu terpisah tersedia untuk:

1. Windows Server 2012 R2
2. Windows 10 Original
3. Windows 10 Superlite
4. Windows 10 All In One
5. Tiny10 (23H2)
6. Windows 11 Original
7. Windows 11 Superlite
8. Windows 11 All In One
9. Tiny11

Nilai awal adalah baseline operasional per OS, lalu target otomatis dikalibrasi menggunakan median durasi instalasi sukses terbaru untuk OS yang sama. Waktu aktual disimpan pada order selesai.

Persentase tidak menggunakan countdown palsu. State installer nyata tetap menjadi batas kemajuan. Di dalam state yang sedang berlangsung, persentase bergerak dengan kurva adaptif, tetapi tidak dapat melewati batas state berikutnya sebelum bukti tahap tersebut benar-benar diterima. Bar memiliki pulse bergerak, persentase dua desimal, elapsed time, dan refresh default setiap 5 detik.

## Verifikasi

Jalankan:

```bash
node tests/revision68-queue-terms-live-rdp.test.js
node tests/revision65-paid-provider-queue.test.js
```
