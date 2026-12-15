'use strict';
// ---- traffic-stats: agregasi request per domain dari /var/log/nginx/traffic-vhost.log ----
// Format log (tab-separated, lihat nginx conf.d/03-traffic-log.conf):
//   $msec  $host  $remote_addr  $method  $uri  $status  $bytes_sent  $request_time  $http_user_agent
// Disimpan sebagai bucket per menit selama 24 jam (memori terbatas), dibaca inkremental berdasarkan offset.
// Fungsi murni diekspor supaya bisa dites tanpa nginx (test/traffic-stats.test.js).
const fs = require('fs');

const LOG_FILE = process.env.TRAFFIC_VHOST_LOG || '/var/log/nginx/traffic-vhost.log';
const RETAIN_MS = 24 * 3600 * 1000;
const BOOT_READ_BYTES = 16 * 1024 * 1024; // isi ulang histori dari ekor file saat panel start
const MAX_READ_BYTES = 8 * 1024 * 1024;
const MAX_PATHS_PER_BUCKET_HOST = 40;
const MAX_IPS_PER_BUCKET = 60;
const DRAIN_MS = 5000;

const RANGES = {
  '1h': { ms: 3600e3, step: 60e3 },
  '6h': { ms: 6 * 3600e3, step: 5 * 60e3 },
  '24h': { ms: 24 * 3600e3, step: 15 * 60e3 },
};

function parseLine(line) {
  if (!line) return null;
  const f = line.split('\t');
  if (f.length < 8) return null;
  const t = Math.round(parseFloat(f[0]) * 1000);
  const status = parseInt(f[5], 10);
  if (!Number.isFinite(t) || !Number.isFinite(status)) return null;
  const host = String(f[1] || '').toLowerCase().replace(/:\d+$/, '').slice(0, 120) || '(none)';
  return {
    t, host, ip: f[2] || '', method: f[3] || '', path: f[4] || '/', status,
    bytes: parseInt(f[6], 10) || 0,
    rt: parseFloat(f[7]) || 0,
    ua: (f[8] || '').slice(0, 160),
  };
}

// /orders/123 -> /orders/:id ; /file/3f2a...-uuid -> /file/:id. Supaya "request terbanyak" tidak pecah per-ID.
function normalizePath(p) {
  const s = String(p || '/').split('?')[0].slice(0, 200);
  return s.split('/').map((seg) => {
    if (!seg) return seg;
    if (/^\d+$/.test(seg)) return ':id';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':id';
    if (/^[0-9a-f]{16,}$/i.test(seg)) return ':id';
    return seg;
  }).join('/') || '/';
}

class TrafficStats {
  constructor() { this.buckets = new Map(); }

  add(r) {
    const key = Math.floor(r.t / 60000) * 60000;
    let b = this.buckets.get(key);
    if (!b) { b = { total: 0, s2: 0, s3: 0, s4: 0, s5: 0, bytes: 0, hosts: new Map(), ips: new Map() }; this.buckets.set(key, b); }
    b.total++;
    b.bytes += r.bytes;
    if (r.status >= 500) b.s5++; else if (r.status >= 400) b.s4++; else if (r.status >= 300) b.s3++; else b.s2++;
    let h = b.hosts.get(r.host);
    if (!h) { h = { n: 0, s4: 0, s5: 0, bytes: 0, rt: 0, paths: new Map() }; b.hosts.set(r.host, h); }
    h.n++; h.bytes += r.bytes; h.rt += r.rt;
    if (r.status >= 500) h.s5++; else if (r.status >= 400) h.s4++;
    const pk = r.method + ' ' + normalizePath(r.path);
    if (h.paths.has(pk) || h.paths.size < MAX_PATHS_PER_BUCKET_HOST) h.paths.set(pk, (h.paths.get(pk) || 0) + 1);
    if (r.ip && (b.ips.has(r.ip) || b.ips.size < MAX_IPS_PER_BUCKET)) b.ips.set(r.ip, (b.ips.get(r.ip) || 0) + 1);
  }

  prune(now) {
    const min = now - RETAIN_MS;
    for (const k of this.buckets.keys()) if (k < min) this.buckets.delete(k);
  }

