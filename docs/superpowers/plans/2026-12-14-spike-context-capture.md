# Spike Context Capture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Saat episode CPU spike, simpan konteks apa yang berjalan (query MySQL, proses aplikasi, request nginx) dan tandai spike milik monitor sendiri.

**Architecture:** Fungsi murni di modul baru `spike-context.js` (diuji dengan `node --test`). `server.js` memanggilnya dari `recordProcessSpike`, mengambil data dari `performance_schema` lewat `runFile('mysql', ...)` (root socket) dan dari tail access log nginx, lalu menyimpan hasilnya di `ep.context`. `public/js/app.js` menampilkannya di modal Detail.

**Tech Stack:** Node >= 18 tanpa dependency, `node:test`, vanilla JS di frontend.

**Spec:** `docs/superpowers/specs/2026-12-14-spike-context-capture-design.md`

## Global Constraints

- Zero dependency (package.json "Lightweight VPS usage monitor (zero dependencies)"): tidak boleh menambah paket npm.
- Tidak mengubah konfigurasi MySQL/nginx dan tidak me-restart layanan apa pun.
- Beban saat spike minimal: satu snapshot pada satu waktu, paling sering sekali per 10 detik (`SPIKE_QUERY_INTERVAL_MS`), tidak memblokir sampler.
- Batas ukuran: SQL dipotong 1000 karakter; MySQL maks 15 baris; proses aplikasi maks 10; request web maks 10 kelompok.
- Hidden keywords (`isHidden`) berlaku untuk semua data konteks sebelum dikirim ke klien non-superadmin.
- Episode lama tanpa `context` dan field `queries` lama tetap tampil.
- Komentar dan pesan di kode berbahasa Indonesia, mengikuti file yang ada.

## Review Focus

1. Baris access log tidak valid (`-`, IPv6, tanda kutip di user-agent, request kosong): dilewati, tidak melempar error.
2. Baris performance_schema dengan `SQL_TEXT` NULL atau kosong: dilewati.
3. `performance_schema` tidak bisa dibaca atau MySQL mati: episode tetap tercatat, jatuh ke PROCESSLIST, tidak ada exception.
4. Keyword hidden muncul di SQL, db, path, atau cmd konteks: baris itu tidak sampai ke klien non-superadmin.
5. SQL sangat panjang atau ribuan path berbeda: hasil tetap dalam batas ukuran di atas.

---

## File Structure

- Create `spike-context.js`: fungsi murni `isSelfSpike`, `pickAppProcs`, `groupStatements`, `parseAccessLog`.
- Create `test/spike-context.test.js`.
- Modify `server.js`: tambah `project` di `pickSpikeProc`, label `self`, `captureSpikeContext`, filter hidden di `/api/processes`.
- Modify `public/js/app.js` (`renderProcessSpikes`, `showSpikeDetail`) dan `public/index.html` + `public/css/style.css` bila perlu untuk badge dan checkbox.

### Task 1: Fungsi murni konteks spike

**Files:**
- Create: `spike-context.js`
- Test: `test/spike-context.test.js`

**Interfaces:**
- Produces:
  - `isSelfSpike(top: {pid}|null, selfPid?: number): boolean`
  - `pickAppProcs(rows: {pid,user,cpu,cmd,project}[], limit?: number): {pid,user,cpu,cmd,project}[]`
  - `groupStatements(rows: {user,host,db,sql,digest,ms,rowsExamined,noIndex}[], limit?: number): {user,host,db,sql,count,totalMs,maxMs,rowsExamined,noIndex}[]`
  - `parseAccessLog(text: string, fromMs: number, toMs: number, limit?: number): {method,path,count,ips:{ip,count}[]}[]`

- [ ] **Step 1: Tulis test yang gagal.** Satu test per fungsi dengan assertion berikut:
  - `isSelfSpike({pid:'42'}, 42) === true`, `isSelfSpike({pid:'43'}, 42) === false`, `isSelfSpike(null) === false`.
  - `pickAppProcs`: dari baris `php artisan payments:fetch`, `node /var/www/x/server.js`, `php-fpm: pool www`, `/usr/sbin/mysqld`, hanya dua yang pertama masuk, urut `cpu` turun; limit dihormati.
  - `groupStatements`: dua baris dengan `digest` dan `user`/`db` sama menjadi satu (`count: 2`, `totalMs` = jumlah, `maxMs` = maksimum); urut `totalMs` turun; baris dengan `sql` `null` atau `''` dilewati (Review Focus 2); `sql` 5000 karakter menjadi 1000 karakter (Review Focus 5).
  - `parseAccessLog` dengan baris combined: `1.2.3.4 - - [14/Dec/2026:09:45:56 +0000] "GET /api/x?a=1 HTTP/1.1" 200 12 "-" "UA \"q\""`: query string dibuang, dihitung per `method path`, IP teratas terisi; baris di luar `[fromMs, toMs]` diabaikan; baris `garbage`, `"-"`, dan IPv6 `::1` tidak melempar error (Review Focus 1); 500 path berbeda menghasilkan paling banyak `limit` kelompok (Review Focus 5).

