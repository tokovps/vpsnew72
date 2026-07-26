# Revisi Notifikasi Seluruh User + Auto Delete

Baseline: `vpsnew33-direct-user-notifications.zip`

## Perubahan

- Resi pembayaran dikirim ke seluruh user yang pernah menjalankan `/start`.
- Resi pesanan selesai dikirim ke seluruh user yang pernah menjalankan `/start`.
- Promo, stok, katalog, broadcast admin, dan maintenance menggunakan jalur pengiriman massal yang sama.
- Setiap salinan notifikasi massal otomatis dihapus dari chat penerima setelah 60 detik.
- Kegagalan kirim atau hapus pada satu user tidak menghentikan user lain.
- User blacklist tidak menerima notifikasi massal.

## Pesan yang sengaja tetap privat dan tidak dihapus

- Kredensial VPS/RDP.
- Password, private key, dan data login.
- Progress order milik user.
- Alert keamanan/health khusus admin.

Hal tersebut tidak dibroadcast karena berisi data sensitif atau dibutuhkan user setelah proses selesai.

## Sistem yang tidak diubah

- Provisioning VPS/RDP.
- Provider adapters.
- Installer Windows/Linux dan ISO resolver.
- Password generator serta login proof.
- Pembayaran, checkout, queue, spesifikasi, dan menu OS.

## Verifikasi

- ESLint: PASS, 0 error/warning.
- Direct-user notification tests: PASS.
- Auto-delete notification test: PASS.
- Render Web Service smoke test: PASS.
- All-OS RDP tests: 9/9 PASS.
- Final RDP login proof: 6/6 PASS.
- Production dependency audit: 0 vulnerability.
