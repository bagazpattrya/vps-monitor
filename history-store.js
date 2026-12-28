'use strict';
// Riwayat chart sebagai JSONL append-only. Sebelumnya history.json (~10 MB) ditulis ulang penuh tiap menit (~15 GB/hari).
const fs = require('fs');
const SETTLE_MS = 30_000; // titik masih bisa dilengkapi query MySQL (async, maks ~12 detik) setelah dibuat; tulis setelah final

function openHistory(file, legacyFile, max) {
  let points = [];
  let lines = 0;
  let rewrite = false; // file belum ada / rusak / append gagal di tengah -> tulis ulang utuh
  try {
    const text = fs.readFileSync(file, 'utf8');
    const raw = text.split('\n').filter(Boolean);
    lines = raw.length;
    for (const l of raw.slice(-max)) { try { points.push(JSON.parse(l)); } catch { rewrite = true; } }
    if (text && !text.endsWith('\n')) rewrite = true;
  } catch (e) {
    if (e.code === 'ENOENT') {
      rewrite = true;
      try {
        const old = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
        if (Array.isArray(old)) points = old.slice(-max);
      } catch {}
    } else console.error('history', e.message);
  }
  let savedT = points.length ? points[points.length - 1].t : 0;

  function flush(history, now = Date.now()) {
    const ready = history.filter((p) => p.t <= now - SETTLE_MS);
    const fresh = ready.filter((p) => p.t > savedT);
    if (!fresh.length && !rewrite) return;
    const toText = (a) => a.map((p) => JSON.stringify(p) + '\n').join('');
    try {
      if (rewrite || lines + fresh.length > max * 1.25) {
        const keep = ready.slice(-max);
        fs.writeFileSync(file + '.tmp', toText(keep));
        fs.renameSync(file + '.tmp', file);
        lines = keep.length;
        rewrite = false;
      } else {
        fs.appendFileSync(file, toText(fresh));
        lines += fresh.length;
      }
      if (fresh.length) savedT = fresh[fresh.length - 1].t;
    } catch (e) { rewrite = true; console.error('history', e.message); }
  }
  return { points, flush };
}

module.exports = { openHistory, SETTLE_MS };