  // range: '1h' | '6h' | '24h'; host: filter domain (opsional)
  query(range, host, now = Date.now()) {
    const rg = RANGES[range] || RANGES['1h'];
    const from = now - rg.ms;
    const wanted = host ? String(host).toLowerCase() : '';
    const series = new Map();
    const tot = { total: 0, s2: 0, s3: 0, s4: 0, s5: 0, bytes: 0 };
    const doms = new Map(), paths = new Map(), ips = new Map();
    let rtSum = 0, rtN = 0;

    for (const [k, b] of this.buckets) {
      if (k < from || k > now) continue;
      const sk = Math.floor(k / rg.step) * rg.step;
      let pt = series.get(sk);
      if (!pt) { pt = { t: sk, total: 0, s4: 0, s5: 0 }; series.set(sk, pt); }

      for (const [hn, h] of b.hosts) {
        const d = doms.get(hn) || { host: hn, n: 0, s4: 0, s5: 0, bytes: 0, rt: 0, paths: new Map() };
        d.n += h.n; d.s4 += h.s4; d.s5 += h.s5; d.bytes += h.bytes; d.rt += h.rt;
        for (const [p, c] of h.paths) d.paths.set(p, (d.paths.get(p) || 0) + c);
        doms.set(hn, d);
        if (wanted && hn !== wanted) continue;
        pt.total += h.n; pt.s4 += h.s4; pt.s5 += h.s5;
        tot.total += h.n; tot.bytes += h.bytes; tot.s4 += h.s4; tot.s5 += h.s5;
        rtSum += h.rt; rtN += h.n;
        for (const [p, c] of h.paths) {
          const pk = wanted ? p : hn + ' ' + p;
          paths.set(pk, (paths.get(pk) || 0) + c);
        }
      }
      // IP per bucket tidak punya info host: hanya dipakai bila tanpa filter domain.
      if (!wanted) for (const [ip, c] of b.ips) ips.set(ip, (ips.get(ip) || 0) + c);
    }
    tot.s2 = tot.total - tot.s4 - tot.s5;

    const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
    const allTotal = [...doms.values()].reduce((s, d) => s + d.n, 0) || 1;
    const domains = [...doms.values()].sort((a, b) => b.n - a.n).slice(0, 30).map((d) => ({
      host: d.host, n: d.n, share: +(d.n / allTotal * 100).toFixed(1), s4: d.s4, s5: d.s5, bytes: d.bytes,
      avgMs: d.n ? Math.round(d.rt / d.n * 1000) : 0,
      topPath: top(d.paths, 1).map(([p, c]) => ({ path: p, n: c }))[0] || null,
    }));

    const points = [...series.values()].sort((a, b) => a.t - b.t);
    const peak = points.reduce((m, p) => (p.total > m.total ? p : m), { t: 0, total: 0 });
    return {
      range: RANGES[range] ? range : '1h', host: wanted || null, from, to: now, stepMs: rg.step,
      totals: { ...tot, avgMs: rtN ? Math.round(rtSum / rtN * 1000) : 0, perMin: +(tot.total / (rg.ms / 60000)).toFixed(1) },
      peak: { t: peak.t, n: peak.total },
      series: points,
      domains,
      paths: top(paths, 15).map(([path, n]) => ({ path, n })),
      ips: wanted ? null : top(ips, 10).map(([ip, n]) => ({ ip, n })),
      source: LOG_FILE,
    };
  }
}

const stats = new TrafficStats();
let offset = null, inode = null, timer = null;

function readNew() {
  let st;
  try { st = fs.statSync(LOG_FILE); } catch { return ''; }
  if (!st.isFile()) return '';
  if (inode !== null && st.ino !== inode) offset = 0; // logrotate: file baru
  inode = st.ino;
  if (offset === null) offset = Math.max(0, st.size - BOOT_READ_BYTES);
  if (st.size < offset) offset = 0;
  if (st.size === offset) return '';
  const len = Math.min(st.size - offset, MAX_READ_BYTES);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(LOG_FILE, 'r');
  try { fs.readSync(fd, buf, 0, len, offset); } finally { fs.closeSync(fd); }
  let text = buf.toString('utf8');
  const nl = text.lastIndexOf('\n');
  if (nl < 0) return '';
  text = text.slice(0, nl + 1);
  offset += Buffer.byteLength(text);
  return text;
}

function drain() {
  const text = readNew();
  if (!text) return 0;
  const min = Date.now() - RETAIN_MS;
  let n = 0;
  for (const line of text.split('\n')) {
    const r = parseLine(line);
    if (!r || r.t < min) continue;
    stats.add(r); n++;
  }
  stats.prune(Date.now());
  return n;
}

