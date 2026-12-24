'use strict';
// Daftar branch & pindah branch untuk halaman Git. `git(args)` disediakan server (jalan sebagai pemilik folder)
// dan mengembalikan { ok, output, stdout, error }; yang di-parse hanya stdout, karena stderr bisa berisi peringatan sudo.
// Tidak pernah stash / force / reset: kerjaan lokal di folder tidak boleh hilang.

function validBranch(v) {
  return typeof v === 'string' && v.length <= 100 && /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(v) && !v.includes('..');
}

const errText = (r) => (r.output || '').trim() || r.error || 'git gagal';

async function listBranches(git) {
  // Refspec eksplisit: clone --single-branch hanya mengambil satu branch bila memakai fetch biasa.
  // Tanpa FETCH_HEAD: git pull yang sedang berjalan membaca file itu dan bisa ikut me-merge semua branch.
  const f = await git(['fetch', '--no-write-fetch-head', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
  if (!f.ok) return { ok: false, error: 'Gagal mengambil branch dari remote: ' + errText(f) };
  const [cur, refs] = await Promise.all([
    git(['rev-parse', '--abbrev-ref', 'HEAD']),
    git(['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(committerdate:relative)', 'refs/remotes/origin']),
  ]);
  if (!cur.ok || !refs.ok) return { ok: false, error: errText(cur.ok ? refs : cur) };
  const branches = refs.stdout.split('\n').map((l) => l.split('\t'))
    .filter(([ref]) => ref.startsWith('refs/remotes/origin/'))
    .map(([ref, time]) => ({ name: ref.slice('refs/remotes/origin/'.length), time: time || '' }))
    .filter((b) => b.name !== 'HEAD' && validBranch(b.name));
  return { ok: true, current: cur.stdout.trim(), branches };
}

async function switchBranch(git, branch) {
  if (!validBranch(branch)) return { ok: false, output: '', error: 'Branch tidak valid' };
  let output = '';
  const run = async (...args) => {
    const r = await git(args);
    output += `$ git ${args.join(' ')}\n${r.output || ''}`;
    return r;
  };
  const fail = (error) => ({ ok: false, output: `${error}\n\n${output}`.trim(), error });

  const st = await run('status', '--porcelain', '--untracked-files=no');
  if (!st.ok) return fail('Status git tidak bisa dibaca');
  if (st.stdout.trim()) return fail('Ada perubahan lokal yang belum di-commit. Branch tidak diganti.');

  const head = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const sha = await git(['rev-parse', 'HEAD']);
  if (!head.ok || !sha.ok) return fail('Branch aktif tidak bisa dibaca');
  const from = head.stdout.trim();

  // Clone --single-branch: tanpa ini branch lain tidak bisa melacak origin, dan Update berikutnya gagal.
  const sb = await run('remote', 'set-branches', 'origin', '*');
  if (!sb.ok) return fail('Remote origin tidak bisa dipakai');
  const f = await run('fetch', '--no-write-fetch-head', '--prune', 'origin');
  if (!f.ok) return fail('Gagal mengambil branch dari remote');
  if (!(await git(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`])).ok) return fail(`Branch ${branch} tidak ada di remote`);

  const local = (await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).ok;
  // --no-overwrite-ignore: default git menimpa file yang di-ignore (mis. .env server) bila branch tujuan men-track file itu.
  const sw = local
    ? await run('switch', '--no-overwrite-ignore', branch)
    : await run('switch', '--no-overwrite-ignore', '-c', branch, '--track', `origin/${branch}`);
  if (sw.ok
    && (await run('branch', `--set-upstream-to=origin/${branch}`, branch)).ok
    && (await run('merge', '--ff-only', '--no-overwrite-ignore', `origin/${branch}`)).ok) return { ok: true, output: output.trim() };

  // Posisi dibaca ulang, bukan dari exit code: hook post-checkout yang gagal membuat switch "gagal" padahal sudah pindah.
  const atStart = async () => {
    const [h, c] = [await git(['rev-parse', '--abbrev-ref', 'HEAD']), await git(['rev-parse', 'HEAD'])];
    return h.ok && c.ok && h.stdout.trim() === from && c.stdout.trim() === sha.stdout.trim();
  };
  if (!(await atStart())) await run('switch', '--no-overwrite-ignore', ...(from === 'HEAD' ? ['--detach', sha.stdout.trim()] : [from]));
  return fail(await atStart()
    ? `Gagal pindah ke ${branch}. Folder tetap di ${from}. Lihat pesan git di bawah.`
    : `Gagal pindah ke ${branch}, dan folder GAGAL dikembalikan ke ${from}. Cek folder di server.`);
}

module.exports = { validBranch, listBranches, switchBranch };
