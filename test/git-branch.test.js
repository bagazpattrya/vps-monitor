'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { validBranch, listBranches, switchBranch } = require('../git-branch');

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const runner = (dir) => (args) => new Promise((resolve) => {
  execFile('git', ['-C', dir, ...args], { env: ENV }, (err, so, se) => resolve({ ok: !err, output: so + se, stdout: so, error: err ? err.message : null }));
});
const head = (dir) => g(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
let clock = 1_700_000_000;
function commit(dir, file, text) {
  fs.writeFileSync(path.join(dir, file), text);
  g(dir, 'add', file);
  const date = `${clock += 60} +0000`;
  execFileSync('git', ['-C', dir, 'commit', '-qm', `${file}`], { env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
}
// remote bare + `dev` (tempat push) + `app` (folder yang diganti branch-nya)
function setup(t, ...cloneArgs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitbranch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, 'remote.git'), dev = path.join(root, 'dev'), app = path.join(root, 'app');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: ENV });
  execFileSync('git', ['init', '-q', '-b', 'main', dev], { env: ENV });
  g(dev, 'remote', 'add', 'origin', remote);
  commit(dev, 'a.txt', 'main');
  g(dev, 'push', '-q', 'origin', 'main');
  g(dev, 'switch', '-qc', 'fitur/a');
  commit(dev, 'a.txt', 'fitur');
  commit(dev, 'baru.txt', 'dari fitur');
  g(dev, 'push', '-q', 'origin', 'fitur/a');
  execFileSync('git', ['clone', '-q', ...cloneArgs, 'file://' + remote, app], { env: ENV });
  return { dev, app, git: runner(app) };
}

test('validBranch menolak opsi, "..", spasi, dan karakter shell', () => {
  for (const ok of ['dev', 'fitur/a', 'v1.2_x']) assert.strictEqual(validBranch(ok), true, ok);
  for (const bad of ['', '-f', '--force', 'a..b', 'a b', 'a;b', 'x'.repeat(101), null, 5]) assert.strictEqual(validBranch(bad), false, String(bad));
});

test('listBranches: terbaru di atas, tanpa HEAD, branch yang baru di-push ikut muncul', async (t) => {
  const { dev, git } = setup(t);
  g(dev, 'switch', '-qc', 'baru-push');
  commit(dev, 'c.txt', 'c');
  g(dev, 'push', '-q', 'origin', 'baru-push');
  const r = await listBranches(git);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.current, 'main');
  assert.deepStrictEqual(r.branches.map((b) => b.name), ['baru-push', 'fitur/a', 'main']);
  assert.ok(r.branches[0].time);
});

test('listBranches gagal dengan pesan bila remote tidak terjangkau', async (t) => {
  const { app, git } = setup(t);
  g(app, 'remote', 'set-url', 'origin', 'file:///tidak/ada');
  const r = await listBranches(git);
  assert.strictEqual(r.ok, false);
  assert.ok(r.error);
});

