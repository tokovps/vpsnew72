# Revision VPSNEW61 — Broadcast Auto Pinned

## Hasil akhir

Setiap broadcast manual dari Admin Panel sekarang otomatis:

1. dikirim ke setiap user sesuai bahasa mereka;
2. disematkan di private chat user memakai Telegram `pinChatMessage`;
3. disimpan permanen dan tidak mengikuti auto-delete notifikasi;
4. mempertahankan sematan broadcast lama, sehingga daftar pesan tersemat dapat bertambah seperti tampilan `Pesan Tersemat #15` pada contoh Telegram;
5. diproses melalui antrean background agar tombol user tetap responsif.

## Tampilan Admin

Kontrol semat ON/OFF dan ganti sematan dihapus agar panel tetap ringkas.
Admin cukup memeriksa preview lalu menekan:

- `✅ Kirim & Sematkan`

Preview hanya menampilkan status:

- `Semat Otomatis: AKTIF`
- `Sematan Lama: TETAP DISIMPAN`

## Keamanan

- Gagal menyematkan tidak mengubah broadcast yang berhasil dikirim menjadi gagal.
- Kegagalan satu user tidak menghentikan user lain.
- Pin memakai `disable_notification: true`.
- Admin tidak termasuk penerima broadcast user.
- Pesan lama tidak dihapus atau dilepas sematannya.