- [ ] **Step 2: Jalankan test, pastikan gagal**

Run: `node --test test/spike-context.test.js`
Expected: FAIL (`Cannot find module '../spike-context'`).

- [ ] **Step 3: Implement keempat fungsi di `spike-context.js`** dengan signature di atas, `module.exports = { ... }`. `pickAppProcs` mengenali nama program `php`, `php8.x`, `node` atau cmd yang mengandung `artisan`, dan mengabaikan `php-fpm:` serta proses monitor sendiri. `parseAccessLog` memakai satu regex combined dan `Date.parse` pada tanggal yang dinormalisasi (`14/Dec/2026:09:45:56 +0000` menjadi `14 Dec 2026 09:45:56 +0000`).

- [ ] **Step 4: Jalankan test, pastikan lulus**

Run: `node --test test/spike-context.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add spike-context.js test/spike-context.test.js
git commit -m "feat: fungsi murni konteks spike (self, app procs, statement, access log)"
```

### Task 2: Pengambilan konteks di server

**Files:**
- Modify: `server.js` (sekitar `pickSpikeProc` baris 532, `captureSpikeQueries` 544, `recordProcessSpike` 570, handler `/api/processes` 4324)
- Test: lewat Task 1 (fungsi murni) dan verifikasi manual di Task 4

**Interfaces:**
- Consumes: semua fungsi dari Task 1.
- Produces: `ep.self?: true`; `ep.context?: { at: number, mysql: { source: 'performance_schema'|'processlist', statements: ReturnType<groupStatements> }, apps: ReturnType<pickAppProcs>, web: ReturnType<parseAccessLog> }`. Dikonsumsi UI di Task 3.

- [ ] **Step 1: `pickSpikeProc` ikut menyimpan `project`** (`row.project || ''`).

- [ ] **Step 2: Implement `async function captureSpikeContext(ep, rows)` di `server.js`.**
  - Guard sama seperti `captureSpikeQueries`: `spikeContextBusy` dan `spikeContextAt` dengan interval `SPIKE_QUERY_INTERVAL_MS`.
  - Jendela waktu: `from = max(ep.start - 10_000, now - 120_000)`, `to = now`.
  - MySQL: pastikan consumer menyala dengan `UPDATE performance_schema.setup_consumers SET ENABLED='YES' WHERE NAME='events_statements_history_long'`, lalu `SELECT` dari `performance_schema.events_statements_history_long` (kolom `THREAD_ID`, `CURRENT_SCHEMA`, `SQL_TEXT`, `DIGEST`, `TIMER_WAIT`, `ROWS_EXAMINED`, `NO_INDEX_USED`, `TIMER_END`), sembunyikan koneksi monitor (`THREAD_ID <> PS_CURRENT_THREAD_ID()`). `TIMER_END` dalam pikodetik sejak server mulai: konversi ke jendela waktu dengan variabel status `Uptime`. `user` dan `host` diambil dengan join ke `performance_schema.threads` lewat `PROCESSLIST_USER` dan `PROCESSLIST_HOST`, dan boleh kosong jika thread sudah selesai. Output `mysql -B` di-unescape seperti `getMysqlProcessList`.
  - Jika perintah MySQL gagal atau tabel kosong dan biang `isMysqlProc`: panggil `captureSpikeQueries(ep)` yang sudah ada dan set `mysql.source = 'processlist'` (Review Focus 3). Tidak boleh melempar.
  - Apps: `pickAppProcs(rows)`.
  - Web: baca maksimal 2 MB terakhir `/var/log/nginx/access.log` dengan `fs.open` + `read` pada offset akhir; error baca dilewati (`web: []`). Panggil `parseAccessLog(text, from, to)`.
  - Simpan ke `ep.context`, set `procSpikesDirty = true`, `try/finally` mereset `spikeContextBusy`.

