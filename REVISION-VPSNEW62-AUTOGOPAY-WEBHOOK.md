# Revision VPSNEW62 — AutoGoPay Webhook 200 OK

Acuan resmi: https://autogopay.site/docs

## Perbaikan

- Menambahkan endpoint canonical `POST /webhook` sesuai contoh resmi AutoGoPay.
- Mempertahankan alias lama `POST /webhook/autogopay` untuk kompatibilitas.
- Verifikasi `X-Signature` memakai HMAC-SHA256 terhadap raw request body dan API Key.
- Callback valid langsung mendapat HTTP 200 dalam batas waktu AutoGoPay; pemrosesan order berjalan di background.
- Payload verifikasi/dummy yang valid tidak lagi menghasilkan 404 ketika transaksi tidak ditemukan di database.
- Endpoint webhook dipasang sebelum server mulai menerima koneksi agar Render cold-start tidak memberi 404 sementara.
- Menambahkan `GET /webhook` untuk health test dan `GET /payment/success` sebagai redirect URL.
- URL yang dimasukkan admin otomatis dinormalisasi menjadi `https://domain/webhook`.
- Saat API Key atau Webhook URL diubah, bot otomatis mendaftarkan callback melalui `POST /user/callback-url`.
- Saat AutoGoPay diaktifkan, bot memvalidasi dan mendaftarkan callback terlebih dahulu.
- Test Connection sekarang memeriksa API AutoGoPay dan endpoint webhook publik, bukan API Key saja.
- Callback mencocokkan transaction ID, memeriksa nominal, dan tetap idempotent sebelum memulai provisioning.

## URL yang digunakan

- Callback: `https://DOMAIN-RENDER/webhook`
- Redirect: `https://DOMAIN-RENDER/payment/success`

Setelah deploy, buka Payment Center → AutoGoPay → Edit Webhook URL, lalu kirim domain Render. Bot akan menambahkan `/webhook` dan mendaftarkannya otomatis.
