'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createCommitCheck } = require('../commit-check');
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const settle = () => new Promise((r) => setTimeout(r, 5));

test('satu proses per folder untuk banyak sha; hasil dari cache setelahnya', async () => {
  const calls = [];
  const has = createCommitCheck(async (f) => { calls.push(f); return [A, B]; });
  assert.deepStrictEqual([has('x', 'h1', A), has('x', 'h1', B), has('x', 'h1', C), has('y', 'h1', A)], [false, false, false, false]);
  await settle();
  assert.deepStrictEqual([has('x', 'h1', A), has('x', 'h1', B), has('x', 'h1', C), has('x', 'h1', 'aaaaaaa')], [true, true, false, false]);
  assert.deepStrictEqual(calls, ['x', 'y']);
  await settle();
  assert.strictEqual(has('x', 'h1', 'aaaaaaa'), true); // sha pendek
});

test('HEAD berubah: nilai lama dipakai sampai hasil baru ada', async () => {
  let commits = [A];
  const has = createCommitCheck(async () => commits);
  has('x', 'h1', A); has('x', 'h1', B);
  await settle();
  commits = [B];
  assert.strictEqual(has('x', 'h2', A), true);
  assert.strictEqual(has('x', 'h2', B), false);
  await settle();
  assert.strictEqual(has('x', 'h2', A), false);
  assert.strictEqual(has('x', 'h2', B), true);
});

test('git gagal: false, folder lain tetap diproses', async () => {
  const has = createCommitCheck(async (f) => { if (f === 'bad') throw new Error('x'); return [A]; });
  has('bad', 'h', A); has('ok', 'h', A);
  await settle();
  assert.strictEqual(has('bad', 'h', A), false);
  assert.strictEqual(has('ok', 'h', A), true);
});
