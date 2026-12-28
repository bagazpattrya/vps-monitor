
const $ = id => document.getElementById(id);

// Brave/Chrome menawarkan password tersimpan di kolom filter karena halaman ini punya input password (modal).
// autocomplete="off" diabaikan; kolom readonly tidak diisi, dan dibuka saat difokus.
document.querySelectorAll('input[type="search"]').forEach(el => el.setAttribute('readonly', ''));
document.addEventListener('focusin', e => { const t = e.target; if (t && t.matches && t.matches('input[type="search"][readonly]')) t.removeAttribute('readonly'); });

// j() dengan batas waktu. fetch tanpa timeout bisa menggantung selamanya (koneksi keep-alive mati
// setelah tab lama dibiarkan), dan flag "sedang loading" yang menunggunya ikut macet.
function jt(u, ms, outer) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  const onOuter = () => ac.abort();
  if (outer) { if (outer.aborted) ac.abort(); else outer.addEventListener('abort', onOuter, { once: true }); }
  return j(u, { signal: ac.signal }).finally(() => { clearTimeout(timer); if (outer) outer.removeEventListener('abort', onOuter); });
}

const loadingHtml = (text) => `<span class="loading-box"><span class="spinner"></span>${text || 'Loading…'}</span>`;
const skelCards = (n = 2) => Array.from({ length: n }, () => '<div class="skel-card"><div class="skel-line w60"></div><div class="skel-line w80"></div><div class="skel-line w40"></div></div>').join('');

const fmtBytes = (b) => {
  if (!b || b <= 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(b) / Math.log(1024));
  return (b / Math.pow(1024, i)).toFixed(i > 2 ? 1 : 0) + ' ' + u[i];
};

const barColor = (pct) => {
  if (pct >= 90) return 'var(--bad)';
  if (pct >= 75) return 'var(--warn)';
  return 'var(--ac)';
};

const setBar = (el, pct) => {
  el.style.width = Math.min(100, Math.max(0, pct)) + '%';
  el.style.backgroundColor = barColor(pct);
};

const fmtCpu = (m) => (m || '')
  .replace(/\s*with\s+Radeon.*$/i, '')
  .replace(/\s*\d+-Core\s+Processor.*$/i, '')
  .replace(/\s*Processor.*$/i, '')
  .replace(/\(R\)|\(TM\)|CPU/gi, '')
  .replace(/@\s*[\d.]+\s*GHz/gi, '')
  .replace(/\s+/g, ' ')
  .trim();

let chart;
let histLimit = 720;
let prevNet = null;
let rawProcs = [];
let procSort = 'cpu';
let rawSpikes = [];
let procMeta = { intervalMs: 5000, cores: 0, spikeThreshold: 70, sampledAt: 0 };

async function j(u, opts) {
  const r = await fetch(u, opts);
  if (r.status === 401) {
    location.href = '/login';
    throw new Error('unauthorized');
  }
  if (!r.ok) throw new Error('fetch error');
  return r.json();
}

let isAdmin = false;
let isSuper = false;
j('/api/me').then(m => {
  isAdmin = !!m.admin;
  isSuper = !!m.superadmin;
  $('who').innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.7"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg><strong>${m.user}</strong>${m.role === 'superadmin' ? '<span class="role">superadmin</span>' : m.admin ? '<span class="role">admin</span>' : ''}`;
  $('sideUserName').textContent = m.user;
  $('sideUserAvatar').textContent = String(m.user || '?').charAt(0);
  $('sideUserRole').textContent = m.role === 'superadmin' ? 'superadmin' : m.admin ? 'admin' : 'viewer';
  $('sideUser').style.display = '';
  if (m.admin) {
    if ($('navLinkUsers') && m.superadmin) $('navLinkUsers').style.display = '';
    if ($('navLinkFiles') && m.superadmin) $('navLinkFiles').style.display = '';
    if ($('navLinkConsole') && m.superadmin) $('navLinkConsole').style.display = '';
    if ($('navLinkProjects')) $('navLinkProjects').style.display = '';
    if ($('navLinkBackups')) $('navLinkBackups').style.display = '';
    if ($('navLinkSites')) $('navLinkSites').style.display = '';
    if ($('navLinkDeploy')) $('navLinkDeploy').style.display = '';
    if ($('navLinkActivity')) $('navLinkActivity').style.display = '';
    if ($('navLinkErrors')) $('navLinkErrors').style.display = '';
    if ($('navLinkChat')) $('navLinkChat').style.display = '';
    if ($('navLinkOrders')) $('navLinkOrders').style.display = '';
    if ($('navLinkTraffic')) $('navLinkTraffic').style.display = '';
    if ($('procSpikeCard')) $('procSpikeCard').style.display = '';
    if ($('mysqlQueryCard')) $('mysqlQueryCard').style.display = '';
    $('pm2RestartBtn').style.display = '';
  }
  if (!m.admin && ['users', 'files', 'backups', 'deploy', 'activity', 'sites', 'traffic'].includes(currentView())) location.hash = '#/overview';
  if (!m.superadmin && ['users', 'files'].includes(currentView())) location.hash = '#/overview';
  if (!m.admin && currentView() === 'projects') location.hash = '#/overview';
  if (!m.admin) document.body.classList.add('no-proj-edit');
    if (m.admin && currentView() === 'projects') loadProjects();
    if (m.admin && currentView() === 'processes') { procs(); mysqlQueries(); }
    if (m.admin && currentView() === 'traffic') traffic();
    // Dibuka langsung / di-refresh: pemuatan pertama berhenti karena isAdmin belum diketahui, jadi ulangi di sini.
    const late = { backups, users, sites, activity, files: () => loadFs(fsCurrentPath) }[currentView()];
    if (m.admin && late) late();
  document.body.classList.toggle('no-pull', !m.admin);
}).catch(() => {});

