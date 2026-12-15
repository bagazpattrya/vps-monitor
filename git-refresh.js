'use strict';
// Kapan sampler proses perlu menyegarkan daftar project git (dipakai hanya untuk memberi label project pada proses).
// Sebelumnya tiap 5 menit memanggil getGitProjects(true) SINKRON: puluhan repo x beberapa perintah git, memblokir event loop
// dan menahan CPU node >100% beberapa detik. Sekarang: asinkron (refreshGitProjectsAsync), jarang, dan dengan jeda coba ulang.
const TAG_REFRESH_MS = 20 * 60_000; // daftar project jarang berubah; setelah git pull repo itu dipindai ulang sendiri (refreshOneRepo)
const RETRY_MS = 60_000;            // bila refresh gagal (cache tidak ter-update) jangan dicoba tiap 5 detik

function shouldRefreshGitTags(now, cacheTime, lastTry, opts = {}) {
  const ttl = opts.ttl ?? TAG_REFRESH_MS;
  const retry = opts.retry ?? RETRY_MS;
  return now - cacheTime > ttl && now - lastTry > retry;
}

module.exports = { shouldRefreshGitTags, TAG_REFRESH_MS, RETRY_MS };