// ---- detail satu jendela waktu (klik batang grafik): IP -> URL -> status, dibaca langsung dari log ----
const DETAIL_MAX_BYTES = 48 * 1024 * 1024;
const DETAIL_MAX_GROUPS = 300;

// Kelompokkan request per (ip, host, method, path, status). Fungsi murni.
function groupWindow(records, from, to, host) {
  const wanted = host ? String(host).toLowerCase() : '';
  const groups = new Map(), ips = new Map();
  let total = 0;
  for (const r of records) {
    if (r.t < from || r.t >= to || (wanted && r.host !== wanted)) continue;
    total++;
    const k = [r.ip, r.host, r.method, r.path, r.status].join('\t');
    const g = groups.get(k);
    if (g) { g.n++; g.last = Math.max(g.last, r.t); g.first = Math.min(g.first, r.t); }
    else groups.set(k, { ip: r.ip, host: r.host, method: r.method, path: r.path, status: r.status, n: 1, first: r.t, last: r.t, ua: r.ua });
    const i = ips.get(r.ip) || { ip: r.ip, n: 0, s4: 0, s5: 0 };
    i.n++; if (r.status >= 500) i.s5++; else if (r.status >= 400) i.s4++;
    ips.set(r.ip, i);
  }
  // Error dulu (5xx, 4xx), lalu terbanyak.
  const rank = (st) => (st >= 500 ? 2 : st >= 400 ? 1 : 0);
  const list = [...groups.values()].sort((a, b) => rank(b.status) - rank(a.status) || b.n - a.n || a.first - b.first);
  return {
    total,
    groupsTotal: list.length,
    groups: list.slice(0, DETAIL_MAX_GROUPS),
    ips: [...ips.values()].sort((a, b) => (b.s5 - a.s5) || (b.s4 - a.s4) || (b.n - a.n)).slice(0, 30),
  };
}

// Cari offset awal baris pertama dengan t >= from (log berurutan waktu) dengan binary search per byte.
function seekOffset(fd, size, from) {
  const tAt = (pos) => {
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, 8192, pos);
    const text = buf.toString('utf8', 0, n);
    const nl = pos === 0 ? -1 : text.indexOf('\n');
    if (pos !== 0 && nl < 0) return { t: Infinity, next: size };
    const start = nl + 1, end = text.indexOf('\n', start);
    const rec = parseLine(end < 0 ? text.slice(start) : text.slice(start, end));
    return { t: rec ? rec.t : -1, next: pos + Buffer.byteLength(text.slice(0, start)) };
  };
  let lo = 0, hi = size;
  while (hi - lo > 8192) {
    const mid = Math.floor((lo + hi) / 2);
    const r = tAt(mid);
    if (r.t >= from) hi = mid; else lo = mid;
  }
  return lo;
}

function detail(from, to, host) {
  from = Math.floor(Number(from)); to = Math.floor(Number(to));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return { error: 'Rentang waktu tidak valid' };
  to = Math.min(to, from + 24 * 3600e3);
  let fd;
  try { fd = fs.openSync(LOG_FILE, 'r'); } catch { return { error: 'Log nginx traffic tidak ditemukan' }; }
  try {
    const size = fs.fstatSync(fd).size;
    let pos = seekOffset(fd, size, from);
    const records = [];
    let bytes = 0, carry = '';
    const buf = Buffer.alloc(1024 * 1024);
    let done = false;
    while (!done && pos < size && bytes < DETAIL_MAX_BYTES) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n; bytes += n;
      const lines = (carry + buf.toString('utf8', 0, n)).split('\n');
      carry = lines.pop();
      for (const ln of lines) {
        const r = parseLine(ln);
        if (!r) continue;
        if (r.t >= to + 60e3) { done = true; break; } // toleransi urutan log yang sedikit tidak berurutan
        records.push(r);
      }
    }
    return { from, to, host: host ? String(host).toLowerCase() : null, truncated: !done && pos < size, ...groupWindow(records, from, to, host) };
  } finally { fs.closeSync(fd); }
}

function start() {
  if (timer) return;
  try { drain(); } catch (e) { console.error('traffic-stats boot:', e.message); }
  timer = setInterval(() => { try { drain(); } catch (e) { console.error('traffic-stats:', e.message); } }, DRAIN_MS);
  if (timer.unref) timer.unref();
}

function query(range, host) {
  drain();
  return stats.query(range, host);
}

module.exports = { parseLine, normalizePath, TrafficStats, RANGES, start, query, groupWindow, detail };