function trackActivity(action, target, details) {
  try {
    fetch('/api/activity/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, target: String(target || ''), details: String(details || '') }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

// Klik penting: tombol/tab/aksi (bukan nav sidebar = sudah dilacak sebagai view).
let lastClickTrack = { key: '', t: 0 };
document.addEventListener('click', (e) => {
  const el = e.target.closest('button, .tab, .nav-action, [data-depjob], [data-pull], [data-gitpull], [data-cat], [data-sort], [data-limit], [data-filter]');
  if (!el || el.closest('.sidebar-close') || el.id === 'vpsMonitorBtn') return;
  if (['logout', 'sideLogout', 'sidebarClose', 'sidebarOverlay'].includes(el.id)) return;
  const label = (el.dataset.track || el.id || el.dataset.sort || el.dataset.limit || el.dataset.filter || el.dataset.cat || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!label) return;
  const now = Date.now();
  if (label === lastClickTrack.key && now - lastClickTrack.t < 600) return;
  lastClickTrack = { key: label, t: now };
  trackActivity('click', label, el.tagName.toLowerCase());
}, true);

async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { location.href = '/login'; throw new Error('unauthorized'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Request gagal');
  return d;
}

// ---- Backup Monitoring ----
let rawBackups = [];
let backupFilterCat = 'all';

function fmtBackupAge(ts) {
  if (!ts) return '—';
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Baru saja';
  if (mins < 60) return `${mins} menit yang lalu`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} jam yang lalu`;
  const days = Math.floor(hrs / 24);
  return `${days} hari yang lalu`;
}

async function backups() {
  if (!isAdmin) return;
  try {
    const d = await j('/api/backups');
    rawBackups = d.files || [];
    $('backupTotalFiles').textContent = d.totalFiles || 0;
    $('backupTotalSize').textContent = `${fmtBytes(d.totalBytes || 0)} total`;
    $('backupRootPath').textContent = d.root || 'Tidak tersedia';
    $('backupCountDaily').textContent = (d.categories || {}).daily || 0;
    $('backupCountWeekly').textContent = (d.categories || {}).weekly || 0;
    $('backupCountMonthly').textContent = (d.categories || {}).monthly || 0;

    if (d.latestTime) {
      $('backupLatestAge').textContent = fmtBackupAge(d.latestTime);
      $('backupLatestExact').textContent = new Date(d.latestTime).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
      const ageMs = Date.now() - d.latestTime;
      if (ageMs <= 86400000 * 1.5) {
        $('backupStatusPill').textContent = 'HEALTHY';
        $('backupStatusPill').className = 'pill ok';
        $('backupLatestBadge').textContent = 'Fresh (≤36 jam)';
      } else {
        $('backupStatusPill').textContent = 'STALE';
        $('backupStatusPill').className = 'pill warn';
        $('backupLatestBadge').textContent = 'Terlambat (>36 jam)';
      }
    } else {
      $('backupLatestAge').textContent = '—';
      $('backupLatestExact').textContent = 'Belum ada backup';
      $('backupStatusPill').textContent = 'EMPTY';
      $('backupStatusPill').className = 'pill down';
      $('backupLatestBadge').textContent = '—';
    }

    $('backupRunBtn').style.display = d.canRun ? '' : 'none';
    const logBox = $('backupLogBox');
    if (d.logTail) {
      logBox.textContent = d.logTail;
    } else {
      logBox.textContent = 'Log backup.log tidak tersedia.';
    }

    renderBackups();
  } catch {
    $('backupList').innerHTML = '<tr><td colspan="6" style="color:var(--bad);text-align:center;padding:18px">Gagal memuat data backup</td></tr>';
  }
}

function renderBackups() {
  const q = ($('backupSearch').value || '').trim().toLowerCase();
  const list = rawBackups.filter(b => {
    if (backupFilterCat !== 'all' && b.category !== backupFilterCat) return false;
    if (!q) return true;
    return b.name.toLowerCase().includes(q) || b.dbName.toLowerCase().includes(q);
  });

  $('backupFilteredCount').textContent = `${list.length} file`;
  if (!list.length) {
    $('backupList').innerHTML = `<tr><td colspan="6" style="color:var(--mut);text-align:center;padding:18px">${rawBackups.length ? 'Tidak ada backup yang cocok dengan filter' : 'Belum ada file backup yang terdeteksi'}</td></tr>`;
    return;
  }

  const catColor = (c) => c === 'daily' ? 'ok' : (c === 'weekly' ? 'warn' : (c === 'monthly' ? 'down' : ''));
  $('backupList').innerHTML = list.map(b => {
    const fullDate = b.mtime ? new Date(b.mtime).toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
    const stale = b.mtime && (Date.now() - b.mtime > 86400000 * 3) ? ' <span class="pill down">stale</span>' : '';
    return `
      <tr>
        <td><strong>${escHtml(b.dbName)}</strong>${stale}</td>
        <td><code style="font-size:11.5px">${escHtml(b.name)}</code></td>
        <td><span class="pill ${catColor(b.category)}">${escHtml(b.category.toUpperCase())}</span></td>
        <td style="color:var(--mut);font-family:var(--font-mono)">${fmtBytes(b.size)}</td>
        <td style="color:var(--mut)">${fullDate}</td>
        <td style="text-align:right;white-space:nowrap">
          <a href="/api/backups/download?file=${encodeURIComponent(b.relPath)}" class="btn-sm ok" style="text-decoration:none" download>⬇ Download</a>
          <button class="btn-sm danger" data-del-backup="${escHtml(b.relPath)}" style="margin-left:6px">Hapus</button>
        </td>
      </tr>
    `;
  }).join('');
}

// ---- Mini File Explorer ----
let fsCurrentPath = '';
let fsParentPath = null;
let rawFsEntries = [];
let fsCurrentPreviewPath = '';

let fsSelected = new Set();

function fsArchiveUrl(dir, names) {
  return `/api/fs/archive?dir=${encodeURIComponent(dir)}` + names.map(n => `&name=${encodeURIComponent(n)}`).join('');
}

function updateFsSelUI() {
  const n = fsSelected.size;
  $('fsBtnDownloadSel').style.display = n ? '' : 'none';
  $('fsBtnDownloadSel').textContent = `⬇ Download terpilih (${n}) .tar.gz`;
  const all = $('fsSelAll');
  const visible = document.querySelectorAll('#fsList .fs-sel');
  all.checked = visible.length > 0 && [...visible].every(c => c.checked);
}

async function loadFs(dirPath) {
  if (!isAdmin) return;
  fsSelected = new Set();
  try {
    const url = dirPath ? `/api/fs/list?path=${encodeURIComponent(dirPath)}` : '/api/fs/list';
    const d = await j(url);
    fsCurrentPath = d.current;
    fsParentPath = d.parent;
    rawFsEntries = d.entries || [];
    renderFsBreadcrumbs(d.current);
    renderFsBookmarks(d.bookmarks || []);
    renderFsList();
    $('fsBtnUp').disabled = !fsParentPath;
  } catch (err) {
    $('fsList').innerHTML = `<tr><td colspan="7" style="color:var(--bad);text-align:center;padding:18px">${escHtml(err.message || 'Gagal membuka direktori')}</td></tr>`;
  }
}

function renderFsBreadcrumbs(fullPath) {
  const parts = fullPath.split('/').filter(Boolean);
  let html = `<a href="javascript:void(0)" class="fs-crumb" data-path="/" style="color:var(--ac);text-decoration:none">/</a>`;
  let accum = '';
  for (let i = 0; i < parts.length; i++) {
    accum += '/' + parts[i];
    const isLast = i === parts.length - 1;
    html += ` <span style="opacity:0.4">/</span> `;
    if (isLast) {
      html += `<strong style="color:var(--tx)">${escHtml(parts[i])}</strong>`;
    } else {
      html += `<a href="javascript:void(0)" class="fs-crumb" data-path="${escHtml(accum)}" style="color:var(--ac);text-decoration:none">${escHtml(parts[i])}</a>`;
    }
  }
  $('fsBreadcrumbs').innerHTML = html;
}

function renderFsBookmarks(bookmarks) {
  $('fsBookmarks').innerHTML = bookmarks.map(b => `
    <button class="btn-sm fs-bmark" data-path="${escHtml(b.path)}" title="${escHtml(b.path)}">${escHtml(b.name)}</button>
  `).join('');
}

function renderFsList() {
  const q = ($('fsFilterInput').value || '').trim().toLowerCase();
  const list = rawFsEntries.filter(e => !q || e.name.toLowerCase().includes(q));
  $('fsEntriesCount').textContent = `${list.length} item${list.length === 1 ? '' : 's'}`;

  if (!list.length) {
    $('fsList').innerHTML = `<tr><td colspan="7" style="color:var(--mut);text-align:center;padding:18px">${rawFsEntries.length ? 'Tidak ada file yang cocok dengan filter' : 'Direktori kosong'}</td></tr>`;
    return;
  }

  $('fsList').innerHTML = list.map(item => {
    const full = (fsCurrentPath === '/' ? '' : fsCurrentPath) + '/' + item.name;
    const icon = item.isDir ? '📁' : (['.sh','.bash','.py','.php','.js','.ts'].includes(item.ext) ? '📜' : (['.zip','.tar','.gz','.tgz'].includes(item.ext) ? '🗜️' : '📄'));
    const sizeStr = item.isDir ? '—' : fmtBytes(item.size);
    const mtimeStr = item.mtime ? new Date(item.mtime).toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
    const clickAttr = item.isDir ? `class="fs-open-dir" data-path="${escHtml(full)}" style="cursor:pointer;color:var(--ac);font-weight:600"` : `class="fs-preview-file" data-path="${escHtml(full)}" style="cursor:pointer;color:var(--tx)"`;

    return `
      <tr>
        <td style="width:28px;text-align:center"><input type="checkbox" class="fs-sel" data-name="${escHtml(item.name)}"${fsSelected.has(item.name) ? ' checked' : ''}></td>
        <td style="font-size:15px;text-align:center">${icon}</td>
        <td>
          <span ${clickAttr}>${escHtml(item.name)}</span>
        </td>
        <td style="color:var(--mut);font-family:var(--font-mono)">${sizeStr}</td>
        <td><code>${escHtml(item.mode)}</code></td>
        <td style="color:var(--mut)">${mtimeStr}</td>
        <td style="text-align:right;white-space:nowrap">
          ${item.isDir
            ? `<button class="btn-sm fs-open-dir" data-path="${escHtml(full)}">Buka</button>
               <a href="${fsArchiveUrl(fsCurrentPath, [item.name])}" class="btn-sm ok" style="text-decoration:none;display:inline-block;margin-left:4px" title="Download folder (.tar.gz)" download>⬇</a>`
            : `<button class="btn-sm fs-preview-file" data-path="${escHtml(full)}">Lihat</button>
               <a href="/api/fs/download?path=${encodeURIComponent(full)}" class="btn-sm ok" style="text-decoration:none;display:inline-block;margin-left:4px" download>⬇</a>`
          }
        </td>
      </tr>
    `;
  }).join('');
}

async function previewFsFile(filePath) {
  fsCurrentPreviewPath = filePath;
  $('fsPreviewTitle').textContent = filePath.split('/').pop() || 'Preview';
  $('fsPreviewSize').textContent = 'Loading...';
  $('fsPreviewContent').innerHTML = loadingHtml('Memuat isi file…');
  $('fsPreviewNotice').style.display = 'none';
  $('fsPreviewDownloadBtn').onclick = () => {
    downloadUrl(`/api/fs/download?path=${encodeURIComponent(filePath)}`);
  };
  $('fsPreviewModal').classList.add('open');

  try {
    const d = await j(`/api/fs/read?path=${encodeURIComponent(filePath)}`);
    $('fsPreviewTitle').textContent = d.name;
    $('fsPreviewSize').textContent = fmtBytes(d.size);

    if (d.truncated) {
      $('fsPreviewNotice').textContent = `File berukuran besar (${fmtBytes(d.size)}). Hanya menampilkan 512 KB pertama. Gunakan tombol Download untuk mengunduh seluruh file.`;
      $('fsPreviewNotice').style.display = 'block';
    }

    if (!d.isText) {
      $('fsPreviewNotice').textContent = 'File binary tidak dapat ditampilkan sebagai teks. Klik tombol Download di atas.';
      $('fsPreviewNotice').style.display = 'block';
      $('fsPreviewContent').textContent = '[Binary File]';
    } else {
      $('fsPreviewContent').textContent = d.content || '(File kosong)';
    }
  } catch (err) {
    $('fsPreviewContent').textContent = 'Gagal membaca file: ' + err.message;
  }
}

// ---- User Management ----
let rawUsers = [];
function escHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function fmtUserDate(ts) {
  if (!ts) return '—';
  try { return new Date(ts).toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return '—'; }
}
async function users() {
  if (!isAdmin) return;
  try {
    const d = await j('/api/users');
    rawUsers = d.users || [];
    renderUsers();
  } catch {
    $('usersList').innerHTML = '<tr><td colspan="6" style="color:var(--bad);text-align:center;padding:18px">Gagal memuat data pengguna</td></tr>';
  }
}
function renderUsers() {
  $('userCount').textContent = rawUsers.length;
  if (!rawUsers.length) {
    $('usersList').innerHTML = '<tr><td colspan="6" style="color:var(--mut);text-align:center;padding:18px">Belum ada user panel. Tambahkan user pertama.</td></tr>';
    return;
  }
  $('usersList').innerHTML = rawUsers.map(u => `
    <tr>
      <td><strong>${escHtml(u.username)}</strong></td>
      <td>${u.role === 'superadmin' ? '<span class="pill ok">superadmin</span>' : u.admin ? '<span class="pill ok">admin</span>' : '<span class="pill">viewer</span>'}${u.role !== 'superadmin' && (u.hiddenKeywords || []).length ? ` <span class="pill" title="Project tersembunyi: ${escHtml(u.hiddenKeywords.join(', '))}">hide ${u.hiddenKeywords.length}</span>` : ''}</td>
      <td>${u.disabled ? '<span class="pill down">disabled</span>' : '<span class="pill ok">active</span>'}</td>
      <td style="color:var(--mut)">${fmtUserDate(u.createdAt)}</td>
      <td style="color:var(--mut)">${fmtUserDate(u.updatedAt)}</td>
      <td style="text-align:right;white-space:nowrap">
        <button class="btn-sm" data-edit-user="${escHtml(u.username)}">Edit</button>
        <button class="btn-sm" data-reset-user="${escHtml(u.username)}" title="Nonaktif / aktifkan akun">${u.disabled ? 'Aktifkan' : 'Nonaktif'}</button>
        <button class="btn-sm danger" data-del-user="${escHtml(u.username)}">Hapus</button>
      </td>
    </tr>
  `).join('');
}

// ---- Hosted Sites ----
let rawSites = [];
let siteStatus = {};      // id -> hasil probe dari /api/sites/check
let siteChecking = false;
let siteDelTarget = null;
async function sites() {
  if (!isAdmin) return;
  try {
    const d = await jt('/api/sites', 20000);
    rawSites = d.sites || [];
    // buang status site yang sudah tidak ada (mis. baru dihapus)
    const ids = new Set(rawSites.map(x => x.id));
    for (const id of Object.keys(siteStatus)) if (!ids.has(id)) delete siteStatus[id];
    renderSites();
    checkSites();
  } catch {
    $('sitesList').innerHTML = '<tr><td colspan="7" style="color:var(--bad);text-align:center;padding:18px">Gagal memuat sites. <button class="btn-sm" id="sitesRetry">Coba lagi</button></td></tr>';
    const b = $('sitesRetry'); if (b) b.addEventListener('click', sites);
  }
}
// Cek status dilakukan per site (6 paralel) dan hasilnya tampil begitu masuk. Tiap request pendek,
// jadi tidak kena timeout proxy nginx 30 detik walau ada banyak site mati. Check baru membatalkan yang
// lama (mis. setelah hapus site) dan flag siteChecking selalu direset.
let siteCheckCtl = null;
let siteRenderTimer = null;
function renderSitesSoon() {
  if (siteRenderTimer) return;
  siteRenderTimer = setTimeout(() => { siteRenderTimer = null; renderSites(); }, 120);
}
async function checkSites() {
  if (siteCheckCtl) siteCheckCtl.abort();
  const ctl = siteCheckCtl = new AbortController();
  const queue = rawSites.filter(s => !s.broken).map(s => s.id);
  for (const s of rawSites) if (s.broken) siteStatus[s.id] = { id: s.id, state: 'down', reasons: ['config rusak'], inactive: true };
  siteChecking = queue.length > 0;
  renderSites();
  const worker = async () => {
    while (queue.length && !ctl.signal.aborted) {
      const id = queue.shift();
      try {
        const d = await jt('/api/sites/check?id=' + encodeURIComponent(id), 15000, ctl.signal);
        if (ctl.signal.aborted) return;
        for (const r of d.results || []) siteStatus[r.id] = r;
      } catch (e) {
        if (ctl.signal.aborted) return;
        siteStatus[id] = { id, state: 'unknown', reasons: ['cek status gagal / timeout'], inactive: false };
      }
      renderSitesSoon();
    }
  };
  try { await Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker)); }
  finally {
    if (siteCheckCtl === ctl) { siteCheckCtl = null; siteChecking = false; renderSites(); }
  }
}
function siteStatusHtml(s) {
  const st = siteStatus[s.id];
  if (!st) return siteChecking ? '<span style="color:var(--mut)">memeriksa…</span>' : '<span style="color:var(--mut)">—</span>';
  let main;
  if (st.state === 'up') main = `<span class="pill ok">UP ${st.http.status}</span> <span style="color:var(--mut);font-size:11px">${st.http.ms}ms</span>`;
  else if (st.state === 'warn') main = `<span class="pill warn">HTTP ${st.http.status}</span>`;
  else if (st.state === 'down') main = `<span class="pill down">DOWN${st.http && st.http.status ? ' ' + st.http.status : ''}</span>`;
  else main = '<span class="pill">tidak dicek</span>';
  const why = (st.reasons || []).length ? `<div style="color:var(--bad);font-size:11px;margin-top:3px">${st.reasons.map(escHtml).join('<br>')}</div>` : '';
  return main + why;
}
function renderSites() {
  const q = ($('sitesSearch').value || '').trim().toLowerCase();
  const onlyInactive = $('sitesFilter').value === 'inactive';
  const list = rawSites.filter(s =>
    (!q || [s.file, s.root, s.upstream, ...(s.domains || [])].join(' ').toLowerCase().includes(q)) &&
    (!onlyInactive || (siteStatus[s.id] && siteStatus[s.id].inactive)));
  const inactiveCount = rawSites.filter(s => siteStatus[s.id] && siteStatus[s.id].inactive).length;
  $('sitesCount').textContent = (list.length === rawSites.length ? rawSites.length : `${list.length}/${rawSites.length}`) + (inactiveCount ? ` · ${inactiveCount} tidak aktif` : '');
  if (!list.length) {
    const msg = !rawSites.length ? 'Tidak ada site nginx yang enabled'
      : onlyInactive ? (siteChecking ? 'Memeriksa status site…' : 'Tidak ada site yang tidak aktif')
      : 'Tidak ada site yang cocok dengan filter';
    $('sitesList').innerHTML = `<tr><td colspan="7" style="color:var(--mut);text-align:center;padding:18px">${msg}</td></tr>`;
    return;
  }
  $('sitesList').innerHTML = list.map((s, i) => {
    const scheme = s.ssl ? 'https' : 'http';
    // Wildcard / regex server_name (*.x.com, ~^..) tidak bisa dikunjungi langsung.
    const visit = dm => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(dm)
      ? ` <a class="btn-sm ok" style="text-decoration:none;margin-left:6px" href="${scheme}://${escHtml(dm)}" target="_blank" rel="noopener noreferrer">Visit ↗</a>` : '';
    const domains = (s.domains || []).length
      ? s.domains.map(dm => `<div><strong>${escHtml(dm)}</strong>${visit(dm)}</div>`).join('')
      : `<span style="color:var(--mut)">${s.defaultServer ? '(default server)' : '—'}</span>`;
    const target = s.broken
      ? `<span style="color:var(--bad)">${escHtml(s.error || 'rusak')}</span>`
      : s.type === 'proxy' || s.type === 'php' ? `<span style="font-family:var(--font-mono)">${escHtml(s.upstream)}</span>`
      : s.root ? `<span style="font-family:var(--font-mono)">${escHtml(s.root)}</span>${s.rootExists === false ? ' <span class="pill down">root tidak ada</span>' : ''}`
      : '<span style="color:var(--mut)">—</span>';
    return `
    <tr>
      <td>${domains}</td>
      <td>${siteStatusHtml(s)}</td>
      <td>${s.broken ? '<span class="pill down">broken</span>' : `<span class="pill">${escHtml(s.type)}</span>`}</td>
      <td>${s.ssl ? '<span class="pill ok">https</span>' : '<span class="pill warn">http</span>'}</td>
      <td>${target}</td>
      <td style="color:var(--mut);font-family:var(--font-mono)" title="${escHtml(s.dir)}">${escHtml(s.file)}</td>
      <td style="text-align:right;white-space:nowrap"><button class="btn-sm" data-cfg-site="${escHtml(s.id)}" title="Lihat config nginx yang aktif">Config</button> <button class="btn-sm danger" data-del-site="${escHtml(s.id)}" title="Hapus config nginx saja">Hapus config</button> <button class="btn-sm danger" data-und-site="${escHtml(s.id)}" title="Hapus deployment: nginx + folder + git">Undeploy</button></td>
    </tr>`;
  }).join('');
}
async function openSiteConfig(id) {
  const s = rawSites.find(x => x.id === id);
  if (!s) return;
  $('siteCfgTitle').textContent = 'Config nginx — ' + s.file;
  $('siteCfgMeta').textContent = s.id;
  $('siteCfgContent').innerHTML = loadingHtml('Memuat config…');
  $('siteCfgModal').classList.add('open');
  try {
    const d = await j('/api/sites/config?id=' + encodeURIComponent(id));
    $('siteCfgMeta').textContent = d.realPath !== d.file ? `${d.file} → ${d.realPath}` : d.file;
    $('siteCfgMeta').textContent += `  ·  ${fmtBytes(d.size)}  ·  diubah ${new Date(d.mtime).toLocaleString()}`;
    $('siteCfgContent').textContent = d.content || '(File kosong)';
  } catch (e) {
    $('siteCfgContent').textContent = 'Gagal membaca config: ' + e.message;
  }
}
function openSiteDelete(id) {
  const s = rawSites.find(x => x.id === id);
  if (!s) return;
  siteDelTarget = s;
  const st = siteStatus[id];
  $('siteDelInfo').innerHTML = `<div><strong>${escHtml((s.domains || []).join(', ') || s.file)}</strong></div>
    <div style="color:var(--mut);font-family:var(--font-mono);font-size:12px">${escHtml(s.id)}</div>` +
    (st && st.reasons && st.reasons.length ? `<div style="color:var(--bad);margin-top:4px">${st.reasons.map(escHtml).join(' · ')}</div>`
      : st && !st.inactive ? '<div style="color:var(--warn);margin-top:4px">⚠ Site ini terdeteksi masih aktif.</div>' : '');
  $('siteDelPassword').value = '';
  $('siteDelErr').style.display = 'none';
  $('siteDelConfirm').disabled = false;
  $('siteDelModal').classList.add('open');
  setTimeout(() => $('siteDelPassword').focus(), 50);
}
function closeSiteDelete() { $('siteDelModal').classList.remove('open'); siteDelTarget = null; }
async function confirmSiteDelete() {
  if (!siteDelTarget) return;
  const btn = $('siteDelConfirm');
  const showErr = (m) => { $('siteDelErr').textContent = m; $('siteDelErr').style.display = ''; };
  if (!$('siteDelPassword').value) return showErr('Password wajib diisi');
  btn.disabled = true;
  try {
    const d = await api('POST', '/api/sites/delete', { id: siteDelTarget.id, password: $('siteDelPassword').value });
    closeSiteDelete();
    $('gitModalTitle').textContent = 'Site dihapus';
    $('gitModalBody').textContent = [d.output, d.warning, d.backup && ('Backup config: ' + d.backup)].filter(Boolean).join('\n');
    $('gitModalBody').className = 'modal-body ' + (d.warning ? 'err' : 'ok');
    $('gitModal').classList.add('open');
    sites();
  } catch (e) {
    showErr(e.message);
    btn.disabled = false;
    $('siteDelPassword').select();
  }
}

// ---- Activity Log ----
let rawActivity = [];
let activityTimer = null;
let activityTotal = 0;
const ACTIVITY_LABELS = {
  'ui.view': ['viewing page', ''],
  'ui.click': ['click', ''],
  'auth.login': ['login', 'ok'],
  'auth.login.fail': ['login FAILED', 'down'],
  'auth.logout': ['logout', ''],
  'git.pull': ['git pull', 'warn'],
  'git.seed': ['git seed', 'warn'],
  'git.composer': ['composer update', 'warn'],
  'git.terminal': ['terminal cmd', 'warn'],
  'git.db.sync': ['sync db', 'warn'],
  'git.db.sync.denied': ['sync db DENIED', 'down'],
  'git.db.sync.fail': ['sync db FAILED', 'down'],
  'backup.run': ['backup run', 'warn'],
  'backup.download': ['backup download', ''],
  'deploy.start': ['deploy', 'warn'],
  'undeploy.start': ['undeploy', 'down'],
  'undeploy.done': ['undeploy done', 'down'],
  'undeploy.denied': ['undeploy DENIED', 'down'],
  'undeploy.fail': ['undeploy FAILED', 'down'],
  'rename.start': ['rename', 'down'],
  'rename.done': ['rename done', 'down'],
  'rename.denied': ['rename DENIED', 'down'],
  'rename.fail': ['rename FAILED', 'down'],
  'transfer.start': ['transfer', 'warn'],
  'transfer.cancel': ['transfer cancel', 'down'],
  'user.create': ['user create', 'warn'],
  'user.update': ['user update', 'warn'],
  'user.delete': ['user delete', 'down'],
  'site.delete': ['site delete', 'down'],
  'site.delete.denied': ['site delete DENIED', 'down'],
  'site.delete.fail': ['site delete FAILED', 'down'],
  'worker.supervisor': ['worker', ''],
  'worker.service': ['service', ''],
  'worker.cron': ['cron', ''],
  'pm2.restart': ['pm2 restart', 'warn'],
  'fs.list': ['fs list', ''],
  'fs.read': ['fs read', ''],
  'fs.download': ['fs download', ''],
};
function activityLabel(a) {
  const e = ACTIVITY_LABELS[a] || [a, ''];
  return `<span class="pill ${e[1]}">${escHtml(e[0])}</span>`;
}
async function activity() {
  if (!isAdmin) return;
  try {
    const d = await j('/api/activity?limit=200');
    rawActivity = d.entries || [];
    activityTotal = d.total || rawActivity.length;
    renderActivity();
  } catch {
    $('activityList').innerHTML = '<tr><td colspan="5" style="color:var(--bad);text-align:center;padding:18px">Gagal memuat activity</td></tr>';
  }
}
function renderActivity() {
  const q = ($('activitySearch').value || '').trim().toLowerCase();
  const qu = ($('activityUser').value || '').trim().toLowerCase();
  const qa = $('activityAction').value;
  let list = rawActivity;
  if (q) list = list.filter((a) => (a.target + ' ' + a.details).toLowerCase().includes(q));
  if (qu) list = list.filter((a) => String(a.user).toLowerCase().includes(qu));
  if (qa) list = list.filter((a) => String(a.action).startsWith(qa));
  $('activityCount').textContent = list.length + (list.length !== rawActivity.length ? ' / ' + rawActivity.length : '');
  if (!list.length) {
    $('activityList').innerHTML = '<tr><td colspan="5" style="color:var(--mut);text-align:center;padding:18px">Tidak ada aktivitas cocok.</td></tr>';
    return;
  }
  $('activityList').innerHTML = list.map((a) => `
    <tr>
      <td style="color:var(--mut);white-space:nowrap">${fmtUserDate(a.t)}</td>
      <td><strong>${escHtml(a.user)}</strong></td>
      <td>${activityLabel(a.action)}</td>
      <td style="font-family:var(--font-mono);font-size:12px">${escHtml(a.target)}</td>
      <td style="color:var(--mut);font-size:12px">${escHtml(a.details)}</td>
    </tr>
  `).join('');
}
function activityAutoToggle() {
  if (activityTimer) { clearInterval(activityTimer); activityTimer = null; }
  if ($('activityAuto').checked && currentView() === 'activity') {
    activityTimer = setInterval(() => { if (currentView() === 'activity') activity(); else activityAutoToggle(); }, 10000);
  }
}
$('activityRefresh').onclick = () => activity();
$('activitySearch').addEventListener('input', renderActivity);
$('activityUser').addEventListener('input', renderActivity);
$('activityAction').addEventListener('change', renderActivity);
$('activityAuto').addEventListener('change', activityAutoToggle);

$('pm2RestartBtn').onclick = async () => {
  if (!confirm('Restart aplikasi VPS Monitor via pm2? Dashboard akan terputus beberapa detik.')) return;
  const btn = $('pm2RestartBtn');
  btn.disabled = true;
  btn.classList.add('busy');
  btn.querySelector('.nav-action-label').textContent = 'Restarting…';
  try {
    await api('POST', '/api/pm2/restart');
    setTimeout(() => location.reload(), 4000);
  } catch (e) {
    alert('Restart gagal: ' + e.message);
    btn.disabled = false;
    btn.classList.remove('busy');
    btn.querySelector('.nav-action-label').textContent = 'PM2 Restart';
  }
};
$('logout').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' });
  location.href = '/login';
};

async function stats() {
  try {
    const s = await j('/api/stats');
    $('host').innerHTML = `<strong>${s.hostname}</strong>`;
    if (s.os && s.os !== s.hostname) {
      $('os').textContent = s.os;
      $('os').style.display = '';
      $('hostBox').title = s.os;
    } else {
      $('os').style.display = 'none';
      $('hostBox').title = '';
    }

    const up = Math.floor(s.uptime);
    const d = Math.floor(up / 86400), h = Math.floor((up % 86400) / 3600), m = Math.floor((up % 3600) / 60);
    $('uptime').textContent = `up ${d}d ${h}h ${m}m`;
    $('time').textContent = new Date(s.time).toLocaleTimeString();

    // CPU
    $('cores').textContent = `${s.cpu.cores} Cores`;
    $('cpu').textContent = s.cpu.pct.toFixed(1) + '\%';
    const cm = fmtCpu(s.cpu.model);
    $('cpuModel').textContent = cm;
    $('cpuModel').title = s.cpu.model || '';
    setBar($('cpuBar'), s.cpu.pct);$('load').textContent = `${s.load.l1.toFixed(2)} · ${s.load.l5.toFixed(2)} · ${s.load.l15.toFixed(2)}`;

    // Memory
    $('mem').textContent = s.mem.pct.toFixed(1) + '\%';$('memDet').textContent = `${fmtBytes(s.mem.used)} / ${fmtBytes(s.mem.total)}`;
    $('memAvail').textContent = s.mem.available ? `${fmtBytes(s.mem.available)} avail` : '';
    setBar($('memBar'), s.mem.pct);$('swap').textContent = s.mem.swapTotal ? `Swap: ${fmtBytes(s.mem.swapUsed)} / ${fmtBytes(s.mem.swapTotal)}` : 'Swap: Off';
    $('cached').textContent = `Cache: ${fmtBytes((s.mem.cached || 0) + (s.mem.buffers || 0))}`;

    // Disk
    $('disk').textContent = s.disk.pct.toFixed(1) + '\%';$('diskFree').textContent = `${fmtBytes(s.disk.avail)} free`;
    $('diskDet').textContent = `${fmtBytes(s.disk.used)} / ${fmtBytes(s.disk.total)}`;
    $('inodes').textContent = s.disk.inodesPct != null ? `Inodes ${s.disk.inodesPct}%` : 'Mount /';
    setBar($('diskBar'), s.disk.pct);

    // Network Live Throughput + Total
    if (prevNet && s.time > prevNet.time) {
      const dt = (s.time - prevNet.time) / 1000;
      const rxRate = Math.max(0, (s.net.rx - prevNet.rx) / dt);
      const txRate = Math.max(0, (s.net.tx - prevNet.tx) / dt);
      $('netRxRate').textContent = fmtBytes(rxRate) + '/s';$('netTxRate').textContent = fmtBytes(txRate) + '/s';
    }
    prevNet = { rx: s.net.rx, tx: s.net.tx, time: s.time };
    $('netTotal').textContent = `↓ ${fmtBytes(s.net.rx)} · ↑ ${fmtBytes(s.net.tx)}`;

    // Live Disk I/O sync
    if (s.io) updateStorageIO(s.io);
  } catch (e) {}
}

function updateStorageIO(io) {
  if (!io) return;
  const rEl = $('storageIoRead'), wEl = $('storageIoWrite'), tEl = $('storageIoRate'), iEl = $('storageIoIops');
  if (rEl) rEl.textContent = `↓ ${fmtBytes(io.readRate || 0)}/s`;
  if (wEl) wEl.textContent = `↑ ${fmtBytes(io.writeRate || 0)}/s`;
  const totRate = (io.readRate || 0) + (io.writeRate || 0);
  if (tEl) tEl.textContent = `${fmtBytes(totRate)}/s`;
  if (iEl) iEl.textContent = `${io.totalIops || 0} IOPS`;
}

function fmtProcDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

function renderProcs() {
  const q = ($('procSearch').value || '').trim().toLowerCase();
  const minCpu = parseFloat($('procMinCpu').value) || 0;
  const filtered = rawProcs
    .filter(r => !q || String(r.cmd || '').toLowerCase().includes(q) || String(r.user || '').toLowerCase().includes(q) || String(r.pid).includes(q))
    .filter(r => (Number(r.cpu) || 0) >= minCpu)
    .sort((a, b) => (Number(b[procSort]) || 0) - (Number(a[procSort]) || 0));

  $('procCount').textContent = `${filtered.length} / ${rawProcs.length}`;
  if (!filtered.length) {
    $('procs').innerHTML = '<tr><td colspan="8" style="color:var(--mut)">No processes match the current filter</td></tr>';
    return;
  }
  $('procs').innerHTML = filtered.map(r => {
    const rssBytes = (parseInt(r.rss, 10) || 0) * 1024;
    const hot = (Number(r.cpu) || 0) >= 50;
    const safeCmd = escHtml(r.cmd);
    return `<tr class="${hot ? 'proc-row-spike' : ''}">
      <td><code>${escHtml(r.pid)}</code></td>
      <td><strong>${escHtml(r.user)}</strong></td>
      <td style="color:var(--mut)">${escHtml(r.stat || '—')}</td>
      <td>
        <div class="usage-cell">
          <span style="width:52px">${(Number(r.cpu) || 0).toFixed(1)}%</span>
          <div class="mini-bar"><i style="width:${Math.min(100, Number(r.cpu) || 0)}%;background:${barColor(Number(r.cpu) || 0)}"></i></div>
        </div>
      </td>
      <td>
        <div class="usage-cell">
          <span style="width:44px">${(Number(r.mem) || 0).toFixed(1)}%</span>
          <div class="mini-bar"><i style="width:${Math.min(100, Number(r.mem) || 0)}%;background:${barColor(Number(r.mem) || 0)}"></i></div>
        </div>
      </td>
      <td style="color:var(--mut)">${fmtBytes(rssBytes)}</td>
      <td style="color:var(--mut)">${escHtml(r.etime || '—')}</td>
      <td><code class="cmd-code" title="${safeCmd}">${safeCmd}</code></td>
    </tr>`;
  }).join('');
}

let hideSelfSpikes = true;
try { hideSelfSpikes = localStorage.getItem('hideSelfSpikes') !== '0'; } catch {}
const visibleSpikes = () => (hideSelfSpikes ? rawSpikes.filter((s) => !s.self) : rawSpikes);

function renderProcSummary() {
  const top = rawProcs.slice().sort((a, b) => (Number(b.cpu) || 0) - (Number(a.cpu) || 0))[0];
  const systemCpu = Number(procMeta.systemCpu) || 0;
  $('procCpuNow').textContent = `${systemCpu.toFixed(1)}%`;
  $('procCpuSub').textContent = `${procMeta.cores || '—'} cores`;
  $('procCpuPill').className = 'pill ' + (systemCpu >= 85 ? 'down' : systemCpu >= 70 ? 'warn' : 'ok');
  $('procSampleInfo').textContent = procMeta.sampledAt
    ? new Date(procMeta.sampledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : 'warming up';

  $('procTopCpu').textContent = top ? `${(Number(top.cpu) || 0).toFixed(1)}%` : '—';
  $('procTopUser').textContent = top ? `PID ${top.pid} · ${top.user}` : '—';
  $('procTopCmd').textContent = top ? top.cmd : '—';
  $('procTopCmd').title = top ? top.cmd : '';
  $('procTopPill').className = 'pill ' + (top && Number(top.cpu) >= 80 ? 'down' : 'warn');

  const shown = visibleSpikes();
  $('procSpikeCount').textContent = shown.length;
  $('procSpikeBadge').textContent = shown.filter((s) => !s.status).length;
  $('procSpikeHistoryCount').textContent = shown.length;
  $('procSpikeThreshold').textContent = `${procMeta.spikeThreshold || 70}%`;
  $('procIntervalNote').textContent = `${(procMeta.intervalMs || 5000) / 1000}s`;

  const last = shown[0];
  if (last) {
    $('procLastSpikeCpu').textContent = `${(Number(last.peakCpu) || 0).toFixed(1)}%`;
    $('procLastSpikeTime').textContent = new Date(last.lastSeen || last.start).toLocaleString([]);
    $('procLastSpikeProc').textContent = last.top ? `PID ${last.top.pid} · ${last.top.user} · ${last.top.cmd}` : 'aggregate load';
    $('procLastSpikeProc').title = $('procLastSpikeProc').textContent;
    $('procLastSpikePill').className = 'pill down';
  } else {
    $('procLastSpikeCpu').textContent = '—';
    $('procLastSpikeTime').textContent = 'No spike recorded';
    $('procLastSpikeProc').textContent = '—';
    $('procLastSpikeProc').title = '';
    $('procLastSpikePill').className = 'pill ok';
  }
}

function renderProcessSpikes() {
  if (!isAdmin || !$('procSpikeList')) return;
  if (!visibleSpikes().length) {
    $('procSpikeList').innerHTML = '<tr><td colspan="7" style="color:var(--mut)">No CPU spikes recorded in the selected window.</td></tr>';
    return;
  }
  $('procSpikeList').innerHTML = rawSpikes.map((s, i) => {
    if (hideSelfSpikes && s.self) return '';
    const top = s.top || {};
    const safeCmd = escHtml(top.cmd || '—');
    return `<tr>
      <td>${escHtml(new Date(s.start).toLocaleString([]))}</td>
      <td>${escHtml(fmtProcDuration(s.durationSec))}</td>
      <td style="color:var(--bad);font-weight:600">${(Number(s.peakCpu) || 0).toFixed(1)}%</td>
      <td>${top.pid ? `<code>${escHtml(top.pid)}</code> · ${escHtml(top.user || '—')}` : '—'}${s.self ? ' <span class="pill warn">monitor</span>' : ''}</td>
      <td><code class="cmd-code" title="${safeCmd}">${safeCmd}</code></td>
      <td title="${escHtml([s.statusBy, s.note].filter(Boolean).join(': '))}">${spikeStatusCell(s)}</td>
      <td style="text-align:right"><button class="btn-sm" data-spike-index="${i}">Detail</button></td>
    </tr>`;
  }).join('');
}

function spikeStatusCell(s) {
  const btn = (status, label, cls = '') => `<button class="btn-sm ${cls}" data-spike-id="${escHtml(s.id)}" data-spike-status="${status}">${label}</button>`;
  if (s.status === 'resolved') return `<span class="pill ok">Resolved</span> ${btn('open', 'Reopen')}`;
  if (s.status === 'ack') return `<span class="pill warn">Ack</span> ${btn('resolved', 'Resolve', 'ok')}`;
  return `${btn('ack', 'Ack')} ${btn('resolved', 'Resolve', 'ok')}`;
}

async function updateSpikeStatus(id, status) {
  let note;
  if (status === 'resolved') {
    note = prompt('Catatan penyelesaian (opsional):', '');
    if (note === null) return;
  }
  try {
    await api('POST', '/api/processes/spikes/status', { id, status, note });
    await procs();
    if ($('spikeDrawer').classList.contains('open')) renderSpikeDrawer();
  } catch (e) {
    alert(e.message);
  }
}

function spikeRawText(s) {
  const lines = [
    `Started: ${new Date(s.start).toLocaleString([])}`,
    `Last seen: ${new Date(s.lastSeen || s.start).toLocaleString([])}`,
    `Duration: ${fmtProcDuration(s.durationSec)}`,
    `Peak system CPU: ${(Number(s.peakCpu) || 0).toFixed(1)}%`,
    `Peak process CPU: ${(Number(s.peakProcCpu) || 0).toFixed(1)}%`,
    `Samples: ${s.samples || 1}`,
    `Status: ${s.status || 'open'}${s.statusBy ? ` by ${s.statusBy}, ${new Date(s.statusAt).toLocaleString([])}` : ''}`,
    ...(s.note ? [`Note: ${s.note}`] : []),
    '',
    'Top processes:',
  ];
  for (const p of (s.top5 || [])) {
    lines.push(`  ${String(p.cpu).padStart(6)}%  PID ${p.pid}  ${p.user}  ${p.cmd}`);
  }
  const c = s.context;
  if (s.self) {
    lines.push('', 'Spike dari monitor sendiri (scan disk), konteks tidak direkam.');
  } else if (c) {
    const st = (c.mysql && c.mysql.statements) || [];
    lines.push('', `MySQL statements (${(c.mysql && c.mysql.source) || '-'}):`);
    if (!st.length) lines.push('  tidak tertangkap');
    for (const q of st) {
      lines.push(`  ${q.count}x · ${Math.round(q.totalMs)}ms total · max ${Math.round(q.maxMs)}ms · ${q.user || '-'}@${q.host || '-'}/${q.db || '-'} · rows ${q.rowsExamined}${q.noIndex ? ' · NO INDEX' : ''}`, `    ${q.sql}`);
    }
    lines.push('', 'App processes:');
    if (!(c.apps || []).length) lines.push('  tidak tertangkap');
    for (const a of (c.apps || [])) lines.push(`  ${String(a.cpu).padStart(6)}%  PID ${a.pid}  ${a.user}  ${a.project ? '[' + a.project + '] ' : ''}${a.cmd}`);
    lines.push('', 'Web requests (nginx, domain tidak tersedia di format log):');
    if (!(c.web || []).length) lines.push('  tidak tertangkap');
    for (const w of (c.web || [])) lines.push(`  ${w.count}x ${w.method} ${w.path}`, `    ${(w.ips || []).map((i) => `${i.ip} (${i.count})`).join(', ')}`);
  }
  if (!c || (c.mysql && c.mysql.source === 'processlist')) if (s.queries && s.queries.length) {
    lines.push('', 'MySQL queries running during the spike (longest first):');
    for (const q of s.queries) {
      lines.push(`  ${fmtProcDuration(q.time)} · ${q.user}@${q.db || '-'} · seen ${q.seen}x${q.state ? ' · ' + q.state : ''}`, `    ${q.info}`);
    }
  }
  return lines.join('\n');
}

// ---- Spike detail drawer ----
let spikeDrawerId = null;
let spikeDrawerTab = 'mysql';
const fmtMs = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${Math.round(v)}ms`);

function spikeTable(head, rows, empty) {
  if (!rows.length) return `<div class="spike-empty">${escHtml(empty)}</div>`;
  return `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function spikeTabBody(s, tab) {
  const c = s.context || {};
  if (tab === 'mysql') {
    const st = (c.mysql && c.mysql.statements) || [];
    if (!st.length && s.queries && s.queries.length) {
      return spikeTable(['Waktu', 'Dilihat', 'User@db', 'SQL'], s.queries.map((q) => `<tr><td>${escHtml(fmtProcDuration(q.time))}</td><td>${q.seen}x</td><td>${escHtml(`${q.user}@${q.db || '-'}`)}</td><td class="sql-cell" title="Klik untuk memperluas">${escHtml(q.info)}</td></tr>`), '');
    }
    const my = c.mysql || {};
    const cov = my.coverage, hid = my.hidden;
    const note = (cov ? `<div class="spike-note"${cov.pct < 25 ? ' style="color:var(--warn,#f59e0b)"' : ''}>Query yang tertangkap menjelaskan ~${cov.pct}% CPU mysqld${cov.pct < 25 ? ': kemungkinan penyebab bukan query (cek swap/memori).' : '.'}</div>` : '')
      + (hid && hid.count ? `<div class="spike-note">${hid.count} eksekusi query ringan (total ${escHtml(fmtMs(hid.totalMs))}) disembunyikan. Yang ditampilkan hanya statement berat (&ge; 50 ms per eksekusi, &ge; 200 ms total, atau &ge; 10.000 rows).</div>` : '');
    return note + spikeTable(['Total', 'Jumlah', 'Maks', 'User@host/db', 'Rows', 'SQL (klik untuk memperluas)'],
      st.map((q) => `<tr class="${q.noIndex ? 'proc-row-spike' : ''}"><td><strong>${escHtml(fmtMs(q.totalMs))}</strong></td><td>${q.count}x</td><td>${escHtml(fmtMs(q.maxMs))}</td><td>${escHtml(`${q.user || '-'}@${q.host || '-'}/${q.db || '-'}`)}</td><td>${q.rowsExamined}${q.noIndex ? ' <span class="pill down">no index</span>' : ''}</td><td class="sql-cell" title="Klik untuk memperluas">${escHtml(q.sql)}</td></tr>`),
      hid && hid.count ? 'Tidak ada statement berat; hanya query ringan yang tertangkap.' : 'Tidak ada statement MySQL tertangkap.');
  }
  if (tab === 'app') {
    return spikeTable(['CPU', 'PID', 'User', 'Project', 'Command'],
      (c.apps || []).map((a) => `<tr><td>${escHtml(a.cpu)}%</td><td><code>${escHtml(a.pid)}</code></td><td>${escHtml(a.user)}</td><td>${escHtml(a.project || '—')}</td><td class="sql-cell" title="Klik untuk memperluas">${escHtml(a.cmd)}</td></tr>`),
      'Tidak ada proses aplikasi tertangkap.');
  }
  if (tab === 'web') {
    return '<div class="spike-note">Domain tidak tersedia: format log nginx tidak memuat host.</div>' + spikeTable(['Jumlah', 'Method', 'Path', 'IP teratas'],
      (c.web || []).map((w) => `<tr><td><strong>${w.count}x</strong></td><td>${escHtml(w.method)}</td><td class="sql-cell" title="Klik untuk memperluas">${escHtml(w.path)}</td><td>${escHtml((w.ips || []).map((i) => `${i.ip} (${i.count})`).join(', '))}</td></tr>`),
      'Tidak ada request web tertangkap.');
  }
  if (tab === 'procs') {
    return spikeTable(['CPU', 'PID', 'User', 'Command'],
      (s.top5 || []).map((p) => `<tr><td>${escHtml(p.cpu)}%</td><td><code>${escHtml(p.pid)}</code></td><td>${escHtml(p.user)}</td><td class="sql-cell" title="Klik untuk memperluas">${escHtml(p.cmd)}</td></tr>`),
      'Tidak ada data proses.');
  }
  return `<pre class="spike-raw">${escHtml(spikeRawText(s))}</pre>`;
}

function renderSpikeDrawer() {
  const s = rawSpikes.find((x) => x.id === spikeDrawerId);
  if (!s) return;
  const c = s.context || {};
  const counts = { mysql: ((c.mysql && c.mysql.statements) || s.queries || []).length, app: (c.apps || []).length, web: (c.web || []).length, procs: (s.top5 || []).length };
  const top = s.top || {};
  $('spikeDrawerTitle').textContent = `CPU spike · ${new Date(s.start).toLocaleString([])}`;
  $('spikeDrawerStatus').innerHTML = spikeStatusCell(s);
  $('spikeDrawerMeta').innerHTML = [
    `<span><b>${(Number(s.peakCpu) || 0).toFixed(1)}%</b> puncak sistem</span>`,
    `<span><b>${escHtml(fmtProcDuration(s.durationSec))}</b> durasi</span>`,
    `<span><b>${s.samples || 1}</b> sampel</span>`,
    `<span>${top.pid ? `PID <code>${escHtml(top.pid)}</code> · ${escHtml(top.user || '')} · ${(Number(s.peakProcCpu) || 0).toFixed(0)}%` : 'aggregate load'}</span>`,
    ...(s.self ? ['<span class="pill warn">monitor sendiri</span>'] : []),
  ].join('');
  $('spikeDrawerCmd').textContent = top.cmd || '';
  $('spikeDrawerNote').textContent = [s.statusBy && `${s.status} oleh ${s.statusBy}`, s.note].filter(Boolean).join(' · ');
  const summary = s.self ? ['Spike dari monitor sendiri (scan disk), konteks tidak direkam.']
    : (s.summary && s.summary.length ? s.summary : ['Tidak ada konteks untuk episode ini (episode lama atau belum sempat disnapshot).']);
  $('spikeDrawerSummary').innerHTML = summary.map((t) => `<li>${escHtml(t)}</li>`).join('');
  const tabs = [['mysql', 'MySQL'], ['app', 'App'], ['web', 'Web'], ['procs', 'Proses'], ['raw', 'Raw']];
  $('spikeDrawerTabs').innerHTML = tabs.map(([k, label]) => `<button class="tab${k === spikeDrawerTab ? ' active' : ''}" data-spike-tab="${k}">${label}${counts[k] != null ? ` <span class="badge">${counts[k]}</span>` : ''}</button>`).join('');
  $('spikeDrawerBody').innerHTML = spikeTabBody(s, spikeDrawerTab);
}

function showSpikeDetail(index) {
  const s = rawSpikes[index];
  if (!s) return;
  spikeDrawerId = s.id;
  const c = s.context;
  spikeDrawerTab = c && (c.mysql.statements || []).length ? 'mysql' : c && (c.apps || []).length ? 'app' : s.queries && s.queries.length ? 'mysql' : 'procs';
  renderSpikeDrawer();
  $('spikeDrawer').classList.add('open');
}

function projTypePill(r) {
  if (r.isLaravel || r.type === 'laravel') return '<span class="pill t-laravel">Laravel</span>';
  if (r.isWP || r.type === 'wordpress') return '<span class="pill t-wp">WordPress</span>';
  if (r.isNode || r.type === 'node') return '<span class="pill t-node">Node.js</span>';
  return '<span class="pill t-other">Other</span>';
}

function renderProjCpu(list, hours) {
  $('projCpuHours').textContent = hours;
  $('projCpuCount').textContent = list.length;
  $('projCpu').innerHTML = list.length ? list.map(r => `<tr>
    <td>${escHtml(r.name)}</td><td>${projTypePill(r)}</td><td>${r.procs}</td>
    <td>${r.cpu.toFixed(1)}</td><td><strong>${r.avg.toFixed(1)}</strong></td><td>${r.peak.toFixed(1)}</td><td>${r.mem.toFixed(1)}</td></tr>`).join('')
    : '<tr><td colspan="7" style="color:var(--mut)">No project processes detected</td></tr>';
}

async function procs() {
  try {
    const d = await j('/api/processes?limit=200&hours=24');
    rawProcs = d.rows || [];
    rawSpikes = d.spikes || [];
    procMeta = {
      intervalMs: d.intervalMs || 5000,
      cores: d.cores || 0,
      spikeThreshold: d.spikeThreshold || 70,
      sampledAt: d.sampledAt || 0,
      systemCpu: d.systemCpu || 0,
    };
    renderProjCpu(d.projects || [], d.projHours || 0);
    renderProcs();
    renderProcSummary();
    renderProcessSpikes();
  } catch (e) {}
}

// ---- MySQL running queries ----
let rawMysqlQueries = [];let mysqlQueryError = '';

function renderMysqlQueries() {
  if (!$('mysqlQueries')) return;
  if (mysqlQueryError) {
    $('mysqlQueryCount').textContent = '0';
    $('mysqlQueries').innerHTML = `<tr><td colspan="8" style="color:var(--bad)">${escHtml(mysqlQueryError)}</td></tr>`;
    return;
  }
  const q = ($('mysqlQuerySearch').value || '').trim().toLowerCase();
  const showIdle = $('mysqlShowSleep').checked;
  const filtered = rawMysqlQueries.filter(r =>
    (showIdle || r.command !== 'Sleep') &&
    (!q || `${r.id} ${r.user} ${r.db} ${r.state} ${r.info}`.toLowerCase().includes(q)));
  $('mysqlQueryCount').textContent = `${filtered.length} / ${rawMysqlQueries.length}`;
  if (!filtered.length) {
    $('mysqlQueries').innerHTML = '<tr><td colspan="8" style="color:var(--mut)">No active queries right now</td></tr>';
    return;
  }
  $('mysqlQueries').innerHTML = filtered.map((r, i) => {
    const slow = r.command !== 'Sleep' && r.time >= 5;
    const info = (r.info || '').replace(/\s+/g, ' ').trim();
    return `<tr class="${slow ? 'proc-row-spike' : ''}">
      <td>${r.id}</td>
      <td>${escHtml(r.user)}</td>
      <td>${escHtml(r.db || '—')}</td>
      <td>${escHtml(r.command)}</td>
      <td>${escHtml(fmtProcDuration(r.time))}</td>
      <td>${escHtml(r.state || '—')}</td>
      <td style="font-family:var(--font-mono);font-size:11px;word-break:break-all;cursor:${info ? 'pointer' : 'default'}" ${info ? `data-mysql-query="${r.id}" title="Click to view full query"` : ''}>${escHtml(info.length > 200 ? info.slice(0, 200) + '…' : info) || '—'}</td>
      <td style="text-align:right">${r.command !== 'Sleep' && info ? `<button class="btn-sm" data-mysql-kill="${r.id}">Kill</button>` : ''}</td>
    </tr>`;
  }).join('');
}

async function killMysqlQuery(id) {
  const r = rawMysqlQueries.find(x => x.id === id);
  if (!r) return;
  const snippet = r.info.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!confirm(`Kill query on connection ${r.id}?\n\n${r.user}@${r.db || '-'} · running ${fmtProcDuration(r.time)}\n\n${snippet}`)) return;
  try {
    const res = await fetch('/api/mysql/kill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: r.id, info: r.info }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) alert(d.error || 'Failed to kill query');
  } catch (e) {
    alert('Failed to kill query');
  }
  mysqlQueries();
}

async function mysqlQueries() {
  if (!isAdmin || !$('mysqlQueries')) return;
  try {
    const r = await fetch('/api/mysql/processlist');
    if (r.status === 401) { location.href = '/login'; return; }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      mysqlQueryError = d.error || 'Failed to read MySQL processlist';
      rawMysqlQueries = [];
    } else {
      mysqlQueryError = '';
      rawMysqlQueries = d.rows || [];
    }
    renderMysqlQueries();
  } catch (e) {}
}

// ---- Inbound Traffic & Access Log ----
let rawTraffic = { inbound: [], requests: [], stats: {}, listenPorts: [], logs: [], topPaths: [], visitors: [], uniqueIpList: [] };
let trafficReqFilter = 'all';
let trafficIpFilter = 'all';

const VISITOR_LABEL = { bot: 'bot', whatsapp: 'WhatsApp', 'in-app': 'in-app', mobile: 'mobile', desktop: 'desktop', unknown: '?', other: 'other' };
function visitorBadge(v) {
  const cls = v === 'bot' ? 'down' : v === 'whatsapp' || v === 'in-app' ? 'warn' : v === 'unknown' ? '' : 'ok';
  return `<span class="pill ${cls}" title="${escHtml(v || '')}">${escHtml(VISITOR_LABEL[v] || v || '?')}</span>`;
}

// ---- Traffic per domain (data dari /api/traffic/stats, log nginx traffic-vhost.log) ----
let tsRange = '1h';
let tsHost = '';
let tsStep = 60000;
const HTTP_TEXT = { 200: 'OK', 301: 'Moved', 302: 'Redirect', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 408: 'Timeout', 413: 'Too Large', 429: 'Too Many Requests', 499: 'Client Closed', 500: 'Server Error', 502: 'Bad Gateway', 503: 'Unavailable', 504: 'Gateway Timeout' };
async function tsOpenDetail(t) {
  const from = Number(t), to = from + tsStep;
  const clock = (ms) => new Date(ms).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  $('tsModalTitle').textContent = `Request ${clock(from)}–${clock(to)} WIB${tsHost ? ' · ' + tsHost : ''}`;
  $('tsModalBody').className = 'modal-body rich';
  $('tsModalBody').textContent = 'Memuat…';
  $('tsModal').classList.add('open');
  try {
    const d = await j(`/api/traffic/detail?from=${from}&to=${to}` + (tsHost ? '&host=' + encodeURIComponent(tsHost) : ''));
    const ipRows = d.ips.map((x) => `<tr><td>${escHtml(x.ip)}</td><td>${x.n}</td><td>${x.s4}</td><td>${x.s5}</td></tr>`).join('');
    const rows = d.groups.map((g) => {
      const cls = g.status >= 500 ? 'down' : g.status >= 400 ? 'warn' : 'ok';
      return `<tr><td>${escHtml(g.ip)}</td><td>${escHtml(g.host)}</td><td>${escHtml(g.method)}</td><td><span class="ts-clip" title="${escHtml(g.path)}">${escHtml(g.path)}</span></td>
        <td><span class="pill ${cls}">${g.status} ${HTTP_TEXT[g.status] || ''}</span></td><td>${g.n}</td><td>${new Date(g.first).toLocaleTimeString('id-ID')}</td></tr>`;
    }).join('') || '<tr><td colspan="7" style="color:var(--mut)">Tidak ada request di rentang ini</td></tr>';
    $('tsModalBody').innerHTML = `<p style="margin-top:0;color:var(--mut);font-size:12px">${d.total.toLocaleString('id-ID')} request, ${d.groupsTotal} kombinasi IP/URL/status${d.groupsTotal > d.groups.length ? ` (tampil ${d.groups.length} teratas)` : ''}${d.truncated ? ' · log sangat besar, hasil bisa tidak lengkap' : ''}. Error (5xx, 4xx) di atas.</p>
      <div class="table-wrap"><table><thead><tr><th>IP</th><th>Host</th><th>Method</th><th>URL</th><th>Status</th><th>Hit</th><th>Pertama</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="table-wrap" style="margin-top:14px"><table><thead><tr><th>IP</th><th>Request</th><th>4xx</th><th>5xx</th></tr></thead><tbody>${ipRows}</tbody></table></div>`;
  } catch (e) {
    $('tsModalBody').className = 'modal-body err';
    $('tsModalBody').textContent = 'Gagal memuat detail: ' + e.message;
  }
}
function tsChartSvg(series, stepMs) {
  const W = 800, H = 130;
  if (!series.length) return '<div style="color:var(--mut);font-size:12px;padding:40px 0;text-align:center">Belum ada data</div>';
  const max = Math.max(1, ...series.map((p) => p.total));
  const bw = W / series.length;
  const clock = (ms) => new Date(ms).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const bars = series.map((p, i) => {
    const x = i * bw, w = Math.max(1, bw - 1);
    const hOk = (Math.max(0, p.total - p.s4 - p.s5) / max) * H, hWarn = (p.s4 / max) * H, hErr = (p.s5 / max) * H;
    let y = H;
    const seg = (hh, c) => { if (hh <= 0) return ''; y -= hh; return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${hh.toFixed(1)}" fill="${c}"/>`; };
    return `<g class="ts-bar" data-t="${p.t}" style="cursor:pointer"><title>${clock(p.t)} WIB: ${p.total} req (4xx ${p.s4}, 5xx ${p.s5}) — klik untuk detail</title>${seg(hOk, '#06b6d4')}${seg(hWarn, '#f59e0b')}${seg(hErr, '#ef4444')}<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${H}" fill="transparent"/></g>`;
  }).join('');
  const unit = stepMs >= 3600e3 ? 'jam' : Math.round(stepMs / 60000) + ' mnt';
  // Label di HTML (bukan <text> SVG) karena preserveAspectRatio="none" akan meregangkan teks.
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Request per interval">${bars}</svg>
    <div class="ts-axis"><span>${clock(series[0].t)}</span><span>maks ${max} req / ${unit}</span><span>${clock(series[series.length - 1].t)}</span></div>`;
}
async function trafficStats() {
  if (!isAdmin || !$('tsCard')) return;
  try {
    const d = await j('/api/traffic/stats?range=' + tsRange + (tsHost ? '&host=' + encodeURIComponent(tsHost) : ''));
    const t = d.totals || {};
    $('tsTotal').textContent = (t.total || 0).toLocaleString('id-ID');
    $('tsMeta').innerHTML = `${escHtml(d.host || 'semua domain')} · ${t.perMin ?? 0} req/menit · rata-rata ${t.avgMs || 0} ms · ${fmtBytes(t.bytes || 0)} keluar · 4xx ${t.s4 || 0} / 5xx ${t.s5 || 0}` +
      (d.peak && d.peak.n ? ` · puncak ${d.peak.n} req pada ${new Date(d.peak.t).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}` : '') +
      ' · <span style="color:#06b6d4">■</span> 2xx/3xx <span style="color:#f59e0b">■</span> 4xx <span style="color:#ef4444">■</span> 5xx';
    tsStep = d.stepMs || 60000;
    $('tsChart').innerHTML = tsChartSvg(d.series || [], d.stepMs || 60000);
    const sel = $('tsHost');
    const opts = ['<option value="">Semua domain</option>'].concat((d.domains || []).map((x) => `<option value="${escHtml(x.host)}"${x.host === tsHost ? ' selected' : ''}>${escHtml(x.host)}</option>`));
    if (sel.dataset.sig !== opts.join('')) { sel.innerHTML = opts.join(''); sel.dataset.sig = opts.join(''); }
    $('tsDomains').innerHTML = (d.domains || []).map((x) => `<tr style="cursor:pointer" data-host="${escHtml(x.host)}">
      <td>${escHtml(x.host)}</td><td>${x.n.toLocaleString('id-ID')}</td><td>${x.share}%</td><td>${x.s4}</td><td>${x.s5}</td><td>${x.avgMs} ms</td>
      <td><span class="ts-clip" title="${escHtml(x.topPath ? x.topPath.path : '')}">${x.topPath ? escHtml(x.topPath.path) + ' (' + x.topPath.n + ')' : '—'}</span></td></tr>`).join('')
      || '<tr><td colspan="7" style="color:var(--mut)">Belum ada request tercatat</td></tr>';
    $('tsPaths').innerHTML = (d.paths || []).map((x) => `<tr><td><span class="ts-clip" title="${escHtml(x.path)}">${escHtml(x.path)}</span></td><td>${x.n.toLocaleString('id-ID')}</td></tr>`).join('')
      || '<tr><td colspan="2" style="color:var(--mut)">—</td></tr>';
    $('tsIps').innerHTML = d.ips ? d.ips.map((x) => `<tr><td>${escHtml(x.ip)}</td><td>${x.n}</td></tr>`).join('') || '<tr><td colspan="2" style="color:var(--mut)">—</td></tr>'
      : '<tr><td colspan="2" style="color:var(--mut)">IP hanya tampil saat "Semua domain"</td></tr>';
  } catch (e) {}
}
document.addEventListener('click', (e) => {
  const tab = e.target.closest && e.target.closest('#tsRange .tab');
  if (tab) { tsRange = tab.dataset.r; document.querySelectorAll('#tsRange .tab').forEach((b) => b.classList.toggle('active', b === tab)); trafficStats(); return; }
  const bar = e.target.closest && e.target.closest('#tsChart .ts-bar');
  if (bar) { tsOpenDetail(bar.dataset.t); return; }
  const row = e.target.closest && e.target.closest('#tsDomains tr[data-host]');
  if (row) { tsHost = row.dataset.host; $('tsHost').value = tsHost; trafficStats(); }
});
document.addEventListener('change', (e) => { if (e.target && e.target.id === 'tsHost') { tsHost = e.target.value; trafficStats(); } });

async function traffic(force = false) {
  if (!isAdmin) return;
  trafficStats();
  try {
    const d = await j('/api/traffic' + (force ? '?force=1' : ''));
    rawTraffic = d || {};
    renderTraffic();
  } catch (e) {}
}

function renderTraffic() {
  if (!$('trafficConns')) return;
  const inb = rawTraffic.inbound || [];
  const reqs = rawTraffic.requests || [];
  const st = rawTraffic.stats || {};
  const remoteCount = rawTraffic.remoteInbound || 0;

  $('trafficConnCount').textContent = inb.length;
  $('trafficConnSub').textContent = `${remoteCount} remote, ${inb.length - remoteCount} local`;
  $('trafficConnPill').textContent = remoteCount > 0 ? `${remoteCount} REMOTE` : 'QUIET';
  $('trafficConnPill').className = 'pill ' + (remoteCount > 50 ? 'warn' : remoteCount > 0 ? 'ok' : '');
  $('trafficPorts').textContent = (rawTraffic.listenPorts || []).slice(0, 8).join(', ') || '—';

  $('trafficReqTotal').textContent = st.total || 0;
  $('trafficReqIps').textContent = `${st.uniqueIpsTotal || st.uniqueIps || 0} unique IPs`;
  $('trafficReqBadge').textContent = st.total || 0;
  $('trafficLogs').textContent = (rawTraffic.logs || []).join(', ') || 'tidak ada log nginx';

  $('trafficProbeCount').textContent = st.probes || 0;
  $('trafficProbePill').textContent = (st.probes || 0) > 0 ? `${st.probes} PROBES` : 'CLEAN';
  $('trafficProbePill').className = 'pill ' + ((st.probes || 0) > 0 ? 'warn' : 'ok');
  $('trafficErrCount').textContent = `${st.client || 0} / ${st.server || 0}`;

  if ($('trafficTopPaths')) {
    const tp = (rawTraffic.topPaths || []).slice(0, 3).map(([p, n]) => `<code>${escHtml(p)}</code> (${n})`).join(' · ');
    $('trafficTopPaths').innerHTML = tp ? ' · Top: ' + tp : '';
  }

  // Breakdown tipe visitor dari ring terakhir
  if ($('trafficVisitors')) {
    const vs = (rawTraffic.visitors || []).map(([v, n]) => `${VISITOR_LABEL[v] || v} ${n}`).join(' · ');
    $('trafficVisitors').innerHTML = vs ? ' · ' + escHtml(vs) : '';
  }

  // Unique visitors (kumulatif sejak panel hidup)
  const uniq = rawTraffic.uniqueIpList || [];
  const iq = ($('trafficIpSearch') ? $('trafficIpSearch').value : '').trim().toLowerCase();
  const iFiltered = uniq.filter(r => {
    if (trafficIpFilter === 'bot' && r.visitor !== 'bot') return false;
    if (trafficIpFilter === 'human' && r.visitor === 'bot') return false;
    return !iq || `${r.ip} ${r.visitor}`.toLowerCase().includes(iq);
  });
  $('trafficIpBadge').textContent = `${iFiltered.length} / ${st.uniqueIpsTotal || uniq.length}`;
  if (!iFiltered.length) {
    $('trafficIps').innerHTML = '<tr><td colspan="5" style="color:var(--mut)">Belum ada IP tercatat</td></tr>';
  } else {
    $('trafficIps').innerHTML = iFiltered.map(r => `<tr>
      <td><code>${escHtml(r.ip)}</code></td>
      <td>${r.hits}</td>
      <td>${visitorBadge(r.visitor)}</td>
      <td style="color:var(--mut);font-size:11px">${escHtml(r.first || '—')}</td>
      <td style="color:var(--mut);font-size:11px">${escHtml(r.last || '—')}</td>
    </tr>`).join('');
  }

  // Inbound table
  const cq = ($('trafficConnSearch') ? $('trafficConnSearch').value : '').trim().toLowerCase();
  const cFiltered = inb.filter(r => !cq || `${r.peerHost}:${r.peerPort} ${r.localHost}:${r.localPort} ${r.proc} ${r.pid}`.toLowerCase().includes(cq));
  $('trafficConnBadge').textContent = `${cFiltered.length} / ${inb.length}`;
  if (!cFiltered.length) {
    $('trafficConns').innerHTML = '<tr><td colspan="6" style="color:var(--mut)">Tidak ada koneksi inbound yang cocok</td></tr>';
  } else {
    $('trafficConns').innerHTML = cFiltered.map(r => `<tr>
      <td><code>${escHtml(r.peerHost)}:${escHtml(r.peerPort)}</code>${r.loopback ? ' <span class="badge" style="opacity:0.7">local</span>' : ''}</td>
      <td><code>${escHtml(r.localHost)}:${escHtml(r.localPort)}</code></td>
      <td><strong>${escHtml(r.proc || '—')}</strong></td>
      <td><code>${escHtml(r.pid || '—')}</code></td>
      <td style="color:var(--mut)">${r.recvQ}</td>
      <td style="color:var(--mut)">${r.sendQ}</td>
    </tr>`).join('');
  }

  // Requests table
  const rq = ($('trafficReqSearch') ? $('trafficReqSearch').value : '').trim().toLowerCase();
  const rFiltered = reqs.filter(r => {
    if (trafficReqFilter === 'probe' && !r.probe) return false;
    if (trafficReqFilter === 'err' && r.status < 400) return false;
    if (!rq) return true;
    return `${r.ip} ${r.method} ${r.path} ${r.status} ${r.ua} ${r.probe}`.toLowerCase().includes(rq);
  });
  $('trafficReqCount').textContent = `${rFiltered.length} / ${reqs.length}`;

  if (!rFiltered.length) {
    $('trafficReqs').innerHTML = '<tr><td colspan="8" style="color:var(--mut)">Tidak ada request yang cocok (atau log nginx belum ada)</td></tr>';
  } else {
    $('trafficReqs').innerHTML = rFiltered.map(r => {
      const statusClass = r.status >= 500 ? 'pill down' : r.status >= 400 ? 'pill warn' : r.status >= 300 ? 'pill' : 'pill ok';
      const probeBadge = r.probe ? `<span class="badge" style="color:var(--bad);border-color:currentColor">${escHtml(r.probe)}</span>` : '<span style="color:var(--mut)">—</span>';
      return `<tr class="${r.probe ? 'proc-row-spike' : ''}">
        <td style="color:var(--mut);white-space:nowrap;font-size:11px">${escHtml(r.time || '—')}</td>
        <td><code>${escHtml(r.ip || '—')}</code></td>
        <td>${visitorBadge(r.visitor)}</td>
        <td><strong>${escHtml(r.method || '—')}</strong></td>
        <td><code class="cmd-code" title="${escHtml(r.path)}">${escHtml(r.path)}</code></td>
        <td><span class="${statusClass}">${r.status}</span></td>
        <td style="color:var(--mut);white-space:nowrap">${fmtBytes(r.bytes)}</td>
        <td>${probeBadge}</td>
        <td style="color:var(--mut);font-size:11px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(r.ua)}">${escHtml(r.ua || '—')}</td>
      </tr>`;
    }).join('');
  }
}

async function storage(force = false) {
  try {
    const btn = $('storageRefresh');
    if (force && btn) { btn.disabled = true; btn.textContent = 'Analyzing...'; }
    const d = await j(`/api/storage${force ? '?force=1' : ''}`);
    if (btn) { btn.disabled = false; btn.textContent = '↻ Analyze Storage'; }

    // Mounts
    const mounts = d.mounts || [];
    $('storageSummary').textContent = `${mounts.length} partition${mounts.length > 1 ? 's' : ''}`;

    // 1. Primary Mount KPI Card
    const rootMount = mounts.find(m => m.mount === '/') || mounts[0];
    if (rootMount) {
      const rPct = rootMount.pct || 0;
      $('storageRootPct').textContent = rPct.toFixed(1) + '%';
      $('storageRootFree').textContent = `${fmtBytes(rootMount.avail)} free`;
      $('storageRootUsed').textContent = `${fmtBytes(rootMount.used)} / ${fmtBytes(rootMount.total)}`;
      $('storageRootInodes').textContent = rootMount.inodesPct != null ? `${rootMount.inodesPct}%` : 'N/A';
      setBar($('storageRootBar'), rPct);
      const pill = $('storageRootPill');
      if (pill) {
        pill.className = `pill ${rPct >= 90 ? 'down' : (rPct >= 75 ? 'warn' : 'ok')}`;
        pill.textContent = rPct >= 90 ? 'Critical' : (rPct >= 75 ? 'Warning' : 'Healthy');
      }
    }

    // 2. Disk I/O card
    if (d.io) updateStorageIO(d.io);

    // 3. Caches Card
    const caches = d.caches || {};
    const aptBytes = caches.apt || 0;
    const jBytes = caches.journald || 0;
    const totalReclaimable = aptBytes + jBytes;
    $('storageReclaimable').textContent = fmtBytes(totalReclaimable);
    $('storageAptCache').textContent = aptBytes ? fmtBytes(aptBytes) : 'Clean';
    $('storageJournald').textContent = jBytes ? fmtBytes(jBytes) : '—';

    // 4. Large Logs Hotspots Card
    const logs = d.largeLogs || [];
    const totalLogBytes = logs.reduce((acc, l) => acc + (l.bytes || 0), 0);
    $('storageHotspotCount').textContent = `${logs.length} file${logs.length === 1 ? '' : 's'}`;
    $('storageHotspotTotal').textContent = fmtBytes(totalLogBytes);
    $('storageHotspotBar').style.width = Math.min(100, Math.max(10, (totalLogBytes / (100 * 1024 * 1024)) * 100)) + '%';

    // Mounts List
    if (!mounts.length) {
      $('mountsList').innerHTML = '<span style="color:var(--mut);font-size:12px">No partitions detected</span>';
    } else {
      $('mountsList').innerHTML = mounts.map(m => {
        const pct = m.pct || 0;
        const color = barColor(pct);
        const inodeAlert = m.inodesPct != null && m.inodesPct >= 80;
        return `<div class="worker-card" style="padding:10px 12px">
          <div class="worker-head">
            <div class="worker-title-box">
              <div class="worker-title" style="display:flex;align-items:center;gap:6px">
                <span>${m.mount}</span>
                <span style="font-size:11px;color:var(--mut);font-weight:400">(${m.fs})</span>
              </div>
              <div class="worker-meta" style="margin-top:3px">
                <strong>${fmtBytes(m.used)}</strong> / ${fmtBytes(m.total)} (${fmtBytes(m.avail)} free)
                ${m.inodesPct != null ? `<span style="margin-left:6px;opacity:0.8">· Inodes ${m.inodesPct}% ${inodeAlert ? '<span style="color:var(--bad);font-weight:600">⚠ High</span>' : ''}</span>` : ''}
              </div>
            </div>
            <span class="pill ${pct >= 90 ? 'down' : (pct >= 75 ? 'warn' : 'ok')}">${pct.toFixed(0)}%</span>
          </div>
          <div class="bar" style="margin:8px 0 2px"><i style="width:${Math.min(100, pct)}%;background-color:${color}"></i></div>
        </div>`;
      }).join('');
    }

    // Critical directories
    const dirs = d.dirs || [];
    const maxDirBytes = Math.max(...dirs.map(x => x.bytes), 1);
    if (!dirs.length) {
      $('storageDirsList').innerHTML = '<span style="color:var(--mut);font-size:12px">No directory data</span>';
    } else {
      $('storageDirsList').innerHTML = dirs.map(dir => {
        const ratio = (dir.bytes / maxDirBytes) * 100;
        return `<div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:12px;margin-bottom:3px">
            <code style="background:transparent;padding:0;color:var(--tx)">${dir.path}</code>
            <strong style="color:var(--tx)">${fmtBytes(dir.bytes)}</strong>
          </div>
          <div class="mini-bar" style="width:100%;height:4px"><i style="width:${Math.min(100, ratio)}%;background:var(--ac)"></i></div>
        </div>`;
      }).join('');
    }

    // Top projects
    $('storageScanRoot').textContent = d.scanRoot || 'Projects';
    const projs = d.projects || [];
    const maxProjBytes = Math.max(...projs.map(x => x.bytes), 1);
    if (!projs.length) {
      $('storageProjectsList').innerHTML = '<span style="color:var(--mut);font-size:12px">No projects scanned</span>';
    } else {
      $('storageProjectsList').innerHTML = projs.slice(0, 8).map(pr => {
        const ratio = (pr.bytes / maxProjBytes) * 100;
        return `<div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:12px;margin-bottom:3px">
            <span style="font-weight:500;color:var(--tx);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(pr.relPath)}">${escHtml(pr.name)}</span>
            <span style="color:var(--mut);font-size:11px">
              ${pr.logsBytes > 2 * 1024 * 1024 ? `<span style="color:var(--warn);font-weight:500">logs ${fmtBytes(pr.logsBytes)}</span> · ` : ''}
              <strong style="color:var(--tx)">${fmtBytes(pr.bytes)}</strong>
            </span>
          </div>
          <div class="mini-bar" style="width:100%;height:4px"><i style="width:${Math.min(100, ratio)}%;background:var(--ok)"></i></div>
        </div>`;
      }).join('');
    }

    // Large Log Hotspots
    if (!logs.length) {
      $('storageLogsList').innerHTML = '<span style="color:var(--mut);font-size:12px">No oversized logs detected (&gt; 2MB)</span>';
    } else {
      $('storageLogsList').innerHTML = logs.map(l => {
        const isBig = l.bytes > 10 * 1024 * 1024;
        return `<div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:12px;margin-bottom:3px">
            <span style="font-family:var(--font-mono);font-size:11px;color:var(--tx);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(l.path)}">${escHtml(l.path)}</span>
            <span style="color:${isBig ? 'var(--bad)' : 'var(--warn)'};font-weight:600;font-size:11px;margin-left:8px;flex-shrink:0">${fmtBytes(l.bytes)}</span>
          </div>
          <div class="mini-bar" style="width:100%;height:3px"><i style="width:${Math.min(100, (l.bytes / (20 * 1024 * 1024)) * 100)}%;background:${isBig ? 'var(--bad)' : 'var(--warn)'}"></i></div>
        </div>`;
      }).join('');
    }
  } catch (e) {
    $('mountsList').innerHTML = '<span style="color:var(--bad);font-size:12px">Failed loading storage breakdown</span>';
  }
}

async function svc() {
  try {
    const d = await j('/api/services');
    const upCount = d.services.filter(s => s.active).length;
    $('svcSummary').innerHTML = `<strong>${upCount}/${d.services.length}</strong> active`;
    $('svc').innerHTML = d.services.map(s => `
      <div class="svc-item">
        <span class="svc-name" title="${s.name}">${s.name}</span>
        <span class="pill ${s.active ? 'ok' : 'down'}">${s.active ? '● Active' : '○ ' + s.status}</span>
      </div>
    `).join('');
  } catch (e) {}
}

function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }

// Re-apply chart colors when the theme is toggled.
document.addEventListener('themechange', () => {
  if (!chart) return;
  const o = chart.options;
  o.plugins.legend.labels.color = cssVar('--chart-tx');
  Object.assign(o.plugins.tooltip, { backgroundColor: cssVar('--bg-elev'), titleColor: cssVar('--tx'), bodyColor: cssVar('--soft-tx'), borderColor: cssVar('--border-light') });
  for (const a of ['x', 'y']) { o.scales[a].ticks.color = cssVar('--chart-tick'); o.scales[a].grid.color = cssVar('--chart-grid'); }
  chart.update();
});

let histTimes = [];
const HIST_FETCH = 25920; // seluruh riwayat server; tab 15m..24h = lebar jendela yang terlihat, sisanya bisa digeser
let histTotal = 0;
function histVisible() { return Math.min(histTotal, histLimit); }
function histPx() { return $('histScroll').clientWidth / Math.max(1, histVisible()); }
// Scroll virtual: canvas hanya selebar layar; scrollbar menggeser jendela data (min/max sumbu x). Tidak ada canvas raksasa.
function applyHistWindow() {
  if (!chart || !histTotal) return;
  const sc = $('histScroll');
  const visible = histVisible();
  const start = Math.max(0, Math.min(histTotal - visible, Math.round(sc.scrollLeft / histPx())));
  chart.options.scales.x.min = start;
  chart.options.scales.x.max = start + visible - 1;
  chart.options.scales.x.ticks.maxTicksLimit = Math.max(6, Math.round(sc.clientWidth / 110));
  chart.update('none');
}
let histScrollRaf = 0;
$('histScroll').addEventListener('scroll', () => {
  if (histScrollRaf) return;
  histScrollRaf = requestAnimationFrame(() => { histScrollRaf = 0; applyHistWindow(); });
});
window.addEventListener('resize', () => { sizeHistBox(); applyHistWindow(); });
function sizeHistBox() {
  const sc = $('histScroll');
  $('histSpacer').style.width = `${histTotal * histPx()}px`; // dulu: scrollbar bisa muncul dan mengubah clientHeight
  $('histBox').style.width = `${sc.clientWidth}px`;
  $('histBox').style.height = `${sc.clientHeight}px`;
}
async function hist() {
  try {
    const d = await j(`/api/history?limit=${HIST_FETCH}`);
    histTimes = d.points.map(p => p.t);
    // Satu formatter untuk ~26 ribu titik: toLocaleTimeString per titik memblokir main thread berdetik-detik (scroll macet di HP).
    const timeFmt = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const labels = d.points.map(p => timeFmt.format(p.t));
    const datasets = [
      {
        label: 'CPU (prosesor) %',
        data: d.points.map(p => p.cpu),
        borderColor: '#3b82f6',
        backgroundColor: 'rgba(59, 130, 246, 0.12)',
        fill: true,
        borderWidth: 1.8,
        pointRadius: 0,
        tension: 0.3
      },
      {
        label: 'RAM terpakai %',
        data: d.points.map(p => p.mem),
        borderColor: '#10b981',
        backgroundColor: 'rgba(16, 185, 129, 0.08)',
        fill: true,
        borderWidth: 1.8,
        pointRadius: 0,
        tension: 0.3
      },
      {
        label: 'Beban CPU 1 mnt (x10)',
        data: d.points.map(p => +(p.l1 * 10).toFixed(1)),
        borderColor: '#f59e0b',
        borderWidth: 1.5,
        pointRadius: 0,
        tension: 0.3,
        borderDash: [4, 4]
      }
    ];

    const sc = $('histScroll');
    histTotal = d.points.length;
    const stickRight = sc.scrollLeft + sc.clientWidth >= sc.scrollWidth - 8;
    sizeHistBox();
    const xTicks = Math.max(6, Math.round(sc.clientWidth / 110));
    if (!chart) {
      chart = new Chart($('hist'), {
        type: 'line',
        data: { labels, datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          interaction: { mode: 'index', intersect: false },
          onClick: (_e, _el, ch) => {
            const a = ch.tooltip && ch.tooltip.dataPoints && ch.tooltip.dataPoints[0];
            if (a) showHistTop(histTimes[a.dataIndex], ch.data.labels[a.dataIndex]);
          },
          onHover: (e, _el, ch) => { e.native.target.style.cursor = 'pointer'; },
          plugins: {
            legend: { display: false, labels: { color: cssVar('--chart-tx') } }, // legenda HTML di #histLegend agar tidak ikut tergeser
            tooltip: {
              backgroundColor: cssVar('--bg-elev'),
              titleColor: cssVar('--tx'),
              bodyColor: cssVar('--soft-tx'),
              borderColor: cssVar('--border-light'),
              borderWidth: 1,
              callbacks: {
                footer: () => ['Beban CPU = jumlah proses yang dikerjakan/antre', 'di core CPU (angka chart = nilai x10).', 'Nilai sama dengan jumlah core = penuh.']
              }
            }
          },
          scales: {
            x: {
              ticks: { color: cssVar('--chart-tick'), maxTicksLimit: xTicks, font: { size: 11 } },
              grid: { color: cssVar('--chart-grid') }
            },
            y: {
              min: 0,
              max: 100,
              ticks: { color: cssVar('--chart-tick'), stepSize: 25, callback: v => v + '%', font: { size: 11 } },
              grid: { color: cssVar('--chart-grid') }
            }
          }
        }
      });
      renderHistLegend();
    } else {
      // dataset diganti tiap refresh: pertahankan dataset yang sedang disembunyikan lewat legenda
      const hidden = chart.data.datasets.map((_, i) => !chart.isDatasetVisible(i));
      chart.data.labels = labels;
      chart.data.datasets = datasets;
      hidden.forEach((h, i) => { if (h) chart.setDatasetVisibility(i, false); });
      chart.update();
    }
    if (stickRight) sc.scrollLeft = sc.scrollWidth;
    applyHistWindow();
  } catch (e) {}
}

function renderHistLegend() {
  $('histLegend').innerHTML = chart.data.datasets.map((ds, i) => `<button type="button" data-ds="${i}" style="--c:${ds.borderColor}"><i></i>${escHtml(ds.label)}</button>`).join('');
}
$('histLegend').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ds]');
  if (!b || !chart) return;
  const i = parseInt(b.dataset.ds, 10);
  chart.setDatasetVisibility(i, !chart.isDatasetVisible(i));
  b.classList.toggle('off', !chart.isDatasetVisible(i));
  chart.update();
});

// UI Events
if ($('trafficRefresh')) $('trafficRefresh').addEventListener('click', () => traffic(true));
if ($('trafficConnSearch')) $('trafficConnSearch').addEventListener('input', renderTraffic);
if ($('trafficReqSearch')) $('trafficReqSearch').addEventListener('input', renderTraffic);
if ($('trafficIpSearch')) $('trafficIpSearch').addEventListener('input', renderTraffic);
if ($('trafficIpTabs')) {
  $('trafficIpTabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    $('trafficIpTabs').querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    trafficIpFilter = tab.dataset.vf || 'all';
    renderTraffic();
  });
}
if ($('trafficReqTabs')) {
  $('trafficReqTabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    $('trafficReqTabs').querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    trafficReqFilter = tab.dataset.af || 'all';
    renderTraffic();
  });
}
$('procSearch').addEventListener('input', renderProcs);
if ($('procMinCpu')) $('procMinCpu').addEventListener('input', renderProcs);
if ($('procRefresh')) $('procRefresh').addEventListener('click', procs);
if ($('mysqlQueryRefresh')) $('mysqlQueryRefresh').addEventListener('click', mysqlQueries);
if ($('mysqlQuerySearch')) $('mysqlQuerySearch').addEventListener('input', renderMysqlQueries);
if ($('mysqlShowSleep')) $('mysqlShowSleep').addEventListener('change', renderMysqlQueries);
if ($('mysqlQueries')) {
  $('mysqlQueries').addEventListener('click', (e) => {
    const kill = e.target.closest('[data-mysql-kill]');
    if (kill) return killMysqlQuery(parseInt(kill.dataset.mysqlKill, 10));
    const cell = e.target.closest('[data-mysql-query]');
    if (!cell) return;
    const r = rawMysqlQueries.find(x => x.id === parseInt(cell.dataset.mysqlQuery, 10));
    if (r) openModalText(`MySQL query · ID ${r.id} · ${r.user}@${r.db || '-'} · ${fmtProcDuration(r.time)}`, r.info);
  });
}
if ($('spikeDrawer')) {
  const closeSpikeDrawer = () => $('spikeDrawer').classList.remove('open');
  $('spikeDrawer').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) return closeSpikeDrawer();
    const act = e.target.closest('[data-spike-status]');
    if (act) return updateSpikeStatus(act.dataset.spikeId, act.dataset.spikeStatus);
    const tab = e.target.closest('[data-spike-tab]');
    if (tab) { spikeDrawerTab = tab.dataset.spikeTab; return renderSpikeDrawer(); }
    const cell = e.target.closest('.sql-cell');
    if (cell) cell.classList.toggle('open');
  });
  $('spikeDrawerClose').addEventListener('click', closeSpikeDrawer);
  $('spikeDrawerCopy').addEventListener('click', async () => {
    const s = rawSpikes.find((x) => x.id === spikeDrawerId);
    if (!s) return;
    try { await navigator.clipboard.writeText(spikeRawText(s)); $('spikeDrawerCopy').textContent = 'Copied'; } catch { $('spikeDrawerCopy').textContent = 'Gagal'; }
    setTimeout(() => { $('spikeDrawerCopy').textContent = 'Copy'; }, 1500);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('spikeDrawer').classList.contains('open')) closeSpikeDrawer(); });
}

if ($('procSpikeHideSelf')) {
  $('procSpikeHideSelf').checked = hideSelfSpikes;
  $('procSpikeHideSelf').addEventListener('change', (e) => {
    hideSelfSpikes = e.target.checked;
    try { localStorage.setItem('hideSelfSpikes', hideSelfSpikes ? '1' : '0'); } catch {}
    renderProcSummary();
    renderProcessSpikes();
  });
}
if ($('procSpikeList')) {
  $('procSpikeList').addEventListener('click', (e) => {
    const act = e.target.closest('[data-spike-status]');
    if (act) return updateSpikeStatus(act.dataset.spikeId, act.dataset.spikeStatus);
    const btn = e.target.closest('[data-spike-index]');
    if (btn) showSpikeDetail(parseInt(btn.dataset.spikeIndex, 10));
  });
}

$('sortTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  document.querySelectorAll('#sortTabs .tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  procSort = btn.dataset.sort;
  renderProcs();
});

$('histTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  document.querySelectorAll('#histTabs .tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  histLimit = parseInt(btn.dataset.limit, 10);
  const sc = $('histScroll');
  sizeHistBox();
  sc.scrollLeft = sc.scrollWidth;
  applyHistWindow();
});

let rawGitProjects = [];
let scanRootDir = '';

function fmtDateTime(ts) {
  if (!ts) return 'Never';
  const d = new Date(ts);
  return d.toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function updateBatchButton() {
  const checked = document.querySelectorAll('.git-check:checked');
  const count = checked.length;
  const countEl = $('gitSelectedCount'); // tidak ada selagi batch berjalan (tombol menampilkan progress)
  if (countEl) countEl.textContent = count;
  $('gitBatchPull').style.display = count > 0 ? 'inline-flex' : 'none';

  document.querySelectorAll('.git-item').forEach(item => {
    const chk = item.querySelector('.repo-check');
    if (chk && chk.checked) {
      item.classList.add('selected');
    } else {
      item.classList.remove('selected');
    }
  });
}

// Kategori yang ditutup (disimpan per browser). '' = "Tanpa kategori".
let gitCollapsed = new Set();
try { gitCollapsed = new Set(JSON.parse(localStorage.getItem('gitCollapsed') || '[]')); } catch {}
const gitSaveCollapsed = () => { try { localStorage.setItem('gitCollapsed', JSON.stringify([...gitCollapsed])); } catch {} };

// Filter project = git remote: semua folder (dev, prod, dst.) yang di-clone dari repo yang sama.
const gitRemoteName = r => r.split('/').pop() || r;
function fillGitProjFilter() {
  const sel = $('gitProjFilter');
  let keep = sel.value;
  if (!sel.dataset.init) { try { keep = localStorage.getItem('gitProjFilter') || ''; } catch {} sel.dataset.init = '1'; }
  const count = {};
  rawGitProjects.forEach(r => { if (r.remote) count[r.remote] = (count[r.remote] || 0) + 1; });
  const remotes = Object.keys(count).sort((a, b) => gitRemoteName(a).localeCompare(gitRemoteName(b)));
  sel.innerHTML = '<option value="">Semua project</option>' + remotes.map(r => `<option value="${escHtml(r)}" title="${escHtml(r)}">${escHtml(gitRemoteName(r))} (${count[r]})</option>`).join('');
  sel.value = count[keep] ? keep : '';
}

function renderGitProjects() {
  // Gambar ulang tidak boleh menghilangkan centang dan menu yang sedang terbuka.
  const checked = new Set([...document.querySelectorAll('#gitList .repo-check:checked')].map(c => c.dataset.rel));
  const openMenu = document.querySelector('#gitList .pull-menu.open');
  const openRel = openMenu && openMenu.parentElement.querySelector('.btn-pull').dataset.rel;
  const q = ($('gitSearch').value || '').trim().toLowerCase();
  const rf = $('gitProjFilter').value;
  const filtered = rawGitProjects.filter(r => (!rf || r.remote === rf) && (
    !q ||
    r.name.toLowerCase().includes(q) ||
    r.group.toLowerCase().includes(q) ||
    (r.category || '').toLowerCase().includes(q) ||
    (r.remote || '').toLowerCase().includes(q) ||
    r.branch.toLowerCase().includes(q) ||
    r.hash.toLowerCase().includes(q) ||
    r.message.toLowerCase().includes(q)
  ));

  $('gitCount').textContent = filtered.length;
  if (!filtered.length) {
    $('gitList').innerHTML = `<span style="color:var(--mut);font-size:12px">${rawGitProjects.length ? 'No repositories match filter' : 'No git repositories found'}</span>`;
    updateBatchButton();
    return;
  }

  // Grup: 'project' = per git remote (semua folder dari repo yang sama), 'category' = per kategori.
  const byProject = $('gitGroup').value === 'project';
  const groups = {};
  for (const item of filtered) {
    // prefix 'p:' supaya status collapse per mode tidak tercampur
    const g = byProject ? 'p:' + (item.remote || '') : (item.category || '');
    if (!groups[g]) groups[g] = [];
    groups[g].push(item);
  }
  const isNone = k => k === '' || k === 'p:';
  const labelOf = k => byProject ? (k === 'p:' ? 'Tanpa remote' : gitRemoteName(k.slice(2))) : (k ? k.toUpperCase() : 'Tanpa kategori');
  // A-Z, grup "Tanpa ..." selalu terakhir
  const cats = Object.keys(groups).sort((a, b) => isNone(a) - isNone(b) || labelOf(a).localeCompare(labelOf(b)));

  $('gitList').innerHTML = cats.map(cat => {
    const items = groups[cat];
    const open = !!q || !gitCollapsed.has(cat); // saat mencari, grup yang cocok selalu terbuka
    const label = labelOf(cat);
    return `
      <div class="git-group${open ? '' : ' collapsed'}" data-grp="${escHtml(cat)}">
        <div class="git-group-head">
          <span class="git-group-title">
            <input type="checkbox" class="git-check group-check" title="Select all in ${escHtml(label)}" />
            <button type="button" class="git-cat-toggle" data-cat-toggle="${escHtml(cat)}" aria-expanded="${open}"${byProject && !isNone(cat) ? ` title="${escHtml(cat.slice(2))}"` : ''}>${escHtml(label)}</button>
          </span>
          <span class="badge"><strong>${items.length}</strong> repos</span>
        </div>
        <div class="git-group-items">
          ${items.map(r => `
            <div class="git-item" id="item-${r.relPath.replace(/[^a-zA-Z0-9_-]/g, '_')}">
              <input type="checkbox" class="git-check repo-check" data-rel="${escHtml(r.relPath)}" />
              <div class="git-info">
                <div class="git-name" title="${escHtml(r.name)}">${escHtml(r.name)}</div>
                <div class="git-tags">
                  ${projTypePill(r)}
                  <span class="pill ok">${escHtml(r.branch)}</span>
                  ${r.category ? `<span class="pill">${escHtml(r.category.toUpperCase())}</span>` : ''}
                  ${r.dirty ? '<span class="pill down">modified</span>' : ''}
                </div>
                <div class="git-meta"><code>${escHtml(r.hash)}</code> · ${escHtml(r.time)} · ${escHtml(r.message)}</div>
                <div class="git-last-pull">Last Update: <strong>${fmtDateTime(r.lastPull)}</strong></div>
              </div>
              <div class="pull-split">
                <button class="btn-pull" data-rel="${escHtml(r.relPath)}" title="git pull + migrate + optimize:clear">↻ Update</button>
                <button class="btn-pull-more" data-rel="${escHtml(r.relPath)}" title="More actions">▾</button>
                <div class="pull-menu">
                  ${r.isDev ? `<button class="act-dbsync" data-rel="${escHtml(r.relPath)}">Sync DB dari Project Lain…</button>` : ''}
                  ${r.broken ? '' : `<button class="act-branch" data-rel="${escHtml(r.relPath)}">Ganti Branch…</button>`}
                  <button class="act-seed" data-rel="${escHtml(r.relPath)}">Run Seeder…</button>
                  <button class="act-env" data-rel="${escHtml(r.relPath)}">Edit .env…</button>
                  <button class="act-composer" data-rel="${escHtml(r.relPath)}">Composer Update</button>
                  <button class="act-rename" data-mode="dir" data-rel="${escHtml(r.relPath)}">Rename Folder…</button>
                  <button class="act-rename" data-mode="db" data-rel="${escHtml(r.relPath)}">Rename Database…</button>
                  <button class="act-cat" data-rel="${escHtml(r.relPath)}" data-cat="${escHtml(r.categoryAuto ? '' : r.category)}">Ubah Kategori…</button>
                  <button class="act-term" data-rel="${escHtml(r.relPath)}">Terminal…</button>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }).join('');

  $('gitList').querySelectorAll('.git-item').forEach(el => {
    const c = el.querySelector('.repo-check');
    c.checked = checked.has(c.dataset.rel);
    if (c.dataset.rel === openRel) el.querySelector('.pull-menu').classList.add('open');
  });
  $('gitList').querySelectorAll('.git-group').forEach(g => {
    g.querySelector('.group-check').checked = [...g.querySelectorAll('.repo-check')].every(c => c.checked);
  });
  updateBatchButton();
  applyGitJobs();
}

function gitSkeletonHtml() {
  const item = `<div class="git-skel-item"><span class="skel box"></span><div class="col"><span class="skel t"></span><div class="tags"><span class="skel"></span><span class="skel"></span><span class="skel"></span></div><span class="skel m"></span></div><span class="skel btn-sk"></span></div>`;
  const group = `<div class="git-group"><div class="git-group-head"><div class="git-group-title"><span class="skel"></span></div><span class="skel r"></span></div><div class="git-group-items">${item.repeat(3)}</div></div>`;
  return `<div class="git-skel" aria-busy="true" aria-label="Scanning repositories">${group}<div class="git-skel-note"><span class="dots"><i></i><i></i><i></i></span>Scanning for git repositories…</div></div>`;
}

let gitPollTimer = null, gitPollTries = 0, gitLoadRetries = 0;
let gitSig = ''; // data yang sedang tampil; '' = belum ada daftar (skeleton/error)
async function gitProjects(fresh = false) {
  const list = $('gitList'), btn = $('gitRefresh');
  let scanning = false;
  clearTimeout(gitPollTimer);
  if (btn) btn.classList.add('is-loading'); // satu-satunya tanda scan; daftar lama tetap tampil dan bisa dipakai
  if (!gitSig) list.innerHTML = gitSkeletonHtml();
  try {
    const d = await j('/api/git/projects' + (fresh ? '?fresh=1' : ''));
    // Server masih scan di belakang -> ambil ulang tiap 1 dtk (maks 30x) sampai selesai.
    clearTimeout(gitPollTimer);
    scanning = !!d.refreshing && gitPollTries++ < 30 && currentView() === 'git';
    if (scanning) gitPollTimer = setTimeout(() => { if (currentView() === 'git') gitProjects(); else if (btn) btn.classList.remove('is-loading'); }, 1000);
    else gitPollTries = 0;
    gitLoadRetries = 0;
    // Data sama: jangan gambar ulang (penyebab daftar berkedip tiap detik selama scan).
    const sig = JSON.stringify([d.projects, d.scanRoot]);
    if (sig === gitSig) return;
    rawGitProjects = d.projects || [];
    scanRootDir = d.scanRoot || '';
    fillGitProjFilter();
    renderGitProjects();
    gitSig = sig;
  } catch (e) {
    // Server bisa sedang restart (mis. setelah update diri sendiri): coba lagi otomatis, jangan berhenti di error.
    const retry = gitLoadRetries++ < 8 && currentView() === 'git';
    console.error('[git] gagal memuat/menggambar daftar', e);
    if (!gitSig) $('gitList').innerHTML = `<span style="color:var(--bad);font-size:12px">Failed loading git projects: ${escHtml(String((e && e.message) || e))}${retry ? ' — mencoba lagi…' : ''}</span>`;
    if (retry) setTimeout(() => { if (currentView() === 'git') gitProjects(); }, 2500);
  } finally {
    if (btn && !scanning) btn.classList.remove('is-loading');
  }
}

// ---- Update berjalan sebagai job di server (antrian); browser hanya membaca statusnya. ----
const GIT_OUTLINE_MS = 5000;
let gitOutlineTimer = null;
let gitJobsState = {};       // relPath -> job (ringkas, tanpa output)
const gitJobWaiters = new Map(); // relPath -> [resolve]
let gitJobsTimer = null;
const gitCardId = (rel) => 'item-' + rel.replace(/[^a-zA-Z0-9_-]/g, '_');
const gitJobActive = (j) => j && (j.state === 'queued' || j.state === 'running');

function applyGitJobs() {
  for (const rel of Object.keys(gitJobsState)) {
    const job = gitJobsState[rel];
    const card = document.getElementById(gitCardId(rel));
    if (!card) continue;
    const btn = card.querySelector('.btn-pull');
    const info = card.querySelector('.git-info');
    let prog = card.querySelector('.git-prog');
    if (!prog && info) { prog = document.createElement('div'); prog.className = 'git-prog'; info.appendChild(prog); }
    const active = gitJobActive(job);
    card.classList.toggle('pulling', active);
    // Outline hijau/merah hanya sebentar setelah selesai; setelah itu kartu kembali normal (teks log tetap ada).
    const recent = !active && job.endedAt && Date.now() - job.endedAt < GIT_OUTLINE_MS;
    if (recent) gitOutlineTimer = gitOutlineTimer || setTimeout(() => { gitOutlineTimer = null; applyGitJobs(); }, GIT_OUTLINE_MS + 100);
    card.classList.toggle('pull-ok', !!recent && job.state === 'done');
    card.classList.toggle('pull-err', !!recent && job.state === 'error');
    if (btn) {
      btn.disabled = active;
      btn.textContent = job.state === 'queued' ? 'Antri…' : job.state === 'running' ? (job.kind === 'dbsync' ? 'Syncing…' : 'Updating…') : '↻ Update';
    }
    if (!prog) continue;
    if (active) {
      prog.className = 'git-prog active';
      prog.innerHTML = `<div class="git-prog-bar"><i style="width:${Math.max(4, job.pct)}%"></i></div><div class="git-prog-txt">${job.kind === 'dbsync' ? 'Sync DB · ' : ''}${job.state === 'queued' ? 'Menunggu antrian' : escHtml(job.phase)} · ${job.pct}%</div>`;
    } else {
      const ago = job.endedAt ? Math.max(0, Math.round((Date.now() - job.endedAt) / 1000)) : 0;
      const agoTxt = ago < 60 ? `${ago} dtk lalu` : `${Math.round(ago / 60)} mnt lalu`;
      prog.className = 'git-prog ' + (job.state === 'done' ? 'ok' : 'err');
      prog.innerHTML = `<span class="git-prog-txt">${job.kind === 'dbsync' ? 'Sync DB' : 'Update'} ${job.state === 'done' ? '✓ selesai' : '✕ gagal'} · ${agoTxt} · <a href="#" class="git-job-log" data-rel="${escHtml(rel)}">lihat log</a></span>`;
    }
  }
}

async function gitJobsPoll() {
  clearTimeout(gitJobsTimer);
  let d;
  try { d = await j('/api/git/jobs'); } catch { d = null; }
  if (d) {
    gitJobsState = {};
    (d.jobs || []).forEach(x => { gitJobsState[x.rel] = x; });
    applyGitJobs();
    for (const [rel, list] of gitJobWaiters) {
      const job = gitJobsState[rel];
      // Job hilang dari server = server restart (mis. update diri sendiri); jangan menunggu selamanya.
      if (!job || !gitJobActive(job)) { gitJobWaiters.delete(rel); list.forEach(f => f(job || null)); }
    }
  }
  const anyActive = Object.values(gitJobsState).some(gitJobActive);
  // Terus polling selama ada job aktif dan (kita di halaman Git atau ada yang menunggu hasilnya).
  if ((anyActive && (currentView() === 'git' || gitJobWaiters.size)) || (!d && gitJobWaiters.size)) gitJobsTimer = setTimeout(gitJobsPoll, 1000);
}

// Kirim aksi async ke server, tunggu job-nya selesai (poll), kembalikan { ok, output }.
async function runGitJob(url, relPath, extra, onAccepted) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relPath, ...extra, async: true })
  });
  if (res.status === 401) { location.href = '/login'; throw new Error('unauthorized'); }
  let d;
  try { d = await res.json(); }
  catch { throw new Error(`Server returned a non-JSON response (HTTP ${res.status}). If you updated the monitor itself it may be restarting — reload in a few seconds.`); }
  if (!d.job) throw new Error(d.error || `HTTP ${res.status}`);
  gitJobsState[relPath] = d.job;
  applyGitJobs();
  if (onAccepted) onAccepted(d.job);
  const done = new Promise(r => { gitJobWaiters.set(relPath, [...(gitJobWaiters.get(relPath) || []), r]); });
  gitJobsPoll();
  await done;
  let full = null;
  try { full = (await j('/api/git/jobs?rel=' + encodeURIComponent(relPath))).job || null; } catch {}
  if (!full) return { relPath, ok: true, output: 'Status job hilang (server restart saat proses berjalan, mis. update diri sendiri). Cek hasilnya di daftar repo.' };
  return { relPath, ok: !!full.ok, output: full.output || full.error || 'Done' };
}

async function doPull(relPath) {
  try { return await runGitJob('/api/git/pull', relPath); }
  catch (err) { return { relPath, ok: false, output: err.message }; }
}

async function doBatchPull() {
  const checked = Array.from(document.querySelectorAll('.repo-check:checked'));
  if (!checked.length) return;

  const batchBtn = $('gitBatchPull');
  batchBtn.disabled = true;
  batchBtn.textContent = 'Updating Batch...';

  let finished = 0;
  const results = await Promise.all(checked.map(async (chk) => {
    const r = await doPull(chk.dataset.rel); // semua masuk antrian server, dijalankan satu per satu
    batchBtn.textContent = `Updating (${++finished}/${checked.length})...`;
    return r;
  }));

  batchBtn.disabled = false;
  // textContent selama proses menghapus span #gitSelectedCount; kembalikan, updateBatchButton() menulis ke sana.
  batchBtn.innerHTML = `↻ Update Selected (<span id="gitSelectedCount">${checked.length}</span>)`;

  // Display summary in modal
  const okCount = results.filter(r => r.ok).length;
  $('gitModalTitle').textContent = `Batch Update Completed: ${okCount}/${results.length} Succeeded`;
  $('gitModalBody').textContent = results.map(r => `[${r.ok ? 'OK' : 'ERR'}] ${r.relPath}\n${r.output}\n${'='.repeat(40)}`).join('\n\n');
  $('gitModalBody').className = 'modal-body ' + (okCount === results.length ? 'ok' : 'err');
  $('gitModal').classList.add('open');

  document.querySelectorAll('.git-check:checked').forEach(c => { c.checked = false; }); // jangan sampai ter-update dua kali
  updateBatchButton();
  gitProjects();
}

function humanCron(expr) {
  const e = (expr || '').trim();
  if (e === '* * * * *') return 'Setiap menit';
  if (e === '*/2 * * * *') return 'Setiap 2 menit';
  if (e === '*/5 * * * *') return 'Setiap 5 menit';
  if (e === '*/10 * * * *') return 'Setiap 10 menit';
  if (e === '*/15 * * * *') return 'Setiap 15 menit';
  if (e === '*/30 * * * *') return 'Setiap 30 menit';
  if (e === '0 * * * *' || e === '@hourly') return 'Setiap jam (menit 00)';
  if (e === '0 0 * * *' || e === '@daily') return 'Setiap hari jam 00:00';
  if (e === '0 0 * * 0' || e === '@weekly') return 'Setiap Minggu jam 00:00';
  if (e === '0 0 1 * *' || e === '@monthly') return 'Setiap tanggal 1 jam 00:00';

  const m = e.match(/^(\d+|\*|\*\/\d+)\s+(\d+|\*|\*\/\d+)\s+(\*|\d+)\s+(\*|\d+)\s+(\*|\d+)$/);
  if (m) {
    const [, min, hr, dom, mon, dow] = m;
    if (dom === '*' && mon === '*' && dow === '*') {
      if (!isNaN(min) && !isNaN(hr)) return `Setiap hari jam ${hr.padStart(2, '0')}:${min.padStart(2, '0')}`;
      if (min.startsWith('*/') && hr === '*') return `Setiap ${min.slice(2)} menit`;
    }
  }
  return e;
}

let activeEditCron = null;

function openEditCron(user, schedule, cmd, source) {
  activeEditCron = { user, schedule, cmd, source };
  $('cronModalTitle').textContent = `Edit Cron (${user})`;
  $('cronEditCmd').textContent = cmd;

  const preset = $('cronPreset');
  const found = Array.from(preset.options).some(o => o.value === schedule);
  if (found) {
    preset.value = schedule;
    $('cronCustomWrap').style.display = 'none';
  } else {
    preset.value = 'custom';
    $('cronCustom').value = schedule;
    $('cronCustomWrap').style.display = 'block';
  }
  updateCronPreview();
  $('cronModal').classList.add('open');
}

function updateCronPreview() {
  const p = $('cronPreset').value;
  const expr = p === 'custom' ? $('cronCustom').value.trim() : p;
  $('cronLivePreview').textContent = `${expr} (${humanCron(expr)})`;
}

$('cronPreset').addEventListener('change', () => {
  $('cronCustomWrap').style.display = $('cronPreset').value === 'custom' ? 'block' : 'none';
  updateCronPreview();
});
$('cronCustom').addEventListener('input', updateCronPreview);
$('cronModalClose').addEventListener('click', () => $('cronModal').classList.remove('open'));
$('cronModalCancel').addEventListener('click', () => $('cronModal').classList.remove('open'));

$('cronModalSave').addEventListener('click', async () => {
  if (!activeEditCron) return;
  const p = $('cronPreset').value;
  const newSched = p === 'custom' ? $('cronCustom').value.trim() : p;
  if (!newSched) return alert('Schedule tidak boleh kosong');

  const btn = $('cronModalSave');
  btn.disabled = true;
  btn.textContent = 'Menyimpan...';

  try {
    const res = await fetch('/api/workers/cron', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user: activeEditCron.user,
        oldSchedule: activeEditCron.schedule,
        newSchedule: newSched,
        cmd: activeEditCron.cmd,
        source: activeEditCron.source
      })
    });
    const d = await res.json();
    if (!d.ok) throw new Error(d.error || 'Gagal mengubah cron');
    $('cronModal').classList.remove('open');
    workers();
  } catch (err) {
    alert('Error: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Simpan Schedule';
  }
});
let workerFilter = 'all';

function renderSupervisorList() {
  const q = ($('workerSearch').value || '').trim().toLowerCase();
  const filtered = rawSupProcs.filter(p => {
    const ok = /RUNNING/i.test(p.state);
    if (workerFilter === 'running' && !ok) return false;
    if (workerFilter === 'down' && ok) return false;
    if (!q) return true;
    return (p.name || '').toLowerCase().includes(q) || (p.detail || '').toLowerCase().includes(q);
  });

  $('supCount').textContent = `${filtered.length}/${rawSupProcs.length}`;
  if (!filtered.length) {
    $('supList').innerHTML = `<span style="color:var(--mut);font-size:12px">${rawSupProcs.length ? 'No workers match filter' : 'No supervisor workers found'}</span>`;
    return;
  }

  $('supList').innerHTML = filtered.map(p => {
    const ok = /RUNNING/i.test(p.state);
    const esc = (p.name || '').replace(/"/g, '&quot;');
    
    // Clean name if formatted group:name
    let displayName = p.name;
    const parts = p.name.split(':');
    if (parts.length === 2 && parts[0] === parts[1]) {
      displayName = parts[0];
    }

    // Parse detail: pid X, uptime Y
    let pid = null;
    let uptime = null;
    if (p.detail) {
      const pm = p.detail.match(/pid\s+(\d+)/i);
      if (pm) pid = pm[1];
      const um = p.detail.match(/uptime\s+([^\,]+)/i);
      if (um) uptime = um[1].trim();
    }

    return `<div class="worker-card ${!ok ? 'is-down' : ''}">
      <div class="worker-head">
        <div class="worker-title-box">
          <div class="worker-title" title="${esc}">${displayName}</div>
          <div class="worker-meta">
            ${pid ? `<code>PID ${pid}</code>` : ''}
            ${uptime ? `<span>up ${uptime}</span>` : ''}
            ${!pid && !uptime && p.detail ? `<span>${p.detail.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span>` : ''}
          </div>
        </div>
        <span class="pill ${ok ? 'ok' : 'down'}">${p.state || 'UNKNOWN'}</span>
      </div>
      <div class="worker-actions">
        ${p.logfile ? `<button class="btn-sm" data-log="${p.logfile.replace(/"/g, '&quot;')}">Log</button>` : ''}
        <button class="btn-sm ok" data-sup="restart" data-name="${esc}">Restart</button>
        ${ok
          ? `<button class="btn-sm danger" data-sup="stop" data-name="${esc}">Stop</button>`
          : `<button class="btn-sm ok" data-sup="start" data-name="${esc}">Start</button>`
        }
      </div>
    </div>`;
  }).join('');
}

async function workers() {
  try {
    const d = await j('/api/workers');
    const sup = d.supervisor || { available: false, procs: [] };
    const cron = d.cron || { jobs: [], schedProcs: [] };
    const logs = d.laravelLogs || [];

    rawSupProcs = sup.procs || [];
    const running = rawSupProcs.filter(p => /RUNNING/i.test(p.state)).length;
    $('workerBadge').innerHTML = sup.available
      ? `<strong>${running}/${rawSupProcs.length}</strong> running`
      : `<strong>no supervisor</strong>`;

    renderSupervisorList();

    // Cron jobs
    if (!cron.jobs.length) {
      $('cronList').innerHTML = '<tr><td colspan="5" style="color:var(--mut)">No cron jobs found</td></tr>';
    } else {
      $('cronList').innerHTML = cron.jobs.map(c => {
        const tr = humanCron(c.schedule);
        const escUser = (c.user || '').replace(/"/g, '&quot;');
        const escSched = (c.schedule || '').replace(/"/g, '&quot;');
        const escCmd = (c.cmd || '').replace(/"/g, '&quot;');
        const escSrc = (c.source || '').replace(/"/g, '&quot;');
        const isSystem = (c.source || '').startsWith('system:');
        return `<tr>
          <td><strong>${c.user}</strong>${isSystem ? `<div style="font-size:10px;color:var(--mut)">${c.source}</div>` : ''}</td>
          <td><code>${c.schedule}</code></td>
          <td style="color:var(--ac);font-weight:500">${tr}</td>
          <td><code class="cmd-code" title="${escCmd}">${c.cmd.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code></td>
          <td style="text-align:right;white-space:nowrap">
            ${schedDir(c.cmd) ? `<button class="btn-sm" data-sched-tasks="${schedDir(c.cmd).replace(/"/g, '&quot;')}" title="Lihat task yang dijalankan schedule:run">☰ Tasks</button> ` : ''}
            ${isSystem
              ? `<span style="font-size:11px;color:var(--mut)" title="System cron hanya bisa diedit via SSH sebagai root">🔒 system</span>`
              : `<button class="btn-sm" data-edit-cron="1" data-user="${escUser}" data-sched="${escSched}" data-cmd="${escCmd}" data-source="${escSrc}">✎ Edit</button>`}
          </td>
        </tr>`;
      }).join('');
    }

    // Laravel logs select
    const sel = $('laravelLogSelect');
    const cur = sel.value;
    sel.innerHTML = '<option value="">Pilih file log...</option>' + logs.map(f => `<option value="${f}">${f}</option>`).join('');
    if (cur && logs.includes(cur)) sel.value = cur;
  } catch (e) {
    $('supList').innerHTML = '<span style="color:var(--bad);font-size:12px">Failed loading workers</span>';
  }
}

async function supAction(action, name, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '...'; }
  try {
    const res = await fetch('/api/workers/supervisor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, name })
    });
    const d = await res.json();
    $('gitModalTitle').textContent = `supervisorctl ${action} ${name}`;
    $('gitModalBody').textContent = d.output || d.error || 'Done';
    $('gitModalBody').className = 'modal-body ' + (d.ok ? 'ok' : 'err');
    $('gitModal').classList.add('open');
    workers();
  } catch (err) {
    $('gitModalTitle').textContent = `supervisorctl ${action} ${name}`;
    $('gitModalBody').textContent = err.message;
    $('gitModalBody').className = 'modal-body err';
    $('gitModal').classList.add('open');
  }
  if (btn) { btn.disabled = false; btn.textContent = action[0].toUpperCase() + action.slice(1); }
}

async function serviceRestart(unit, btn) {
  if (!confirm(`Restart ${unit} service?`)) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Restarting...'; }
  try {
    const res = await fetch('/api/workers/service', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unit })
    });
    const d = await res.json();
    $('gitModalTitle').textContent = `systemctl restart ${unit}`;
    $('gitModalBody').textContent = d.output || d.error || 'Done';
    $('gitModalBody').className = 'modal-body ' + (d.ok ? 'ok' : 'err');
    $('gitModal').classList.add('open');
    workers(); svc();
  } catch (err) {
    $('gitModalTitle').textContent = `systemctl restart ${unit}`;
    $('gitModalBody').textContent = err.message;
    $('gitModalBody').className = 'modal-body err';
    $('gitModal').classList.add('open');
  }
  if (btn) { btn.disabled = false; btn.textContent = unit === 'cron' ? '↻ Restart Cron Service' : '↻ Restart Supervisor Daemon'; }
}

async function viewLog(file) {
  if (!file) return;
  $('gitModalTitle').textContent = `tail: ${file}`;
  $('gitModalBody').innerHTML = loadingHtml('Loading…');
  $('gitModalBody').className = 'modal-body';
  $('gitModal').classList.add('open');
  try {
    const d = await j(`/api/workers/log?file=${encodeURIComponent(file)}&lines=100`);
    $('gitModalBody').textContent = d.output || '(empty)';
  } catch (e) {
    const r = await fetch(`/api/workers/log?file=${encodeURIComponent(file)}&lines=100`);
    const d = await r.json().catch(() => ({}));
    $('gitModalBody').textContent = d.error || 'Failed loading log';
    $('gitModalBody').className = 'modal-body err';
  }
}

$('workerRefresh').addEventListener('click', workers);
$('workerSearch').addEventListener('input', renderSupervisorList);

$('workerFilterTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  document.querySelectorAll('#workerFilterTabs .tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  workerFilter = btn.dataset.filter;
  renderSupervisorList();
});
$('btnRestartCron').addEventListener('click', (e) => serviceRestart('cron', e.target));
$('btnRestartSup').addEventListener('click', (e) => serviceRestart('supervisor', e.target));
$('btnViewSelectedLog').addEventListener('click', () => viewLog($('laravelLogSelect').value));
$('supList').addEventListener('click', (e) => {
  const log = e.target.closest('[data-log]');
  if (log) { viewLog(log.dataset.log); return; }
  const b = e.target.closest('[data-sup]');
  if (b) supAction(b.dataset.sup, b.dataset.name, b);
});
function schedDir(cmd) {
  const m = String(cmd || '').match(/cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&.*artisan\s+schedule:run/);
  return m ? (m[1] || m[2] || m[3]) : '';
}
function openModalText(title, text, ok) {
  $('gitModalTitle').textContent = title;
  $('gitModalBody').textContent = text;
  $('gitModalBody').className = 'modal-body' + (ok === false ? ' err' : '');
  $('gitModal').classList.add('open');
}
async function showSchedTasks(dir) {
  openModalText('schedule:list — ' + dir, '');
  $('gitModalBody').innerHTML = loadingHtml('Loading…');
  try {
    const d = await j('/api/workers/schedule?dir=' + encodeURIComponent(dir));
    if (!d.ok) return openModalText('schedule:list — ' + dir, d.error || d.raw || 'Failed', false);
    openModalText('schedule:list — ' + dir, d.tasks.length
      ? d.tasks.map(t => `${t.expr.padEnd(16)} ${t.cmd}\n${' '.repeat(17)}next: ${t.next}`).join('\n')
      : (d.raw || '(no scheduled tasks)'));
  } catch (e) { openModalText('schedule:list — ' + dir, e.message, false); }
}
async function scanAllSched(btn) {
  btn.disabled = true; const old = btn.textContent; btn.textContent = 'Scanning...';
  openModalText('Scheduled tasks — semua app', 'Scanning... (bisa 10-60 detik, booting tiap app Laravel)');
  try {
    const d = await j('/api/workers/schedule?all=1');
    const rows = [];
    const failed = [];
    for (const a of d.apps) {
      if (!a.ok) { failed.push(`${a.name}: ${a.error}`); continue; }
      for (const t of a.tasks) rows.push({ app: a.name, ...t });
    }
    // task yang bukan "* * * * *" dulu — itu yang biasanya penyebab spike periodik
    const isMin = (t) => t.expr.trim() === '* * * * *';
    rows.sort((x, y) => (isMin(x) - isMin(y)) || x.expr.localeCompare(y.expr) || x.app.localeCompare(y.app));
    const w = Math.max(10, ...rows.map(r => r.app.length));
    let out = `${rows.length} task di ${d.apps.length} app\n\n` +
      rows.map(r => `${r.expr.padEnd(16)} ${r.app.padEnd(w)}  ${r.cmd}`).join('\n');
    if (failed.length) out += '\n\n--- gagal ---\n' + failed.join('\n');
    openModalText('Scheduled tasks — semua app', out);
  } catch (e) { openModalText('Scheduled tasks — semua app', e.message, false); }
  btn.disabled = false; btn.textContent = old;
}
$('btnScanSched').addEventListener('click', (e) => scanAllSched(e.target));
$('cronList').addEventListener('click', (e) => {
  const t = e.target.closest('[data-sched-tasks]');
  if (t) { showSchedTasks(t.dataset.schedTasks); return; }
  const b = e.target.closest('[data-edit-cron]');
  if (b) openEditCron(b.dataset.user, b.dataset.sched, b.dataset.cmd, b.dataset.source);
});
function depFrameworkToggle() {
  const fw = $('depFramework').value;
  const wp = fw === 'wordpress' || fw === 'wordpress-theme';
  const node = fw === 'nodejs';
  $('depWpOnly').style.display = wp ? '' : 'none';
  $('depThemeOnly').style.display = fw === 'wordpress-theme' ? '' : 'none';

  for (const id of ['depNodePortWrap', 'depNodeScriptWrap', 'depNodeBuildWrap', 'depNodeDbWrap']) {
    const el = $(id);
    if (el) el.style.display = node ? '' : 'none';
  }

  const showDb = !node || ($('depNodeUseDb') && $('depNodeUseDb').checked);
  for (const id of ['depTypeWrap', 'depDbNameWrap', 'depDbUserWrap', 'depDbPassWrap', 'depSqlPathWrap']) {
    const el = $(id);
    if (el) el.style.display = showDb ? '' : 'none';
  }

  // Field Laravel-only disembunyikan untuk WordPress dan Node.js
  for (const id of ['depAppNameWrap', 'depAppKeyWrap', 'depMailWrap', 'depQueueWrap']) {
    const el = $(id);
    if (el) el.style.display = (wp || node) ? 'none' : '';
  }

  for (const id of ['depRepoWrap', 'depBranchWrap']) {
    const el = $(id);
    if (el) el.style.display = fw === 'wordpress-theme' ? 'none' : '';
  }

  if ($('depEnvExtraWrap')) $('depEnvExtraWrap').style.display = wp ? 'none' : '';

  const sched = $('depSched');
  if (sched && sched.parentElement) {
    if (node) sched.parentElement.style.display = 'none';
    else {
      sched.parentElement.style.display = '';
      sched.nextSibling.textContent = wp ? ' WP-Cron (cron www-data tiap 5 mnt)' : ' Scheduler (cron www-data)';
    }
  }
}
$('depFramework').addEventListener('change', depFrameworkToggle);
if ($('depNodeUseDb')) $('depNodeUseDb').addEventListener('change', depFrameworkToggle);
$('depWpShow').addEventListener('click', () => {
  const el = $('depWpPass');
  el.type = el.type === 'password' ? 'text' : 'password';
});
$('depWpGen').addEventListener('click', () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%-_?';
  const buf = new Uint32Array(12);
  crypto.getRandomValues(buf);
  $('depWpPass').value = Array.from(buf, x => chars[x % chars.length]).join('');
});
$('depDryRun').addEventListener('click', () => depSubmit(true));
// Auto-fill berantai: repo -> folder -> dbName/dbUser. Field yang sudah diketik manual tidak dioverride.
const depAuto = { folder: true, dbName: true, dbUser: true };
for (const [id, key] of [['depDir', 'folder'], ['depDbName', 'dbName'], ['depDbUser', 'dbUser']]) {
  $(id).addEventListener('input', () => { depAuto[key] = false; });
}
function depRepoName() {
  const m = $('depRepo').value.trim().match(/[:/]([^/:]+?)(\.git)?$/);
  return m ? m[1] : '';
}
$('depRepo').addEventListener('input', () => {
  const name = depRepoName();
  if (name && depAuto.folder && !$('depDir').value) { $('depDir').value = name; depCascadeFolder(); }
});
let depThemeAuto = true;
$('depThemeFolder').addEventListener('input', () => { depThemeAuto = false; });
$('depThemeRepo').addEventListener('input', () => {
  const m = $('depThemeRepo').value.trim().match(/[:/]([^/:]+?)(\.git)?$/);
  if (m && m[1] && depThemeAuto && !$('depThemeFolder').value) $('depThemeFolder').value = m[1];
});
function depCascadeFolder() {
  const f = $('depDir').value.trim();
  if (!f) return;
  if (depAuto.dbName && !$('depDbName').value) $('depDbName').value = `${f}_db`;
  if (depAuto.dbUser && !$('depDbUser').value) $('depDbUser').value = `${f}_user_sql`;
}
$('depDir').addEventListener('input', depCascadeFolder);
$('depShowPass').addEventListener('click', () => {
  const el = $('depDbPass');
  el.type = el.type === 'password' ? 'text' : 'password';
});
$('depMailShow').addEventListener('click', () => {
  const el = $('depMailPass');
  el.type = el.type === 'password' ? 'text' : 'password';
});
$('depCopyPass').addEventListener('click', async () => {
  const v = $('depDbPass').value;
  if (!v) return alert('Password masih kosong');
  try { await navigator.clipboard.writeText(v); alert('Password tercopy'); }
  catch { $('depDbPass').select(); document.execCommand('copy'); alert('Password tercopy'); }
});
$('depGenPass').addEventListener('click', () => {
  // 16 karakter, DIJAMIN lolos policy MySQL MEDIUM: atas+kecil+angka+spesial, tanpa yang bermasalah di shell/SQL.
  const up = 'ABCDEFGHJKLMNPQRSTUVWXYZ', lo = 'abcdefghijkmnopqrstuvwxyz', dg = '23456789', sp = '!@#%-_?';
  const all = up + lo + dg + sp;
  const buf = new Uint32Array(16);
  crypto.getRandomValues(buf);
  const pick = (s, i) => s[buf[i] % s.length];
  const arr = [pick(up, 0), pick(lo, 1), pick(dg, 2), pick(sp, 3)];
  for (let i = 4; i < 16; i++) arr.push(pick(all, i));
  for (let i = arr.length - 1; i > 0; i--) { const j = buf[i] % (i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  $('depDbPass').value = arr.join('');
});
$('depStart').addEventListener('click', () => depSubmit(false));
$('deployJobsRefresh').addEventListener('click', () => deployJobsRefresh(false));
$('depJobs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-depjob]');
  if (b) depShow(b.dataset.depjob);
});
$('xStart').addEventListener('click', xferSubmit);
$('xCancel').addEventListener('click', async () => {
  if (!xferActiveId) return;
  if (!confirm('Cancel transfer ini?')) return;
  try {
    await api('POST', '/api/deploy/transfer/cancel', { id: xferActiveId });
    clearTimeout(xferPollTimer);
    $('xCancel').style.display = 'none';
    xferPoll();
  } catch (e) { alert('Error: ' + e.message); }
});
$('storageRefresh').addEventListener('click', () => storage(true));

// Sidebar Drawer & View Router (#/overview, #/storage, #/workers, #/git, #/processes)
const toggleSidebar = (open) => {
  const sb = $('sidebar');
  const ov = $('sidebarOverlay');
  const show = typeof open === 'boolean' ? open : !sb.classList.contains('open');
  sb.classList.toggle('open', show);
  ov.classList.toggle('open', show);
};

const VALID_VIEWS = ['overview', 'storage', 'workers', 'git', 'processes', 'traffic', 'backups', 'files', 'users', 'activity', 'deploy', 'sites', 'projects'];

function currentView() {
  const h = (location.hash || '').replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
  return VALID_VIEWS.includes(h) ? h : 'overview';
}

function navigateView(name, refresh = true) {
  const view = VALID_VIEWS.includes(name) ? name : 'overview';
  document.querySelectorAll('.view-pane').forEach(p => p.classList.remove('active'));
  const pane = $('view-' + view);
  if (pane) pane.classList.add('active');

  document.querySelectorAll('.sidebar .nav-link').forEach(l => {
    l.classList.toggle('active', l.dataset.view === view);
  });

  window.scrollTo({ top: 0, behavior: 'instant' });

  if (refresh) {
    trackActivity('view', view);
    if (view === 'overview') {
      stats(); svc(); hist();
      setTimeout(() => { try { if (typeof chart !== 'undefined' && chart) chart.resize(); } catch {} }, 80);
    }
    if (view === 'storage') storage();
    if (view === 'workers') workers();
    // Tampil dari cache server dulu; server me-refresh di belakang bila basi, jadi ambil ulang sekali setelah 6 dtk.
    if (view === 'git') { gitProjects(); gitJobsPoll(); }
    if (view === 'processes') { procs(); mysqlQueries(); }
    if (view === 'traffic') traffic();
    if (view === 'backups') backups();
    if (view === 'files') loadFs(fsCurrentPath);
    if (view === 'users') users();
    if (view === 'activity') { activity(); activityAutoToggle(); }
    if (view === 'deploy') { deployJobsRefresh(); undLoadTargets(); }
    if (view === 'sites') sites();
    if (view === 'projects') loadProjects();
  }
}

window.addEventListener('hashchange', () => navigateView(currentView()));

$('vpsMonitorBtn').addEventListener('click', () => toggleSidebar());
$('sidebarClose').addEventListener('click', () => toggleSidebar(false));
$('sidebarOverlay').addEventListener('click', () => toggleSidebar(false));

// Ctrl/Cmd+F -> fokus ke kolom filter di halaman aktif (atau di modal yang sedang terbuka).
// Bila kolom filter sudah fokus, tekan lagi akan membuka pencarian bawaan browser.
// Halaman tanpa kolom filter (Overview, Storage, Users) langsung memakai pencarian browser.
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f') return;
  const visible = (el) => el.getClientRects().length > 0;
  const inputs = [...document.querySelectorAll('input[type="search"]')].filter(visible);
  const modal = inputs.find(el => el.closest('.modal, .modal-backdrop, [role="dialog"], dialog'));
  const pane = document.querySelector('.view-pane.active');
  const target = modal || (pane && inputs.find(el => pane.contains(el)));
  if (!target || document.activeElement === target) return;
  e.preventDefault();
  target.focus();
  target.select();
});

document.querySelectorAll('.sidebar .nav-link').forEach(link => {
  link.addEventListener('click', () => {
    toggleSidebar(false);
  });
});

// ---- Projects (admin & superadmin: lihat + kelompokkan) ----
let projLoaded = false;
let projData = { projects: [], options: { repos: [], databases: [], backupDbs: [], sites: [] } };
let projEditId = null;
// Kategori yang ditutup (disimpan per browser). '' = "Tanpa kategori".
let projCollapsed = new Set();
try { projCollapsed = new Set(JSON.parse(localStorage.getItem('projCollapsed') || '[]')); } catch {}
const projSaveCollapsed = () => { try { localStorage.setItem('projCollapsed', JSON.stringify([...projCollapsed])); } catch {} };
let projSel = { repos: new Set(), databases: new Set(), sites: new Set() };

async function projPost(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (r.status === 401) { location.href = '/login'; throw new Error('unauthorized'); }
  let d = {};
  try { d = await r.json(); } catch {}
  return { ok: r.ok, data: d };
}

async function loadProjects(fresh = false) {
  if (!isAdmin) return;
  $('projError').style.display = 'none';
  const btn = $('projRefresh');
  if (btn) btn.classList.add('is-loading');
  if (!projLoaded) $('projList').innerHTML = `<div class="proj-grid">${skelCards(6)}</div>`; // kunjungan pertama: kerangka kartu, bukan teks kosong
  try {
    projData = await j('/api/projects' + (fresh === true ? '?fresh=1' : ''));
    projLoaded = true;
    renderProjects();
    projLoadErrors(fresh === true);
  } catch {
    if (!projLoaded) $('projList').innerHTML = '';
    $('projError').textContent = 'Gagal memuat project (butuh akses admin).';
    $('projError').style.display = '';
  } finally {
    if (btn) btn.classList.remove('is-loading');
  }
}

function projRepoHtml(r) {
  if (!r.found) return `<div class="proj-row"><div class="proj-line"><span class="proj-name">${escHtml(r.relPath)}</span> <span class="pill down">repo tidak ditemukan</span></div></div>`;
  const gh = r.github
    ? `<a class="btn-sm ok" style="text-decoration:none" href="${escHtml(r.github)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>`
    : '';
  const upd = r.broken ? '' : `<button class="btn-sm proj-pull" data-proj-pull="${escHtml(r.relPath)}" title="git pull + migrate + optimize:clear">↻ Update</button>`;
  const remote = !r.github ? (r.remote ? escHtml(r.remote) : 'tanpa remote') : '';
  const meta = [r.time ? `commit ${escHtml(r.time)}` : '', r.lastPull ? `pull ${escHtml(fmtUserDate(r.lastPull))}` : '', remote].filter(Boolean).join(' · ');
  const full = `${r.hash || ''} ${r.message || ''}`;
  return `<div class="proj-row">
    <div class="proj-line"><span class="proj-name proj-clip" title="${escHtml(r.relPath || r.name)}">${escHtml(r.name)}</span><span class="pill">${escHtml(r.branch)}</span>${r.dirty ? '<span class="pill warn">dirty</span>' : ''}${r.broken ? '<span class="pill down">broken</span>' : ''}<span class="proj-push">${upd}${gh}</span></div>
    <div class="proj-sub proj-msg" title="${escHtml(full)}"><span class="proj-mono">${escHtml(r.hash || '')}</span>${escHtml(r.message || '')}</div>
    <div class="proj-sub proj-wrap">${meta}</div>
  </div>`;
}

function projDbHtml(d) {
  let live;
  if (d.live === true) live = `<span class="pill ok">live · ${escHtml(fmtBytes(d.size || 0))}</span>`;
  else if (d.live === false) live = '<span class="pill down">tidak ada di server</span>';
  else live = '<span class="pill warn">status MySQL tidak diketahui</span>';
  const dl = d.live === true
    ? `<span class="proj-push"><a href="/api/backups/dump?db=${encodeURIComponent(d.name)}" class="btn-sm ok" style="text-decoration:none" title="Download dump (.sql.gz) database live saat ini" download>⬇ Live DB</a></span>`
    : '';
  const b = d.backups;
  const bk = b.count
    ? `<div class="proj-sub proj-wrap"><span class="pill ok">${b.count} backup</span> terakhir ${escHtml(fmtUserDate(b.latest.mtime))} · ${escHtml(b.latest.category)} · ${escHtml(fmtBytes(b.latest.size))} · total ${escHtml(fmtBytes(b.totalBytes))}</div>`
    : '<div class="proj-sub"><span class="pill warn">belum ada backup</span></div>';
  return `<div class="proj-row">
    <div class="proj-line"><span class="proj-name proj-mono proj-clip" title="${escHtml(d.name)}">${escHtml(d.name)}</span>${live}${dl}</div>
    ${bk}
  </div>`;
}

function projSiteHtml(s) {
  if (!s.found) return `<div class="proj-row"><div class="proj-line"><span class="proj-name">${escHtml(s.file)}</span> <span class="pill down">config nginx tidak ditemukan</span></div></div>`;
  const scheme = s.ssl ? 'https' : 'http';
  const tags = `${s.broken ? '<span class="pill down">broken</span>' : `<span class="pill">${escHtml(s.type)}</span>`}${s.ssl ? '<span class="pill ok">https</span>' : '<span class="pill warn">http</span>'}`;
  const doms = s.domains || [];
  if (!doms.length) return `<div class="proj-row"><div class="proj-line"><span class="proj-sub proj-wrap" title="${escHtml(s.file)}">(tanpa domain) ${escHtml(s.file)}</span> ${tags}</div></div>`;
  return `<div class="proj-row">${doms.map((dm, i) => `<div class="proj-line"><span class="proj-name proj-clip" title="${escHtml(s.file)}">${escHtml(dm)}</span>${i === 0 ? tags : ''}${/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(dm) ? `<span class="proj-push"><a class="btn-sm ok" style="text-decoration:none" href="${scheme}://${escHtml(dm)}" target="_blank" rel="noopener noreferrer">Visit ↗</a></span>` : ''}</div>`).join('')}</div>`;
}

// Error log 24 jam terakhir: hanya hitungan per repo (nama repo == nama project di /errors).
let projErrByRepo = new Map();
let projErrSig = null;
async function projLoadErrors(force) {
  try {
    const d = await j('/api/logs/errors?hours=24' + (force ? '&force=1' : ''));
    const by = new Map();
    for (const e of d.entries || []) {
      let r = by.get(e.project);
      if (!r) by.set(e.project, r = { critical: 0, total: 0 });
      r.total++;
      if (e.critical) r.critical++;
    }
    const sig = [...by].map(([k, v]) => `${k}:${v.critical}/${v.total}`).sort().join();
    if (sig === projErrSig) return; // tidak berubah: jangan render ulang (hindari kedip)
    projErrSig = sig;
    projErrByRepo = by;
    const id = projPopTile && projPopTile.dataset.projId;
    const top = projPop ? projPop.scrollTop : 0;
    renderProjects();
    const tile = id && document.querySelector(`.proj-tile[data-proj-id="${CSS.escape(id)}"]`);
    if (tile) { projPopShow(tile); projPop.scrollTop = top; }
  } catch {} // error log opsional: project tetap tampil tanpa
}
// Gabungan semua repo milik project
function projErrOf(p) {
  const out = { critical: 0, total: 0, repos: [] };
  for (const r of p.repos) {
    const x = r.found && projErrByRepo.get(r.name);
    if (!x) continue;
    out.critical += x.critical; out.total += x.total;
    out.repos.push({ name: r.name, ...x });
  }
  return out;
}
function projErrHtml(p) {
  const er = projErrOf(p);
  if (!er.total) return '';
  const rows = er.repos.map(r => `<div class="proj-row"><div class="proj-line"><span class="proj-name proj-clip">${escHtml(r.name)}</span><span class="pill ${r.critical ? 'down' : 'warn'}">${r.total} error${r.critical ? ` · ${r.critical} critical` : ''}</span><span class="proj-push"><a class="btn-sm" style="text-decoration:none" href="/errors?project=${encodeURIComponent(r.name)}">Kelola ↗</a></span></div></div>`).join('');
  return `<div class="proj-sec"><div class="proj-sec-title">Error logs (24 jam) <span class="badge">${er.total}</span></div>${rows}</div>`;
}

function projSection(title, items, html, cls) {
  if (!items.length) return '';
  return `<div class="proj-sec ${cls || ''}"><div class="proj-sec-title">${title} <span class="badge">${items.length}</span></div>${items.map(html).join('')}</div>`;
}

function renderProjects() {
  const q = ($('projSearch').value || '').trim().toLowerCase();
  const all = projData.projects || [];
  const hay = p => [p.name, p.description, p.category, ...p.repos.map(r => `${r.relPath} ${r.remote || ''}`), ...p.databases.map(d => d.name), ...p.sites.flatMap(s => [s.file, ...(s.domains || [])])].join(' ').toLowerCase();
  const errOnly = $('projErrOnly').checked;
  let list = all.filter(p => (!q || hay(p).includes(q)) && (!errOnly || projErrOf(p).total));
  if (errOnly) list.sort((a, b) => { const x = projErrOf(a), y = projErrOf(b); return (y.critical - x.critical) || (y.total - x.total); });
  $('projCount').textContent = list.length === all.length ? all.length : `${list.length}/${all.length}`;
  if (projData.dbError) {
    $('projError').textContent = 'MySQL tidak bisa dibaca: ' + projData.dbError;
    $('projError').style.display = '';
  }
  if (!list.length) {
    $('projList').innerHTML = `<span style="color:var(--mut);font-size:12px">${all.length ? 'Tidak ada project yang cocok dengan filter' : 'Belum ada project. Klik “+ New Project” untuk membuat yang pertama.'}</span>`;
    return;
  }
  const searching = !!q || errOnly;
  const groups = new Map();
  for (const p of list) {
    const c = p.category || '';
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(p);
  }
  // A-Z, "Tanpa kategori" selalu terakhir
  const cats = [...groups.keys()].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
  const cnt = (arr, k) => arr.reduce((n, p) => n + p[k].length, 0);
  projPopHide(true);
  $('projList').innerHTML = cats.map(c => {
    const items = groups.get(c);
    const open = searching || !projCollapsed.has(c); // saat mencari, kategori yang cocok selalu terbuka
    const label = c || 'Tanpa kategori';
    const sum = `${cnt(items, 'repos')} git · ${cnt(items, 'databases')} db · ${cnt(items, 'sites')} site`;
    return `<div class="proj-cat${open ? '' : ' collapsed'}">
      <button type="button" class="proj-cat-head" data-cat-toggle="${escHtml(c)}" aria-expanded="${open}">
        <span class="proj-cat-name proj-clip${c ? '' : ' none'}" title="${escHtml(label)}">${escHtml(label)}</span><span class="badge">${items.length}</span><span class="proj-cat-sum">${sum}</span>
      </button>
      ${open ? `<div class="proj-grid">${items.map(projTileHtml).join('')}</div>` : ''}
    </div>`;
  }).join('');
  const anyOpen = searching || cats.some(c => !projCollapsed.has(c));
  $('projToggleAll').textContent = anyOpen ? 'Collapse all' : 'Expand all';
  $('projToggleAll').dataset.mode = anyOpen ? 'collapse' : 'expand';
  $('projCatList').innerHTML = [...new Set(all.map(p => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map(c => `<option value="${escHtml(c)}"></option>`).join('');
}

// -- tile ringkas (detail lengkap muncul sebagai popover saat hover / fokus / tap) --
const PROJ_ICO = {
  git: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="6" r="1.6"/><path d="M4 5.1v5.8M12 7.6c0 2.4-2.6 2.4-5.4 3.3"/></svg>',
  db: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6"><ellipse cx="8" cy="3.8" rx="5" ry="2"/><path d="M3 3.8v8.4c0 1.1 2.2 2 5 2s5-.9 5-2V3.8M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/></svg>',
  site: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 1.8 2.8 3.8 2.8 6S10 12.2 8 14c-2-1.8-2.8-3.8-2.8-6S6 3.8 8 2z"/></svg>'
};

// 'bad' | 'warn' | '' per jenis, supaya masalah terlihat tanpa perlu hover
function projHealth(p) {
  const git = p.repos.some(r => !r.found || r.broken) ? 'bad' : p.repos.some(r => r.dirty) ? 'warn' : '';
  const db = p.databases.some(d => d.live === false) ? 'bad' : p.databases.some(d => d.live == null || !d.backups.count) ? 'warn' : '';
  const site = p.sites.some(s => !s.found || s.broken) ? 'bad' : p.sites.some(s => !s.ssl) ? 'warn' : '';
  return { git, db, site };
}

function projErrChip(p) {
  const er = projErrOf(p);
  return er.total ? `<span class="proj-chip ${er.critical ? 'bad' : 'warn'}" title="${er.total} error log (24 jam)">⚠${er.total}</span>` : '';
}

function projTileHtml(p) {
  const h = projHealth(p);
  const hue = [...p.name].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 360, 7);
  const ini = (p.name.match(/[A-Za-z0-9]/g) || ['?']).slice(0, 2).join('').toUpperCase();
  const chip = (k, n, label) => `<span class="proj-chip${n ? '' : ' zero'}${h[k] ? ' ' + h[k] : ''}" title="${n} ${label}">${PROJ_ICO[k]}${n}</span>`;
  return `<div class="proj-tile" tabindex="0" data-proj-id="${escHtml(p.id)}" aria-haspopup="true">
    <span class="proj-ava" style="--h:${hue}">${escHtml(ini)}</span>
    <div class="proj-tile-main">
      <div class="proj-tile-name proj-clip">${escHtml(p.name)}</div>
      <div class="proj-sub proj-clip">${escHtml(p.description || ' ')}</div>
      <div class="proj-chips">${projErrChip(p)}${chip('git', p.repos.length, 'git deployment')}${chip('db', p.databases.length, 'database')}${chip('site', p.sites.length, 'hosted site')}</div>
    </div>
  </div>`;
}

// Detail project = side drawer kanan. Klik tile membuka; Esc / klik backdrop / ✕ menutup.
let projPop = null, projPopBg = null, projPopTile = null, projPopPinned = false;

function projPopEl() {
  if (projPop) return projPop;
  projPopBg = document.createElement('div');
  projPopBg.className = 'proj-drawer-bg';
  projPopBg.addEventListener('click', () => projPopHide(true));
  projPop = document.createElement('aside');
  projPop.className = 'proj-pop';
  projPop.addEventListener('click', projActionClick);
  document.body.append(projPopBg, projPop);
  return projPop;
}

function projPopShow(tile) {
  const p = (projData.projects || []).find(x => x.id === tile.dataset.projId);
  if (!p) return;
  const pop = projPopEl();
  pop.innerHTML = projCardHtml(p);
  if (projPopTile) projPopTile.classList.remove('active');
  projPopTile = tile;
  tile.classList.add('active');
  pop.classList.add('open');
  projPopBg.classList.add('open');
}

function projPopHide() {
  if (!projPop) return;
  projPop.classList.remove('open');
  projPopBg.classList.remove('open');
  if (projPopTile) projPopTile.classList.remove('active');
  projPopTile = null; projPopPinned = false;
}

const projTileOf = e => e.target.closest && e.target.closest('.proj-tile');
$('projList').addEventListener('click', (e) => { const t = projTileOf(e); if (t) projPopShow(t); });
$('projList').addEventListener('keydown', (e) => {
  const t = projTileOf(e);
  if (t && e.target === t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); projPopShow(t); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') projPopHide(true); });

function projCardHtml(p) {
  return `
    <div class="proj-card">
      <div class="proj-head">
        <div style="min-width:0">
          <div class="proj-title proj-clip" title="${escHtml(p.name)}">${escHtml(p.name)}</div>
          ${p.description ? `<div class="proj-sub proj-clip" title="${escHtml(p.description)}">${escHtml(p.description)}</div>` : ''}
        </div>
        <div style="white-space:nowrap" title="dibuat oleh ${escHtml(p.createdBy || '—')} · diubah ${escHtml(fmtUserDate(p.updatedAt))}"><button class="btn-sm" data-proj-edit="${escHtml(p.id)}">Edit</button> <button class="btn-sm danger" data-proj-del="${escHtml(p.id)}">Hapus</button> <button class="btn-sm" data-proj-close aria-label="Tutup">✕</button></div>
      </div>
      ${projSection('Git deployments', p.repos, projRepoHtml, 's-git')}
      ${projSection('Databases', p.databases, projDbHtml, 's-db')}
      ${projSection('Hosted sites', p.sites, projSiteHtml, 's-site')}
      ${projErrHtml(p)}
    </div>`;
}

// -- form --
function projPickRows(key, rows, q) {
  const f = (q || '').trim().toLowerCase();
  const shown = rows.filter(r => !f || r.text.toLowerCase().includes(f));
  $({ repos: 'pickRepos', databases: 'pickDbs', sites: 'pickSites' }[key]).innerHTML = shown.length
    ? shown.map(r => `<label class="proj-opt"><input type="checkbox" data-pick="${key}" data-v="${escHtml(r.value)}" ${projSel[key].has(r.value) ? 'checked' : ''}/> <span>${escHtml(r.text)}${r.note ? ` <em>${escHtml(r.note)}</em>` : ''}</span></label>`).join('')
    : '<div class="proj-sub">Tidak ada</div>';
  $({ repos: 'pickRepoCount', databases: 'pickDbCount', sites: 'pickSiteCount' }[key]).textContent = projSel[key].size;
}

function projPickModel() {
  const o = projData.options || {};
  const withMissing = (rows, key) => {
    const have = new Set(rows.map(r => r.value));
    const missing = [...projSel[key]].filter(v => !have.has(v)).map(v => ({ value: v, text: v, note: '(tidak ditemukan)' }));
    return [...rows, ...missing];
  };
  const liveDbs = new Set((o.databases || []).map(d => d.name));
  const dbRows = [
    ...(o.databases || []).map(d => ({ value: d.name, text: d.name, note: fmtBytes(d.size || 0) })),
    ...(o.backupDbs || []).filter(n => !liveDbs.has(n)).map(n => ({ value: n, text: n, note: '(hanya backup)' })),
  ];
  return {
    repos: withMissing((o.repos || []).map(r => ({ value: r.relPath, text: r.relPath, note: r.remote })), 'repos'),
    databases: withMissing(dbRows, 'databases'),
    sites: withMissing((o.sites || []).map(s => ({ value: s.id, text: (s.domains || []).join(', ') || s.file, note: s.file })), 'sites'),
  };
}

function projRenderPickers() {
  const m = projPickModel();
  projPickRows('repos', m.repos, $('pickRepoQ').value);
  projPickRows('databases', m.databases, $('pickDbQ').value);
  projPickRows('sites', m.sites, $('pickSiteQ').value);
}

async function projOpenForm(id) {
  projEditId = id || null;
  const p = id ? (projData.projects || []).find(x => x.id === id) : null;
  $('projModalTitle').textContent = p ? 'Edit Project — ' + p.name : 'New Project';
  $('projName').value = p ? p.name : '';
  $('projDesc').value = p ? p.description : '';
  $('projCat').value = p ? (p.category || '') : '';
  projSel = {
    repos: new Set(p ? p.repos.map(r => r.relPath) : []),
    databases: new Set(p ? p.databases.map(d => d.name) : []),
    sites: new Set(p ? p.sites.map(s => s.id) : []),
  };
  ['pickRepoQ', 'pickDbQ', 'pickSiteQ'].forEach(i => { $(i).value = ''; });
  $('projFormErr').style.display = 'none';
  projRenderPickers();
  $('projModal').classList.add('open');
  $('projName').focus();
}

async function projSave() {
  const btn = $('projSave');
  btn.disabled = true;
  try {
    const body = { name: $('projName').value, category: $('projCat').value, description: $('projDesc').value, repos: [...projSel.repos], databases: [...projSel.databases], sites: [...projSel.sites] };
    if (projEditId) body.id = projEditId;
    const r = await projPost(projEditId ? '/api/projects/update' : '/api/projects', body);
    if (!r.ok) { $('projFormErr').textContent = r.data.error || 'Gagal menyimpan'; $('projFormErr').style.display = ''; return; }
    $('projModal').classList.remove('open');
    loadProjects();
  } catch {
    $('projFormErr').textContent = 'Gagal menyimpan'; $('projFormErr').style.display = '';
  } finally {
    btn.disabled = false;
  }
}

async function projDelete(id) {
  const p = (projData.projects || []).find(x => x.id === id);
  if (!p || !confirm(`Hapus project "${p.name}"?\n\nHanya pengelompokan yang dihapus. Repo, database, backup, dan config nginx tidak disentuh.`)) return;
  const r = await projPost('/api/projects/delete', { id });
  if (!r.ok) { $('projError').textContent = r.data.error || 'Gagal menghapus'; $('projError').style.display = ''; return; }
  loadProjects();
}

$('projNew').addEventListener('click', () => projOpenForm(null));
$('projRefresh').addEventListener('click', () => loadProjects(true)); // tombol Refresh = scan git baru
$('projSearch').addEventListener('input', renderProjects);
$('projErrOnly').addEventListener('change', renderProjects);
// Auto-refresh error log hanya saat tab Projects terbuka
setInterval(() => { if (isAdmin && !document.hidden && currentView() === 'projects') projLoadErrors(false); }, 15000);
$('projToggleAll').addEventListener('click', () => {
  const cats = [...new Set((projData.projects || []).map(p => p.category || ''))];
  projCollapsed = $('projToggleAll').dataset.mode === 'collapse' ? new Set(cats) : new Set();
  projSaveCollapsed();
  if ($('projSearch').value.trim()) $('projSearch').value = ''; // mode cari memaksa terbuka; reset agar tombol berefek
  renderProjects();
});
$('projSave').addEventListener('click', projSave);
$('projCancel').addEventListener('click', () => $('projModal').classList.remove('open'));
$('projModalClose').addEventListener('click', () => $('projModal').classList.remove('open'));
$('projModal').addEventListener('click', (e) => { if (e.target === $('projModal')) $('projModal').classList.remove('open'); });
['pickRepoQ', 'pickDbQ', 'pickSiteQ'].forEach(i => $(i).addEventListener('input', projRenderPickers));
$('projModal').addEventListener('change', (e) => {
  const c = e.target;
  if (!c.dataset || !c.dataset.pick) return;
  projSel[c.dataset.pick][c.checked ? 'add' : 'delete'](c.dataset.v);
  // Hanya update counter; render ulang akan mereset posisi scroll daftar.
  $({ repos: 'pickRepoCount', databases: 'pickDbCount', sites: 'pickSiteCount' }[c.dataset.pick]).textContent = projSel[c.dataset.pick].size;
});
async function projActionClick(e) {
  if (e.target.closest('[data-proj-close]')) return projPopHide(true);
  const ed = e.target.closest('[data-proj-edit]'), dl = e.target.closest('[data-proj-del]'), pl = e.target.closest('[data-proj-pull]');
  if (pl) {
    if (pl.disabled) return;
    const rel = pl.dataset.projPull;
    projPopPinned = true; // tetap terbuka selama update berjalan
    const r = await doPull(rel, pl);
    projPopHide(true);
    $('gitModalTitle').textContent = `Update: ${rel}`;
    $('gitModalBody').textContent = r.output;
    $('gitModalBody').className = 'modal-body ' + (r.ok ? 'ok' : 'err');
    $('gitModal').classList.add('open');
    loadProjects();
  }
  else if (ed) { projPopHide(true); projOpenForm(ed.dataset.projEdit); }
  else if (dl) { projPopHide(true); projDelete(dl.dataset.projDel); }
}
$('projList').addEventListener('click', (e) => {
  const ct = e.target.closest('[data-cat-toggle]');
  if (ct) {
    const c = ct.dataset.catToggle;
    if (projCollapsed.has(c)) projCollapsed.delete(c); else projCollapsed.add(c);
    projSaveCollapsed();
    projPopHide(true);
    renderProjects();
  }
});

// ---- Auto Deploy ----
let depActiveId = null;
let depPollTimer = null;
let xferActiveId = null;
let xferPollTimer = null;

function depForm() {
  const fw = $('depFramework').value;
  const isNode = fw === 'nodejs';
  const nodeUseDb = isNode && $('depNodeUseDb') && $('depNodeUseDb').checked;
  return {
    dir: $('depDir').value.trim(), repo: $('depRepo').value.trim(), branch: $('depBranch').value.trim() || 'main',
    domain: $('depDomain').value.trim(), deployer: $('depDeployer').value.trim(),
    framework: fw,
    nodePort: $('depNodePort') ? $('depNodePort').value.trim() : '3000',
    nodeScript: $('depNodeScript') ? $('depNodeScript').value.trim() : 'npm start',
    nodeBuild: $('depNodeBuild') ? $('depNodeBuild').value.trim() : '',
    nodeUseDb,
    themeRepo: $('depThemeRepo').value.trim(), themeFolder: $('depThemeFolder').value.trim(),
    themeBranch: $('depThemeBranch').value.trim() || 'main',
    projectType: $('depType').value,
    dbName: (!isNode || nodeUseDb) ? $('depDbName').value.trim() : '',
    dbUser: (!isNode || nodeUseDb) ? $('depDbUser').value.trim() : '',
    dbPass: (!isNode || nodeUseDb) ? $('depDbPass').value : '',
    sqlPath: (!isNode || nodeUseDb) ? $('depSqlPath').value.trim() : '',
    appName: $('depAppName').value.trim(), appKey: $('depAppKey').value.trim(),
    tablePrefix: $('depWpPrefix').value.trim(), wpTitle: $('depWpTitle').value.trim(),
    wpAdminUser: $('depWpUser').value.trim(), wpAdminEmail: $('depWpEmail').value.trim(), wpAdminPass: $('depWpPass').value,
    envExtra: $('depEnvExtra').value, useQueue: $('depQueue').checked, useScheduler: $('depSched').checked,
    mail: {
      mailer: $('depMailMailer').value, scheme: $('depMailScheme').value.trim(),
      host: $('depMailHost').value.trim(), port: $('depMailPort').value.trim(),
      username: $('depMailUser').value, password: $('depMailPass').value,
      fromAddress: $('depMailFrom').value.trim(), fromName: $('depMailFromName').value.trim(),
    },
  };
}
function depStepPill(s) {
  const cls = s.status === 'ok' ? 'ok' : (s.status === 'fail' ? 'down' : '');
  const icon = s.status === 'ok' ? '✓ ' : (s.status === 'fail' ? '✕ ' : (s.status === 'running' ? '… ' : (s.status === 'skip' ? '− ' : (s.status === 'warn' ? '! ' : ''))));
  return `<span class="pill ${cls}" title="${(s.output || '').replace(/"/g, '&quot;').slice(-500)}">${icon}${s.name}</span>`;
}
async function depShow(id) {
  depActiveId = id;
  try {
    const d = await api('GET', `/api/deploy/status?id=${encodeURIComponent(id)}`);
    $('deployJobsCount').textContent = d.steps.length;
    $('depSteps').innerHTML = d.steps.map(depStepPill).join('') || '<span style="color:var(--mut);font-size:12px">Menunggu...</span>';
    const last = [...d.steps].reverse().find(s => s.output) || d.steps[d.steps.length - 1];
    $('depOutput').textContent = `[${d.id}] status=${d.status}${d.warn ? ' WARN: ' + d.warn : ''}\n\n` + (last && last.output ? `--- ${last.name} ---\n${last.output}` : '(belum ada output)');
    const running = ['running', 'running-transfer'].includes(d.status);
    if (running && !depPollTimer) depPollTimer = setInterval(() => { if (depActiveId) depShow(depActiveId); else clearInterval(depPollTimer); }, 3000);
    if (!running && depPollTimer) { clearInterval(depPollTimer); depPollTimer = null; }
    deployJobsRefresh(true);
  } catch (e) { $('depOutput').textContent = 'Error: ' + e.message; }
}
async function deployJobsRefresh(silent) {
  try {
    const d = await api('GET', '/api/deploy/jobs');
    $('deployJobsCount').textContent = d.jobs.length;
    $('depJobs').innerHTML = d.jobs.length ? d.jobs.map(j =>
      `<button class="btn-sm${j.id === depActiveId ? ' ok' : ''}" data-depjob="${j.id}">${j.type === 'transfer' ? '⇄' : (j.type === 'undeploy' ? '🗑' : (j.type === 'rename' ? '✏️' : '🚀'))} ${j.label} — ${j.status}</button>`
    ).join('') : '<span style="color:var(--mut);font-size:12px">Belum ada job.</span>';
    // setelah reload halaman: sambung lagi ke transfer yang masih jalan supaya tombol tetap terkunci
    const live = d.jobs.find(j => j.type === 'transfer' && (j.status === 'running' || j.status === 'running-transfer'));
    if (live && !xferActiveId) { xferActiveId = live.id; xferPoll(); }
  } catch (e) { if (!silent) alert('Error: ' + e.message); }
}
async function depSubmit(dryRun) {
  const body = { ...depForm(), dryRun };
  const isThemeForm = body.framework === 'wordpress-theme';
  const isNode = body.framework === 'nodejs';
  // repo site tidak dipakai di mode theme (core fresh), jadi tidak wajib diisi
  if (!body.dir || (!isThemeForm && !body.repo) || !body.domain || !body.deployer) return alert('Isi semua field bertanda *');
  if (!isNode || body.nodeUseDb) {
    if (!body.dbName || !body.dbUser || !body.dbPass) return alert('Isi semua field DB bertanda *');
    if (body.projectType === 'existing' && !body.sqlPath) return alert('Project existing wajib isi path SQL di server');
  }
  if (isNode && !body.nodePort) return alert('Port Node.js wajib diisi (mis. 3000)');
  const isWpForm = body.framework === 'wordpress' || body.framework === 'wordpress-theme';
  if (isWpForm && body.projectType === 'new' && (!body.wpTitle || !body.wpAdminUser || !body.wpAdminEmail || !body.wpAdminPass)) return alert('WordPress baru wajib isi site title + admin user/email/password');
  if (body.framework === 'wordpress-theme' && (!body.themeRepo || !body.themeFolder)) return alert('Mode theme wajib isi theme repo + folder');
  if (!confirm(dryRun ? 'Jalankan dry-run check (tanpa perubahan)?' : `Mulai deploy ${body.dir} (${body.domain})? Proses makan waktu beberapa menit.`)) return;
  try {
    const r = await api('POST', '/api/deploy', body);
    depShow(r.id);
  } catch (e) { alert('Error: ' + e.message); }
}
let xferSubmitting = false;
function setXferBusy(on) {
  const b = $('xStart');
  b.disabled = on;
  b.classList.toggle('busy', on);
  b.innerHTML = on ? '<span class="xfer-spin"></span> Transfer berjalan…' : '⇄ Start Transfer';
  $('xForm').disabled = on;
  $('xBar').style.display = on ? '' : 'none';
}
async function xferSubmit() {
  if (xferSubmitting || $('xStart').disabled) return;
  const body = {
    project: $('xProject').value.trim(), host: $('xHost').value.trim(), port: $('xPort').value.trim() || '22',
    user: $('xUser').value.trim(), authType: $('xAuth').value, password: $('xPassword').value, src: $('xSrc').value.trim(),
  };
  if (!body.project || !body.host || !body.user || !body.src) return alert('Isi project, host, user, source path');
  if (body.authType === 'password' && !body.password) return alert('Isi password SSH');
  xferSubmitting = true;
  try {
    if (!confirm(`Start transfer ke ${body.project}/storage/app/public dari ${body.user}@${body.host}?`)) return;
    setXferBusy(true);
    const r = await api('POST', '/api/deploy/transfer', body);
    $('xPassword').value = '';
    xferActiveId = r.id;
    $('xCancel').style.display = '';
    xferPoll();
  } catch (e) { setXferBusy(false); alert('Error: ' + e.message); }
  finally { xferSubmitting = false; }
}
async function xferPoll() {
  if (!xferActiveId) return;
  try {
    const d = await api('GET', `/api/deploy/transfer/status?id=${encodeURIComponent(xferActiveId)}`);
    const t = d.transfer || {};
    $('xStatus').innerHTML = `Transfer <strong>${t.name || ''}</strong>: ` +
      (t.exitCode !== null && t.exitCode !== undefined ? (t.exitCode === 0 ? '<strong style="color:var(--ok)">SELESAI OK</strong>' : `<strong style="color:var(--bad)">GAGAL (exit ${t.exitCode})</strong>`) : (t.running ? '<strong>BERJALAN…</strong> (biarkan, bisa lama untuk folder besar)' : `status job: ${d.status}`));
    $('xLog').textContent = t.logTail || (t.name ? '(belum ada log)' : '(menyiapkan: validasi, cek koneksi, install sshpass jika perlu…)');
    const active = d.status === 'running' || d.status === 'running-transfer';
    const finished = t.exitCode !== null && t.exitCode !== undefined;
    if (active && !finished) {
      setXferBusy(true);
      $('xCancel').style.display = '';
      clearTimeout(xferPollTimer);
      xferPollTimer = setTimeout(xferPoll, active && !t.name ? 2000 : 5000);
    } else {
      setXferBusy(false);
      $('xCancel').style.display = 'none';
    }
    deployJobsRefresh(true);
  } catch (e) { $('xStatus').textContent = 'Error: ' + e.message; }
}

// ---- Un-deploy ----
let undTargets = [];
let undActiveId = null;
let undPollTimer = null;

function undRenderInfo() {
  const t = undTargets.find((x) => x.dir === $('undTarget').value);
  const db = t && t.db;
  const dbShared = !!(db && db.sharedWith && db.sharedWith.length);
  const userShared = !!(db && db.userSharedWith && db.userSharedWith.length);
  const dbLocal = !!(db && db.local !== false);
  $('undDropDb').disabled = !db || dbShared || !dbLocal;
  $('undDropDbUser').disabled = !db || !db.user || dbShared || userShared || !dbLocal;
  $('undRemoveSsl').disabled = !t || !t.ssl;
  if (!db || dbShared || !dbLocal) $('undDropDb').checked = false;
  if (!db || !db.user || dbShared || userShared || !dbLocal) $('undDropDbUser').checked = false;
  if (!t || !t.ssl) $('undRemoveSsl').checked = false;
  $('undDbLabel').textContent = db
    ? `(${db.name}${db.user ? ' / ' + db.user : ''}${dbShared ? ' — dipakai juga oleh ' + db.sharedWith.join(', ') : ''}${!dbLocal ? ' — host/port bukan MySQL lokal' : ''})`
    : '';
  $('undDbUserLabel').textContent = db && db.user
    ? `(${db.user}${userShared ? ' — dipakai juga oleh ' + db.userSharedWith.join(', ') : ''})`
    : '';
  if (!t) {
    $('undDropDb').checked = false;
    $('undDropDbUser').checked = false;
    $('undRemoveSsl').checked = false;
    $('undInfo').textContent = 'Pilih project...';
    $('undStart').disabled = true;
    return;
  }
  const domains = t.domains.length
    ? t.domains.map(escHtml).join(', ')
    : '<span style="color:var(--warn)">(tanpa vhost nginx)</span>';
  const dbTxt = db
    ? `${escHtml(db.name)}${db.user ? ' / ' + escHtml(db.user) : ''} <span style="opacity:.7">(${escHtml(db.source)}${db.host ? ', host ' + escHtml(db.host) : ''})</span>` +
      (dbShared ? ` <span style="color:var(--warn)">— DB dipakai juga oleh ${escHtml(db.sharedWith.join(', '))}</span>` : '') +
      (userShared ? ` <span style="color:var(--warn)">— user dipakai juga oleh ${escHtml(db.userSharedWith.join(', '))}</span>` : '') +
      (!dbLocal ? ' <span style="color:var(--warn)">— host/port bukan MySQL lokal, drop DB dinonaktifkan</span>' : '')
    : '<span style="color:var(--warn)">tidak terdeteksi</span>';
  $('undInfo').innerHTML = `<div><strong>${escHtml(t.dir)}</strong> · ${escHtml(t.framework)}${t.git ? ' · git repo' : ''}</div>
    <div style="font-family:var(--font-mono);font-size:11px;margin-top:3px">${escHtml(t.path)}</div>
    <div style="margin-top:4px">Domain: ${domains}</div>
    <div style="margin-top:4px">Database: ${dbTxt}</div>`;
  $('undStart').disabled = false;
}

async function undLoadTargets() {
  try {
    const d = await api('GET', '/api/undeploy/targets');
    undTargets = d.targets || [];
    const prev = $('undTarget').value;
    $('undTarget').innerHTML = undTargets.length
      ? '<option value="">— pilih project —</option>' + undTargets.map((t) => {
          const dm = t.domains.length ? ' — ' + t.domains.join(', ') : '';
          const db = t.db ? ' — DB ' + t.db.name : '';
          return `<option value="${escHtml(t.dir)}">${escHtml(t.dir + dm + db)}</option>`;
        }).join('')
      : '<option value="">Tidak ada project terdeteksi</option>';
    if (undTargets.some((t) => t.dir === prev)) $('undTarget').value = prev;
    undRenderInfo();
  } catch (e) {
    undTargets = [];
    $('undTarget').innerHTML = '<option value="">Gagal memuat project</option>';
    $('undInfo').textContent = 'Error: ' + e.message;
    $('undStart').disabled = true;
  }
}

async function openUndeployForSite(siteId) {
  const s = rawSites.find((x) => x.id === siteId);
  if (!s) return;
  if (!s.root) return alert('Site ini tidak punya root folder, jadi tidak ada project yang bisa di-undeploy.');
  // Tampilkan view dulu tanpa refresh, pilih target, baru ubah hash. Kalau hash diubah
  // lebih awal, hashchange bisa memuat ulang daftar dan menghapus pilihan yang baru diset.
  navigateView('deploy', false);
  await undLoadTargets();
  // Hanya root project itu sendiri (WordPress) atau <project>/public (Laravel).
  // Jangan pakai startsWith: root /var/www/group/subproject bukan milik target /var/www/group.
  const root = s.root.replace(/\/+$/, '');
  const t = undTargets.find((x) => root === x.path || root === x.path + '/public');
  if (!t) return alert(`Project untuk ${s.root} tidak terdeteksi sebagai folder project langsung di server.`);
  $('undTarget').value = t.dir;
  undRenderInfo();
  if (location.hash !== '#/deploy') location.hash = '#/deploy';
  $('undeployCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  setTimeout(() => $('undConfirm').focus(), 250);
}

async function undSubmit() {
  const t = undTargets.find((x) => x.dir === $('undTarget').value);
  if (!t) return alert('Pilih project yang akan di-undeploy');
  const confirmName = $('undConfirm').value.trim();
  if (confirmName !== t.dir) return alert(`Ketik nama folder persis: ${t.dir}`);
  if (!$('undPassword').value) return alert('Password akun wajib diisi');
  const dropDb = $('undDropDb').checked && !$('undDropDb').disabled && t.db && t.db.local !== false;
  const dropDbUser = dropDb && $('undDropDbUser').checked && !$('undDropDbUser').disabled;
  const removeSsl = $('undRemoveSsl').checked && !$('undRemoveSsl').disabled;
  const lines = [
    `UN-DEPLOY ${t.dir}`,
    '',
    `Folder  : ${t.path} (termasuk .git)`,
    `Nginx   : ${t.domains.join(', ') || '(tidak ada vhost)'}`,
    'Worker  : supervisor + cron project dihapus',
    dropDb ? `Database: ${t.db.name} (backup otomatis dulu)` : 'Database: dibiarkan',
    dropDbUser ? `DB user : ${t.db.user}` : 'DB user : dibiarkan',
    removeSsl ? `SSL     : ${t.domains.join(', ') || '(tidak ada)'}` : 'SSL     : dibiarkan',
    '',
    'Tindakan ini TIDAK BISA DIBATALKAN. Lanjutkan?',
  ];
  if (!confirm(lines.join('\n'))) return;
  const btn = $('undStart');
  btn.disabled = true;
  $('undStatus').textContent = 'Memulai un-deploy...';
  $('undOutput').textContent = '';
  $('undSteps').innerHTML = '';
  try {
    const r = await api('POST', '/api/undeploy', {
      dir: t.dir, confirm: confirmName, password: $('undPassword').value,
      dbName: dropDb && t.db ? t.db.name : '',
      dbUser: dropDbUser && t.db ? t.db.user : '',
      dropDb, dropDbUser, removeSsl,
    });
    $('undPassword').value = '';
    undActiveId = r.id;
    undPoll();
    deployJobsRefresh(true);
  } catch (e) {
    btn.disabled = false;
    $('undStatus').textContent = 'Gagal: ' + e.message;
    alert('Error: ' + e.message);
  }
}

async function undPoll() {
  if (!undActiveId) return;
  try {
    const d = await api('GET', `/api/deploy/status?id=${encodeURIComponent(undActiveId)}`);
    const cls = d.status === 'done' ? 'ok' : (d.status === 'failed' ? 'down' : '');
    $('undStatus').innerHTML = `<span class="pill ${cls}">${escHtml(d.status)}</span> ${escHtml(d.label)}`;
    $('undSteps').innerHTML = d.steps.map(depStepPill).join('') || '<span style="color:var(--mut);font-size:12px">Menunggu...</span>';
    const last = [...d.steps].reverse().find((s) => s.output) || d.steps[d.steps.length - 1];
    $('undOutput').textContent = (last && last.output ? `--- ${last.name} ---\n${last.output}` : '(belum ada output)');
    deployJobsRefresh(true);
    if (d.status === 'running') {
      clearTimeout(undPollTimer);
      undPollTimer = setTimeout(undPoll, 3000);
    } else {
      undActiveId = null;
      $('undStart').disabled = false;
      await undLoadTargets();
    }
  } catch (e) {
    $('undStatus').textContent = 'Error: ' + e.message;
    $('undStart').disabled = false;
    undActiveId = null;
  }
}

// Un-deploy events
$('undRefresh').addEventListener('click', undLoadTargets);
$('undTarget').addEventListener('change', undRenderInfo);
$('undStart').addEventListener('click', undSubmit);
$('undConfirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') undSubmit(); });
$('undPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') undSubmit(); });

// Rename project / database (dari menu ▾ Git Deployments)
let rnTarget = null;
let rnMode = 'dir';
let rnPollTimer = null;
async function openRenameModal(rel, mode) {
  rnTarget = null;
  rnMode = mode;
  clearTimeout(rnPollTimer);
  $('rnModalTitle').textContent = `Rename ${mode === 'db' ? 'Database' : 'Folder'}: ${rel}`;
  for (const id of ['rnDirRow', 'rnHelpDir']) $(id).style.display = mode === 'dir' ? '' : 'none';
  for (const id of ['rnDbRow', 'rnHelpDb']) $(id).style.display = mode === 'db' ? '' : 'none';
  ['rnNewDir', 'rnNewDb', 'rnPassword'].forEach((id) => { $(id).value = ''; });
  $('rnOutput').style.display = 'none';
  $('rnCurrent').textContent = '';
  $('rnStatus').innerHTML = loadingHtml('Memuat info project…');
  $('rnStart').disabled = true;
  $('rnNewDb').disabled = true;
  $('rnModal').classList.add('open');
  try {
    const t = (await api('GET', '/api/rename/target?relPath=' + encodeURIComponent(rel))).target;
    rnTarget = t;
    const ok = t.db && t.db.local !== false && !(t.db.sharedWith && t.db.sharedWith.length);
    $('rnDirLabel').textContent = `(sekarang: ${t.name})`;
    $('rnNewDb').disabled = !ok;
    if (mode === 'db') $('rnStart').disabled = !ok;
    $('rnDbLabel').textContent = ok ? `(sekarang: ${t.db.name})` : '(tidak tersedia: DB tidak terdeteksi / bukan lokal / dipakai project lain)';
    $('rnCurrent').innerHTML = mode === 'db'
      ? (t.db ? `Database saat ini: <strong style="font-family:var(--font-mono)">${escHtml(t.db.name)}</strong> <span style="color:var(--mut)">(${escHtml(t.db.source)}${t.db.user ? ', user ' + escHtml(t.db.user) : ''})</span>` : 'Database tidak terdeteksi')
      : `Folder saat ini: <strong style="font-family:var(--font-mono)">${escHtml(t.name)}</strong> <span style="color:var(--mut)">(${escHtml(t.path)})</span>`;
    $('rnStatus').textContent = '';
    $('rnStart').disabled = mode === 'db' && !ok;
  } catch (e) { $('rnStatus').textContent = 'Error: ' + e.message; }
}
async function rnSubmit() {
  const t = rnTarget;
  if (!t) return;
  const newDir = rnMode === 'dir' ? $('rnNewDir').value.trim() : '';
  const newDb = rnMode === 'db' && !$('rnNewDb').disabled ? $('rnNewDb').value.trim() : '';
  if (!newDir && !newDb) return alert(rnMode === 'db' ? 'Isi nama database baru' : 'Isi nama folder baru');
  if (!$('rnPassword').value) return alert('Password akun wajib diisi');
  if (!confirm(`RENAME ${t.dir}\n\n${newDir ? `Folder  : ${t.name} -> ${newDir}\n` : ''}${newDb ? `Database: ${t.db.name} -> ${newDb}\n` : ''}\nLanjutkan?`)) return;
  $('rnStart').disabled = true;
  $('rnStatus').textContent = 'Memulai rename...';
  try {
    const r = await api('POST', '/api/rename', { dir: t.dir, newDir, newDb, dbName: t.db ? t.db.name : '', password: $('rnPassword').value });
    $('rnPassword').value = '';
    rnPoll(r.id);
  } catch (e) {
    $('rnStart').disabled = false;
    $('rnStatus').textContent = 'Gagal: ' + e.message;
  }
}
async function rnPoll(id) {
  try {
    const d = await api('GET', `/api/deploy/status?id=${encodeURIComponent(id)}`);
    const cls = d.status === 'done' ? 'ok' : (d.status === 'failed' ? 'down' : '');
    $('rnStatus').innerHTML = `<span class="pill ${cls}">${escHtml(d.status)}</span> ${escHtml(d.label)}`;
    const last = [...d.steps].reverse().find((s) => s.output) || d.steps[d.steps.length - 1];
    $('rnOutput').style.display = '';
    $('rnOutput').textContent = last && last.output ? `--- ${last.name} ---\n${last.output}` : '(belum ada output)';
    if (d.status === 'running') { rnPollTimer = setTimeout(() => rnPoll(id), 3000); return; }
    if (d.status === 'done') gitProjects();
    $('rnStart').disabled = d.status === 'done';
  } catch (e) {
    $('rnStatus').textContent = 'Error: ' + e.message;
    $('rnStart').disabled = false;
  }
}
const closeRnModal = () => { clearTimeout(rnPollTimer); $('rnModal').classList.remove('open'); };
$('rnModalClose').addEventListener('click', closeRnModal);
$('rnCancel').addEventListener('click', closeRnModal);
$('rnModal').addEventListener('click', (e) => { if (e.target === $('rnModal')) closeRnModal(); });
$('rnStart').addEventListener('click', rnSubmit);

// UI Events
$('gitSearch').addEventListener('input', renderGitProjects);
try { $('gitGroup').value = localStorage.getItem('gitGroup') || 'project'; } catch {}
$('gitGroup').addEventListener('change', () => { try { localStorage.setItem('gitGroup', $('gitGroup').value); } catch {} renderGitProjects(); });
$('gitProjFilter').addEventListener('change', () => { try { localStorage.setItem('gitProjFilter', $('gitProjFilter').value); } catch {} renderGitProjects(); });

$('gitRefresh').addEventListener('click', () => {
  if ($('gitRefresh').classList.contains('is-loading')) return;
  gitSig = '';
  gitProjects(true);
});

$('gitBatchPull').addEventListener('click', doBatchPull);

$('gitList').addEventListener('change', (e) => {
  if (e.target.classList.contains('group-check')) {
    const grp = e.target.closest('.git-group');
    if (grp) {
      grp.querySelectorAll('.repo-check').forEach(c => c.checked = e.target.checked);
    }
  }
  updateBatchButton();
});

let seedRel = null;
const closePullMenus = () => document.querySelectorAll('.pull-menu.open').forEach(m => m.classList.remove('open'));
document.addEventListener('click', (e) => { if (!e.target.closest('.pull-split')) closePullMenus(); });

async function openSeedModal(rel) {
  seedRel = rel;
  $('seedModalTitle').textContent = `Run Seeder: ${rel}`;
  $('seedList').innerHTML = loadingHtml('Loading…');
  $('seedOut').style.display = 'none';
  $('seedRun').disabled = true;
  $('seedModal').classList.add('open');
  try {
    const d = await j('/api/git/seeders?relPath=' + encodeURIComponent(rel));
    const list = d.seeders || [];
    $('seedList').innerHTML = list.length
      ? list.map(s => `<label><input type="checkbox" class="seed-chk" value="${escHtml(s)}" /> ${escHtml(s)}</label>`).join('')
      : '<span style="color:var(--mut);font-size:12px;padding:6px 8px;display:block">Tidak ada seeder di database/seeders</span>';
  } catch (e) {
    $('seedList').innerHTML = `<span style="color:var(--bad);font-size:12px;padding:6px 8px;display:block">${escHtml(e.message || 'Gagal memuat seeder')}</span>`;
  }
}
$('seedList').addEventListener('change', () => {
  $('seedRun').disabled = !document.querySelector('.seed-chk:checked');
});
$('seedRun').addEventListener('click', async () => {
  const classes = Array.from(document.querySelectorAll('.seed-chk:checked')).map(c => c.value);
  if (!classes.length) return;
  if (!confirm(`Jalankan ${classes.length} seeder di ${seedRel}?\n\n${classes.join('\n')}`)) return;
  const btn = $('seedRun');
  btn.disabled = true; btn.textContent = 'Running…';
  const out = $('seedOut');
  out.style.display = ''; out.className = 'modal-body'; out.textContent = 'Menjalankan…';
  try {
    const d = await api('POST', '/api/git/seed', { relPath: seedRel, classes });
    out.textContent = d.output || 'Done';
    out.classList.add('ok');
  } catch (e) {
    out.textContent = e.message;
    out.classList.add('err');
  }
  btn.textContent = 'Run Selected';
  btn.disabled = !document.querySelector('.seed-chk:checked');
});
const closeSeedModal = () => $('seedModal').classList.remove('open');
$('seedModalClose').addEventListener('click', closeSeedModal);
$('seedCancel').addEventListener('click', closeSeedModal);
$('seedModal').addEventListener('click', (e) => { if (e.target === $('seedModal')) closeSeedModal(); });

// Ganti branch: state null = dialog tertutup. Hasil fetch lama diabaikan bila dialog sudah dibuka ulang.
let branchState = null;
const branchPicked = () => (document.querySelector('.branch-opt:checked') || {}).value;
function updateBranchRun() {
  const s = branchState;
  $('branchRun').disabled = !s || s.busy || !branchPicked() || (!s.isDev && $('branchConfirm').value.trim() !== s.name);
}
function renderBranchList() {
  const q = $('branchSearch').value.trim().toLowerCase(), keep = branchPicked();
  const list = branchState.branches.filter(b => b.name.toLowerCase().includes(q));
  $('branchList').innerHTML = list.map(b => {
    const cur = b.name === branchState.current;
    return `<label><input type="radio" name="branchOpt" class="branch-opt" value="${escHtml(b.name)}"${cur ? ' disabled' : ''}${b.name === keep ? ' checked' : ''} /> ${escHtml(b.name)} <span style="color:var(--mut);margin-left:auto">${cur ? 'aktif' : escHtml(b.time)}</span></label>`;
  }).join('') || '<span style="color:var(--mut);font-size:12px;padding:6px 8px;display:block">Tidak ada branch yang cocok</span>';
  updateBranchRun();
}
function branchError(msg) {
  $('branchErr').textContent = msg;
  $('branchErr').style.display = msg ? '' : 'none';
}
async function openBranchModal(rel) {
  const repo = rawGitProjects.find(r => r.relPath === rel);
  if (!repo) return;
  const s = branchState = { rel, name: repo.name, isDev: repo.isDev, current: repo.branch, branches: [], busy: false };
  $('branchModalTitle').textContent = `Ganti Branch: ${rel}`;
  $('branchCurrent').textContent = repo.branch;
  $('branchSearch').value = $('branchConfirm').value = '';
  $('branchSearch').disabled = true;
  $('branchConfirmName').textContent = repo.name;
  $('branchConfirmWrap').style.display = repo.isDev ? 'none' : 'block';
  $('branchList').innerHTML = loadingHtml('Mengambil branch dari remote…');
  $('branchRun').textContent = 'Ganti';
  branchError('');
  updateBranchRun();
  $('branchModal').classList.add('open');
  try {
    const d = await api('GET', '/api/git/branches?relPath=' + encodeURIComponent(rel));
    if (branchState !== s) return;
    s.current = d.current; s.branches = d.branches;
    $('branchCurrent').textContent = d.current;
    $('branchSearch').disabled = false;
    renderBranchList();
  } catch (e) {
    if (branchState !== s) return;
    $('branchList').innerHTML = '';
    branchError(e.message || 'Gagal memuat branch');
  }
}
const closeBranchModal = () => { branchState = null; $('branchModal').classList.remove('open'); };
$('branchSearch').addEventListener('input', renderBranchList);
$('branchList').addEventListener('change', updateBranchRun);
$('branchConfirm').addEventListener('input', updateBranchRun);
$('branchModalClose').addEventListener('click', closeBranchModal);
$('branchCancel').addEventListener('click', closeBranchModal);
$('branchModal').addEventListener('click', (e) => { if (e.target === $('branchModal')) closeBranchModal(); });
$('branchRun').addEventListener('click', async () => {
  const s = branchState, branch = branchPicked();
  if (!s || !branch) return;
  s.busy = true;
  $('branchRun').textContent = 'Mengirim…';
  branchError('');
  updateBranchRun();
  let r;
  try {
    r = await runGitJob('/api/git/switch', s.rel, { branch, confirm: $('branchConfirm').value.trim() }, () => { if (branchState === s) closeBranchModal(); });
  } catch (e) {
    if (branchState !== s) return;
    s.busy = false;
    $('branchRun').textContent = 'Ganti';
    branchError(e.message);
    updateBranchRun();
    return;
  }
  $('gitModalTitle').textContent = `Ganti Branch ${r.ok ? 'Selesai' : 'Gagal'}: ${s.rel} → ${branch}`;
  $('gitModalBody').textContent = r.output;
  $('gitModalBody').className = 'modal-body ' + (r.ok ? 'ok' : 'err');
  $('gitModal').classList.add('open');
  gitProjects();
});

let envRel = null;
async function openEnvModal(rel) {
  envRel = rel;
  $('envModalTitle').textContent = `Edit .env: ${rel}`;
  const ta = $('envText');
  ta.value = 'Loading…'; ta.disabled = true;
  $('envSave').disabled = true;
  $('envOut').style.display = 'none';
  $('envModal').classList.add('open');
  try {
    const d = await j('/api/git/env?relPath=' + encodeURIComponent(rel));
    ta.value = d.content || '';
    ta.disabled = false;
    $('envSave').disabled = false;
  } catch (e) {
    ta.value = e.message || 'Gagal memuat .env';
  }
}
$('envSave').addEventListener('click', async () => {
  if (!confirm(`Simpan .env di ${envRel} lalu jalankan optimize:clear?`)) return;
  const btn = $('envSave');
  btn.disabled = true; btn.textContent = 'Saving…';
  const out = $('envOut');
  out.style.display = ''; out.className = 'modal-body'; out.textContent = 'Menyimpan…';
  try {
    const d = await api('POST', '/api/git/env', { relPath: envRel, content: $('envText').value });
    out.textContent = d.output || 'Done';
    out.classList.add('ok');
  } catch (e) {
    out.textContent = e.message;
    out.classList.add('err');
  }
  btn.textContent = 'Save & Optimize Clear';
  btn.disabled = false;
});
const closeEnvModal = () => $('envModal').classList.remove('open');
$('envModalClose').addEventListener('click', closeEnvModal);
$('envCancel').addEventListener('click', closeEnvModal);

let termRel = null;
function openTermModal(rel) {
  termRel = rel;
  $('termModalTitle').textContent = `Terminal: ${rel}`;
  $('termOut').textContent = '';
  $('termModal').classList.add('open');
  $('termInput').focus();
}
$('termForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const cmd = $('termInput').value.trim();
  if (!cmd) return;
  const out = $('termOut');
  const btn = $('termRun');
  btn.disabled = true; $('termInput').disabled = true;
  out.textContent += `$ ${cmd}\n`;
  try {
    const d = await api('POST', '/api/git/terminal', { relPath: termRel, command: cmd });
    out.textContent += (d.output || '') + '\n';
  } catch (err) {
    out.textContent += `[error] ${err.message}\n`;
  }
  $('termInput').value = '';
  btn.disabled = false; $('termInput').disabled = false;
  $('termInput').focus();
  out.scrollTop = out.scrollHeight;
});
const closeTermModal = () => $('termModal').classList.remove('open');
$('termModalClose').addEventListener('click', closeTermModal);
$('termModal').addEventListener('click', (e) => { if (e.target === $('termModal')) closeTermModal(); });

let dbSyncTarget = null;
let dbSyncSources = [];
async function openDbSyncModal(rel) {
  dbSyncTarget = rel;
  $('dbSyncModalTitle').textContent = `Sync DB ke: ${rel}`;
  $('dbSyncTargetInfo').textContent = rel;
  $('dbSyncSource').innerHTML = '<option value="">Memuat sumber database…</option>';
  $('dbSyncSource').disabled = true;
  $('dbSyncSrcDb').textContent = '—';
  $('dbSyncDstDb').textContent = '—';
  $('dbSyncSrcSize').textContent = ''; $('dbSyncDstSize').textContent = '';
  $('dbSyncPassword').value = '';
  $('dbSyncErr').style.display = 'none';
  $('dbSyncRun').disabled = true;
  $('dbSyncModal').classList.add('open');
  try {
    const d = await j('/api/git/db/sources?relPath=' + encodeURIComponent(rel));
    dbSyncSources = d.sources || [];
    $('dbSyncDstDb').textContent = d.target.db || '(DB kosong di .env)';
    $('dbSyncDstSize').dataset.rel = rel + '|' + (d.target.db || '');
    showSyncSizes('dbSyncDstSize', rel, d.target.db);
    if (!dbSyncSources.length) {
      $('dbSyncSource').innerHTML = '<option value="">Tidak ada project lain dengan DB</option>';
      return;
    }
    $('dbSyncSource').innerHTML = dbSyncSources.map(s => {
      const isDef = s.relPath === d.defaultSource ? 'selected' : '';
      return `<option value="${escHtml(s.relPath)}" ${isDef}>${escHtml(s.name)} (DB: ${escHtml(s.db)})</option>`;
    }).join('');
    $('dbSyncSource').disabled = false;
    updateDbSyncSelection();
    $('dbSyncRun').disabled = false;
  } catch (err) {
    $('dbSyncErr').textContent = err.message || 'Gagal memuat daftar project';
    $('dbSyncErr').style.display = '';
  }
}
async function showSyncSizes(elId, rel, db) {
  const el = $(elId);
  if (!rel) { el.textContent = ''; return; }
  el.textContent = 'Menghitung ukuran…';
  try {
    const d = await j(`/api/git/db/sizes?relPath=${encodeURIComponent(rel)}&db=${encodeURIComponent(db || '')}`);
    if (el.dataset.rel !== rel + '|' + db) return; // pilihan sudah berganti
    const f = (v) => v == null ? '—' : fmtBytes(v);
    el.innerHTML = `DB: <b>${f(d.db)}</b><br>Project: <b>${f(d.project)}</b><br>storage/app/public: <b>${f(d.storage)}</b>`;
  } catch { if (el.dataset.rel === rel + '|' + db) el.textContent = 'Ukuran gagal dimuat'; }
}
function updateDbSyncSelection() {
  const sel = $('dbSyncSource').value;
  const s = dbSyncSources.find(x => x.relPath === sel);
  $('dbSyncSrcDb').textContent = s ? s.db : '—';
  $('dbSyncSrcSize').dataset.rel = s ? s.relPath + '|' + s.db : '';
  showSyncSizes('dbSyncSrcSize', s && s.relPath, s && s.db);
}
$('dbSyncSource').addEventListener('change', updateDbSyncSelection);
const closeDbSyncModal = () => { $('dbSyncModal').classList.remove('open'); dbSyncTarget = null; };
$('dbSyncModalClose').addEventListener('click', closeDbSyncModal);
$('dbSyncCancel').addEventListener('click', closeDbSyncModal);
$('dbSyncModal').addEventListener('click', (e) => { if (e.target === $('dbSyncModal')) closeDbSyncModal(); });
$('dbSyncRun').addEventListener('click', async () => {
  if (!dbSyncTarget) return;
  const sourceRel = $('dbSyncSource').value;
  if (!sourceRel) return alert('Pilih project sumber');
  const password = $('dbSyncPassword').value;
  if (!password) {
    $('dbSyncErr').textContent = 'Password akun wajib diisi untuk konfirmasi';
    $('dbSyncErr').style.display = '';
    $('dbSyncPassword').focus();
    return;
  }
  const s = dbSyncSources.find(x => x.relPath === sourceRel);
  const srcDb = s ? s.db : sourceRel;
  const dstDb = $('dbSyncDstDb').textContent;
  const syncStorage = $('dbSyncStorage').checked;
  const storageNote = syncStorage ? '\n+ Storage dev akan dibersihkan & disalin dari source' : '';
  if (!confirm(`Konfirmasi overwrite database:\n\nSumber: ${srcDb} (read-only, aman)\nTarget: ${dstDb} (akan ditimpa data terbaru)${storageNote}\n\nDatabase target akan dibackup otomatis sebelum ditimpa. Lanjutkan?`)) return;

  const btn = $('dbSyncRun');
  btn.disabled = true;
  btn.textContent = 'Menyalin DB…';
  $('dbSyncErr').style.display = 'none';

  const targetRel = dbSyncTarget;
  let r;
  try {
    // Validasi + password dicek di server sebelum job dibuat, jadi salah password tetap tampil di modal ini.
    // Modal ditutup begitu job diterima server; progress lanjut di kartu repo.
    r = await runGitJob('/api/git/db/sync', targetRel, { sourceRelPath: sourceRel, password, syncStorage }, closeDbSyncModal);
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '⇄ Sync DB Sekarang';
    $('dbSyncErr').textContent = err.message;
    $('dbSyncErr').style.display = '';
    $('dbSyncPassword').select();
    return;
  }
  closeDbSyncModal();
  btn.textContent = '⇄ Sync DB Sekarang';
  $('gitModalTitle').textContent = `Sync DB ${r.ok ? 'Selesai' : 'Gagal'}: ${dstDb}`;
  $('gitModalBody').textContent = r.output || 'Sukses';
  $('gitModalBody').className = 'modal-body ' + (r.ok ? 'ok' : 'err');
  $('gitModal').classList.add('open');
  gitProjects();
});

async function doComposerUpdate(rel) {
  if (!confirm(`Jalankan "composer update" di ${rel}?\n\nIni memperbarui dependency & composer.lock, bisa memakan beberapa menit.`)) return;
  $('gitModalTitle').textContent = `Composer Update: ${rel}`;
  $('gitModalBody').className = 'modal-body';
  $('gitModalBody').textContent = 'Menjalankan composer update… (bisa beberapa menit)';
  $('gitModal').classList.add('open');
  try {
    const d = await api('POST', '/api/git/composer', { relPath: rel });
    $('gitModalBody').textContent = d.output || 'Done';
    $('gitModalBody').className = 'modal-body ok';
  } catch (err) {
    $('gitModalBody').textContent = err.message;
    $('gitModalBody').className = 'modal-body err';
  }
  gitProjects();
}

$('gitList').addEventListener('click', async (e) => {
  const catTog = e.target.closest('.git-cat-toggle');
  if (catTog) {
    const c = catTog.dataset.catToggle;
    if (gitCollapsed.has(c)) gitCollapsed.delete(c); else gitCollapsed.add(c);
    gitSaveCollapsed();
    renderGitProjects();
    return;
  }
  const dbsyncBtn = e.target.closest('.act-dbsync');
  if (dbsyncBtn) { closePullMenus(); openDbSyncModal(dbsyncBtn.dataset.rel); return; }
  const catBtn = e.target.closest('.act-cat');
  if (catBtn) {
    closePullMenus();
    const v = prompt('Kategori (mis. dev, staging, production). Kosongkan untuk deteksi otomatis:', catBtn.dataset.cat);
    if (v === null) return;
    j('/api/git/category', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ relPath: catBtn.dataset.rel, category: v }) })
      .then(() => gitProjects()).catch(err => alert(err.message || 'Gagal'));
    return;
  }
  const renBtn = e.target.closest('.act-rename');
  if (renBtn) { closePullMenus(); openRenameModal(renBtn.dataset.rel, renBtn.dataset.mode); return; }
  const termBtn = e.target.closest('.act-term');
  if (termBtn) { closePullMenus(); openTermModal(termBtn.dataset.rel); return; }
  const compBtn = e.target.closest('.act-composer');
  if (compBtn) { closePullMenus(); doComposerUpdate(compBtn.dataset.rel); return; }
  const envBtn = e.target.closest('.act-env');
  if (envBtn) { closePullMenus(); openEnvModal(envBtn.dataset.rel); return; }
  const more =e.target.closest('.btn-pull-more');
  if (more) {
    const menu = more.parentElement.querySelector('.pull-menu');
    const wasOpen = menu.classList.contains('open');
    closePullMenus();
    if (!wasOpen) menu.classList.add('open');
    return;
  }
  const branchBtn = e.target.closest('.act-branch');
  if (branchBtn) { closePullMenus(); openBranchModal(branchBtn.dataset.rel); return; }
  const seedBtn = e.target.closest('.act-seed');
  if (seedBtn) { closePullMenus(); openSeedModal(seedBtn.dataset.rel); return; }
  const logA = e.target.closest('.git-job-log');
  if (logA) {
    e.preventDefault();
    const rel = logA.dataset.rel;
    try {
      const job = (await j('/api/git/jobs?rel=' + encodeURIComponent(rel))).job;
      $('gitModalTitle').textContent = `Update: ${rel}`;
      $('gitModalBody').textContent = job.output || job.error || 'Done';
      $('gitModalBody').className = 'modal-body ' + (job.ok ? 'ok' : 'err');
      $('gitModal').classList.add('open');
    } catch {}
    return;
  }
  const btn = e.target.closest('.btn-pull');
  if (btn && btn.dataset.rel) {
    const rel = btn.dataset.rel;
    const r = await doPull(rel, btn);
    $('gitModalTitle').textContent = `Update: ${rel}`;
    $('gitModalBody').textContent = r.output;
    $('gitModalBody').className = 'modal-body ' + (r.ok ? 'ok' : 'err');
    $('gitModal').classList.add('open');
    gitProjects();
    return;
  }

  // Click card to toggle checkbox
  if (!e.target.classList.contains('git-check')) {
    const item = e.target.closest('.git-item');
    if (item) {
      const chk = item.querySelector('.repo-check');
      if (chk) {
        chk.checked = !chk.checked;
        updateBatchButton();
      }
    }
  }
});

