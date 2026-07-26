# Empat Upgrade Penting — vpsnew33

Baseline tunggal: `vpsnew33-all-user-notifications-autodelete.zip` yang diunggah user.

## 1. Rollout OS RDP Stable / Nonaktif

- OS yang sudah tersimpan pada database tetap berstatus **Stable**.
- Entri katalog lain ditambahkan hanya sebagai inventaris Admin Panel dan mulai sebagai **Nonaktif**.
- OS Nonaktif tidak tampil pada menu pembelian user.
- Admin dapat mengubah status melalui **Admin Panel → Status Stable / Nonaktif OS RDP**.
- Windows hanya dapat diaktifkan jika mapping installer dan sumber ISO/image yang diwajibkan tersedia.
- Linux hanya dapat diaktifkan jika target XRDP dikenali installer.
- Tidak ada OS baru yang aktif otomatis setelah deploy.

## 2. Preflight sebelum invoice

Sebelum order/invoice dibuat, bot menjalankan pemeriksaan yang sudah sesuai dengan alur existing:

- spec RDP harus dapat dipetakan ke CPU, RAM, disk, dan size slug yang tepat;
- OS RDP pilihan harus mempunyai target installer yang valid;
- pool provider harus sehat dan tersedia;
- untuk RDP DigitalOcean, region, Ubuntu 22.04 dasar, dan size pilihan harus tersedia pada token yang dipilih;
- kegagalan pemeriksaan provider sekarang fail-closed untuk VPS maupun RDP;
- hasil pemeriksaan disimpan pada order sebagai audit `purchasePreflightChecks`.

Bot tidak membuat invoice jika pemeriksaan wajib gagal.

## 3. Pemulihan setelah Render restart

- Worker memakai lease dan heartbeat yang tersimpan di MongoDB.
- Worker aktif memperpanjang lease secara berkala, termasuk ketika provider sedang menunggu IP.
- Saat boot, setelah masa lease lama berakhir, dan setiap lima menit, bot mencari order berbayar yang benar-benar terputus.
- Konteks cleanup provider yang disimpan hanya memuat data non-rahasia minimum.
- Resource parsial dibersihkan dan provider dilepas sebelum retry.
- Order berbayar yang sama dikembalikan ke queue; tidak dibuat invoice atau pembayaran baru.
- MongoDB lease mencegah dua worker menjalankan order yang sama secara bersamaan.

Recovery dilakukan sebagai **cleanup aman lalu requeue dari state tersimpan**, bukan melanjutkan stack proses Node.js yang hilang di tengah perintah.

## 4. Sensor resi publik

Resi pembayaran dan resi pesanan yang dibroadcast tetap dikirim ke seluruh user sesuai sistem sebelumnya, tetapi versi publik tidak memuat:

- invoice lengkap;
- ID/nama/username pembeli;
- alamat IP;
- username login;
- password atau private key;
- token provider;
- email atau nomor telepon;
- blob credentials.

Resi hanya memuat invoice tersensor, produk, spec numerik, region, jenis/versi OS, harga, tanggal, dan status.

## Batas perubahan

Bagian berikut tetap byte-identical terhadap baseline:

- seluruh adapter provider di `src/providers`;
- seluruh gateway pembayaran di `src/payments`;
- `windowsInstaller.js`;
- `rdpConfig.js`;
- `windowsFinalizeScript.js`;
- seluruh `confhomeMirror`.

Perubahan pada orchestrator terbatas pada lease, heartbeat, penyimpanan konteks cleanup, dan requeue recovery. Alur instalasi, password RDP, command reinstall, proof login, pilihan tiga OS yang sudah aktif, serta sistem notifikasi auto-delete tidak diganti.

## Keterbatasan verifikasi

Seluruh test lokal dan deployment smoke test lulus. Pengujian tidak melakukan provisioning berbayar atau login MSTSC nyata karena lingkungan pengujian tidak memiliki token provider dan billing user.
