# Revisi Menu VPS Suspended & Garansi

## Tujuan
Menjaga data VPS/RDP DigitalOcean yang berhenti karena akun atau token provider suspend agar admin dapat memproses garansi user yang masih aktif.

## Menu baru
`Admin → VPS Management → VPS Suspended & Garansi`

Kategori yang tersedia:
- Garansi Aktif
- Belum Diproses
- Sedang Diproses
- Selesai
- Garansi Habis
- Semua Suspended

## Data yang ditampilkan
- Username terbaru dari database User
- Fallback username dari snapshot Order
- Nama dan Telegram ID pemilik
- Invoice, produk, kategori, tier, dan spesifikasi
- Instance ID, IP, region, OS, serta size
- Label dan status token DigitalOcean
- Tanggal beli, lama garansi, akhir garansi, dan sisa hari
- Waktu serta penyebab suspend
- Status proses garansi dan admin yang memproses

## Aksi admin
- Hubungi pemilik melalui Telegram
- Mulai proses garansi
- Tandai garansi selesai
- Buka kembali proses garansi
- Reset status proses

## Keamanan data
Menu ini tidak menghapus VPS, order, invoice, maupun histori transaksi. Perubahan hanya menambahkan metadata alur proses garansi pada record `VpsInstance`.

## Verifikasi
- `tests/suspended-warranty-management.test.js`
- `tests/suspended-warranty-runtime.test.js`