$('gitModalClose').addEventListener('click', () => $('gitModal').classList.remove('open'));
$('tsModalClose').addEventListener('click', () => $('tsModal').classList.remove('open'));
$('gitModal').addEventListener('click', (e) => {
  if (e.target === $('gitModal')) $('gitModal').classList.remove('open');
});
$('tsModal').addEventListener('click', (e) => { if (e.target === $('tsModal')) $('tsModal').classList.remove('open'); });

// Backup Events
$('backupRefreshBtn').addEventListener('click', backups);
$('sitesRefresh').addEventListener('click', sites);
$('sitesSearch').addEventListener('input', renderSites);
$('sitesFilter').addEventListener('change', renderSites);
$('sitesList').addEventListener('click', (e) => {
  const c = e.target.closest('[data-cfg-site]');
  if (c) return openSiteConfig(c.dataset.cfgSite);
  const b = e.target.closest('[data-del-site]');
  if (b) openSiteDelete(b.dataset.delSite);
  const u = e.target.closest('[data-und-site]');
  if (u) return openUndeployForSite(u.dataset.undSite);
});
$('siteCfgClose').addEventListener('click', () => $('siteCfgModal').classList.remove('open'));
$('siteCfgModal').addEventListener('click', (e) => { if (e.target === $('siteCfgModal')) $('siteCfgModal').classList.remove('open'); });
$('siteCfgCopy').addEventListener('click', async () => {
  const b = $('siteCfgCopy');
  try { await navigator.clipboard.writeText($('siteCfgContent').textContent); b.textContent = 'Copied ✓'; }
  catch { b.textContent = 'Gagal'; }
  setTimeout(() => { b.textContent = 'Copy'; }, 1500);
});
$('siteDelClose').addEventListener('click', closeSiteDelete);
$('siteDelCancel').addEventListener('click', closeSiteDelete);
$('siteDelConfirm').addEventListener('click', confirmSiteDelete);
$('siteDelPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') confirmSiteDelete(); if (e.key === 'Escape') closeSiteDelete(); });
$('backupSearch').addEventListener('input', renderBackups);
$('backupList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-del-backup]');
  if (!btn) return;
  const rel = btn.dataset.delBackup;
  if (!confirm(`Hapus file backup?\n\n${rel}\n\nTindakan ini tidak bisa dibatalkan.`)) return;
  btn.disabled = true;
  try {
    await api('DELETE', '/api/backups/delete', { file: rel });
    await backups();
  } catch (err) {
    btn.disabled = false;
    alert('Gagal menghapus: ' + (err.message || err));
  }
});
$('backupFilterTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  document.querySelectorAll('#backupFilterTabs .tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  backupFilterCat = btn.dataset.cat || 'all';
  renderBackups();
});
$('btnToggleBackupLog').addEventListener('click', () => {
  const box = $('backupLogBox');
  const btn = $('btnToggleBackupLog');
  if (box.style.display === 'none') {
    box.style.display = 'block';
    btn.textContent = 'Sembunyikan Log';
  } else {
    box.style.display = 'none';
    btn.textContent = 'Tampilkan Log';
  }
});
let backupPollTimer = null;
function renderBackupProgress(st) {
  const box = $('backupProgress'), bar = $('backupProgressBar');
  box.style.display = 'block';
  const sec = Math.round(st.elapsedMs / 1000);
  const indeterminate = st.running && st.percent == null;
  bar.style.width = (indeterminate ? 100 : (st.percent || 0)) + '%';
  bar.style.opacity = indeterminate ? '.5' : '1';
  bar.style.background = (!st.running && st.ok === false) ? 'var(--err, #e5484d)' : 'var(--ok)';
  $('backupProgressPct').textContent = st.running
    ? (st.percent != null ? `~${st.percent}% · ${sec}s` : `${sec}s`)
    : (st.ok ? `100% · ${sec}s` : `Gagal · ${sec}s`);
  $('backupProgressLabel').textContent = st.running ? 'Menjalankan backup...' : (st.ok ? 'Backup selesai' : 'Backup gagal');
  const log = $('backupProgressLog');
  log.textContent = st.output || '';
  log.scrollTop = log.scrollHeight;
}
function stopBackupPoll() { clearInterval(backupPollTimer); backupPollTimer = null; }
async function pollBackup() {
  const btn = $('backupRunBtn');
  try {
    const st = await api('GET', '/api/backups/status');
    renderBackupProgress(st);
    if (st.running) {
      btn.disabled = true;
      btn.textContent = 'Menjalankan Backup...';
      return;
    }
  } catch {}
  stopBackupPoll();
  btn.disabled = false;
  btn.textContent = '▶ Jalankan Backup Sekarang';
  backups();
}
function watchBackup() {
  stopBackupPoll();
  pollBackup();
  backupPollTimer = setInterval(pollBackup, 1500);
}
$('backupRunBtn').addEventListener('click', async () => {
  if (!confirm('Jalankan proses backup MySQL sekarang di server? Ini akan mengeksekusi /usr/local/bin/backup-mysql.sh')) return;
  const btn = $('backupRunBtn');
  btn.disabled = true;
  btn.textContent = 'Menjalankan Backup...';
  try {
    await api('POST', '/api/backups/run');
    watchBackup();
  } catch (err) {
    alert(err.message || 'Gagal menjalankan backup');
    btn.disabled = false;
    btn.textContent = '▶ Jalankan Backup Sekarang';
  }
});

