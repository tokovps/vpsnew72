# Revisi VPSNEW56

Revisi ini dibatasi pada permintaan berikut tanpa mengubah konfigurasi provider, pembayaran, provisioning VPS, maupun provisioning Windows RDP yang sudah berjalan.

## 1. Bahasa Indonesia sebagai default

- Bahasa instalasi default untuk user dan admin adalah Bahasa Indonesia.
- Bahasa otomatis mengikuti `language_code` Telegram:
  - `id` / `id-*` menggunakan Bahasa Indonesia.
  - Locale lain menggunakan Bahasa Inggris.
  - Locale kosong memakai Bahasa Indonesia.
- User tetap dapat memilih Bahasa Indonesia atau Bahasa Inggris secara manual.
- Pilihan manual tidak ditimpa oleh deteksi otomatis.
- Mode **Otomatis (Telegram)** tersedia di menu bahasa.

## 2. Broadcast bilingual dan lebih cepat

- Teks/caption Bahasa Indonesia dan Bahasa Inggris tetap dikirim sesuai bahasa setiap user.
- Semua broadcast massal memakai batch paralel terkontrol.
- Fase pengiriman pesan diselesaikan lebih dahulu; proses pin/unpin berjalan sesudahnya agar auto-pin tidak menahan penerima berikutnya.
- Broadcast dijalankan melalui antrean terpisah sehingga tombol user, pembayaran, dan provisioning tetap responsif.
- Nilai default aman untuk batas Telegram:
  - `BROADCAST_BATCH_SIZE=20`
  - `BROADCAST_BATCH_GAP_MS=800`
  - `BROADCAST_PIN_BATCH_SIZE=8`
  - `BROADCAST_PIN_BATCH_GAP_MS=1000`
  - `BROADCAST_API_GAP_MS=50`

Nilai tersebut dapat dioverride melalui environment variable bila diperlukan, tetapi kode membatasi nilai maksimum agar tidak mengirim secara liar.

## 3. Linux RDP dihapus dari menu user

- Pilihan jenis OS RDP dihapus.
- Tombol Linux RDP dan callback `rdpos:*` dihapus.
- Setelah memilih region RDP, user langsung memilih versi Windows.
- Konfirmasi order RDP selalu menampilkan Windows.
- Modul provisioning Linux historis tidak dihapus agar order lama yang sudah tersimpan tidak menyebabkan crash saat proses recovery/audit.

## 4. Validasi

- Pemeriksaan sintaks seluruh file JavaScript.
- Audit semua relative import pada source dan script.
- Test auto-detect bahasa dan pilihan manual.
- Test broadcast bilingual, caption media, antrean nonblocking, auto-pin, serta simulasi 520 user.
- Test bahwa callback/menu Linux RDP tidak lagi tersedia untuk user.
- Test kebijakan loading dan wiring menu lama.
- Validasi dependency dan deployment dijalankan pada GitHub Actions sebelum source final di-commit.
