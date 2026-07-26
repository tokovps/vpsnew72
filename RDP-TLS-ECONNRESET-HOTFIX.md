# RDP TLS ECONNRESET Hotfix

Masalah yang diperbaiki:

- Port 3389 dan X.224/RDP negotiation sudah aktif, tetapi probe TLS dari Node.js di Render menerima `ECONNRESET`.
- Kondisi tersebut membuat progres tertahan di 92% dan `Stable 0/8`, walaupun listener Windows telah tersedia.
- Beberapa instalasi Windows juga dapat memiliki binding sertifikat RDP yang rusak atau sertifikat self-signed yang belum terbentuk dengan benar.

Perubahan:

1. Windows melakukan uji X.224 + TLS RDP secara lokal menggunakan Schannel sebelum mengirim ready proof.
2. Jika TLS lokal gagal, finalizer menghapus binding `SSLCertificateSHA1Hash`, membersihkan store sertifikat Remote Desktop, me-restart `TermService`, lalu menguji ulang.
3. Ready proof dinaikkan ke versi 5 dan mewajibkan `rdpTlsLocalReady=true`.
4. Probe TLS Render menggunakan profil kompatibilitas Windows lama: maksimal TLS 1.2 dan cipher compatibility hanya pada sisi probe.
5. Jika TLS lokal Windows telah terbukti berhasil dan public X.224 negotiation valid, `ECONNRESET` khusus probe Node.js tidak lagi mengunci progres pada 92%.
6. RDP negotiation failure asli tetap ditolak. Port 3389 terbuka saja tetap tidak dianggap sukses.
7. Pemeriksaan stabil 8 sampel/90 detik dan delayed recheck tetap digunakan sebelum kredensial dikirim.

Deployment Render tetap:

```bash
npm install
npm start
```
