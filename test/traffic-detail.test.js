'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tdet-')), 'traffic-vhost.log');
process.env.TRAFFIC_VHOST_LOG = file;
const ts = require('../traffic-stats');

const T0 = Date.UTC(2026, 11, 15, 1, 0, 0);
const line = (t, host, ip, m, p, st) => [t / 1000, host, ip, m, p, st, 500, '0.010', 'UA'].join('\t');

test('detail: hanya request di jendela waktu, error diurutkan dulu, filter host', () => {
  const out = [];
  for (let i = 0; i < 30000; i++) out.push(line(T0 + i * 100, 'a.test', '9.9.9.9', 'GET', '/noise', 200)); // 50 menit
  out.push(line(T0 + 10 * 60e3 + 5, 'a.test', '1.1.1.1', 'POST', '/api/save', 500));
  out.push(line(T0 + 10 * 60e3 + 6, 'a.test', '1.1.1.1', 'POST', '/api/save', 500));
  out.push(line(T0 + 10 * 60e3 + 7, 'b.test', '2.2.2.2', 'GET', '/wp-login.php', 404));
  out.sort((x, y) => parseFloat(x) - parseFloat(y));
  fs.writeFileSync(file, out.join('\n') + '\n');

  const from = T0 + 10 * 60e3, to = from + 60e3;
  const d = ts.detail(from, to, '');
  const errs = d.groups.filter((g) => g.status >= 400);
  assert.strictEqual(errs.length, 2);
  assert.strictEqual(d.groups[0].status, 500);
  assert.strictEqual(d.groups[0].n, 2);
  assert.strictEqual(d.groups[0].ip, '1.1.1.1');
  assert.ok(d.total > 3 && d.total < 700, 'total hanya satu menit: ' + d.total);
  assert.ok(d.groups.every((g) => g.first >= from && g.last < to));
  const only = ts.detail(from, to, 'B.test');
  assert.strictEqual(only.total, 1);
  assert.strictEqual(only.groups[0].path, '/wp-login.php');
});

test('detail: rentang tidak valid ditolak', () => {
  assert.ok(ts.detail('x', 5, '').error);
  assert.ok(ts.detail(10, 5, '').error);
});