- [ ] **Step 3: Ubah `recordProcessSpike(systemCpu, top)`.** Setelah `ep` ditentukan: `if (isSelfSpike(topProc)) { ep.self = true; return; }` (sebelum `procSpikesDirty` tidak masalah karena sudah di-set), selain itu `captureSpikeContext(ep, top).catch(() => {})`. Ganti pemanggilan langsung `captureSpikeQueries` yang lama dengan jalur ini.

- [ ] **Step 4: Filter hidden di handler `/api/processes`.** Perluas `.map(...)` pada `spikes` agar `ep.context.mysql.statements` (cek `[db, user, sql]`), `ep.context.apps` (cek `[project, cmd]`), dan `ep.context.web` (cek `[path]`) disaring dengan `isHidden(session, ...)` (Review Focus 4).

- [ ] **Step 5: Jalankan seluruh test dan cek sintaks**

Run: `node --test && node --check server.js`
Expected: semua PASS, tanpa output error dari `--check`.

- [ ] **Step 6: Commit**

```bash
git add server.js
git commit -m "feat: rekam konteks spike (performance_schema, proses aplikasi, access log) dan label self"
```

### Task 3: Tampilan di dashboard

**Files:**
- Modify: `public/js/app.js` (`renderProcessSpikes` ~832, `showSpikeDetail` ~874), `public/index.html` (~516), `public/css/style.css`

**Interfaces:**
- Consumes: `ep.self`, `ep.context` dari Task 2.

- [ ] **Step 1: Badge dan filter `self`.** Di `renderProcessSpikes`, episode dengan `s.self` diberi pill kecil "monitor" di kolom proses. Tambah checkbox "Sembunyikan spike monitor sendiri" di header kartu `procSpikeCard`, aktif secara default, disimpan di `localStorage` dengan `try/catch`. Badge `procSpikeBadge` dan hitungan `procSpikeCount` tidak menghitung episode `self` saat filter aktif. Jaga `data-spike-index` tetap menunjuk indeks di `rawSpikes`.

- [ ] **Step 2: Bagian baru di `showSpikeDetail`.** Setelah blok "Top processes", tambahkan bagian berikut jika `s.context` ada, semuanya lewat `escHtml`-aman karena modal memakai teks:
  - `MySQL statements (<source>)`: satu baris per statement: `count× · totalMs · user@host/db · rows examined · NO INDEX bila ada`, lalu SQL di baris berikutnya.
  - `App processes`: `PID user project cmd cpu%`.
  - `Web requests (nginx)`: `count× METHOD path`, lalu IP teratas. Tambahkan catatan satu baris bahwa domain tidak tersedia di format log.
  - Bagian yang kosong ditulis "tidak tertangkap". Episode `self` menampilkan satu baris "Spike dari monitor sendiri (scan disk), konteks tidak direkam".
  - Blok `queries` lama tetap ditampilkan hanya jika `s.context` tidak ada atau `source === 'processlist'`.

- [ ] **Step 3: Cek manual dengan data palsu.** Jalankan `node server.js` lokal dengan `DATA_DIR` sementara berisi `process-spikes.json` yang punya satu episode `self` dan satu episode ber-`context`, buka dashboard, lalu pastikan badge, filter, dan ketiga bagian modal tampil dan tidak ada error di console. Hentikan server yang Anda mulai sendiri setelahnya.

- [ ] **Step 4: Commit**

```bash
git add public/js/app.js public/index.html public/css/style.css
git commit -m "feat: tampilkan konteks spike dan filter spike monitor sendiri"
```

### Task 4: Verifikasi di server dan dokumentasi

**Files:**
- Modify: `docs/api_docs.md` (jika mendokumentasikan `/api/processes`)

- [ ] **Step 1: Tinjau jalur MySQL di server tanpa deploy.** Dengan `ssh zae@187.53.133.83` jalankan `sudo -n mysql -BNe` berisi SELECT dari Task 2 Step 2 (hanya baca) dan pastikan kolom, konversi waktu, dan unescape sesuai. Perbaiki SQL di `server.js` jika hasilnya tidak sesuai.

- [ ] **Step 2: Update dokumentasi.** Tambahkan field `self` dan `context` pada respons `/api/processes` di `docs/api_docs.md` (lewati bila file tidak membahas endpoint itu).

- [ ] **Step 3: Test akhir**

Run: `node --test`
Expected: semua PASS.

- [ ] **Step 4: Commit**

```bash
git add docs/api_docs.md server.js
git commit -m "docs: field self dan context pada spike"
```

Deploy ke server (`git pull` dan restart monitor lewat pm2) dilakukan oleh Anda, atau atas persetujuan eksplisit, karena me-restart monitor memutus panel sesaat.
