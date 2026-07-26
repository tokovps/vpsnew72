# Revisi VPSNEW60 — Claim Garansi / Replace

## Perubahan utama

- Tombol **CS Admin** pada menu user diganti menjadi **Claim / Replace**.
- Daftar layanan user dibuat ringkas dan dibatasi 6 layanan per halaman.
- Claim berlaku **per invoice/order**, bukan digabung sebagai kuota akun.
- Satu invoice hanya dapat memiliki satu claim aktif pada saat yang sama.
- User tetap dapat mengajukan claim untuk invoice lain yang berbeda.
- Kuota hanya terpakai setelah admin menyelesaikan claim dan mengirim data pengganti.
- Claim yang ditolak tidak mengurangi kuota replace.

## Kebijakan awal

| Paket | Garansi | Replace per invoice |
|---|---:|---:|
| LOW | 30 hari | 1x |
| BASIC | 30 hari | 1x |
| MEDIUM | 30 hari | 2x |

Kebijakan berlaku terpisah untuk VPS dan RDP. Contoh: dua invoice RDP Medium masing-masing memiliki 2x replace, sehingga total potensi 4x tetapi tidak dapat dipindahkan antar-invoice.

## Alur admin

- Tombol **Claim** tersedia langsung di Admin Panel.
- Antrean dibuat ringkas, maksimal 6 claim per halaman.
- Admin memilih claim lalu menekan **Proses**.
- Data pengganti dikirim dalam satu pesan berisi 4 baris: IP, Username, Password, Port.
- Bot menampilkan preview dengan password disamarkan sebelum dikirim.
- Setelah dikonfirmasi, data dikirim ke user dan riwayat replace disimpan.
- Claim dapat ditolak dengan alasan yang otomatis dikirim ke user.
- Pengiriman yang gagal tetap muncul di antrean agar admin dapat menekan **Kirim Ulang**.

## Validasi yang dijalankan

- Pemeriksaan sintaks seluruh JavaScript.
- `npm run test:revision60`
- `npm run test:revision59`
- `node tests/selective-loading-policy.test.js`
- Audit import relatif source dan validasi JSON.
