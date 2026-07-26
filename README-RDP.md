# Auto Create RDP — Panduan Produksi Final

Project ini menjalankan order RDP otomatis melalui alur Linux sementara → Windows → pembuktian kredensial lokal → validasi RDP eksternal → pengiriman detail login.

Prinsip utamanya: **bot tidak boleh mengirim IP, username, dan password sebelum password Administrator yang sama berhasil diuji di dalam Windows dan layanan RDP terbukti stabil dari luar.**

## 1. Alur end-to-end

1. Payment berhasil dan order masuk antrean provisioning.
2. Sistem menolak attempt duplikat untuk order yang sudah sukses, sudah punya instance, atau masih aktif diproses.
3. Provider dipilih dan dikunci.
4. Sebelum droplet dibuat, sistem memvalidasi mapping Windows/ISO. Pilihan Superlite/AIO tanpa URL ISO khusus berhenti dengan error yang jelas; tidak ada fallback diam-diam ke Windows Original.
5. Droplet Linux dibuat dan ditunggu sampai SSH benar-benar dapat diautentikasi.
6. Sistem membuat sesi mirror per-order dengan token acak 256-bit. Database hanya menyimpan hash token.
7. Precheck memeriksa DNS, internet, disk, URL installer, header/ukuran ISO, dan signature volume ISO melalui pembacaan maksimal 1 MiB. ISO penuh tidak diunduh dua kali.
8. Installer dijalankan dari URL mirror bertanda tangan. Mirror mengambil upstream yang dipin ke commit terverifikasi, menulis `trans.sh` yang sudah dipatch, lalu menanam `windows-rdp-finalize.bat` ke Windows.
9. Setelah reboot dan first boot Windows, finalizer:
   - mengaktifkan akun Administrator;
   - memasang password order secara eksplisit;
   - mengaktifkan Remote Desktop dan aturan firewall;
   - memastikan TermService otomatis dan berjalan;
   - memastikan port RDP lokal berstatus LISTENING;
   - menguji password yang sama menggunakan Win32 `LogonUser`;
   - mengirim callback bertanda tangan hanya jika semua pemeriksaan lulus.
10. Bot menerima bukti lokal tersebut, kemudian melakukan validasi eksternal:
    - TCP port RDP terbuka;
    - X.224 RDP Connection Confirm valid;
    - seluruh pemeriksaan lulus 3 kali berturut-turut.
11. Detail login baru dikirim dan order baru ditandai sukses setelah seluruh gate lulus.

Jika satu gate gagal atau timeout, kredensial tidak dikirim. Attempt dihentikan, resource dibersihkan sesuai lifecycle provider, dan sistem dapat mencoba provider berikutnya sesuai konfigurasi.

## 2. Gate kesiapan RDP

Status READY terdiri dari delapan tahap yang dicatat pada order:

| Tahap | Bukti wajib |
|---|---|
| 1. SSH dispatch | installer berhasil dijalankan atau SSH putus karena reboot terdeteksi |
| 2. Linux reboot | port 22 berhenti/host berubah/provider mencatat reboot |
| 3. Provider active | instance masih ada dan aktif sebelum proses destruktif |
| 4. Windows first boot | respons TCP pertama dari port RDP |
| 5. Windows local proof | akun aktif, `LogonUser` sukses dengan password order, TermService running, listener lokal aktif, callback valid |
| 6. TermService external | handshake X.224 valid |
| 7. RDP stable | 3 pemeriksaan eksternal berturut-turut berhasil |
| 8. READY | tahap 1–7 seluruhnya PASS |

Route callback memakai token per-order, TTL default 2 jam, dan HTTPS wajib di produksi. Token/password disamarkan dari debug log.

## 3. Public URL callback

Pada Render, URL publik otomatis dibaca dari `RENDER_EXTERNAL_URL`. Pada host lain, isi salah satu variabel berikut:

```bash
CONFHOME_MIRROR_PUBLIC_URL=https://bot.example.com
# atau
WEBHOOK_URL=https://bot.example.com
# atau
PUBLIC_URL=https://bot.example.com
```

URL produksi harus HTTPS. Route mirror default berada di:

```text
/reinstall-mirror
```

`REINSTALL_SCRIPT_URL` tetap tersedia sebagai konfigurasi legacy, tetapi flow final membuat URL installer bertanda tangan per order secara otomatis.

