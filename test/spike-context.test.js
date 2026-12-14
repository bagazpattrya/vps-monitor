'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { isSelfSpike, pickAppProcs, groupStatements, parseAccessLog } = require('../spike-context');

test('isSelfSpike cocokkan pid monitor sendiri', () => {
  assert.strictEqual(isSelfSpike({ pid: '42' }, 42), true);
  assert.strictEqual(isSelfSpike({ pid: '43' }, 42), false);
  assert.strictEqual(isSelfSpike(null), false);
});

test('pickAppProcs hanya php/node/artisan, urut cpu, hormati limit', () => {
  const rows = [
    { pid: '1', user: 'bagaz', cpu: 5, cmd: '/usr/bin/php8.4 artisan payments:fetch', project: 'a' },
    { pid: '2', user: 'www-data', cpu: 9, cmd: 'node /var/www/x/server.js', project: 'x' },
    { pid: '3', user: 'www-data', cpu: 50, cmd: 'php-fpm: pool www', project: '' },
    { pid: '4', user: 'mysql', cpu: 80, cmd: '/usr/sbin/mysqld', project: '' },
    { pid: '5', user: 'www-data', cpu: 1, cmd: 'php /var/www/p/artisan mqtt:listen', project: 'p' },
  ];
  assert.deepStrictEqual(pickAppProcs(rows).map((r) => r.pid), ['2', '1', '5']);
  assert.strictEqual(pickAppProcs(rows, 2).length, 2);
});

test('groupStatements gabung per digest+user+db, urut totalMs, buang sql kosong, potong sql', () => {
  const rows = [
    { user: 'u', host: 'h', db: 'd', sql: 'select 1', digest: 'A', ms: 10, rowsExamined: 5, noIndex: false },
    { user: 'u', host: 'h', db: 'd', sql: 'select 1', digest: 'A', ms: 30, rowsExamined: 7, noIndex: true },
    { user: 'u', host: 'h', db: 'd', sql: 'select 2', digest: 'B', ms: 5, rowsExamined: 1, noIndex: false },
    { user: 'u', host: 'h', db: 'd', sql: null, digest: 'C', ms: 99, rowsExamined: 0, noIndex: false },
    { user: 'u', host: 'h', db: 'd', sql: '', digest: 'D', ms: 99, rowsExamined: 0, noIndex: false },
    { user: 'u', host: 'h', db: 'd', sql: 'x'.repeat(5000), digest: 'E', ms: 1, rowsExamined: 0, noIndex: false },
  ];
  const g = groupStatements(rows);
  assert.strictEqual(g.length, 3);
  assert.strictEqual(g[0].count, 2);
  assert.strictEqual(g[0].totalMs, 40);
  assert.strictEqual(g[0].maxMs, 30);
  assert.strictEqual(g[0].noIndex, true);
  assert.strictEqual(g[0].rowsExamined, 12);
  assert.strictEqual(g[2].sql.length, 1000);
  assert.strictEqual(groupStatements(rows, 1).length, 1);
});

const T = Date.parse('2026-12-14T09:45:56Z');
test('parseAccessLog kelompokkan method+path tanpa query, saring jendela waktu', () => {
  const text = [
    '1.2.3.4 - - [14/Dec/2026:09:45:56 +0000] "GET /api/x?a=1 HTTP/1.1" 200 12 "-" "UA \\"q\\""',
    '1.2.3.4 - - [14/Dec/2026:09:45:57 +0000] "GET /api/x?a=2 HTTP/1.1" 200 12 "-" "UA"',
    '5.6.7.8 - - [14/Dec/2026:09:45:58 +0000] "GET /api/x HTTP/1.1" 200 12 "-" "UA"',
    '9.9.9.9 - - [14/Dec/2026:08:00:00 +0000] "GET /old HTTP/1.1" 200 12 "-" "UA"',
  ].join('\n');
  const r = parseAccessLog(text, T - 1000, T + 5000);
  assert.strictEqual(r.length, 1);
  assert.deepStrictEqual({ m: r[0].method, p: r[0].path, c: r[0].count }, { m: 'GET', p: '/api/x', c: 3 });
  assert.deepStrictEqual(r[0].ips[0], { ip: '1.2.3.4', count: 2 });
});

