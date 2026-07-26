# Revisi RDP Live Pre-check

Setelah user memilih region RDP, panel yang sama sekarang menampilkan progres hidup berdasarkan hasil pemeriksaan nyata.

## Alur progres

1. Menghubungi dan memvalidasi token DigitalOcean.
2. Memeriksa region dan size paket pada seluruh token aktif.
3. Menjalankan pemeriksaan mapping installer dan sumber ISO semua Windows secara paralel.
4. Memperbarui status tiap OS pada caption yang sama: menunggu, diperiksa, siap, atau gagal.
5. Setelah selesai, panel otomatis berubah ke menu pemilihan OS dan hanya OS berstatus siap yang dapat dipilih.

## Perlindungan

- Tidak membuat droplet dan invoice selama pre-check.
- Pembaruan Telegram ditahan sekitar 900 ms agar aman dari flood limit.
- Spinner tetap bergerak ketika request jaringan sedang menunggu.
- User yang mengganti region atau membatalkan tidak akan ditimpa hasil proses lama.
- Banyak user pada region/spec yang sama berbagi satu pemeriksaan provider/ISO, tetapi masing-masing menerima progres di panelnya sendiri.
- Kegagalan edit caption sementara tidak membatalkan pemeriksaan sebenarnya dan tidak membuat pesan duplikat.

## Pengaturan opsional

- `RDP_LIVE_EDIT_MS` — interval minimum edit caption, default 900 ms, minimum 700 ms.
- `RDP_LIVE_SPINNER_MS` — interval spinner, default 1100 ms, minimum 800 ms.
- Pengaturan cache dan concurrency pre-check lama tetap berlaku.
