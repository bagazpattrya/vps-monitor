'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ts = require('../traffic-stats');

const line = (t, host, ip, m, p, st, rt = '0.010') => [t / 1000, host, ip, m, p, st, 500, rt, 'UA'].join('\t');

test('parseLine membaca format tab-separated dan menormalkan host', () => {
  const r = ts.parseLine(line(1797303550491, 'HR.Microspace.id:443', '1.2.3.4', 'GET', '/a', 200));
  assert.strictEqual(r.host, 'hr.microspace.id');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.t, 1797303550491);
  assert.strictEqual(ts.parseLine('rusak'), null);
  assert.strictEqual(ts.parseLine(''), null);
});

test('normalizePath menggabungkan ID numerik, uuid, dan hash panjang', () => {
  assert.strictEqual(ts.normalizePath('/orders/123/items/9'), '/orders/:id/items/:id');
  assert.strictEqual(ts.normalizePath('/f/3f2a1b4c-1111-2222-3333-444455556666'), '/f/:id');
  assert.strictEqual(ts.normalizePath('/x/0123456789abcdef0123'), '/x/:id');
  assert.strictEqual(ts.normalizePath('/api/agent/fetch-task?x=1'), '/api/agent/fetch-task');
  assert.strictEqual(ts.normalizePath(''), '/');
});

test('query: total, domain, top path, status, dan filter host', () => {
  const now = Date.UTC(2026, 11, 15, 1, 10, 0);
  const s = new ts.TrafficStats();
  const add = (dt, host, ip, p, st) => s.add(ts.parseLine(line(now - dt, host, ip, 'GET', p, st)));
  for (let i = 0; i < 6; i++) add(60e3, 'a.test', '1.1.1.1', '/orders/' + i, 200);
  for (let i = 0; i < 3; i++) add(120e3, 'b.test', '2.2.2.2', '/login', 200);
  add(130e3, 'b.test', '2.2.2.2', '/boom', 500);
  add(180e3, 'a.test', '3.3.3.3', '/nope', 404);
  add(2 * 3600e3, 'a.test', '9.9.9.9', '/lama', 200); // di luar 1h

  const q = s.query('1h', '', now);
  assert.strictEqual(q.totals.total, 11);
  assert.strictEqual(q.totals.s4, 1);
  assert.strictEqual(q.totals.s5, 1);
  assert.strictEqual(q.domains[0].host, 'a.test');
  assert.strictEqual(q.domains[0].n, 7);
  assert.strictEqual(q.domains[0].topPath.path, 'GET /orders/:id');
  assert.strictEqual(q.domains[0].topPath.n, 6);
  assert.strictEqual(q.paths[0].path, 'a.test GET /orders/:id');
  assert.strictEqual(q.ips[0].ip, '1.1.1.1');

  const f = s.query('1h', 'b.test', now);
  assert.strictEqual(f.totals.total, 4);
  assert.strictEqual(f.ips, null);
  assert.strictEqual(f.paths[0].path, 'GET /login');
  assert.strictEqual(f.domains.length, 2); // daftar domain tetap lengkap saat difilter

  assert.strictEqual(s.query('24h', '', now).totals.total, 12);
});

test('prune membuang bucket > 24 jam', () => {
  const now = Date.now();
  const s = new ts.TrafficStats();
  s.add(ts.parseLine(line(now - 25 * 3600e3, 'a.test', '1.1.1.1', 'GET', '/', 200)));
  s.add(ts.parseLine(line(now - 1000, 'a.test', '1.1.1.1', 'GET', '/', 200)));
  s.prune(now);
  assert.strictEqual(s.buckets.size, 1);
});
