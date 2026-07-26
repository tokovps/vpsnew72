# Pembayaran wallet kripto otomatis

Metode Binance Pay telah diganti dengan **USDT TRC20 ke alamat wallet publik**.

## Cara kerja

1. Harga produk tetap disimpan satu kali dalam IDR.
2. Bot mengambil kurs USD/IDR terbaru dan menampilkan `Rp ... / $...`.
3. Saat checkout kripto, bot menghitung nilai USDT dan menambahkan kode nominal unik yang sangat kecil.
4. Bot memantau transfer USDT TRC20 yang sudah terkonfirmasi ke wallet tujuan melalui TronGrid.
5. Setelah alamat, kontrak token, nominal, waktu invoice, dan TXID cocok, order ditandai lunas secara atomik.
6. Pipeline provisioning VPS/RDP yang sudah ada langsung dijalankan tanpa approval admin.

## Konfigurasi

Atur melalui **Admin Panel → Payment Center → USDT TRC20**, atau environment variable:

- `CRYPTO_TRC20_WALLET`: alamat wallet publik penerima USDT TRC20.
- `TRONGRID_API_KEY`: API key read-only TronGrid; opsional tetapi direkomendasikan.
- `USDT_TRC20_CONTRACT`: default kontrak USDT mainnet TRON.
- `CRYPTO_POLL_MS`: interval scan, minimal 5000 ms; default 15000 ms.

Jangan pernah memasukkan seed phrase atau private key ke bot, database, atau environment variable.

## Harga IDR dan USD

Harga dan diskon tetap memiliki satu sumber data: harga IDR yang diedit admin. Nilai USD dihitung saat ditampilkan memakai kurs terbaru, sehingga perubahan harga maupun promo otomatis mengubah kedua tampilan harga.
