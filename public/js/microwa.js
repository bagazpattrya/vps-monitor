const $ = id => document.getElementById(id);

async function j(u) {
  const r = await fetch(u);
  if (r.status === 401) { location.href = '/login'; throw new Error('unauthorized'); }
  if (!r.ok) throw new Error('fetch error');
  return r.json();
}
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { location.href = '/login'; throw new Error('unauthorized'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Request gagal');
  return d;
}
function escHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

j('/api/me').then(m => {
  $('who').innerHTML = `<strong>${escHtml(m.user)}</strong>${m.role === 'superadmin' ? '<span class="role">superadmin</span>' : m.admin ? '<span class="role">admin</span>' : ''}`;
  $('sideUserName').textContent = m.user;
  $('sideUserAvatar').textContent = String(m.user || '?').charAt(0);
  $('sideUserRole').textContent = m.role === 'superadmin' ? 'superadmin' : m.admin ? 'admin' : 'viewer';
  $('sideUser').style.display = '';
  if (!m.admin) { location.href = '/'; return; }
  ['Users', 'Files', 'Console'].forEach(n => { if (m.superadmin && $('navLink' + n)) $('navLink' + n).style.display = ''; });
  ['Backups', 'Sites', 'Deploy', 'Activity', 'Errors', 'Chat', 'Orders', 'Microwa'].forEach(n => { if ($('navLink' + n)) $('navLink' + n).style.display = ''; });
  $('pm2RestartBtn').style.display = '';
  load();
}).catch(() => {});

$('logout').onclick = $('sideLogout').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' });
  location.href = '/login';
};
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

async function stats() {
  try {
    const s = await j('/api/stats');
    $('host').innerHTML = `<strong>${escHtml(s.hostname)}</strong>`;
    if (s.os && s.os !== s.hostname) { $('os').textContent = s.os; $('os').style.display = ''; $('hostBox').title = s.os; }
    else { $('os').style.display = 'none'; $('hostBox').title = ''; }
    const up = Math.floor(s.uptime);
    $('uptime').textContent = `up ${Math.floor(up / 86400)}d ${Math.floor((up % 86400) / 3600)}h ${Math.floor((up % 3600) / 60)}m`;
    $('time').textContent = new Date(s.time).toLocaleTimeString();
  } catch (e) {}
}
stats();
setInterval(stats, 3000);


const fmtDur = (ms) => {
  const m = Math.floor(ms / 60000);
  return m < 60 ? `${m} mnt` : m < 1440 ? `${Math.floor(m / 60)} j ${m % 60} mnt` : `${Math.floor(m / 1440)} h ${Math.floor((m % 1440) / 60)} j`;
};

async function load(force) {
  try {
    const s = await j('/api/microwa/status' + (force ? '?force=1' : ''));
    if (!s.configured) {
      $('mwBadge').textContent = 'belum diatur';
      $('mwBody').innerHTML = '<p style="color:var(--mut)">MICROWA_URL belum diatur di .env monitor.</p>';
      return;
    }
    const up = s.up === true;
    $('mwBadge').textContent = s.up == null ? 'mengecek…' : up ? 'UP' : 'DOWN';
    $('mwBadge').className = 'badge' + (s.up == null ? '' : up ? ' accent' : ' crit');
    const last = s.last || {};
    $('mwBody').innerHTML = `
      <p style="margin:0 0 6px"><strong>${escHtml(s.url)}</strong></p>
      <p style="margin:0;color:var(--mut)">${s.up == null ? 'Belum ada hasil cek.' : `${up ? 'Up' : 'Down'} sejak ${new Date(s.since).toLocaleString()} (${fmtDur(Date.now() - s.since)})`}
      · latency ${last.ms != null ? last.ms + ' ms' : '—'}
      · uptime 24 jam ${s.uptime24h == null ? '—' : s.uptime24h + '%'} (${s.checks24h} cek)</p>`;
    $('mwList').innerHTML = s.history.slice().reverse().map(r => `<tr>
      <td>${new Date(r.t).toLocaleString()}</td>
      <td><span class="badge${r.ok ? ' accent' : ' crit'}">${r.ok ? 'UP' : 'DOWN'}</span></td>
      <td>${r.ms} ms</td>
      <td>${escHtml(r.ok ? 'HTTP ' + r.status : r.error)}</td></tr>`).join('') || '<tr><td colspan="4" style="color:var(--mut)">Belum ada data.</td></tr>';
  } catch (e) {
    $('mwBody').innerHTML = '<p style="color:var(--bad)">Gagal memuat status.</p>';
  }
}
$('mwRefresh').onclick = () => load(true);
setInterval(() => { if (!document.hidden) load(); }, 30000);

async function stats() {
  try {
    const s = await j('/api/stats');
    $('host').innerHTML = `<strong>${escHtml(s.hostname)}</strong>`;
    if (s.os && s.os !== s.hostname) { $('os').textContent = s.os; $('os').style.display = ''; $('hostBox').title = s.os; }
    else { $('os').style.display = 'none'; $('hostBox').title = ''; }
    const up = Math.floor(s.uptime);
    $('uptime').textContent = `up ${Math.floor(up / 86400)}d ${Math.floor((up % 86400) / 3600)}h ${Math.floor((up % 3600) / 60)}m`;
    $('time').textContent = new Date(s.time).toLocaleTimeString();
  } catch (e) {}
}
stats();
setInterval(stats, 3000);

const toggleSidebar = (open) => {
  const show = typeof open === 'boolean' ? open : !$('sidebar').classList.contains('open');
  $('sidebar').classList.toggle('open', show);
  $('sidebarOverlay').classList.toggle('open', show);
};
$('vpsMonitorBtn').addEventListener('click', () => toggleSidebar());
$('sidebarClose').addEventListener('click', () => toggleSidebar(false));
$('sidebarOverlay').addEventListener('click', () => toggleSidebar(false));

