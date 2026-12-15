'use strict';
// Fungsi murni untuk konteks CPU spike: mana yang milik monitor, proses aplikasi,
// statement MySQL, dan request nginx. Dipisah dari server.js supaya bisa diuji.
const path = require('path');

const SQL_MAX = 1000;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

function isSelfSpike(top, selfPid = process.pid) {
  return Boolean(top) && String(top.pid) === String(selfPid);
}

function pickAppProcs(rows, limit = 10) {
  const isApp = (r) => {
    const cmd = String(r.cmd || '');
    if (cmd.startsWith('php-fpm:') || String(r.pid) === String(process.pid)) return false;
    const prog = path.basename(cmd.split(' ')[0]);
    return /^(php[\d.]*|node)$/.test(prog) || /\bartisan\b/.test(cmd);
  };
  return rows.filter(isApp)
    .sort((a, b) => (b.cpu || 0) - (a.cpu || 0))
    .slice(0, limit)
    .map((r) => ({ pid: r.pid, user: r.user, cpu: r.cpu, cmd: String(r.cmd || '').slice(0, 300), project: r.project || '' }));
}

function groupStatements(rows, limit = 15) {
  const groups = new Map();
  for (const r of rows) {
    if (!r || !r.sql) continue;
    const key = `${r.digest || r.sql.slice(0, 200)}|${r.user}|${r.db}`;
    let g = groups.get(key);
    if (!g) {
      g = { user: r.user || '', host: r.host || '', db: r.db || '', sql: String(r.sql).slice(0, SQL_MAX), count: 0, totalMs: 0, maxMs: 0, rowsExamined: 0, noIndex: false };
      groups.set(key, g);
    }
    g.count += 1;
    g.totalMs += r.ms || 0;
    g.maxMs = Math.max(g.maxMs, r.ms || 0);
    g.rowsExamined += r.rowsExamined || 0;
    g.noIndex = g.noIndex || Boolean(r.noIndex);
  }
  return [...groups.values()].sort((a, b) => b.totalMs - a.totalMs).slice(0, limit);
}

// Format combined nginx: ip - user [dd/Mon/yyyy:HH:MM:SS +zzzz] "METHOD /path HTTP/x" status ...
const LOG_RE = /^(\S+) \S+ \S+ \[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})\] "([A-Z]+) (\S+)/;

