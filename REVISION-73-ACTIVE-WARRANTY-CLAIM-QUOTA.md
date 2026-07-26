# Revision 73 — Garansi Aktif Terhubung ke Claim Admin

Perubahan ini hanya menyederhanakan menu **VPS Suspend & Garansi** dan **RDP Suspend & Garansi**, menghubungkan daftar **Garansi Aktif** dengan kuota replace invoice yang dipakai workflow **Claim Admin**, serta mengubah pengiriman hasil garansi menjadi teks bebas.

## Perilaku baru

- Di masing-masing menu Suspend & Garansi hanya ada tombol **Garansi Aktif**.
- Daftar hanya berisi VPS/RDP berstatus `suspended`, masa garansi masih aktif, dan kuota replace masih tersedia.
- Semua provider VPS yang suspended ikut diperiksa, tidak hanya DigitalOcean.
- Pengajuan tetap dibuat user dari **Claim Garansi / Replace** dan masuk ke daftar **Claim** di Admin Panel.
- Admin tetap menekan **Proses**, lalu dapat mengetik pesan bebas maksimal 3500 karakter untuk dikirim ke user.
- Pesan bebas dikirim apa adanya tanpa format wajib, tanpa translasi, dan tanpa Markdown paksa.
- Bila pesan kebetulan memakai format lama 4 baris (IP, username, password, port), metadata instance tetap diperbarui untuk kompatibilitas.
- Kuota replace baru dikurangi setelah pengiriman Telegram berhasil. Jika pengiriman gagal, claim tetap dapat dikirim ulang dan kuota belum berkurang.
- Hak 1x replace hilang dari Garansi Aktif setelah claim pertama berhasil dikirim dan diselesaikan.
- Hak 2x replace berubah menjadi sisa 1x setelah claim pertama, lalu hilang setelah claim kedua.
- Hak unlimited tetap tampil selama masa garansi aktif, berapa pun jumlah claim yang selesai.
- Resource otomatis tidak tampil setelah masa garansi habis.
- Callback lama untuk proses garansi manual tetap aman dan diarahkan ke Claim Admin tanpa mengubah kuota.

## Dukungan unlimited

Teks `Unlimited`, `Tanpa batas`, `Tak terbatas`, atau `Tidak terbatas` dikenali sebagai kuota replace unlimited dengan snapshot numerik `-1`. Pemakaian tetap dihitung untuk audit tetapi tidak dibatasi selama garansi aktif.
