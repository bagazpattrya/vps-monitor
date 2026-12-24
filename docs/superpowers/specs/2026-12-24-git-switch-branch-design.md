# Ganti branch dari halaman Git

## Tujuan
Admin bisa memindahkan folder project ke branch lain dari panel, tanpa SSH ke VPS. Kebutuhan utama: mencoba branch
fitur di folder dev. Folder produksi juga boleh, untuk kebutuhan mendesak.

## Perilaku
- Menu ▾ di kartu repo: "Ganti Branch…". Dialog mengambil daftar branch dari remote `origin` saat dibuka, terbaru di atas, bisa dicari.
- Berlaku untuk semua folder. Folder non-dev (`isDev` false) wajib mengetik nama folder; server ikut memeriksanya.
- Berjalan sebagai job di antrian `pull`: fetch, pindah branch, tarik commit terbaru (fast-forward saja), lalu langkah lanjutan yang sama dengan Update.
- Perubahan lokal pada file yang dilacak git: ditolak, daftar file ditampilkan. Tidak ada stash atau paksaan.
- Gagal pindah: folder tetap di branch lama dan langkah lanjutan tidak jalan.
- Hanya admin, menghormati keyword tersembunyi, tercatat di log aktivitas.

## Bukan tujuan
Membuat, menghapus, atau merge branch. Rollback migration (dialog memberi peringatan).

## Pendekatan
1. Aksi di menu kartu, memakai antrian job yang ada (dipilih): progress, log, dan langkah lanjutan sudah tersedia.
2. Terminal panel: sudah bisa, tetapi manual dan rawan salah.
3. Folder terpisah per branch: butuh domain, DB, dan `.env` sendiri.

## Batasan
- Work Order yang di-merge ke branch target tidak muncul di folder yang sedang berada di branch lain.
- Tanpa dependency baru.
