'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openHistory, SETTLE_MS } = require('../history-store');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { file: path.join(dir, 'history.jsonl'), legacy: path.join(dir, 'history.json') };
}
const ts = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).t);

test('migrasi dari history.json lama, file lama tidak diubah', (t) => {
  const { file, legacy } = setup(t);
  fs.writeFileSync(legacy, '[{"t":1},{"t":2},{"t":3}]');
  const s = openHistory(file, legacy, 2);
  assert.deepStrictEqual(s.points.map((p) => p.t), [2, 3]);
  s.flush(s.points, SETTLE_MS + 10);
  assert.deepStrictEqual(ts(file), [2, 3]);
  assert.strictEqual(fs.readFileSync(legacy, 'utf8'), '[{"t":1},{"t":2},{"t":3}]');
});

test('append hanya titik baru yang sudah final, tanpa duplikat', (t) => {
  const { file, legacy } = setup(t);
  const h = [{ t: 1 }];
  const s = openHistory(file, legacy, 10);
  s.flush(h, SETTLE_MS + 1);
  const ino = fs.statSync(file).ino;
  h.push({ t: 2 }, { t: 3 });
  s.flush(h, SETTLE_MS + 2);
  assert.deepStrictEqual(ts(file), [1, 2]);
  h[2].q = ['x'];
  s.flush(h, SETTLE_MS + 3);
  s.flush(h, SETTLE_MS + 3);
  assert.deepStrictEqual(ts(file), [1, 2, 3]);
  assert.strictEqual(fs.statSync(file).ino, ino); // tidak ditulis ulang
  assert.deepStrictEqual(openHistory(file, legacy, 10).points[2], { t: 3, q: ['x'] });
});

test('file dipadatkan ke max setelah lewat 125%', (t) => {
  const { file, legacy } = setup(t);
  const s = openHistory(file, legacy, 4);
  let h = [];
  for (let i = 1; i <= 6; i++) { h.push({ t: i }); h = h.slice(-4); s.flush(h, SETTLE_MS + i); }
  assert.deepStrictEqual(ts(file), [3, 4, 5, 6]);
});

test('baris terpotong (crash) dilewati lalu file diperbaiki', (t) => {
  const { file, legacy } = setup(t);
  fs.writeFileSync(file, '{"t":1}\n{"t":2}\n{"t":');
  const s = openHistory(file, legacy, 10);
  assert.deepStrictEqual(s.points, [{ t: 1 }, { t: 2 }]);
  s.flush([...s.points, { t: 3 }], SETTLE_MS + 3);
  assert.deepStrictEqual(ts(file), [1, 2, 3]);
});

test('append gagal -> percobaan berikutnya menulis utuh', (t) => {
  const { file, legacy } = setup(t);
  const s = openHistory(file, legacy, 10);
  s.flush([{ t: 1 }], SETTLE_MS + 1);
  t.mock.method(console, 'error', () => {});
  const m = t.mock.method(fs, 'appendFileSync', (f) => { fs.writeFileSync(f, '{"t":1}\n{"t'); throw new Error('ENOSPC'); });
  s.flush([{ t: 1 }, { t: 2 }], SETTLE_MS + 2);
  m.mock.restore();
  s.flush([{ t: 1 }, { t: 2 }], SETTLE_MS + 2);
  assert.deepStrictEqual(ts(file), [1, 2]);
});
