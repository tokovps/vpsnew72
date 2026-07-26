# Revision 72 — Syarat Pembelian Hanya Sekali per Alur

## Perubahan

- Syarat dan ketentuan tetap muncul saat pengguna pertama kali menekan **BUY VPS** atau **BUY RDP**.
- Setelah pengguna menekan **Saya Setuju**, persetujuan dipertahankan selama alur checkout yang sama.
- Saat pengguna kembali dari halaman pilih paket/spec menggunakan tombol **Kembali**, bot langsung membuka daftar tier/paket dan tidak menampilkan syarat lagi.
- Persetujuan juga tetap berlaku saat pengguna berpindah kembali dari region, OS, atau konfirmasi untuk memilih paket lain pada kategori yang sama.
- Persetujuan berakhir ketika pengguna kembali ke menu utama, membatalkan/menyelesaikan checkout, sesi dibersihkan, aplikasi restart, atau marker berumur lebih dari 30 menit.
- VPS dan RDP tetap memiliki persetujuan terpisah; persetujuan VPS tidak dapat dipakai untuk RDP dan sebaliknya.

## Batas revisi

Tidak ada perubahan pada QRIS, webhook, antrean provisioning, pre-check provider/OS, progress RDP, ataupun panel admin.
