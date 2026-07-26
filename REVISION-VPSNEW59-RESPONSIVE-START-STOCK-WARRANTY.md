# Revisi VPSNEW59

Perubahan dibatasi pada permintaan berikut:

1. Tombol user/admin tidak lagi menunggu animasi global atau cooldown tetap. Proteksi klik ganda hanya aktif selama handler identik masih berjalan. Callback navigasi read-only diakui segera, sedangkan proses nyata tetap memakai progress khusus.
2. Seluruh fitur notifikasi stok ke user dihapus: tombol admin, callback, service, pengumuman saat provider baru ditambahkan, serta setting channel/message legacy. Angka stok realtime pada menu pembelian/katalog tetap tersedia sebagai data.
3. `/start` dari akun admin tidak menghasilkan notifikasi aktivitas user kepada admin.
4. `/start` user—termasuk deep link dan saat maintenance—dibedakan secara konsisten menjadi anggota baru dan anggota lama menggunakan marker saat record User pertama kali dibuat.
5. VPS Management menampilkan paket, tier/spec, tanggal garansi, dan `Replace Garansi` sesuai kategori+tier paket. Nilai live dari Settings diprioritaskan, lalu snapshot order sebagai fallback.

Pengiriman katalog dan pengumuman promo massal dilepas ke background agar callback admin tidak menahan pemrosesan tombol user.