function parseAccessLog(text, fromMs, toMs, limit = 10) {
  const groups = new Map();
  for (const line of String(text).split('\n')) {
    const m = LOG_RE.exec(line);
    if (!m || !(m[3] in MONTHS)) continue;
    const sign = m[8] === '-' ? -1 : 1;
    const t = Date.UTC(+m[4], MONTHS[m[3]], +m[2], +m[5], +m[6], +m[7]) - sign * (+m[9] * 60 + +m[10]) * 60000;
    if (t < fromMs || t > toMs) continue;
    const key = `${m[11]} ${m[12].split('?')[0]}`;
    let g = groups.get(key);
    if (!g) { g = { method: m[11], path: m[12].split('?')[0].slice(0, 200), count: 0, ipCounts: new Map() }; groups.set(key, g); }
    g.count += 1;
    g.ipCounts.set(m[1], (g.ipCounts.get(m[1]) || 0) + 1);
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((g) => ({
      method: g.method, path: g.path, count: g.count,
      ips: [...g.ipCounts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([ip, count]) => ({ ip, count })),
    }));
}

// Ambang "berat". Statement ringan yang sangat sering (mis. boilerplate WordPress 5-20 ms) jangan sampai
// menutupi penyebab sebenarnya. Statement tetap lolos bila SALAH SATU terpenuhi, apa pun databasenya:
// satu eksekusi >= 50 ms, total >= 200 ms, atau memeriksa >= 10.000 rows.
const HEAVY = { maxMs: 50, totalMs: 200, rows: 10000 };

function isHeavyStatement(g) {
  return g.maxMs >= HEAVY.maxMs || g.totalMs >= HEAVY.totalMs || g.rowsExamined >= HEAVY.rows;
}

// Pisahkan statement berat (diurut total waktu, maks `limit`) dari yang ringan (hanya dihitung agregatnya).
function splitStatements(rows, limit = 15) {
  const all = groupStatements(rows, Infinity);
  const heavy = all.filter(isHeavyStatement);
  const light = all.filter((g) => !isHeavyStatement(g));
  const sum = (arr, k) => arr.reduce((a, g) => a + g[k], 0);
  return {
    heavy: heavy.slice(0, limit),
    hidden: { groups: light.length, count: sum(light, 'count'), totalMs: Math.round(sum(light, 'totalMs')) },
    totalMs: Math.round(sum(all, 'totalMs')),
  };
}

// Perkiraan seberapa banyak CPU mysqld yang "dijelaskan" oleh query yang tertangkap. TIMER_WAIT adalah waktu jam dinding,
// jadi ini perkiraan kasar (maks 100): angka rendah berarti penyebabnya kemungkinan bukan query (swap, I/O, query tak tertangkap).
// Di bawah ambang ini, query tertangkap dianggap bukan penjelasan utama CPU mysqld (nilai sama dipakai di public/js/app.js).
const LOW_COVERAGE_PCT = 25;

function mysqlCoverage(queryMs, cpuPct, windowMs) {
  const cpuMs = ((Number(cpuPct) || 0) / 100) * (Number(windowMs) || 0);
  if (!(cpuMs > 0)) return null;
  return { pct: Math.min(100, Math.round((queryMs / cpuMs) * 100)), queryMs: Math.round(queryMs), cpuMs: Math.round(cpuMs) };
}

// Ringkasan dugaan penyebab dari data konteks: murni hitungan, tanpa AI.
function summarizeSpike(ep) {
  const c = ep && !ep.self && ep.context;
  if (!c) return [];
  const out = [];
  const st = (c.mysql && c.mysql.statements) || [];
  const total = st.reduce((a, q) => a + q.totalMs, 0);
  if (total > 0) {
    const byDb = new Map();
    for (const q of st) byDb.set(q.db || '-', (byDb.get(q.db || '-') || 0) + q.totalMs);
    const [db, ms] = [...byDb].sort((a, b) => b[1] - a[1])[0];
    const user = [...new Set(st.filter((q) => (q.db || '-') === db).map((q) => q.user).filter(Boolean))].slice(0, 2).join(', ');
    out.push(`${Math.round((ms / total) * 100)}% waktu query berasal dari db ${db}${user ? ` (user ${user})` : ''}`);
  }
  const cov = c.mysql && c.mysql.coverage;
  if (cov && cov.pct < LOW_COVERAGE_PCT) out.unshift(`Query MySQL yang tertangkap hanya menjelaskan ~${cov.pct}% CPU mysqld: kemungkinan penyebabnya bukan query (cek swap/memori)`);
  const hid = c.mysql && c.mysql.hidden;
  if (hid && hid.count) out.push(`${hid.count} eksekusi query ringan (total ${hid.totalMs} ms) disembunyikan`);
  const noIdx = st.filter((q) => q.noIndex);
  if (noIdx.length) out.push(`${noIdx.length} statement tanpa index, ${noIdx.reduce((a, q) => a + q.rowsExamined, 0)} rows diperiksa`);
  const projects = [...new Set((c.apps || []).map((a) => a.project).filter(Boolean))];
  if (projects.length) out.push(`Project dengan proses aplikasi berjalan: ${projects.slice(0, 5).join(', ')}`);
  const w = (c.web || [])[0];
  if (w) out.push(`Request teratas: ${w.method} ${w.path} (${w.count}x${w.ips && w.ips[0] ? `, terbanyak dari ${w.ips[0].ip}` : ''})`);
  return out.length ? out : ['Tidak ada konteks yang tertangkap'];
}

// Ringkas statement per titik chart (disimpan di history.json, jadi harus kecil): 3 teratas, SQL 200 karakter.
const compactOne = (q) => ({ u: q.user, d: q.db, n: q.count, ms: Math.round(q.totalMs), x: q.noIndex ? 1 : 0, s: q.sql.slice(0, 200) });
function compactStatements(rows, limit = 3) {
  return groupStatements(rows, limit).map(compactOne);
}

// Versi per titik chart yang hanya menyimpan statement berat; yang ringan cukup agregat { n, ms } (+ totalMs untuk cakupan).
function compactHeavy(rows, limit = 3) {
  const { heavy, hidden, totalMs } = splitStatements(rows, limit);
  return { q: heavy.map(compactOne), h: hidden.count ? { n: hidden.count, ms: hidden.totalMs } : null, totalMs };
}

module.exports = { compactStatements, compactHeavy, splitStatements, mysqlCoverage, isHeavyStatement, HEAVY, LOW_COVERAGE_PCT, isSelfSpike, pickAppProcs, groupStatements, parseAccessLog, summarizeSpike };
