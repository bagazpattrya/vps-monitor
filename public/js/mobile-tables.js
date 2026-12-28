// Di HP (<= 720px, lihat "Tabel jadi kartu" di style.css) tiap baris .table-wrap tampil sebagai kartu.
// Skrip ini menandai tabelnya (.m-cards), menempelkan judul kolom ke tiap sel, dan menandai sel lebar/sempit.
(function () {
  const mq = window.matchMedia('(max-width: 720px)');
  const SEL = '.table-wrap table:not(.wo-table, .ts-box *)'; // daftar WO punya kartu sendiri; .ts-box cuma dua kolom
  function label(table) {
    const head = table.querySelector('thead:not([hidden]) tr'); // halaman errors punya dua thead bergantian
    if (!head) return;
    table.classList.add('m-cards');
    const names = [...head.cells].map((th) => th.textContent.replace(/[▲▼↑↓]/g, '').trim());
    for (const body of table.tBodies) for (const tr of body.rows) {
      if (tr.cells.length === 1) continue; // pesan kosong/memuat (colspan)
      [...tr.cells].forEach((td, i) => {
        const text = td.textContent.trim();
        const act = !!td.querySelector('button, a.btn-sm');
        td.dataset.label = act ? '' : names[i] || '';
        td.classList.toggle('cell-wide', act || text.length > 26);
        td.classList.toggle('cell-sm', !act && text.length < 10 && (names[i] || '').length < 10);
        td.classList.toggle('cell-chk', !text && !!td.querySelector('input[type="checkbox"]'));
        td.classList.toggle('cell-empty', !text && !td.children.length);
      });
    }
  }
  const all = () => { if (mq.matches) document.querySelectorAll(SEL).forEach(label); };
  new MutationObserver((muts) => {
    if (!mq.matches) return;
    const hit = new Set();
    for (const m of muts) {
      const t = m.target.closest(SEL);
      if (t) hit.add(t);
      else m.addedNodes.forEach((n) => { if (n.querySelectorAll) n.querySelectorAll(SEL).forEach((x) => hit.add(x)); });
    }
    hit.forEach(label);
  }).observe(document.documentElement, { childList: true, subtree: true });
  mq.addEventListener('change', all);
})();
