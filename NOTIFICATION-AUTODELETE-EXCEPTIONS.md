# Revisi Pengecualian Auto-delete Notifikasi

Baseline: `vpsnew33-admin-panel-notification-settings.zip`

## Perubahan

Tiga kategori notifikasi all-user dibuat persisten dan tidak mengikuti `userNotifyTTL`:

1. Broadcast manual dari Admin Panel.
2. Pengumuman promo mulai dan promo berakhir.
3. Notifikasi stok VPS/RDP, termasuk jalur callback lama.

Pengaturan `Auto-delete Notifikasi User` di Admin Panel tetap aktif untuk:

- Resi pembayaran publik.
- Resi pesanan publik.
- Katalog yang dikirim admin.
- Notifikasi maintenance.

Pesan privat seperti progress dan kredensial tetap tidak dihapus seperti sebelumnya.

## Implementasi

Kategori persisten memanggil layanan broadcast dengan `deleteAfterSeconds: 0`. Nilai ini eksplisit sehingga tidak dipengaruhi perubahan waktu auto-delete di Admin Panel.

Deskripsi menu Admin Panel diperbarui agar ruang lingkup pengaturan tidak membingungkan admin.

## Batas perubahan

Tidak ada perubahan pada provisioning, provider, token lock, payment gateway, antrean, startup recovery, installer Windows/Linux, ISO resolver, pilihan OS, password RDP, atau kredensial.
