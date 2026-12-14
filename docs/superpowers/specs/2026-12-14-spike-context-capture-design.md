# Rekam konteks saat CPU spike (design singkat)

## Tujuan
Saat episode CPU spike terjadi, simpan detail apa yang sedang berjalan: query MySQL (user, host asal, db, SQL, durasi), proses artisan/cron beserta project-nya, dan request web yang masuk. Dengan begitu PM dan tim bisa tahu apa yang berjalan dan dari mana asalnya, bukan hanya nama proses teratas.

## Kondisi sekarang (dari kode dan server produksi)
- `recordProcessSpike` (server.js) menyimpan top-5 proses. Query PROCESSLIST hanya diambil jika `mysqld` jadi biang, maksimal sekali per 10 detik, 10 query.
- Dari 500 episode: 222 biangnya `vps-monitor/server.js` sendiri (durasi median 0 detik, kemungkinan scan disk), 212 `mysqld` (hanya 68 punya data query), 50 `php-fpm` (tanpa data konteks).
- MySQL 8: `performance_schema=1`, `events_statements_history=YES`, `events_statements_history_long=NO`, buffer pool 128 MB. Tidak perlu restart MySQL.
- Nginx memakai format log default; log hanya bisa dibaca root (monitor berjalan sebagai root).

## Non-goal
- Tidak mengubah file konfigurasi MySQL atau nginx, tidak me-restart layanan apa pun.
- Tidak ada sampling terus-menerus di luar episode spike (tidak ada ring buffer).
- Tidak memperbaiki penyebab beban scan disk monitor; hanya memberi label.

## Anti-goal
Fitur ini tidak boleh menambah beban CPU yang berarti saat spike (server hanya 2 core), dan tidak boleh membocorkan data yang disembunyikan oleh fitur hidden keywords.

## Pendekatan yang dipertimbangkan
- A: perluas snapshot PROCESSLIST yang sudah ada. Murah, tapi query singkat yang selesai antar snapshot terlewat.
- **B (dipilih): A + `performance_schema`.** Data query paling lengkap. Tidak perlu restart karena `performance_schema` sudah aktif.
- C: A + ring buffer sampling 1–2 detik. Ada konteks sebelum spike, tetapi berisiko menambah beban pada mesin 2 core.

## Desain
1. **Label `self`.** Episode yang biangnya proses monitor sendiri (`/var/www/vps-monitor/server.js`) diberi `ep.self = true`. Tidak ada snapshot konteks untuknya. UI menampilkan badge dan menyediakan filter.
2. **Aktivasi consumer.** Saat start, monitor menjalankan `UPDATE performance_schema.setup_consumers SET ENABLED='YES' WHERE NAME='events_statements_history_long'` lewat root socket. Gagal tidak fatal (dicatat, fitur turun ke PROCESSLIST). Setelah restart MySQL nilainya kembali `NO`; monitor memeriksa dan mengaktifkannya lagi saat snapshot berikutnya.
3. **Snapshot konteks** untuk episode non-`self`, apa pun biangnya, diambil saat episode mulai, lalu paling sering sekali per 10 detik selama episode berlanjut. Hasilnya digabung ke `ep.context`:
   - **MySQL:** statement dari `events_statements_history_long` dalam jendela waktu episode (mulai episode dikurangi 10 detik). Isinya user, host, db, SQL (dipotong 1000 karakter), waktu eksekusi, rows examined, dan flag tanpa index. Dikelompokkan per digest dan dibatasi 15 baris teratas menurut total waktu. Jika `history_long` tidak tersedia, pakai PROCESSLIST seperti sekarang.
   - **Proses aplikasi:** proses `artisan`/`php`/`node` yang berjalan, dengan field `project` yang sudah dihitung sampler dari cwd/cmdline. Maksimal 10.
   - **Request web:** baris access log nginx dalam jendela waktu episode, dikelompokkan per method dan path (tanpa query string), berisi jumlah request dan IP teratas. Maksimal 10 kelompok. Jika log tidak terbaca, bagian ini dilewati. Catatan: format log default nginx tidak memuat host/domain, dan mengubah format log termasuk non-goal, jadi pengelompokan per domain tidak tersedia. Project untuk query MySQL bisa dilihat dari kolom db.
4. **Pembatasan.** Snapshot berjalan async dan tidak memblokir sampler; satu snapshot pada satu waktu (pola `spikeQueryBusy` yang sudah ada). Ukuran `process-spikes.json` dijaga dengan batas per-kelompok di atas.
5. **UI.** Modal Detail spike menampilkan bagian baru "MySQL", "Proses aplikasi", dan "Request web". Hidden keywords (`isHidden`) diterapkan pada semua baris sebelum dikirim ke klien.
6. **Kompatibilitas.** Episode lama tanpa `context` tetap tampil seperti sekarang; field `queries` lama tetap dibaca.

## Diserahkan ke implementer
Nama field persisnya, format tampilan di modal, ambang jendela waktu, dan cara parse access log (format combined) tanpa membaca seluruh file.

## Pengujian
Fungsi murni (pengelompokan statement, parse baris log, pemetaan cwd ke project, penentuan `self`) dipisah ke modul terpisah dan diuji dengan `node --test`, mengikuti pola `spikes.js` dan `test/spikes.test.js`.
