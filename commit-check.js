'use strict';
// "Apakah commit sha sudah ada di riwayat folder ini?" tanpa memblokir event loop. Sebelumnya satu `git merge-base` sinkron
// per (WO, folder): ratusan proses setelah restart membuat seluruh dashboard macet beberapa detik.
// Sekarang satu proses git per folder, di belakang. Sampai hasilnya ada, jawabannya nilai terakhir (atau false).
function createCommitCheck(listCommits) { // listCommits(folder) => Promise<string[]> hash lengkap yang terjangkau dari HEAD
  const cache = new Map(); // folder -> { head, known: Map(sha -> bool) }
  const queue = new Map(); // folder -> { head, shas: Set }
  let running = false;

  async function drain() {
    if (running) return;
    running = true;
    await null; // kumpulkan dulu semua sha yang diminta dalam tick ini
    while (queue.size) {
      const [folder, job] = queue.entries().next().value;
      queue.delete(folder);
      let commits = [];
      try { commits = await listCommits(folder); } catch { /* repo rusak/timeout: dianggap tidak ada sampai HEAD berubah */ }
      const all = new Set(commits);
      let e = cache.get(folder);
      if (!e || e.head !== job.head) cache.set(folder, e = { head: job.head, known: new Map() });
      for (const s of job.shas) e.known.set(s, all.has(s) || (s.length < 40 && commits.some((c) => c.startsWith(s))));
    }
    running = false;
  }

  return function hasCommit(folder, head, sha) {
    const e = cache.get(folder);
    if (e && e.head === head && e.known.has(sha)) return e.known.get(sha);
    let job = queue.get(folder);
    if (!job || job.head !== head) queue.set(folder, job = { head, shas: new Set() });
    job.shas.add(sha);
    drain();
    return !!(e && e.known.get(sha));
  };
}

module.exports = { createCommitCheck };