// Download Database (dump live)
let dbDumpItems = [];
function renderDbDump() {
  const q = $('dbDumpSearch').value.trim().toLowerCase();
  const [key, dir] = $('dbDumpSort').value.split('-');
  const items = dbDumpItems.filter((d) => d.name.toLowerCase().includes(q))
    .sort((a, b) => (key === 'size' ? a.size - b.size : a.name.localeCompare(b.name)) * (dir === 'desc' ? -1 : 1));
  $('dbDumpCount').textContent = `${items.length} / ${dbDumpItems.length} database`;
  $('dbDumpList').innerHTML = items.length ? items.map((d) => `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid var(--border)">
      <div><strong>${escHtml(d.name)}</strong> <span style="color:var(--mut);font-size:12px">${fmtBytes(d.size)}</span></div>
      <a href="/api/backups/dump?db=${encodeURIComponent(d.name)}" class="btn-sm ok" style="text-decoration:none" download>⬇ Download</a>
    </div>`).join('') : '<div style="color:var(--mut)">Tidak ada database.</div>';
}
$('dbDumpBtn').addEventListener('click', async () => {
  $('dbDumpModal').classList.add('open');
  $('dbDumpSearch').value = '';
  $('dbDumpList').innerHTML = loadingHtml('Loading…');
  try {
    dbDumpItems = (await api('GET', '/api/backups/databases')).databases || [];
    renderDbDump();
  } catch (err) { $('dbDumpList').textContent = err.message || 'Gagal memuat database'; }
});
// Statement MySQL teratas pada titik chart (pt.q, hanya tersimpan saat mysqld >= 15% CPU).
function histQueriesHtml(d) {
  const mysqlBusy = (d.top || []).some((x) => /^mysqld|^mariadbd/.test(x.n));
  const head = '<h4 class="hq-title">MySQL saat itu</h4>';
  const qh = d.qh;
  const LOW_COV = 25; // sama dengan LOW_COVERAGE_PCT di spike-context.js
  const lowCov = d.qc != null && d.qc < LOW_COV;
  const memHint = d.sw != null && d.sw >= 90 ? ` Swap ${d.sw}%: cek tekanan memori.` : '';
  const covHtml = d.qc != null
    ? `<div class="hq-note"${lowCov ? ' style="color:var(--warn,#f59e0b)"' : ''}>Query yang tertangkap menjelaskan ~${d.qc}% CPU mysqld${lowCov ? ': kemungkinan penyebab CPU bukan query.' + memHint : '.'}</div>`
    : '';
  const hiddenHtml = qh && qh.n ? `<div class="hq-note">${qh.n} eksekusi query ringan (total ${escHtml(fmtMs(qh.ms))}) disembunyikan.</div>` : '';
  if (!(d.q || []).length) {
    if (qh && qh.n) return head + `<div style="color:var(--mut)">Hanya query ringan yang tertangkap, tidak ada yang berat (&ge; 50 ms per eksekusi, &ge; 200 ms total, atau &ge; 10.000 rows).</div>` + covHtml + hiddenHtml;
    return head + `<div style="color:var(--mut)">${mysqlBusy ? 'Query tidak tertangkap untuk titik ini (titik sebelum fitur ini aktif, atau query sudah lewat dari riwayat MySQL).' : 'MySQL tidak sibuk pada titik ini.'}</div>`;
  }
  const legacy = d.qc == null && !qh; // titik lama: belum difilter, jadi jangan melabelinya "berat"
  return head + `<div class="hq-note">Statement ${legacy ? '' : 'berat '}yang selesai dalam ±10 detik, urut total waktu. Klik SQL untuk memperluas.</div>` + covHtml
    + d.q.map((q) => `<div class="hq-item${q.x ? ' hq-noidx' : ''}">
      <div class="hq-line"><strong>${escHtml(fmtMs(q.ms))}</strong> total · ${q.n}x · <span style="color:var(--mut)">${escHtml(`${q.u || '-'}@${q.d || '-'}`)}</span>${q.x ? ' <span class="pill down">no index</span>' : ''}</div>
      <div class="hq-sql" title="Klik untuk memperluas">${escHtml(q.s)}</div>
    </div>`).join('') + hiddenHtml;
}
async function showHistTop(t, label) {
  $('topProcTitle').textContent = `Proses pada ${label}`;
  $('topProcModal').classList.add('open');
  $('topProcList').innerHTML = loadingHtml('Memuat…');
  try {
    const d = await api('GET', `/api/history/top?t=${t}`);
    const b = d.b;
    const other = d.cpu != null ? Math.max(0, d.cpu - d.top.reduce((a, x) => a + x.c, 0)) : 0;
    const sysHtml = b ? `<div style="margin-bottom:8px;color:var(--mut)">User ${b.us}% · Sistem/kernel ${b.sy}% · Tunggu disk (iowait) ${b.wa}% · Steal VPS ${b.st}%${d.sw != null ? ` · Swap ${d.sw}%` : ''}${d.mem != null ? ` · RAM ${d.mem}%` : ''}</div>` : '';
    const otherHtml = d.top.length && other >= 1 ? `<div style="display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid var(--border)"><div><strong>Lainnya</strong> <span style="color:var(--mut);font-size:12px">proses kecil, kernel (kswapd), proses singkat</span></div><div style="white-space:nowrap">${other.toFixed(1)}% CPU</div></div>` : '';
    $('topProcList').innerHTML = (d.top.length ? `<div style="margin-bottom:8px;color:var(--mut)">CPU total: ${d.cpu}%</div>` : '') + sysHtml + (d.top.map((x) => `
      <div style="display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid var(--border)">
        <div><strong>${escHtml(x.n)}</strong> <span style="color:var(--mut);font-size:12px">${escHtml(x.u)} · ${escHtml(x.s)}</span></div>
        <div style="white-space:nowrap">${x.c.toFixed(1)}% CPU</div>
      </div>`).join('') + otherHtml || '<div style="color:var(--mut)">Tidak ada data proses untuk titik ini (data lama sebelum fitur ini aktif).</div>')
      + histQueriesHtml(d);
  } catch (err) { $('topProcList').textContent = err.message || 'Gagal memuat proses'; }
}
$('topProcModal').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) e.currentTarget.classList.remove('open');
  const sql = e.target.closest('.hq-sql');
  if (sql) sql.classList.toggle('open');
});
$('topProcClose').addEventListener('click', () => $('topProcModal').classList.remove('open'));
$('dbDumpSearch').addEventListener('input', renderDbDump);
$('dbDumpSort').addEventListener('change', renderDbDump);
$('dbDumpModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.classList.remove('open'); });
$('dbDumpClose').addEventListener('click', () => $('dbDumpModal').classList.remove('open'));

// File Explorer Events
$('fsBtnRefresh').addEventListener('click', () => loadFs(fsCurrentPath));
$('fsBtnUp').addEventListener('click', () => {
  if (fsParentPath) loadFs(fsParentPath);
});
$('fsFilterInput').addEventListener('input', renderFsList);

$('fsBreadcrumbs').addEventListener('click', (e) => {
  const link = e.target.closest('.fs-crumb');
  if (link && link.dataset.path) loadFs(link.dataset.path);
});

$('fsBookmarks').addEventListener('click', (e) => {
  const btn = e.target.closest('.fs-bmark');
  if (btn && btn.dataset.path) loadFs(btn.dataset.path);
});

$('fsList').addEventListener('change', (e) => {
  const cb = e.target.closest('.fs-sel');
  if (!cb) return;
  cb.checked ? fsSelected.add(cb.dataset.name) : fsSelected.delete(cb.dataset.name);
  updateFsSelUI();
});
$('fsSelAll').addEventListener('change', (e) => {
  document.querySelectorAll('#fsList .fs-sel').forEach(c => {
    c.checked = e.target.checked;
    e.target.checked ? fsSelected.add(c.dataset.name) : fsSelected.delete(c.dataset.name);
  });
  updateFsSelUI();
});
$('fsBtnDownloadSel').addEventListener('click', () => {
  if (fsSelected.size) downloadUrl(fsArchiveUrl(fsCurrentPath, [...fsSelected]));
});

$('fsList').addEventListener('click', (e) => {
  const dirEl = e.target.closest('.fs-open-dir');
  if (dirEl && dirEl.dataset.path) {
    loadFs(dirEl.dataset.path);
    return;
  }
  const fileEl = e.target.closest('.fs-preview-file');
  if (fileEl && fileEl.dataset.path) {
    previewFsFile(fileEl.dataset.path);
  }
});

$('fsPreviewModalClose').addEventListener('click', () => $('fsPreviewModal').classList.remove('open'));
$('fsPreviewModal').addEventListener('click', (e) => {
  if (e.target === $('fsPreviewModal')) $('fsPreviewModal').classList.remove('open');
});

// User Management Events
$('usersRefresh').addEventListener('click', () => users());
$('btnOpenAddUser').addEventListener('click', () => {
  $('addUsername').value = '';
  $('addPassword').value = '';
  $('addRole').value = 'viewer';
  $('addHidden').value = '';
  $('addUserErr').style.display = 'none';
  $('addUserModal').classList.add('open');
});
$('addUserModalClose').addEventListener('click', () => $('addUserModal').classList.remove('open'));
$('addUserCancel').addEventListener('click', () => $('addUserModal').classList.remove('open'));
$('addUserModal').addEventListener('click', (e) => {
  if (e.target === $('addUserModal')) $('addUserModal').classList.remove('open');
});

$('addUserForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('addUsername').value.trim();
  const password = $('addPassword').value;
  const role = $('addRole').value;
  const hiddenKeywords = $('addHidden').value;
  const errEl = $('addUserErr');
  const btn = $('addUserSubmit');
  errEl.style.display = 'none';
  btn.disabled = true;
  btn.textContent = 'Menyimpan...';
  try {
    await api('POST', '/api/users', { username, password, role, hiddenKeywords });
    $('addUserModal').classList.remove('open');
    users();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Simpan User';
  }
});

