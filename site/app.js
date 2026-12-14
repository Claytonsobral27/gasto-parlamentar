(() => {
  'use strict';

  const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const MESES_LONGOS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  const BRL_COMPACT = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1 });
  const NUM = new Intl.NumberFormat('pt-BR');
  const MIN_N_MEDIA_PARTIDO = 5;

  const $ = (sel) => document.querySelector(sel);
  const state = {
    data: null,
    year: 'todos',
    metric: { partido: 'total', uf: 'total' },
    table: { q: '', uf: '', partido: '', sort: 'total', dir: 'desc', shown: 25 },
    charts: {},
  };

  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const inSel = (ano) => state.year === 'todos' || ano === state.year;
  const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  /* ---------------- Agregações ---------------- */

  function depsAgg() {
    const map = new Map();
    for (const [ano, id, nome, partido, uf, total] of state.data.deputados) {
      if (!inSel(ano)) continue;
      let d = map.get(id);
      if (!d) { d = { id, nome, partido, uf, total: 0, ano }; map.set(id, d); }
      d.total += total;
      if (ano >= d.ano) { d.nome = nome; d.partido = partido; d.uf = uf; d.ano = ano; }
    }
    return [...map.values()];
  }

  function groupDepRows(idx) {
    const m = new Map();
    for (const r of state.data.deputados) {
      if (!inSel(r[0])) continue;
      const k = r[idx];
      let g = m.get(k);
      if (!g) { g = { k, total: 0, n: 0 }; m.set(k, g); }
      g.total += r[5];
      g.n += 1;
    }
    return [...m.values()].map((g) => ({ ...g, avg: g.total / g.n }));
  }

  function categoriasAgg() {
    const m = new Map();
    for (const [ano, cat, total] of state.data.categorias) {
      if (inSel(ano)) m.set(cat, (m.get(cat) || 0) + total);
    }
    return [...m.entries()].map(([k, total]) => ({ k, total })).sort((a, b) => b.total - a.total);
  }

  function fornecedoresAgg() {
    const m = new Map();
    for (const [ano, doc, nome, total] of state.data.fornecedores) {
      if (!inSel(ano)) continue;
      const g = m.get(doc) || { doc, nome, total: 0 };
      g.total += total;
      m.set(doc, g);
    }
    return [...m.values()].sort((a, b) => b.total - a.total);
  }

  const fmtCnpj = (d) => d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  const titleCase = (s) => s.toLowerCase().replace(/(^|[\s\-\/(.])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());

  /* ---------------- Gráficos ---------------- */

  function baseOptions(horizontal) {
    const muted = css('--muted');
    const grid = css('--line');
    const valueAxis = {
      grid: { color: grid },
      border: { display: false },
      ticks: { color: muted, callback: (v) => BRL_COMPACT.format(v), maxRotation: 0, maxTicksLimit: 6 },
      beginAtZero: true,
    };
    const labelAxis = {
      grid: { display: false },
      border: { color: grid },
      ticks: {
        color: muted,
        autoSkip: false,
        // Rótulos longos (categorias, deputados) são abreviados; o tooltip mostra o texto inteiro.
        callback(value) {
          const l = String(this.getLabelForValue(value));
          return horizontal && l.length > 34 ? l.slice(0, 33) + '…' : l;
        },
      },
    };
    return {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: horizontal ? 'y' : 'x',
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: { label: (c) => ' ' + BRL.format(horizontal ? c.parsed.x : c.parsed.y) },
        },
      },
      scales: horizontal ? { x: valueAxis, y: labelAxis } : { x: labelAxis, y: valueAxis },
    };
  }

  function draw(id, config) {
    if (state.charts[id]) state.charts[id].destroy();
    state.charts[id] = new Chart(document.getElementById(id), config);
  }

  function sizeBox(boxId, bars) {
    $('#' + boxId).style.height = Math.max(180, bars * 28 + 48) + 'px';
  }

  function renderMensal() {
    const accent = css('--accent');
    const soft = css('--accent-soft');
    let rows = state.data.mensal.filter(([a]) => inSel(a));
    rows.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const single = state.year !== 'todos';
    const labels = rows.map(([a, m]) => (single ? MESES[m - 1] : `${MESES[m - 1]}/${String(a).slice(2)}`));
    const values = rows.map((r) => r[2]);
    const opts = baseOptions(false);
    if (!single) opts.scales.x.ticks.maxTicksLimit = 12;
    if (!single) opts.scales.x.ticks.autoSkip = true;
    opts.plugins.tooltip.callbacks.title = (items) => {
      const [a, m] = rows[items[0].dataIndex];
      return `${MESES_LONGOS[m - 1]} de ${a}`;
    };
    draw('c-mensal', single
      ? { type: 'bar', data: { labels, datasets: [{ data: values, backgroundColor: accent, borderRadius: 4 }] }, options: opts }
      : { type: 'line', data: { labels, datasets: [{ data: values, borderColor: accent, backgroundColor: soft, fill: true, tension: 0.25, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2 }] }, options: opts });
    $('#t-mensal').textContent = single ? `Evolução mensal em ${state.year}` : 'Evolução mensal';
  }

  function renderCategorias() {
    const cats = categoriasAgg();
    const top = cats.slice(0, 9);
    const resto = cats.slice(9).reduce((s, c) => s + c.total, 0);
    if (resto > 0) top.push({ k: 'Demais categorias', total: resto });
    sizeBox('box-cat', top.length);
    draw('c-cat', {
      type: 'bar',
      data: { labels: top.map((c) => c.k), datasets: [{ data: top.map((c) => c.total), backgroundColor: css('--accent'), borderRadius: 4 }] },
      options: baseOptions(true),
    });
  }

  function renderPartido() {
    const metric = state.metric.partido;
    let g = groupDepRows(3);
    if (metric === 'avg') g = g.filter((x) => x.n >= MIN_N_MEDIA_PARTIDO);
    g.sort((a, b) => b[metric] - a[metric]);
    g = g.slice(0, 15);
    sizeBox('box-partido', g.length);
    const opts = baseOptions(true);
    opts.plugins.tooltip.callbacks.afterLabel = (c) => ` ${NUM.format(g[c.dataIndex].n)} deputado(s)-ano`;
    draw('c-partido', {
      type: 'bar',
      data: { labels: g.map((x) => x.k), datasets: [{ data: g.map((x) => x[metric]), backgroundColor: css('--accent'), borderRadius: 4 }] },
      options: opts,
    });
    $('#sub-partido').textContent = metric === 'avg'
      ? `Gasto médio por deputado-ano. Partidos com ao menos ${MIN_N_MEDIA_PARTIDO} deputados-ano; 15 maiores.`
      : 'Gasto total dos deputados de cada partido. 15 maiores.';
  }

  function renderUf() {
    const metric = state.metric.uf;
    const g = groupDepRows(4).filter((x) => x.k && x.k !== '—').sort((a, b) => b[metric] - a[metric]);
    const opts = baseOptions(false);
    opts.plugins.tooltip.callbacks.afterLabel = (c) => ` ${NUM.format(g[c.dataIndex].n)} deputado(s)-ano`;
    draw('c-uf', {
      type: 'bar',
      data: { labels: g.map((x) => x.k), datasets: [{ data: g.map((x) => x[metric]), backgroundColor: css('--accent'), borderRadius: 4 }] },
      options: opts,
    });
  }

  function renderTop() {
    const top = depsAgg().sort((a, b) => b.total - a.total).slice(0, 15);
    sizeBox('box-top', top.length);
    draw('c-top', {
      type: 'bar',
      data: {
        labels: top.map((d) => `${titleCase(d.nome)} (${d.partido}-${d.uf})`),
        datasets: [{ data: top.map((d) => d.total), backgroundColor: css('--accent-2'), borderRadius: 4 }],
      },
      options: baseOptions(true),
    });
  }

  /* ---------------- Tabelas ---------------- */

  function renderFornecedores() {
    const rows = fornecedoresAgg().slice(0, 15);
    $('#t-forn tbody').innerHTML = rows.length
      ? rows.map((f) => `<tr><td>${esc(titleCase(f.nome))}<small>CNPJ ${fmtCnpj(f.doc)}</small></td><td class="num">${BRL.format(f.total)}</td></tr>`).join('')
      : '<tr><td colspan="2">Sem dados no período.</td></tr>';
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderDeputados() {
    const t = state.table;
    const q = norm(t.q.trim());
    let rows = depsAgg().filter((d) =>
      (!t.partido || d.partido === t.partido) && (!t.uf || d.uf === t.uf) && (!q || norm(d.nome).includes(q)));
    const dir = t.dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const x = a[t.sort], y = b[t.sort];
      const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR');
      return c * dir || a.nome.localeCompare(b.nome, 'pt-BR');
    });
    const shown = rows.slice(0, t.shown);
    $('#t-deps tbody').innerHTML = shown.length
      ? shown.map((d) => `<tr><td>${esc(titleCase(d.nome))}</td><td>${esc(d.partido)}</td><td>${esc(d.uf)}</td><td class="num">${BRL.format(d.total)}</td></tr>`).join('')
      : '<tr><td colspan="4">Nenhum deputado encontrado.</td></tr>';
    $('#t-count').textContent = `${NUM.format(Math.min(shown.length, rows.length))} de ${NUM.format(rows.length)} deputados`;
    $('#t-more').hidden = shown.length >= rows.length;
    document.querySelectorAll('#t-deps th').forEach((th) => {
      const b = th.querySelector('button');
      const on = b && b.dataset.sort === t.sort;
      th.classList.toggle('sorted', !!on);
      if (b) th.setAttribute('aria-sort', on ? (t.dir === 'asc' ? 'ascending' : 'descending') : 'none');
    });
  }

  function fillFilters() {
    const partidos = [...new Set(state.data.deputados.map((r) => r[3]))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const ufs = [...new Set(state.data.deputados.map((r) => r[4]).filter((u) => u && u !== '—'))].sort();
    $('#f-partido').insertAdjacentHTML('beforeend', partidos.map((p) => `<option>${esc(p)}</option>`).join(''));
    $('#f-uf').insertAdjacentHTML('beforeend', ufs.map((u) => `<option>${esc(u)}</option>`).join(''));
  }

  /* ---------------- KPIs e avisos ---------------- */

  function renderKpis() {
    const rows = state.data.deputados.filter((r) => inSel(r[0]));
    const total = rows.reduce((s, r) => s + r[5], 0);
    const distintos = new Set(rows.map((r) => r[1])).size;
    const cats = categoriasAgg();
    $('#kpi-total').textContent = BRL_COMPACT.format(total);
    $('#kpi-total-note').textContent = BRL.format(total);
    $('#kpi-deps').textContent = NUM.format(distintos);
    $('#kpi-media').textContent = rows.length ? BRL.format(total / rows.length) : '—';
    $('#kpi-media-note').textContent = state.year === 'todos' ? 'por deputado, por ano' : 'por deputado no ano';
    if (cats.length && total > 0) {
      $('#kpi-cat').textContent = cats[0].k;
      $('#kpi-cat-note').textContent = `${((cats[0].total / total) * 100).toFixed(0)}% do total`;
    } else {
      $('#kpi-cat').textContent = '—';
      $('#kpi-cat-note').textContent = ' ';
    }
  }

  function renderAviso() {
    const aviso = $('#aviso');
    const anos = state.data.meta.anos;
    const ultimo = anos[anos.length - 1];
    const meses = state.data.mensal.filter((r) => r[0] === ultimo).map((r) => r[1]);
    const maxMes = meses.length ? Math.max(...meses) : 12;
    if (inSel(ultimo) && maxMes < 12) {
      aviso.hidden = false;
      aviso.textContent = `Atenção: os dados de ${ultimo} vão até ${MESES_LONGOS[maxMes - 1]} e ainda podem receber novos lançamentos. Comparações com anos completos devem considerar isso.`;
    } else {
      aviso.hidden = true;
    }
  }

  /* ---------------- Orquestração ---------------- */

  function renderAll() {
    renderAviso();
    renderKpis();
    renderMensal();
    renderCategorias();
    renderPartido();
    renderUf();
    renderTop();
    renderFornecedores();
    renderDeputados();
  }

  function setupYearSelect() {
    const anos = state.data.meta.anos;
    const sel = $('#ano');
    sel.innerHTML =
      `<option value="todos">Todos os anos (${anos[0]}–${anos[anos.length - 1]})</option>` +
      [...anos].reverse().map((a) => `<option value="${a}">${a}</option>`).join('');
    sel.addEventListener('change', () => {
      state.year = sel.value === 'todos' ? 'todos' : Number(sel.value);
      state.table.shown = 25;
      renderAll();
    });
    const d = new Date(state.data.meta.gerado_em);
    $('#updated').textContent = 'Dados atualizados em ' + d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });
  }

  function setupEvents() {
    document.querySelectorAll('.toggle button').forEach((b) =>
      b.addEventListener('click', () => {
        const chart = b.dataset.chart;
        state.metric[chart] = b.dataset.metric;
        b.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        chart === 'partido' ? renderPartido() : renderUf();
      }));

    $('#q').addEventListener('input', (e) => { state.table.q = e.target.value; state.table.shown = 25; renderDeputados(); });
    $('#f-partido').addEventListener('change', (e) => { state.table.partido = e.target.value; state.table.shown = 25; renderDeputados(); });
    $('#f-uf').addEventListener('change', (e) => { state.table.uf = e.target.value; state.table.shown = 25; renderDeputados(); });
    $('#t-more').addEventListener('click', () => { state.table.shown += 25; renderDeputados(); });
    document.querySelectorAll('#t-deps th button').forEach((b) =>
      b.addEventListener('click', () => {
        const t = state.table;
        const key = b.dataset.sort;
        if (t.sort === key) t.dir = t.dir === 'asc' ? 'desc' : 'asc';
        else { t.sort = key; t.dir = key === 'total' ? 'desc' : 'asc'; }
        renderDeputados();
      }));

    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => state.data && renderAll());
  }

  function showError(html) {
    const aviso = $('#aviso');
    aviso.hidden = false;
    aviso.innerHTML = html;
  }

  async function init() {
    if (typeof Chart === 'undefined') {
      showError('Não foi possível carregar a biblioteca de gráficos (Chart.js). Verifique sua conexão e recarregue a página.');
      return;
    }
    try {
      const resp = await fetch('data/dados.json', { cache: 'no-cache' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      state.data = await resp.json();
    } catch (err) {
      showError('Os dados ainda não foram gerados. Rode o workflow <strong>Atualizar dados e publicar</strong> na aba Actions do GitHub ou, localmente, <code>python scripts/build_data.py</code>.');
      return;
    }
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.color = css('--muted');
    setupYearSelect();
    fillFilters();
    setupEvents();
    renderAll();
  }

  init();
})();
