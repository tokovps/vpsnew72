# Hasil revisi pembayaran crypto dan harga USD

## Perubahan utama

- Binance Pay dihapus dari menu, callback, webhook, dan adapter runtime.
- Metode baru: USDT TRC20 ke alamat wallet publik yang diatur admin.
- Nominal invoice diberi kode unik kecil agar satu wallet dapat melayani beberapa order aktif.
- Hanya transfer masuk USDT TRC20 yang terkonfirmasi, ke alamat dan kontrak yang tepat, dengan nominal dan jendela waktu invoice yang tepat, yang diterima.
- TXID diklaim secara atomik dan unik untuk mencegah transaksi dipakai dua kali.
- Setelah pembayaran valid, sistem memanggil `processPaidOrder()` sehingga provisioning VPS dan RDP tetap otomatis.
- Watcher aman terhadap restart/race: TXID yang sudah diklaim tetapi belum sempat diproses dapat melanjutkan pipeline yang sama.
- Refund crypto ditandai untuk tindak lanjut manual admin karena aplikasi tidak menyimpan private key.
- Endpoint status pembayaran tidak lagi mengembalikan API key atau konfigurasi rahasia.

## Harga internasional

- Harga IDR tetap menjadi satu-satunya sumber harga yang diedit admin.
- Semua harga user-facing utama menampilkan IDR dan USD, contoh: `Rp 8.500 / $0.54`.
- Harga normal dan harga promo sama-sama dikonversi, sehingga perubahan harga atau diskon admin langsung mengubah kedua nilai.
- Kurs USD/IDR diambil dari provider kurs dan disegarkan otomatis; bila provider gagal, sistem memakai kurs terakhir yang tersimpan.

## Konfigurasi wajib

- Isi alamat wallet melalui Admin Panel → Payment Center → USDT TRC20.
- Opsional: isi TronGrid API key read-only untuk batas akses yang lebih baik.
- Jangan pernah menyimpan private key atau seed phrase.

## Pemeriksaan yang dijalankan

- Syntax check seluruh file JavaScript di `src`, `scripts`, dan `tests`.
- `tests/crypto-trc20.test.js`.
- `tests/dual-price.test.js`.
- `tests/selective-loading-policy.test.js`.

Pemeriksaan runtime penuh yang memerlukan seluruh dependency tidak dapat dijalankan di lingkungan revisi karena registry paket sementara mengembalikan HTTP 503. Paket tidak menambah dependency baru; Render akan memasang dependency yang sudah tercantum di `package-lock.json`.
