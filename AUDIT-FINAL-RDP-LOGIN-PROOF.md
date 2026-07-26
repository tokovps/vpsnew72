# Audit Final — RDP Login Proof

Tanggal audit: 18 Juli 2026

## Tujuan

Menghilangkan false-success ketika bot mengirim detail RDP hanya karena port 3389 terbuka, serta mengurangi waktu sia-sia akibat download ISO penuh saat precheck.

## Temuan utama dan perbaikan

### 1. Port terbuka bukan bukti password dapat dipakai

**Masalah:** validasi lama terutama bergantung pada port dan handshake eksternal. Kondisi tersebut belum membuktikan password Administrator yang dikirim bot benar.

**Perbaikan:** `windows-rdp-finalize.bat` dan PowerShell finalizer ditanam ke Windows untuk:

- memasang ulang password Administrator yang sama dengan order;
- mengaktifkan akun;
- mengaktifkan RDP/firewall/TermService;
- memeriksa listener lokal;
- menjalankan Win32 `LogonUser` dengan password order;
- mengirim callback bertanda tangan hanya setelah seluruh pemeriksaan berhasil.

### 2. Patch Windows sebelumnya dapat terlewati

**Masalah:** installer upstream dapat digunakan tanpa patch lokal bila URL mirror/callback tidak terbentuk.

**Perbaikan:** setiap attempt sekarang membuat URL mirror bertanda tangan. Route installer dan `trans.sh` berhenti dengan error bila rewrite/injeksi gagal. Upstream dipin ke commit yang sudah diuji agar anchor patch tidak berubah mendadak.

### 3. Status READY terlalu dini

**Masalah:** satu respons port/handshake dapat terjadi ketika Windows masih first boot atau TermService sedang restart.

**Perbaikan:** detail login membutuhkan dua lapis bukti:

1. bukti lokal Windows: account enabled, exact-password `LogonUser`, TermService running, listener lokal;
2. bukti eksternal: X.224 RDP handshake yang lulus tiga kali berturut-turut.

Stage tracker menolak tahap READY bila tahap 1–7 belum PASS.

### 4. Precheck menghabiskan waktu dengan download ISO penuh

**Masalah:** ISO dapat diunduh penuh saat precheck dan kembali diunduh saat installer, sehingga proses menggandakan transfer multi-GB.

**Perbaikan:** precheck sekarang dibatasi maksimal 1 MiB dan memeriksa header, ukuran, serta signature volume. Download ISO penuh hanya dilakukan sekali oleh installer.

### 5. Pilihan Superlite/AIO dapat berubah diam-diam

**Masalah:** pilihan custom dapat fallback ke Windows Original ketika ISO khusus tidak tersedia.

**Perbaikan:** Superlite/AIO sekarang `requiresExplicitIso`. Tanpa ENV ISO yang tepat, proses berhenti sebelum droplet dibuat dengan `WIN_ISO_URL_MISSING`.

### 6. Attempt duplikat

**Masalah:** webhook/job ganda berisiko membuat instance lebih dari sekali.

**Perbaikan:** order sukses, order yang sudah memiliki instance, dan attempt aktif dalam jendela provisioning ditolak sebelum membuat resource baru.

### 7. Data sensitif pada log

**Perbaikan:** password, argumen password, dan token sesi pada URL disamarkan dalam debug logger dan SSH command preview. Database hanya menyimpan SHA-256 token callback, bukan token plaintext.

## File inti

- `src/provision/rdp/windowsFinalizeScript.js`
- `src/provision/rdp/rdpReadyProof.js`
- `src/provision/rdp/confhomeMirror/config.js`
- `src/provision/rdp/confhomeMirror/index.js`
- `src/provision/rdp/confhomeMirror/reinstallShPatch.js`
- `src/provision/rdp/confhomeMirror/transShPatch.js`
- `src/provision/rdp/windowsInstaller.js`
- `src/provision/rdp/rdpOrchestrator.js`
- `src/provision/rdp/rdpValidator.js`
- `src/provision/rdp/rdpStageTracker.js`
- `src/provision/rdp/rdpDebugLogger.js`
- `src/models/Order.js`
- `src/app.js`

## Hasil verifikasi

- Semua file JavaScript pada `src/` dan `tests/` lolos `node --check`.
- ESLint seluruh modul RDP lulus tanpa error.
- Test login-proof final: 5/5 lulus.
- Test speed/integrity ISO: 3/3 lulus.
- Test mirror compatibility, stage tracker, stable readiness, installer, mapping Windows, password policy, provider lifecycle, dan regression rounds seluruhnya lulus.

## Batas verifikasi

Environment audit ini tidak memiliki API token provider, billing cloud, ISO produksi deployment, dan endpoint Windows nyata. Karena itu saya tidak menyatakan telah membuat droplet berbayar dan login melalui Microsoft Remote Desktop dari environment ini.

Yang sudah dibuktikan secara deterministik adalah: source tidak dapat mengirim kredensial sebelum finalizer Windows melaporkan keberhasilan `LogonUser` untuk password yang sama dan validator eksternal menerima handshake RDP stabil. Uji satu order live tetap wajib setelah deployment untuk membuktikan kombinasi provider, region, firewall, dan ISO yang digunakan di produksi.