test('parseAccessLog tidak melempar untuk baris rusak dan IPv6', () => {
  const text = [
    'garbage',
    '',
    '- - - [14/Dec/2026:09:45:56 +0000] "-" 400 0 "-" "-"',
    '::1 - - [14/Dec/2026:09:45:56 +0000] "GET /v6 HTTP/1.1" 200 1 "-" "-"',
  ].join('\n');
  const r = parseAccessLog(text, T - 1000, T + 1000);
  assert.deepStrictEqual(r.map((x) => x.path), ['/v6']);
});

test('parseAccessLog dibatasi limit untuk banyak path', () => {
  const lines = [];
  for (let i = 0; i < 500; i++) lines.push(`1.1.1.1 - - [14/Dec/2026:09:45:56 +0000] "GET /p${i} HTTP/1.1" 200 1 "-" "-"`);
  assert.strictEqual(parseAccessLog(lines.join('\n'), T - 1000, T + 1000).length, 10);
  assert.strictEqual(parseAccessLog(lines.join('\n'), T - 1000, T + 1000, 3).length, 3);
});

const { summarizeSpike } = require('../spike-context');

test('summarizeSpike: db dominan, tanpa index, project, request teratas', () => {
  const ep = { context: {
    mysql: { source: 'performance_schema', statements: [
      { user: 'portal-user', db: 'portal_db', sql: 'select 1', count: 3, totalMs: 300, maxMs: 200, rowsExamined: 900, noIndex: true },
      { user: 'x', db: 'other_db', sql: 'select 2', count: 1, totalMs: 100, maxMs: 100, rowsExamined: 1, noIndex: false },
    ] },
    apps: [{ project: 'portal', cmd: 'php artisan a' }, { project: 'portal', cmd: 'php artisan b' }, { project: '', cmd: 'node x' }],
    web: [{ method: 'GET', path: '/api/t', count: 7, ips: [{ ip: '1.1.1.1', count: 7 }] }],
  } };
  const s = summarizeSpike(ep).join('\n');
  assert.match(s, /75%.*portal_db/);
  assert.match(s, /1 statement tanpa index/);
  assert.match(s, /portal/);
  assert.match(s, /GET \/api\/t.*7/);
});

test('summarizeSpike: kosong untuk self, tanpa context, atau context kosong', () => {
  assert.deepStrictEqual(summarizeSpike({ self: true, context: {} }), []);
  assert.deepStrictEqual(summarizeSpike({}), []);
  const empty = summarizeSpike({ context: { mysql: { statements: [] }, apps: [], web: [] } });
  assert.strictEqual(empty.length, 1);
  assert.match(empty[0], /tidak ada/i);
});

const { compactStatements } = require('../spike-context');

test('compactStatements: ringkas per titik chart, maks 3, SQL 200 karakter', () => {
  const rows = [
    { user: 'u', host: 'h', db: 'd', digest: 'A', sql: 'x'.repeat(500), ms: 40.4, rowsExamined: 1, noIndex: true },
    { user: 'u', host: 'h', db: 'd', digest: 'A', sql: 'x'.repeat(500), ms: 10, rowsExamined: 1, noIndex: false },
    { user: 'u', host: 'h', db: 'e', digest: 'B', sql: 'b', ms: 5, rowsExamined: 0, noIndex: false },
    { user: 'u', host: 'h', db: 'f', digest: 'C', sql: 'c', ms: 4, rowsExamined: 0, noIndex: false },
    { user: 'u', host: 'h', db: 'g', digest: 'D', sql: 'd', ms: 3, rowsExamined: 0, noIndex: false },
    { user: 'u', host: 'h', db: 'h', digest: 'E', sql: null, ms: 99, rowsExamined: 0, noIndex: false },
  ];
  const q = compactStatements(rows);
  assert.strictEqual(q.length, 3);
  assert.deepStrictEqual({ u: q[0].u, d: q[0].d, n: q[0].n, ms: q[0].ms, x: q[0].x }, { u: 'u', d: 'd', n: 2, ms: 50, x: 1 });
  assert.strictEqual(q[0].s.length, 200);
  assert.deepStrictEqual(compactStatements([]), []);
});