$('editUserModalClose').addEventListener('click', () => $('editUserModal').classList.remove('open'));
$('editUserCancel').addEventListener('click', () => $('editUserModal').classList.remove('open'));
$('editUserModal').addEventListener('click', (e) => {
  if (e.target === $('editUserModal')) $('editUserModal').classList.remove('open');
});

$('editUserForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('editUsername').value;
  const role = $('editRole').value;
  const hiddenKeywords = $('editHidden').value;
  const disabled = $('editDisabled').checked;
  const password = $('editPassword').value.trim();
  const errEl = $('editUserErr');
  const btn = $('editUserSubmit');
  errEl.style.display = 'none';
  btn.disabled = true;
  btn.textContent = 'Menyimpan...';
  const payload = { username, role, hiddenKeywords, disabled };
  if (password) payload.password = password;
  try {
    await api('PATCH', '/api/users', payload);
    $('editUserModal').classList.remove('open');
    users();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Simpan Perubahan';
  }
});

$('usersList').addEventListener('click', async (e) => {
  const editBtn = e.target.closest('[data-edit-user]');
  if (editBtn) {
    const uname = editBtn.dataset.editUser;
    const u = rawUsers.find(x => x.username === uname);
    if (!u) return;
    $('editUsername').value = u.username;
    $('editUsernameDisplay').textContent = u.username;
    $('editPassword').value = '';
    $('editRole').value = u.role || (u.admin ? 'admin' : 'viewer');
    $('editHidden').value = (u.hiddenKeywords || []).join(', ');
    $('editDisabled').checked = !!u.disabled;
    $('editUserErr').style.display = 'none';
    $('editUserModal').classList.add('open');
    return;
  }

  const toggleBtn = e.target.closest('[data-reset-user]');
  if (toggleBtn) {
    const uname = toggleBtn.dataset.resetUser;
    const u = rawUsers.find(x => x.username === uname);
    if (!u) return;
    toggleBtn.disabled = true;
    try {
      await api('PATCH', '/api/users', { username: uname, disabled: !u.disabled });
      users();
    } catch (err) {
      alert(err.message);
      toggleBtn.disabled = false;
    }
    return;
  }

  const delBtn = e.target.closest('[data-del-user]');
  if (delBtn) {
    const uname = delBtn.dataset.delUser;
    if (!confirm(`Hapus user "${uname}"? Akun ini tidak akan bisa login lagi.`)) return;
    delBtn.disabled = true;
    try {
      await api('DELETE', '/api/users', { username: uname });
      users();
    } catch (err) {
      alert(err.message);
      delBtn.disabled = false;
    }
  }
});