test('switchBranch ke branch baru: pindah dan melacak origin', async (t) => {
  const { app, git } = setup(t);
  const r = await switchBranch(git, 'fitur/a');
  assert.strictEqual(r.ok, true, r.output);
  assert.strictEqual(head(app), 'fitur/a');
  assert.strictEqual(g(app, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/fitur/a');
});

test('clone --single-branch: branch lain muncul dan bisa dipilih', async (t) => {
  const { app, git } = setup(t, '--single-branch');
  assert.ok((await listBranches(git)).branches.some((b) => b.name === 'fitur/a'));
  const r = await switchBranch(git, 'fitur/a');
  assert.strictEqual(r.ok, true, r.output);
  assert.strictEqual(g(app, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/fitur/a');
});

test('branch lokal yang tertinggal maju ke commit terbaru remote', async (t) => {
  const { dev, app, git } = setup(t);
  g(app, 'switch', '-q', 'fitur/a');
  g(app, 'switch', '-q', 'main');
  commit(dev, 'd.txt', 'd');
  g(dev, 'push', '-q', 'origin', 'fitur/a');
  const r = await switchBranch(git, 'fitur/a');
  assert.strictEqual(r.ok, true, r.output);
  assert.strictEqual(g(app, 'rev-parse', 'HEAD'), g(dev, 'rev-parse', 'HEAD'));
});

test('perubahan lokal pada file tracked: ditolak, file disebut dan tidak berubah', async (t) => {
  const { app, git } = setup(t);
  fs.writeFileSync(path.join(app, 'a.txt'), 'edit lokal');
  const r = await switchBranch(git, 'fitur/a');
  assert.strictEqual(r.ok, false);
  assert.match(r.output, /a\.txt/);
  assert.strictEqual(head(app), 'main');
  assert.strictEqual(fs.readFileSync(path.join(app, 'a.txt'), 'utf8'), 'edit lokal');
});

test('file untracked yang akan tertimpa: ditolak dan tidak berubah', async (t) => {
  const { app, git } = setup(t);
  fs.writeFileSync(path.join(app, 'baru.txt'), 'punya server');
  const r = await switchBranch(git, 'fitur/a');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(head(app), 'main');
  assert.strictEqual(fs.readFileSync(path.join(app, 'baru.txt'), 'utf8'), 'punya server');
});

test('branch lokal bercabang dari remote: ditolak, kembali ke branch semula', async (t) => {
  const { dev, app, git } = setup(t);
  g(app, 'switch', '-q', 'fitur/a');
  commit(app, 'lokal.txt', 'lokal');
  g(app, 'switch', '-q', 'main');
  commit(dev, 'd.txt', 'd');
  g(dev, 'push', '-q', 'origin', 'fitur/a');
  const r = await switchBranch(git, 'fitur/a');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(head(app), 'main');
});

test('gagal dari detached HEAD: kembali ke commit semula', async (t) => {
  const { dev, app, git } = setup(t);
  g(app, 'switch', '-q', 'fitur/a');
  commit(app, 'lokal.txt', 'lokal');
  g(app, 'switch', '-q', '--detach', 'main');
  const sha = g(app, 'rev-parse', 'HEAD');
  commit(dev, 'd.txt', 'd');
  g(dev, 'push', '-q', 'origin', 'fitur/a');
  const r = await switchBranch(git, 'fitur/a');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(head(app), 'HEAD');
  assert.strictEqual(g(app, 'rev-parse', 'HEAD'), sha);
});

test('branch tidak ada di remote atau nama tidak valid: tetap di branch lama', async (t) => {
  const { app, git } = setup(t);
  for (const b of ['tidak-ada', '--force']) {
    assert.strictEqual((await switchBranch(git, b)).ok, false);
    assert.strictEqual(head(app), 'main');
  }
});

test('file yang di-ignore (.env) tidak ditimpa branch yang men-track file itu, branch baru maupun lokal', async (t) => {
  const { dev, app, git } = setup(t);
  g(app, 'branch', '-q', '--track', 'fitur/a', 'origin/fitur/a'); // lokal tertinggal: .env datang lewat merge
  commit(dev, '.env', 'dari repo');
  g(dev, 'push', '-q', 'origin', 'fitur/a', 'fitur/a:refs/heads/fitur/b');
  fs.writeFileSync(path.join(app, '.git', 'info', 'exclude'), '.env\n');
  fs.writeFileSync(path.join(app, '.env'), 'rahasia server');
  g(app, 'fetch', '-q', 'origin');
  g(app, 'branch', '-q', '--track', 'fitur/c', 'origin/fitur/b'); // lokal sudah berisi .env
  g(dev, 'push', '-q', 'origin', 'fitur/a:refs/heads/fitur/c');
  for (const b of ['fitur/a', 'fitur/b', 'fitur/c']) {
    const r = await switchBranch(git, b);
    assert.strictEqual(r.ok, false, b);
    assert.strictEqual(head(app), 'main', b);
    assert.strictEqual(fs.readFileSync(path.join(app, '.env'), 'utf8'), 'rahasia server', b);
  }
});

test('listBranches tidak menyentuh FETCH_HEAD (dipakai git pull yang sedang berjalan dan "Last Update")', async (t) => {
  const { app, git } = setup(t);
  const fh = path.join(app, '.git', 'FETCH_HEAD');
  fs.writeFileSync(fh, 'milik pull lain');
  assert.strictEqual((await listBranches(git)).ok, true);
  assert.strictEqual(fs.readFileSync(fh, 'utf8'), 'milik pull lain');
});

test('hook post-checkout gagal: folder dikembalikan ke branch semula', async (t) => {
  const { app, git } = setup(t);
  fs.writeFileSync(path.join(app, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const r = await switchBranch(git, 'fitur/a');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(head(app), 'main');
  assert.match(r.error, /di main/);
});

test('peringatan stderr (mis. dari sudo) tidak dianggap perubahan lokal atau nama branch', async (t) => {
  const { app, git } = setup(t);
  const noisy = async (args) => { const r = await git(args); return { ...r, output: r.output + 'sudo: unable to resolve host vps\n' }; };
  assert.strictEqual((await listBranches(noisy)).current, 'main');
  const r = await switchBranch(noisy, 'fitur/a');
  assert.strictEqual(r.ok, true, r.output);
  assert.strictEqual(head(app), 'fitur/a');
});
