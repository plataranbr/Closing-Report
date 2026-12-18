# Pasang "Tambah artikel payment ke mapping" (Closing Checklist)

Halaman web (`index.html`) otomatis ikut GitHub Pages saat PR di-merge. Server Apps Script perlu ditambah satu file dan satu baris di `doPost`, karena Code.gs tidak ada di repo.

Urutannya: pasang di Apps Script dan deploy dulu, baru merge PR. Kalau PR di-merge duluan, tombol "Tambah ke mapping" akan muncul tapi menjawab GAGAL sampai server dipasang. Data tidak rusak.

## 1. Tambah file Mapping.gs
Di editor Apps Script: **File > + > Script**, beri nama `Mapping`, tempel seluruh isi `apps-script/Mapping.gs`.

## 2. Sambungkan ke doPost di Code.gs
Cari bagian `doPost` yang memilih action (misalnya `if (body.action === 'saveRecon')` atau `switch (body.action)`). Letakkan **setelah** pengecekan token, karena butuh nama user yang login:

```js
if (body.action === 'addMapping') return json(addMapping_(body, userName));
```

Sesuaikan dua nama ini dengan yang dipakai di Code.gs:
- `json(...)`: fungsi yang dipakai action lain untuk membalas JSON (kalau login baru PR #1 sudah dipasang, bisa `authJson_(...)`).
- `userName`: variabel nama user dari token (dengan login baru: `user.name`).

## 3. Spreadsheet
Kalau proyek Apps Script menempel di spreadsheet "Checklist Closing", lewati. Kalau Code.gs memakai `SpreadsheetApp.openById('...')`: **Project Settings > Script Properties**, tambah `SS_ID` = ID spreadsheet itu.

## 4. Deploy, lalu merge
**Deploy > Manage deployments > edit deployment yang aktif > Version: New version > Deploy.** Jangan buat deployment baru. Setelah itu merge PR.

## 5. Tes
1. Upload file Aging yang punya artikel payment baru, lalu Jalankan Recon.
2. Muncul kotak "Artikel payment belum di-mapping". Pilih akun COA, isi batas hari (default 7), tekan **Tambah ke mapping**.
3. Cek tab `Map_Tender_COA`: ada baris baru di bawah, dengan catatan "Ditambah via web oleh ...".
4. Tekan Jalankan Recon lagi: artikel itu sekarang masuk ke akunnya dan tidak lagi tampil sebagai belum di-mapping.
5. Tambah artikel yang sama sekali lagi: server menolak dengan "SUDAH_ADA".

Kalau setelah muat ulang halaman mapping baru belum terbaca, berarti `getState` di Code.gs menyimpan cache. Hapus cache itu atau tunggu sampai habis.