// Fullscreen Monitor (Overview, History, Services)
function syncFullscreenUI() {
  const on = document.body.classList.contains('fullscreen-focus');
  $('fsLabel').textContent = on ? 'Exit' : 'Fullscreen';
  $('fsIcon').innerHTML = on
    ? '<path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>'
    : '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>';
  try { if (typeof chart !== 'undefined' && chart) chart.resize(); } catch {}
}

$('fullscreenBtn').addEventListener('click', async () => {
  const willBeOn = !document.body.classList.contains('fullscreen-focus');
  if (willBeOn) {
    // Selalu masuk overview saat fullscreen NOC monitor diaktifkan
    if (location.hash !== '#/overview') {
      location.hash = '#/overview';
    } else {
      navigateView('overview');
    }
  }
  // Browser fullscreen API — fallback tetap aktif walau API gagal diblokir
  try {
    if (willBeOn && document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen();
    } else if (!willBeOn && document.exitFullscreen && document.fullscreenElement) {
      await document.exitFullscreen();
    }
  } catch {}
  document.body.classList.toggle('fullscreen-focus', willBeOn);
  syncFullscreenUI();
});

document.addEventListener('fullscreenchange', () => {
  // Jika user keluar via ESC browser, sinkron ulang state tampilan
  if (!document.fullscreenElement && document.body.classList.contains('fullscreen-focus')) {
    document.body.classList.remove('fullscreen-focus');
    syncFullscreenUI();
  }
});

