# Audit Final — Semua OS Pilihan User dan Login RDP

Tanggal: 18 Juli 2026

## Sasaran

Memastikan setiap OS yang tampil di menu user mempunyai jalur provisioning nyata dari pembuatan VPS sampai detail RDP, tanpa fallback diam-diam ke OS lain dan tanpa mengirim kredensial sebelum proof kesiapan lulus.

## Perbaikan utama

1. Memisahkan orchestrator Windows RDP dan Linux RDP.
2. Menambahkan katalog fail-closed: opsi tanpa installer/source valid tidak ditampilkan.
3. Memvalidasi OS sebelum Order/Invoice dibuat.
4. Membatasi RDP ke adapter provider yang mendeklarasikan `supportsRdpProvisioning=true`; revisi ini mensertifikasi DigitalOcean.
5. Memaksa exact image Ubuntu dan exact size droplet; mismatch menghentikan proses dan menghapus droplet.
6. Menambahkan instalasi Ubuntu XFCE + XRDP untuk Ubuntu 22.04/24.04.
7. Membuat akun Linux `rdpuser`, menerapkan password order, dan membuktikannya melalui PAM.
8. Memastikan XRDP aktif, listener port aktif, lalu mewajibkan handshake X.224 stabil 3 kali.
9. Mempertahankan proof Windows: password Administrator diuji secara lokal dengan `LogonUser`, TermService/listener/firewall lulus, callback valid, dan handshake eksternal stabil.
10. Menyembunyikan Superlite/AIO kecuali URL ISO khusus yang tepat dikonfigurasi.
11. Menghapus dependency langsung `uuid` dan memakai `crypto.randomUUID()`.
12. Memperbaiki konfigurasi ESLint dan seluruh error/warning lint.
13. Menghapus script Linux sementara yang mengandung password dalam bentuk base64 setelah instalasi selesai.
14. Mengubah build produksi ke `npm ci --omit=dev` agar dependency mengikuti lockfile.

## OS yang ditampilkan secara default

### Windows

- Windows Server 2012 R2
- Windows Server 2019
- Windows Server 2022
- Windows Server 2025
- Windows 10 Original
- Tiny10
- Windows 11 Original
- Tiny11

### Linux RDP

- Ubuntu 22.04 LTS
- Ubuntu 24.04 LTS

### Opsi kondisional

Windows 10/11 Superlite dan All In One hanya muncul bila operator menyediakan URL ISO khusus yang sesuai. Opsi tersebut tidak pernah dialihkan ke Windows Original.

## Gate sukses

### Windows

1. OS/ISO resolve dan preflight.
2. Provider/image/size tepat.
3. SSH siap.
4. Installer terdispatch dan reboot terdeteksi.
5. Windows local proof: akun, exact password, TermService, firewall, listener.
6. Callback proof bertanda tangan.
7. Handshake eksternal stabil.
8. Baru kirim kredensial dan tandai success.

### Linux

1. Target hanya Ubuntu 22.04/24.04.
2. DigitalOcean exact image dan exact size.
3. SSH password terbukti siap.
4. XFCE/XRDP terpasang.
5. Exact password `rdpuser` lulus PAM.
6. Service dan listener lokal aktif.
7. Handshake eksternal stabil.
8. Baru kirim kredensial dan tandai success.

## Hasil pengujian

- `npm run lint`: PASS, 0 error, 0 warning.
- syntax check seluruh `src/` dan `tests/`: PASS.
- `npm run test:rdp-all-os`: PASS.
- all-OS control test: 7/7 PASS.
- Windows final login-proof: 5/5 PASS.
- ISO speed/integrity: 3/3 PASS.
- confhome mirror compatibility: PASS.
- stage tracker: PASS.
- readiness failure-mode tests: PASS.
- round 3/4/6/7/10 regression tests: PASS.
- `npm ls --omit=dev --depth=0`: PASS.
- `npm audit --omit=dev --audit-level=moderate`: 0 vulnerability.

## Batas bukti

Audit ini tidak menggunakan token provider atau billing milik user, sehingga tidak membuat droplet berbayar dan tidak membuka sesi GUI MSTSC/FreeRDP nyata. Karena layanan cloud, jaringan, dan sumber ISO adalah sistem eksternal, tidak ada klaim absolut bahwa gangguan pihak ketiga tidak mungkin terjadi. Revisi ini menangani kondisi tersebut secara fail-closed: opsi invalid tidak dijual, mismatch dibatalkan, kredensial tidak dikirim sebelum proof lulus, dan kegagalan dicatat serta resource dibersihkan.
