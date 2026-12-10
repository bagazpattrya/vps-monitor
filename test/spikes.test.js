'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { setSpikeStatus } = require('../spikes');

test('ack, resolve with note, reopen', () => {
  const list = [{ id: '1' }];
  assert.ok(setSpikeStatus(list, { id: '1', status: 'ack' }, 'zae').ok);
  assert.strictEqual(list[0].status, 'ack');
  setSpikeStatus(list, { id: '1', status: 'resolved', note: ' tambah index ' }, 'zae');
  assert.strictEqual(list[0].note, 'tambah index');
  assert.strictEqual(list[0].statusBy, 'zae');
  setSpikeStatus(list, { id: '1', status: 'open' }, 'zae');
  assert.deepStrictEqual(list[0], { id: '1' });
});

test('rejects unknown status and id', () => {
  assert.ok(setSpikeStatus([{ id: '1' }], { id: '1', status: 'x' }, 'zae').error);
  assert.ok(setSpikeStatus([], { id: '9', status: 'ack' }, 'zae').error);
});