// Init & Smart View-Based Intervals
const initV = currentView();
navigateView(initV);

// Stats selalu update tiap 3 detik untuk status bar atas & overview
setInterval(stats, 3000);

// Polling spesifik hanya jika view terkait sedang aktif (hemat CPU VPS)
setInterval(() => {
  const v = currentView();
  if (v === 'overview') { svc(); hist(); }
  else if (v === 'workers') { workers(); }
  else if (v === 'storage') { storage(); }
  else if (v === 'backups') { backups(); }
  else if (v === 'users') { users(); }
}, 15000);

// Processes dipoll lebih cepat (5 detik), hanya saat view Processes aktif
setInterval(() => {
  if (currentView() === 'processes') { procs(); mysqlQueries(); }
  if (currentView() === 'traffic') traffic();
}, 5000);

// Section collapsible (Running Processes, MySQL Queries, Spike History), state disimpan di localStorage
document.querySelectorAll('[data-collapsible]').forEach((card) => {
  const title = card.querySelector('.sec-title');
  if (!title) return;
  const key = 'collapsed:' + card.id;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'collapse-toggle';
  btn.setAttribute('aria-label', 'Toggle section');
  title.prepend(btn);

  const apply = (collapsed) => {
    card.classList.toggle('collapsed', collapsed);
    btn.setAttribute('aria-expanded', String(!collapsed));
  };
  try { apply(localStorage.getItem(key) === '1'); } catch { apply(false); }

  title.addEventListener('click', () => {
    const collapsed = !card.classList.contains('collapsed');
    apply(collapsed);
    try { localStorage.setItem(key, collapsed ? '1' : '0'); } catch {}
  });
});
