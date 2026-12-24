'use strict';
// Daftar branch & pindah branch untuk halaman Git. `git(args)` disediakan server (jalan sebagai pemilik folder)
// dan mengembalikan { ok, output, error }. Tidak pernah stash / force / reset: kerjaan lokal di folder tidak boleh hilang.

function validBranch(v) {
  return typeof v === 'string' && v.length <= 100 && /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(v) && !v.includes('..');
}

const errText = (r) => (r.output || '').trim() || r.error || 'git gagal';

async function listBranches(git) {
  // Refspec eksplisit: clone --single-branch hanya mengambil satu branch bila memakai fetch biasa.
  const f = await git(['fetch', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
  if (!f.ok) return { ok: false, error: 'Gagal mengambil branch dari remote: ' + errText(f) };
  const [cur, refs] = await Promise.all([
    git(['rev-parse', '--abbrev-ref', 'HEAD']),
    git(['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(committerdate:relative)', 'refs/remotes/origin']),
  ]);
  if (!cur.ok || !refs.ok) return { ok: false, error: errText(cur.ok ? refs : cur) };
  const branches = refs.output.split('\n').map((l) => l.split('\t'))
    .filter(([ref]) => ref.startsWith('refs/remotes/origin/'))
    .map(([ref, time]) => ({ name: ref.slice('refs/remotes/origin/'.length), time: time || '' }))
    .filter((b) => b.name !== 'HEAD' && validBranch(b.name));
  return { ok: true, current: cur.output.trim(), branches };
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
  if (st.output.trim()) return fail('Ada perubahan lokal yang belum di-commit. Branch tidak diganti.');

  const head = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const sha = await git(['rev-parse', 'HEAD']);
  if (!head.ok || !sha.ok) return fail('Branch aktif tidak bisa dibaca');
  const from = head.output.trim();

  // Clone --single-branch: tanpa ini branch lain tidak bisa melacak origin, dan Update berikutnya gagal.
  const sb = await run('remote', 'set-branches', 'origin', '*');
  if (!sb.ok) return fail('Remote origin tidak bisa dipakai');
  const f = await run('fetch', '--prune', 'origin');
  if (!f.ok) return fail('Gagal mengambil branch dari remote');
  if (!(await git(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`])).ok) return fail(`Branch ${branch} tidak ada di remote`);

  const local = (await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).ok;
  const sw = local ? await run('switch', branch) : await run('switch', '-c', branch, '--track', `origin/${branch}`);
  if (!sw.ok) return fail(`Gagal pindah ke ${branch}. Folder tetap di ${from}.`);

  let ok = (await run('branch', `--set-upstream-to=origin/${branch}`, branch)).ok;
  if (ok) ok = (await run('merge', '--ff-only', `origin/${branch}`)).ok;
  if (ok) return { ok: true, output: output.trim() };

  const back = from === 'HEAD' ? await run('switch', '--detach', sha.output.trim()) : await run('switch', from);
  return fail(back.ok
    ? `Branch ${branch} di server tidak bisa disamakan dengan remote (ada commit lokal?). Folder dikembalikan ke ${from}.`
    : `Branch ${branch} tidak bisa disamakan dengan remote, dan folder GAGAL dikembalikan ke ${from}. Cek folder di server.`);
}

module.exports = { validBranch, listBranches, switchBranch };