## 4. Konfigurasi waktu

Default penting:

```bash
RDP_SSH_READY_TIMEOUT_MS=600000         # 10 menit
RDP_SSH_CONNECT_TIMEOUT_MS=30000
RDP_REINSTALL_MAX_TIMEOUT_MS=2700000    # jendela normal 45 menit
RDP_REINSTALL_ACTIVE_GRACE_MS=1800000   # tambahan 30 menit, khusus Server 2019/2022/2025 bila installer masih hidup
RDP_REINSTALL_ABSOLUTE_MAX_TIMEOUT_MS=4500000 # batas mutlak 75 menit
RDP_SERVER_TARGET_MINUTES=25             # Server 2019/2022/2025, maksimum 25 menit
RDP_STALL_TIMEOUT_MS=1200000            # 20 menit tanpa progress
RDP_PORT_POLL_INTERVAL_MS=10000
RDP_PROGRESS_TICK_MS=6000
RDP_PORT=3389

RDP_READY_TOKEN_TTL_MS=7200000          # 2 jam
RDP_READY_PROOF_TIMEOUT_MS=720000       # 12 menit menunggu bukti lokal Windows
RDP_READY_PROOF_POLL_MS=5000

RDP_VALIDATE_ATTEMPTS=18                # maksimal 3 menit setelah bukti lokal
RDP_VALIDATE_INTERVAL_MS=10000
RDP_READY_STABLE_REQUIRED=3
RDP_MAX_PROVIDER_ATTEMPTS=4
```

Tidak ada force power-cycle berdasarkan timer saat Alpine sedang menulis image Windows, karena memutus proses tersebut dapat merusak disk. Windows Server 2019/2022/2025 memakai pipeline monitor yang sama seperti Windows 10/11, dengan batas khusus 25 menit dan tanpa grace Server 45→75 menit. Nilai timeout global di atas tetap dipakai oleh OS lain dan tidak diubah oleh revisi Server ini.

## 5. Mapping Windows dan ISO

Mapping ada di `src/provision/rdp/windowsInstaller.js`.

Variabel ISO umum:

```bash
WIN_ISO_SERVER_2025
WIN_ISO_SERVER_2022
WIN_ISO_SERVER_2019
WIN_ISO_SERVER_2012
WIN_ISO_WIN_11
WIN_ISO_WIN_10
WIN_ISO_TINY11
WIN_ISO_TINY10
```

Pilihan berikut **wajib** memakai ISO khusus yang sudah dipercaya oleh operator:

```bash
WIN_ISO_WIN11_SUPERLITE
WIN_ISO_WIN11_AIO
WIN_ISO_WIN10_SUPERLITE
WIN_ISO_WIN10_AIO
```

Tanpa URL tersebut, order ditolak sebelum droplet dibuat dengan kode `WIN_ISO_URL_MISSING`. Sistem tidak mengganti pilihan user menjadi edisi lain.

## 6. Upstream installer

Mirror menggunakan upstream `bin456789/reinstall` yang dipin ke commit:

```text
52c5a29fba0cef139b1193eee1efe09879205f52
```

Pin ini mencegah perubahan mendadak pada branch `main` merusak pola patch. Bila operator sengaja mengganti upstream melalui `RDP_MIRROR_UPSTREAM_CONFHOME`, test kompatibilitas wajib dijalankan sebelum deploy.

Mirror bersifat fail-closed:

- `reinstall.sh` tidak akan dilayani jika rewrite `confhome` gagal;
- `trans.sh` tidak akan dilayani jika anchor injeksi finalizer tidak ditemukan;
- URL tanpa token sesi yang valid ditolak;
- callback token invalid/expired ditolak.

## 7. Perintah validasi sebelum deploy

```bash
npm install
npm run lint:rdp
npm run test:rdp-final
```

`test:rdp-final` memeriksa antara lain:

- finalizer memasang dan menguji password Administrator yang tepat;
- callback hanya dianggap siap bila seluruh bukti lokal bernilai benar;
- token tidak disimpan dalam bentuk plaintext;
- route mirror dan patch upstream tetap kompatibel;
- ISO precheck dibatasi maksimal 1 MiB;
- Superlite/AIO tidak fallback ke Original;
- readiness memerlukan handshake X.224 yang stabil;
- stage tracker menolak READY bila ada tahap yang belum PASS.

