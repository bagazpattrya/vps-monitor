# Ganti Branch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin bisa memindahkan folder project mana pun ke branch lain dari halaman Git.

**Architecture:** Logika git ada di modul baru `git-branch.js` yang menerima fungsi `git` sehingga bisa dites dengan repo sementara. Endpoint di `server.js` memasukkan job ke antrian `pull`: `switchBranch` dulu, lalu `pullGitProject` yang sudah ada untuk langkah lanjutan. UI memakai `runGitJob` dan pola modal seeder.

**Tech Stack:** Node >= 18, `node --test`, vanilla JS.

**Spec:** `docs/superpowers/specs/2026-12-24-git-switch-branch-design.md`

## Global Constraints

- Tanpa dependency baru.
- Git selalu berjalan sebagai pemilik folder (`sudo -H -u #uid`), lewat array argumen, bukan string shell.
- Tidak ada stash, `--force`, atau `reset --hard` di jalur ganti branch.
- Folder non-dev (`isDevProjectName` false) wajib konfirmasi nama folder, diperiksa server.
- Hanya admin; `isHidden` dibalas 404; aksi dicatat dengan `audit`.

## Review Focus

- Folder di-clone dengan `--single-branch`: branch lain tetap muncul dan bisa dipilih.
- Branch lokal sudah ada tetapi tertinggal dari remote: berakhir di commit terbaru remote.
- Branch lokal bercabang dari remote: ditolak, folder kembali ke branch semula.
- File untracked akan tertimpa branch tujuan: ditolak, file tidak berubah.
- Nama branch seperti opsi (`--force`, `-f`) atau berisi `..`: ditolak sebelum git dijalankan.

---

### Task 1: Modul `git-branch.js`

**Files:** Create `git-branch.js`, `test/git-branch.test.js`

**Interfaces:**
- Consumes: `git(args: string[]) => Promise<{ok, output, error}>`, bentuk hasil sama dengan `runFile`.
- Produces: `validBranch(name) => boolean`; `listBranches(git) => Promise<{ok, current, branches: [{name, time}], error?}>`; `switchBranch(git, branch) => Promise<{ok, output, error?}>`.

- [ ] **Step 1: Tulis tes yang gagal.** Setiap tes membuat remote bare dan clone di `fs.mkdtempSync`, dengan branch `main` dan `fitur/a`.
  - `validBranch`: true untuk `dev`, `fitur/a`; false untuk `''`, `-f`, `--force`, `a..b`, `a b`, `a;b`, panjang 101.
  - `listBranches`: `current === 'main'`; branch dengan commit terbaru di urutan pertama; `HEAD` tidak ikut; branch yang baru di-push setelah clone muncul.
  - `listBranches` + `switchBranch` pada clone `--single-branch`: `fitur/a` muncul, `ok === true`.
  - `switchBranch` ke branch baru: HEAD `fitur/a`, upstream `origin/fitur/a`.
  - Branch lokal tertinggal: HEAD sama dengan `origin/fitur/a`.
  - File tracked berubah: `ok === false`, `output` memuat nama file, branch tetap `main`, isi file tetap.
  - File untracked akan tertimpa: `ok === false`, branch tetap `main`, isi file tetap.
  - Branch lokal bercabang: `ok === false`, branch kembali `main`.
  - Branch tidak ada di remote: `ok === false`, branch tetap `main`.
- [ ] **Step 2:** `node --test test/git-branch.test.js`. Expected: FAIL, modul tidak ditemukan.
- [ ] **Step 3: Implementasi.**
  - `listBranches`: `fetch --prune origin +refs/heads/*:refs/remotes/origin/*`, lalu `for-each-ref --sort=-committerdate refs/remotes/origin`.
  - `switchBranch`, berurutan: `validBranch`; `status --porcelain --untracked-files=no` harus kosong; `remote set-branches origin *` (agar clone single-branch bisa tracking); `fetch --prune origin`; pastikan `refs/remotes/origin/<branch>` ada; `switch <branch>` atau `switch -c <branch> --track origin/<branch>`; `branch --set-upstream-to`; `merge --ff-only origin/<branch>`.
  - Gagal setelah `switch`: kembali ke branch semula, atau `switch --detach <sha>` bila awalnya detached. Bila kembali juga gagal, `error` menyebutkannya.
