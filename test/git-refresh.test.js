'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { shouldRefreshGitTags, TAG_REFRESH_MS, RETRY_MS } = require('../git-refresh');

const MIN = 60_000;

test('tidak menyegarkan selama cache masih baru (< 20 menit), termasuk di menit ke-5 yang dulu memicu scan', () => {
  const now = 1_000_000_000;
  assert.strictEqual(shouldRefreshGitTags(now, now - 5 * MIN, 0), false);
  assert.strictEqual(shouldRefreshGitTags(now, now - 19 * MIN, 0), false);
});

test('menyegarkan setelah cache lebih tua dari 20 menit', () => {
  const now = 1_000_000_000;
  assert.strictEqual(shouldRefreshGitTags(now, now - TAG_REFRESH_MS - 1, 0), true);
  assert.strictEqual(shouldRefreshGitTags(now, now - TAG_REFRESH_MS, 0), false); // batas tepat: belum
});

test('cache belum pernah terisi (time=0) -> segarkan', () => {
  assert.strictEqual(shouldRefreshGitTags(1_000_000_000, 0, 0), true);
});

test('jeda coba ulang: setelah mencoba, tidak mencoba lagi sebelum 60 detik walau cache basi', () => {
  const now = 1_000_000_000;
  const stale = now - 60 * MIN;
  assert.strictEqual(shouldRefreshGitTags(now, stale, now - 5_000), false);          // baru dicoba 5 detik lalu
  assert.strictEqual(shouldRefreshGitTags(now, stale, now - RETRY_MS - 1), true);    // sudah lewat jeda
});

test('opsi ttl/retry bisa diubah', () => {
  const now = 1_000_000_000;
  assert.strictEqual(shouldRefreshGitTags(now, now - 2 * MIN, 0, { ttl: MIN, retry: 0 }), true);
});