## 8. Deployment dan uji provider nyata

1. Deploy project dan pastikan database/provider credentials tersedia.
2. Pastikan URL publik HTTPS dapat diakses dari internet.
3. Pastikan ISO yang dipilih dapat diakses langsung oleh droplet tanpa cookie/login.
4. Jalankan satu order test pada paket termurah.
5. Pantau log stage 1–8.
6. Detail login seharusnya hanya muncul setelah `WINDOWS_PROOF`, `TERMSERVICE_UP`, dan `RDP_STABLE` PASS.
7. Login menggunakan `Administrator`, IP/port yang dikirim bot, dan password order.

Pengujian unit/regresi dapat membuktikan logika gate dan pembentukan installer. Pengujian login ke droplet nyata tetap memerlukan API provider, biaya instance, akses internet provider, dan ISO produksi milik deployment Anda.

## 9. Debugging

Prefiks log utama:

```text
[rdp-orch]
[rdp-ssh]
[rdp-progress]
```

Data audit order menyimpan stage aktif, status, alasan gagal, waktu, dan evidence yang aman. Password, token sesi, dan argumen sensitif tidak ditulis utuh ke log.

Saat investigasi, cari urutan:

```text
Stage 1/8 ... PASS
...
Stage 5/8 WINDOWS_PROOF ... PASS
Stage 6/8 TERMSERVICE_UP ... PASS
Stage 7/8 RDP_STABLE ... PASS
Stage 8/8 READY ... PASS
```

Jika Stage 5 gagal, fokus pada first boot Windows/finalizer/callback. Jika Stage 5 lulus tetapi Stage 6–7 gagal, fokus pada firewall provider, network route, NAT, atau kestabilan TermService dari luar.

## 10. OS yang benar-benar ditampilkan kepada user

Menu sekarang bersifat **fail-closed**: sebuah pilihan hanya tampil jika memiliki jalur instalasi khusus dan dapat lolos preflight sebelum invoice dibuat.

### Windows bawaan

- Windows Server 2012 R2 Standard
- Windows Server 2019 Standard
- Windows Server 2022 Standard
- Windows Server 2025 Standard
- Windows 10 Original
- Tiny10
- Windows 11 Original
- Tiny11

### Windows opsional

- Windows 10 Superlite
- Windows 10 All In One
- Windows 11 Superlite
- Windows 11 All In One

Empat varian opsional hanya tampil setelah URL ISO khusus yang sesuai dipasang melalui `WIN_ISO_WIN10_SUPERLITE`, `WIN_ISO_WIN10_AIO`, `WIN_ISO_WIN11_SUPERLITE`, dan `WIN_ISO_WIN11_AIO`. Tidak ada substitusi ke edisi Original.

### Linux RDP

- Ubuntu 22.04 LTS + XFCE + XRDP
- Ubuntu 24.04 LTS + XFCE + XRDP

Label Linux lama seperti Debian, Kali, Mint, dan Pop!_OS disembunyikan karena belum memiliki jalur instalasi dan proof kredensial yang setara. Sistem tidak menjual opsi yang belum dapat dipenuhi.

Linux RDP menggunakan image Ubuntu provider yang tepat (`strictImage`), memasang XFCE/XRDP, membuat akun `rdpuser`, menguji password yang sama melalui PAM, memastikan service/listener aktif, menghapus script sementara yang memuat secret terenkripsi base64, lalu memerlukan handshake RDP stabil dari luar sebelum detail login dikirim.

## 11. Validasi wajib sebelum rilis

```bash
npm ci
npm run lint
npm run test:rdp-all-os
npm audit --omit=dev --audit-level=moderate
```

Hasil yang diterima untuk revisi ini:

- ESLint: 0 error, 0 warning
- seluruh JavaScript: syntax check lulus
- all-OS RDP control tests: 7/7 lulus
- seluruh regression suite Windows/RDP lama: lulus
- production dependency audit: 0 vulnerability

Uji otomatis membuktikan routing, pemetaan OS, command installer, proof password lokal, service/listener, callback bertanda tangan, dan handshake protokol. Login GUI nyata tetap harus diuji pada deployment yang memiliki token provider dan billing aktif karena test lokal tidak membuat resource berbayar.