- [ ] **Step 4:** Jalankan lagi. Expected: PASS.
- [ ] **Step 5:** Commit `feat: modul ganti branch git`.

### Task 2: Endpoint

**Files:** Modify `server.js` (di sebelah `/api/git/pull`)

**Interfaces:**
- Consumes: Task 1, `resolveGitProject`, `runFile`, `enqueueGitJob`, `pullGitProject`, `refreshOneRepo`.
- Produces:
  - `GET /api/git/branches?relPath=` => `{current, branches}`
  - `POST /api/git/switch {relPath, branch, confirm?}` => 202 `{job}`

- [ ] **Step 1: GET.** Urutan pemeriksaan: admin 403, `isHidden` 404, `resolveGitProject` 400, gagal fetch 500 dengan pesan git.
- [ ] **Step 2: POST.** Pemeriksaan yang sama, lalu `validBranch` 400. Folder non-dev dengan `confirm !== path.basename(full)` dibalas 400. `audit(user, 'git.switch', rel, branch)`. Job memakai lane `pull`; setiap `q.conflict` dibalas 409, termasuk sesama `pull`, karena job lama bukan job ganti branch.
- [ ] **Step 3: Isi job.** `onStep('ganti branch', 1, 10)`, `switchBranch`, `refreshOneRepo`. Bila gagal, kembalikan hasilnya tanpa langkah lanjutan. Bila berhasil, jalankan `pullGitProject(full, onStep)` dan gabungkan output; teruskan `restart`. Bila pull gagal, `error` diawali `Branch sudah pindah ke <branch>, tetapi update gagal: `.
- [ ] **Step 4:** `node --check server.js && node --test`. Expected: tanpa error, semua PASS.
- [ ] **Step 5:** Commit `feat: endpoint ganti branch git`.

### Task 3: Dialog di halaman Git

**Files:** Modify `public/index.html` (setelah `#seedModal`), `public/js/app.js` (menu kartu, handler `#gitList`, setelah blok seeder)

**Interfaces:** Consumes endpoint Task 2 dan `runGitJob(url, relPath, extra, onAccepted)`.

- [ ] **Step 1: Menu.** Tombol `act-branch` "Ganti Branch…" di `.pull-menu` untuk semua repo kecuali `r.broken`.
- [ ] **Step 2: Modal `#branchModal`.** Branch aktif, kolom cari, daftar radio memakai `.seed-list` (nama dan umur commit, branch aktif disabled), tombol Batal dan Ganti. Folder non-dev menampilkan input "Ketik nama folder untuk konfirmasi"; Ganti aktif hanya bila branch dipilih dan nama cocok. Teks peringatan: `Migration branch lama tidak di-rollback. Tabel atau kolom yang sudah dibuat tetap ada di database.`
- [ ] **Step 3: Respons terlambat.** Hasil GET diabaikan bila dialog sudah dibuka untuk folder lain.
- [ ] **Step 4: Submit.** `runGitJob('/api/git/switch', rel, {branch, confirm}, tutupModal)`. Error sebelum job diterima tampil di dalam modal. Setelah selesai, log tampil di `#gitModal` dan `gitProjects()` dipanggil.
- [ ] **Step 5: Verifikasi.** `node --check public/js/app.js && node --test`, lalu jalankan panel lokal dengan repo sementara di browser: ganti branch folder dev, folder non-dev dengan nama salah lalu benar, dan folder dengan perubahan lokal.
- [ ] **Step 6:** Commit `feat: dialog ganti branch di halaman Git`.
