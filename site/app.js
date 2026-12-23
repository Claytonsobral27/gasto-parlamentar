(() => {
  'use strict';

  const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const MESES_LONGOS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  const BRL_C = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1 });
  const NUM = new Intl.NumberFormat('pt-BR');
  const PCT = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 0 });
  const DEC = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const MIN_N_PARTIDO = 5;
  const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const UF_NOME = {
    AC: 'Acre', AL: 'Alagoas', AM: 'Amazonas', AP: 'Amapá', BA: 'Bahia', CE: 'Ceará', DF: 'Distrito Federal',
    ES: 'Espírito Santo', GO: 'Goiás', MA: 'Maranhão', MG: 'Minas Gerais', MS: 'Mato Grosso do Sul',
    MT: 'Mato Grosso', PA: 'Pará', PB: 'Paraíba', PE: 'Pernambuco', PI: 'Piauí', PR: 'Paraná',
    RJ: 'Rio de Janeiro', RN: 'Rio Grande do Norte', RO: 'Rondônia', RR: 'Roraima', RS: 'Rio Grande do Sul',
    SC: 'Santa Catarina', SE: 'Sergipe', SP: 'São Paulo', TO: 'Tocantins',
  };
  // Mapa de blocos: [coluna, linha] aproximando a posição geográfica de cada estado.
  const UF_GRID = {
    RR: [3, 1], AP: [4, 1],
    AM: [2, 2], PA: [3, 2], MA: [4, 2], CE: [5, 2], RN: [6, 2],
    AC: [1, 3], RO: [2, 3], MT: [3, 3], TO: [4, 3], PI: [5, 3], PB: [6, 3],
    MS: [3, 4], GO: [4, 4], DF: [5, 4], BA: [6, 4], PE: [7, 4],
    SP: [3, 5], MG: [4, 5], ES: [5, 5], SE: [6, 5], AL: [7, 5],
    PR: [3, 6], RJ: [4, 6],
    SC: [3, 7],
    RS: [3, 8],
  };

  const $ = (s) => document.querySelector(s);
  const state = {
    data: null,
    year: 'todos',
    evoMode: 'serie',
    ufMetric: 'avg',
    ufSel: null,
    table: { q: '', uf: '', partido: '', sort: 'total', dir: 'desc', shown: 25 },
    charts: {},
    introDone: false,
  };

  /* ---------------- Utilidades ---------------- */

  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const inSel = (a) => state.year === 'todos' || a === state.year;
  const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const titleCase = (s) => s.toLowerCase().replace(/(^|[\s\-\/(.])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  const fmtCnpj = (d) => d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  const sum = (arr, f = (x) => x) => arr.reduce((s, x) => s + f(x), 0);

  function hexToRgb(h) {
    h = h.replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  // Rampa sequencial de um matiz só (claro -> escuro no tema claro; escuro -> claro no tema escuro).
  function seq(t) {
    const a = hexToRgb(css('--seq-lo')), b = hexToRgb(css('--seq-hi'));
    t = Math.max(0, Math.min(1, t));
    const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
    const lum = (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
    return { css: `rgb(${c[0]},${c[1]},${c[2]})`, text: lum > 0.55 ? '#0b1d33' : '#ffffff' };
  }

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

  function groupRows(idx) {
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
    for (const [ano, cat, total] of state.data.categorias) if (inSel(ano)) m.set(cat, (m.get(cat) || 0) + total);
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

  function gini(sortedAsc) {
    const n = sortedAsc.length, tot = sum(sortedAsc);
    if (!n || tot <= 0) return 0;
    let w = 0;
    sortedAsc.forEach((x, i) => { w += (i + 1) * x; });
    return (2 * w) / (n * tot) - (n + 1) / n;
  }

  function periodoTexto() {
    const anos = state.data.meta.anos;
    if (state.year !== 'todos') {
      const ult = anos[anos.length - 1];
      if (state.year === ult) {
        const ms = state.data.mensal.filter((r) => r[0] === ult).map((r) => r[1]);
        const mx = ms.length ? Math.max(...ms) : 12;
        return mx < 12 ? `em ${ult} (até ${MESES_LONGOS[mx - 1]})` : `em ${ult}`;
      }
      return `em ${state.year}`;
    }
    return `entre ${anos[0]} e ${anos[anos.length - 1]}`;
  }

  /* ---------------- Tooltip próprio ---------------- */

  const tip = () => $('#tip');
  function showTip(html, ev) {
    const t = tip();
    t.innerHTML = html;
    t.hidden = false;
    const pad = 14, w = t.offsetWidth, h = t.offsetHeight;
    let x = ev.clientX + pad, y = ev.clientY + pad;
    if (x + w > window.innerWidth - 8) x = ev.clientX - w - pad;
    if (y + h > window.innerHeight - 8) y = ev.clientY - h - pad;
    t.style.left = Math.max(8, x) + 'px';
    t.style.top = Math.max(8, y) + 'px';
  }
  const hideTip = () => { tip().hidden = true; };

  /* ---------------- Barra de anos ---------------- */

  function renderAnos() {
    const anos = state.data.meta.anos;
    const opts = [['todos', 'Todos']].concat(anos.map((a) => [a, String(a)]));
    $('#anos').innerHTML = opts
      .map(([v, l]) => `<button type="button" data-year="${v}" aria-pressed="${String(v) === String(state.year)}">${l}</button>`)
      .join('');
  }

  /* ---------------- Abertura: plenário ---------------- */

  function renderHemi() {
    const deps = depsAgg();
    const N = deps.length;
    const svg = $('#hemi');
    if (!N) { svg.innerHTML = ''; return; }

    const W = 1000, cx = 500, cy = 500, r1 = 480;
    const k = Math.max(4, Math.min(14, Math.round(Math.sqrt(N / 3.4))));
    const r0 = r1 * 0.52;
    const radii = Array.from({ length: k }, (_, i) => (k === 1 ? r1 : r0 + ((r1 - r0) * i) / (k - 1)));
    const totalR = sum(radii);
    let counts = radii.map((r) => Math.max(2, Math.round((N * r) / totalR)));
    let diff = N - sum(counts);
    for (let i = k - 1; diff !== 0; i = (i - 1 + k) % k) {
      counts[i] += diff > 0 ? 1 : -1;
      diff += diff > 0 ? -1 : 1;
    }

    const seats = [];
    radii.forEach((r, i) => {
      const n = counts[i];
      for (let j = 0; j < n; j++) {
        const ang = Math.PI * (1 - (n === 1 ? 0.5 : j / (n - 1)));
        seats.push({ ang, r });
      }
    });
    seats.sort((a, b) => b.ang - a.ang || a.r - b.r);

    const rowGap = k > 1 ? (r1 - r0) / (k - 1) : 40;
    const arcGap = Math.min(...radii.map((r, i) => (Math.PI * r) / Math.max(1, counts[i] - 1)));
    const dot = Math.min(11, 0.4 * Math.min(rowGap, arcGap));

    // Deputados agrupados por partido (bancadas maiores primeiro), para formar fatias.
    const sizes = new Map();
    deps.forEach((d) => sizes.set(d.partido, (sizes.get(d.partido) || 0) + 1));
    const ord = [...deps].sort((a, b) => sizes.get(b.partido) - sizes.get(a.partido) || a.partido.localeCompare(b.partido, 'pt-BR') || a.nome.localeCompare(b.nome, 'pt-BR'));

    const sorted = deps.map((d) => d.total).sort((a, b) => a - b);
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    const t20 = q(0.2), t40 = q(0.4), t60 = q(0.6), t80 = q(0.8), t90 = q(0.9);
    const cls = (v) => (v > t90 ? 'dh' : v > t80 ? 'd4' : v > t60 ? 'd3' : v > t40 ? 'd2' : v > t20 ? 'd1' : 'd0');

    svg.setAttribute('viewBox', `0 0 ${W} ${cy + dot + 6}`);
    svg.classList.toggle('intro', !state.introDone && !REDUCED);
    let out = '';
    ord.forEach((d, i) => {
      const s = seats[i];
      const x = cx + s.r * Math.cos(s.ang), y = cy - s.r * Math.sin(s.ang);
      const delay = !state.introDone && !REDUCED ? ` style="animation-delay:${Math.round(i * 1.4)}ms"` : '';
      out += `<circle class="${cls(d.total)}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${dot.toFixed(1)}" data-i="${i}"${delay}/>`;
    });
    svg.innerHTML = out;
    svg.__deps = ord;
    if (!state.introDone) setTimeout(() => svg.classList.remove('intro'), 2400);
    state.introDone = true;

    // Texto central
    const total = sum(deps, (d) => d.total);
    $('#total').textContent = BRL_C.format(total);
    $('#total-cap').textContent = `gastos da cota parlamentar ${periodoTexto()}`;
  }

  function setupHemiEvents() {
    const svg = $('#hemi');
    const circles = () => svg.querySelectorAll('circle');
    svg.addEventListener('mousemove', (ev) => {
      const c = ev.target.closest('circle');
      if (!c) { hideTip(); svg.classList.remove('dim'); return; }
      const d = svg.__deps[Number(c.dataset.i)];
      showTip(`<b>${esc(titleCase(d.nome))}</b>${esc(d.partido)} · ${esc(d.uf)}<br>${BRL.format(d.total)}`, ev);
      if (!svg.classList.contains('dim')) svg.classList.add('dim');
      circles().forEach((el) => el.classList.toggle('on', svg.__deps[Number(el.dataset.i)].partido === d.partido));
    });
    svg.addEventListener('mouseleave', () => { hideTip(); svg.classList.remove('dim'); });
    svg.addEventListener('click', (ev) => {
      const c = ev.target.closest('circle');
      if (!c) return;
      const d = svg.__deps[Number(c.dataset.i)];
      state.table.q = titleCase(d.nome);
      state.table.partido = '';
      state.table.uf = '';
      $('#q').value = state.table.q;
      $('#f-partido').value = '';
      $('#f-uf').value = '';
      state.table.shown = 25;
      renderDeputados();
      $('#deputados').scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth' });
    });
  }

  function renderStats() {
    const rows = state.data.deputados.filter((r) => inSel(r[0]));
    const total = sum(rows, (r) => r[5]);
    const distintos = new Set(rows.map((r) => r[1])).size;
    const docs = sum(state.data.anos.filter((a) => inSel(a.ano)), (a) => a.docs);
    $('#s-deps').textContent = NUM.format(distintos);
    $('#s-media').textContent = rows.length ? BRL.format(total / rows.length) : '—';
    $('#s-docs').textContent = NUM.format(docs);
    const aviso = $('#aviso');
    const anos = state.data.meta.anos, ult = anos[anos.length - 1];
    const ms = state.data.mensal.filter((r) => r[0] === ult).map((r) => r[1]);
    const mx = ms.length ? Math.max(...ms) : 12;
    if (inSel(ult) && mx < 12) {
      aviso.hidden = false;
      aviso.textContent = `Os dados de ${ult} vão até ${MESES_LONGOS[mx - 1]} e ainda podem receber lançamentos. Ao comparar com anos completos, considere isso.`;
    } else aviso.hidden = true;
  }

  /* ---------------- O que os dados mostram ---------------- */

  function avatarHtml(nome, partido, cls) {
    const partes = norm(nome).split(/\s+/).filter((x) => x.length > 2);
    const ini = ((partes[0] || '?')[0] + (partes.length > 1 ? partes[partes.length - 1][0] : '')).toUpperCase();
    let h = 0;
    for (const c of partido || '') h = (h * 31 + c.charCodeAt(0)) % 360;
    return `<span class="avatar ${cls}" style="--h:${h}" aria-hidden="true"><b>${esc(ini)}</b></span>`;
  }

  function renderTop() {
    const deps = depsAgg().sort((a, b) => b.total - a.total).slice(0, 10);
    const ano = state.year === 'todos' ? 'todos' : state.year;
    const el = $('#top');
    if (!deps.length) { el.hidden = true; return; }
    el.hidden = false;
    $('#sub-top').textContent = `Os ${deps.length} deputados com maior gasto da cota parlamentar ${periodoTexto()}.`;
    const href = (d) => `#/detalhe?dep=${d.id}&ano=${ano}`;
    $('#podio').innerHTML = deps.slice(0, 3).map((d, i) => `<li class="pod pod-${i + 1}">
      <span class="pod-n" aria-label="${i + 1}º lugar">${i + 1}º</span>
      ${avatarHtml(d.nome, d.partido, 'avatar-lg')}
      <h3><a href="${href(d)}">${esc(titleCase(d.nome))}</a></h3>
      <p class="pod-sub">${esc(d.partido)} · ${esc(d.uf)}</p>
      <p class="pod-v">${BRL.format(d.total)}</p></li>`).join('');
    const max = (deps[3] || deps[0]).total || 1; // barras da lista escaladas pelo 4º, para ficarem legíveis
    $('#rank').start = 4;
    $('#rank').innerHTML = deps.slice(3).map((d) => `<li class="rk">
      ${avatarHtml(d.nome, d.partido, 'avatar-sm')}
      <span class="rk-t"><a href="${href(d)}">${esc(titleCase(d.nome))}</a><small>${esc(d.partido)} · ${esc(d.uf)}</small></span>
      <span class="rk-bar" aria-hidden="true"><i style="width:${Math.max(2, (d.total / max) * 100).toFixed(1)}%"></i></span>
      <span class="rk-v">${BRL.format(d.total)}</span></li>`).join('');
    $('#top-comparar').href = `#/comparar?deps=${deps.slice(0, 3).map((d) => d.id).join(',')}&ano=${ano}`;
  }

  function renderInsights() {
    const deps = depsAgg();
    const sortedAsc = deps.map((d) => d.total).sort((a, b) => a - b);
    const total = sum(sortedAsc);
    const items = [];
    if (sortedAsc.length >= 10 && total > 0) {
      const k = Math.ceil(sortedAsc.length * 0.1);
      const share = sum(sortedAsc.slice(-k)) / total;
      items.push([PCT.format(share), `do gasto total ficou com os <strong>10% de deputados que mais gastaram</strong> (${NUM.format(k)} de ${NUM.format(sortedAsc.length)}).`]);
    }
    const cats = categoriasAgg();
    if (cats.length && total > 0) {
      items.push([PCT.format(cats[0].total / total), `foi para <strong>${esc(cats[0].k.toLowerCase())}</strong>, a maior categoria de despesa.`]);
    }
    const ufs = groupRows(4).filter((g) => g.k && g.k !== '—');
    if (ufs.length > 1) {
      const nat = total / sum(ufs, (g) => g.n);
      const top = [...ufs].sort((a, b) => b.avg - a.avg)[0];
      const dif = top.avg / nat - 1;
      items.push([BRL_C.format(top.avg), `por deputado em <strong>${esc(UF_NOME[top.k] || top.k)}</strong>, o maior gasto médio entre os estados: ${PCT.format(Math.abs(dif))} ${dif >= 0 ? 'acima' : 'abaixo'} da média nacional.`]);
    }
    const mensal = state.data.mensal.filter((r) => inSel(r[0]));
    if (mensal.length) {
      const pico = mensal.reduce((a, b) => (b[2] > a[2] ? b : a));
      items.push([BRL_C.format(pico[2]), `foi o gasto de <strong>${MESES_LONGOS[pico[1] - 1]} de ${pico[0]}</strong>, o mês mais caro do período.`]);
    }
    $('#insights').innerHTML = items.map(([n, t]) => `<li class="ins"><span class="ins-n">${n}</span><p>${t}</p></li>`).join('');
  }

  /* ---------------- Gráficos (Chart.js) ---------------- */

  function draw(id, config) {
    if (state.charts[id]) state.charts[id].destroy();
    state.charts[id] = new Chart(document.getElementById(id), config);
  }

  function tooltipBase() {
    return { backgroundColor: css('--ink'), titleColor: css('--surface'), bodyColor: css('--surface'), padding: 10, cornerRadius: 8, displayColors: false };
  }
  function scaleBase(extra = {}) {
    return { grid: { color: css('--line') }, border: { display: false }, ticks: { color: css('--muted') }, ...extra };
  }

  function renderEvolucao() {
    const mensal = state.data.mensal;
    const muted = css('--muted');
    let cfg;
    if (state.evoMode === 'anos') {
      const anos = state.data.meta.anos;
      const datasets = anos.map((a, i) => {
        const byM = new Map(mensal.filter((r) => r[0] === a).map((r) => [r[1], r[2]]));
        const t = anos.length === 1 ? 1 : 0.35 + (0.65 * i) / (anos.length - 1);
        const ult = i === anos.length - 1;
        return {
          label: String(a),
          data: MESES.map((_, m) => (byM.has(m + 1) ? byM.get(m + 1) : null)),
          borderColor: seq(t).css,
          borderWidth: ult || a === state.year ? 3 : 1.6,
          pointRadius: 0, pointHoverRadius: 4, tension: 0.25, spanGaps: false,
        };
      });
      cfg = {
        type: 'line',
        data: { labels: MESES, datasets },
        options: {
          responsive: true, maintainAspectRatio: false, interaction: { mode: 'nearest', intersect: false },
          plugins: {
            legend: { position: 'bottom', labels: { color: muted, usePointStyle: true, pointStyle: 'line', boxWidth: 28 } },
            tooltip: { ...tooltipBase(), callbacks: { title: (it) => MESES_LONGOS[it[0].dataIndex], label: (c) => ` ${c.dataset.label}: ${BRL.format(c.parsed.y)}` } },
          },
          scales: { x: scaleBase({ grid: { display: false } }), y: scaleBase({ beginAtZero: true, ticks: { color: muted, maxTicksLimit: 6, callback: (v) => BRL_C.format(v) } }) },
        },
      };
    } else {
      const rows = mensal.filter(([a]) => inSel(a)).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      const single = state.year !== 'todos';
      const accent = css('--accent');
      cfg = {
        type: single ? 'bar' : 'line',
        data: {
          labels: rows.map(([a, m]) => (single ? MESES[m - 1] : `${MESES[m - 1]}/${String(a).slice(2)}`)),
          datasets: [single
            ? { data: rows.map((r) => r[2]), backgroundColor: accent, borderRadius: 4, maxBarThickness: 36 }
            : { data: rows.map((r) => r[2]), borderColor: accent, backgroundColor: css('--accent-soft'), fill: true, tension: 0.25, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2.5 }],
        },
        options: {
          responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: { ...tooltipBase(), callbacks: { title: (it) => { const [a, m] = rows[it[0].dataIndex]; return `${MESES_LONGOS[m - 1]} de ${a}`; }, label: (c) => ' ' + BRL.format(c.parsed.y) } },
          },
          scales: { x: scaleBase({ grid: { display: false }, ticks: { color: muted, maxTicksLimit: single ? 12 : 10, maxRotation: 0 } }), y: scaleBase({ beginAtZero: true, ticks: { color: muted, maxTicksLimit: 6, callback: (v) => BRL_C.format(v) } }) },
        },
      };
    }
    draw('c-evo', cfg);
  }

  function renderHeat() {
    const anos = state.data.meta.anos;
    const mapa = new Map(state.data.mensal.map((r) => [r[0] * 100 + r[1], r[2]]));
    const max = Math.max(...state.data.mensal.map((r) => r[2]), 1);
    const min = Math.min(...state.data.mensal.map((r) => r[2]), max);
    let h = '<span></span>' + MESES.map((m) => `<span class="hh">${m}</span>`).join('');
    anos.forEach((a) => {
      h += `<span class="hy${state.year === a ? ' sel' : ''}">${a}</span>`;
      for (let m = 1; m <= 12; m++) {
        const v = mapa.get(a * 100 + m);
        if (v == null) { h += '<span class="hc vazio"></span>'; continue; }
        const t = max === min ? 1 : (v - min) / (max - min);
        h += `<span class="hc" data-a="${a}" data-m="${m}" data-v="${v}" style="background:${seq(0.1 + 0.9 * t).css}"></span>`;
      }
    });
    const box = $('#heat');
    box.innerHTML = h;
    box.setAttribute('aria-label', `Gasto mensal de ${anos[0]} a ${anos[anos.length - 1]}; o mês mais caro teve ${BRL.format(max)}`);
  }

  function setupHeatEvents() {
    const box = $('#heat');
    box.addEventListener('mousemove', (ev) => {
      const c = ev.target.closest('.hc[data-v]');
      if (!c) return hideTip();
      showTip(`<b>${MESES_LONGOS[c.dataset.m - 1]} de ${c.dataset.a}</b>${BRL.format(Number(c.dataset.v))}`, ev);
    });
    box.addEventListener('mouseleave', hideTip);
  }

  function rankedHTML(rows, max, opts = {}) {
    return rows.map((r) => `
      <li>
        <div class="r-top">
          <span class="r-name">${esc(r.name)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span>
          <span class="r-val">${BRL_C.format(r.total)}${r.share != null ? `<small>${PCT.format(r.share)}</small>` : ''}</span>
        </div>
        <div class="r-bar"><i style="width:${Math.max(1.5, (r.total / max) * 100).toFixed(1)}%"></i></div>
      </li>`).join('');
  }

  function renderCategoriasFornecedores() {
    const cats = categoriasAgg();
    const totalC = sum(cats, (c) => c.total);
    const top = cats.slice(0, 8).map((c) => ({ name: c.k, total: c.total, share: totalC ? c.total / totalC : 0 }));
    const resto = sum(cats.slice(8), (c) => c.total);
    if (resto > 0) top.push({ name: 'Demais categorias', total: resto, share: resto / totalC });
    $('#cat-list').innerHTML = rankedHTML(top, Math.max(...top.map((t) => t.total), 1));

    const forn = fornecedoresAgg().slice(0, 8).map((f) => ({ name: titleCase(f.nome), sub: 'CNPJ ' + fmtCnpj(f.doc), total: f.total }));
    $('#forn-list').innerHTML = forn.length ? rankedHTML(forn, forn[0].total) : '<li>Sem dados no período.</li>';
  }

  function renderConcentracao() {
    const deps = depsAgg();
    const asc = deps.map((d) => d.total).sort((a, b) => a - b);
    const n = asc.length, tot = sum(asc);
    if (!n || tot <= 0) return;

    // Curva de Lorenz: parcela acumulada do gasto x parcela de deputados (do que menos ao que mais gasta).
    const cum = [0];
    asc.forEach((v) => cum.push(cum[cum.length - 1] + v));
    const pts = Array.from({ length: 101 }, (_, p) => cum[Math.round((p / 100) * n)] / tot);
    const g = gini(asc);
    const metade = pts[50];
    const muted = css('--muted');
    draw('c-lorenz', {
      type: 'line',
      data: {
        labels: pts.map((_, p) => p),
        datasets: [
          { label: 'Se todos gastassem igual', data: pts.map((_, p) => p / 100), borderColor: muted, borderDash: [5, 5], borderWidth: 1.5, pointRadius: 0, fill: false },
          { label: 'Gasto real', data: pts, borderColor: css('--accent'), backgroundColor: css('--accent-soft'), borderWidth: 2.5, pointRadius: 0, pointHoverRadius: 4, fill: '-1' },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'bottom', labels: { color: muted, usePointStyle: true, pointStyle: 'line', boxWidth: 28 } },
          tooltip: { ...tooltipBase(), callbacks: { title: (it) => `${it[0].label}% dos deputados que menos gastaram`, label: (c) => ` ${c.dataset.label}: ${PCT.format(c.parsed.y)} do gasto total` } },
        },
        scales: {
          x: scaleBase({ grid: { display: false }, title: { display: true, text: 'Deputados, do que menos ao que mais gastou', color: muted }, ticks: { color: muted, callback: (v) => (v % 25 === 0 ? v + '%' : ''), maxRotation: 0, autoSkip: false } }),
          y: scaleBase({ min: 0, max: 1, title: { display: true, text: 'Parcela acumulada do gasto', color: muted }, ticks: { color: muted, stepSize: 0.25, callback: (v) => PCT.format(v) } }),
        },
      },
    });
    $('#note-gini').textContent = `Quanto mais a curva se afasta da linha tracejada, mais concentrado é o gasto. Aqui, a metade que menos gastou soma ${PCT.format(metade)} do total (índice de Gini: ${DEC.format(g)}).`;
    $('#sub-conc').textContent = `Como o gasto se distribui entre ${NUM.format(n)} deputados ${periodoTexto()}.`;

    // Top 10
    const top = [...deps].sort((a, b) => b.total - a.total).slice(0, 10);
    $('#box-top').style.height = top.length * 34 + 40 + 'px';
    draw('c-top', {
      type: 'bar',
      data: { labels: top.map((d) => `${titleCase(d.nome)} (${d.partido}-${d.uf})`), datasets: [{ data: top.map((d) => d.total), backgroundColor: css('--accent'), borderRadius: 4, maxBarThickness: 22 }] },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { ...tooltipBase(), callbacks: { label: (c) => ' ' + BRL.format(c.parsed.x) } } },
        scales: {
          x: scaleBase({ beginAtZero: true, ticks: { color: muted, maxTicksLimit: 5, maxRotation: 0, callback: (v) => BRL_C.format(v) } }),
          y: { grid: { display: false }, border: { color: css('--line') }, ticks: { color: muted, autoSkip: false, callback(v) { const l = String(this.getLabelForValue(v)); return l.length > 30 ? l.slice(0, 29) + '…' : l; } } },
        },
      },
    });
  }

  function renderPartidos() {
    const g = groupRows(3).filter((x) => x.n >= MIN_N_PARTIDO);
    const muted = css('--muted');
    const maxTot = Math.max(...g.map((x) => x.total), 1);
    const data = g.map((x) => ({ x: x.n, y: x.avg, r: 5 + 24 * Math.sqrt(x.total / maxTot), p: x.k, total: x.total, n: x.n }));
    const rotulados = new Set([...g].sort((a, b) => b.total - a.total).slice(0, 12).map((x) => x.k));
    const surface = css('--surface'), ink = css('--ink');
    const labelPlugin = {
      id: 'rotulos',
      afterDatasetsDraw(chart) {
        const { ctx } = chart;
        ctx.save();
        ctx.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
        ctx.textBaseline = 'middle';
        const els = chart.getDatasetMeta(0).data;
        const ocupados = [];
        const bate = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        data.map((d, i) => i).sort((a, b) => data[b].total - data[a].total).forEach((i) => {
          const d = data[i], el = els[i];
          if (!rotulados.has(d.p)) return;
          const w = ctx.measureText(d.p).width, h = 14;
          // Tenta à direita da bolha, depois à esquerda; se colidir com outro rótulo, não desenha.
          const opcoes = [el.x + d.r + 4, el.x - d.r - 4 - w];
          for (const x of opcoes) {
            const caixa = { x, y: el.y - h / 2, w, h };
            if (x < chart.chartArea.left || x + w > chart.chartArea.right + 28) continue;
            if (ocupados.some((o) => bate(o, caixa))) continue;
            ocupados.push(caixa);
            ctx.lineWidth = 3; ctx.strokeStyle = surface; ctx.fillStyle = ink;
            ctx.strokeText(d.p, x, el.y);
            ctx.fillText(d.p, x, el.y);
            break;
          }
        });
        ctx.restore();
      },
    };
    draw('c-part', {
      type: 'bubble',
      data: { datasets: [{ data, backgroundColor: css('--accent-soft').replace(/[\d.]+\)$/, '0.45)'), borderColor: css('--accent'), borderWidth: 1.5, hoverBorderWidth: 2.5 }] },
      options: {
        responsive: true, maintainAspectRatio: false,
        layout: { padding: { right: 30, top: 16 } },
        plugins: {
          legend: { display: false },
          tooltip: { ...tooltipBase(), callbacks: { title: (it) => it[0].raw.p, label: (c) => [` Gasto total: ${BRL.format(c.raw.total)}`, ` Média por deputado: ${BRL.format(c.raw.y)}`, ` ${NUM.format(c.raw.n)} deputados-ano`] } },
        },
        scales: {
          x: scaleBase({ beginAtZero: true, title: { display: true, text: 'Tamanho da bancada (deputados-ano)', color: muted }, ticks: { color: muted, maxRotation: 0 } }),
          y: scaleBase({ beginAtZero: true, title: { display: true, text: 'Gasto médio por deputado', color: muted }, ticks: { color: muted, maxTicksLimit: 6, callback: (v) => BRL_C.format(v) } }),
        },
      },
      plugins: [labelPlugin],
    });
  }

  /* ---------------- Estados ---------------- */

  function ufData() {
    const g = groupRows(4).filter((x) => x.k && x.k !== '—');
    return new Map(g.map((x) => [x.k, x]));
  }

  function renderEstados() {
    const metric = state.ufMetric;
    const m = ufData();
    const vals = [...m.values()].map((x) => x[metric]);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    $('#tilemap').innerHTML = Object.entries(UF_GRID).map(([uf, [c, r]]) => {
      const d = m.get(uf);
      if (!d) return `<span class="tile" style="--c:${c};--r:${r};background:transparent;border:1px dashed var(--line);color:var(--muted)" aria-hidden="true"><b>${uf}</b></span>`;
      const t = hi === lo ? 1 : (d[metric] - lo) / (hi - lo);
      const col = seq(0.08 + 0.92 * t);
      return `<button type="button" class="tile" data-uf="${uf}" aria-pressed="${state.ufSel === uf}" aria-label="${esc(UF_NOME[uf])}: ${BRL.format(d[metric])}" style="--c:${c};--r:${r};background:${col.css};color:${col.text}"><b>${uf}</b><span>${BRL_C.format(d[metric])}</span></button>`;
    }).join('');
    $('#scale-min').textContent = BRL_C.format(lo);
    $('#scale-max').textContent = BRL_C.format(hi);
    if (!state.ufSel || !m.has(state.ufSel)) {
      const best = [...m.values()].sort((a, b) => b[metric] - a[metric])[0];
      state.ufSel = best ? best.k : null;
      const sel = $(`.tile[data-uf="${state.ufSel}"]`);
      if (sel) sel.setAttribute('aria-pressed', 'true');
    }
    renderUfDetail();
  }

  function renderUfDetail() {
    const box = $('#uf-detail');
    const uf = state.ufSel;
    const m = ufData();
    const d = m.get(uf);
    if (!d) { box.innerHTML = '<p class="cap">Escolha um estado no mapa.</p>'; return; }
    const all = [...m.values()];
    const natAvg = sum(all, (x) => x.total) / sum(all, (x) => x.n);
    const rankAvg = [...all].sort((a, b) => b.avg - a.avg).findIndex((x) => x.k === uf) + 1;
    const dif = d.avg / natAvg - 1;
    const deps = depsAgg().filter((x) => x.uf === uf).sort((a, b) => b.total - a.total).slice(0, 3);
    box.innerHTML = `
      <h3>${esc(UF_NOME[uf] || uf)}</h3>
      <div class="big">${BRL_C.format(d.avg)}</div>
      <p class="cap">por deputado ${periodoTexto()}</p>
      <dl>
        <div><dt>Gasto total</dt><dd>${BRL_C.format(d.total)}</dd></div>
        <div><dt>Deputados-ano</dt><dd>${NUM.format(d.n)}</dd></div>
        <div><dt>Posição na média</dt><dd>${rankAvg}º de ${all.length}</dd></div>
        <div><dt>Frente à média nacional</dt><dd>${dif >= 0 ? '+' : '−'}${PCT.format(Math.abs(dif))}</dd></div>
      </dl>
      <h3 class="mini">Maiores gastos do estado</h3>
      <ol>${deps.map((x) => `<li>${esc(titleCase(x.nome))} <small>${esc(x.partido)} · ${BRL_C.format(x.total)}</small></li>`).join('')}</ol>
      <button type="button" class="btn" id="uf-filtrar">Ver deputados do estado na tabela</button>`;
  }

  /* ---------------- Tabela ---------------- */

  function renderDeputados() {
    const t = state.table;
    const q = norm(t.q.trim());
    const rows = depsAgg().filter((d) => (!t.partido || d.partido === t.partido) && (!t.uf || d.uf === t.uf) && (!q || norm(d.nome).includes(q)));
    const dir = t.dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const x = a[t.sort], y = b[t.sort];
      const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR');
      return c * dir || a.nome.localeCompare(b.nome, 'pt-BR');
    });
    const shown = rows.slice(0, t.shown);
    $('#t-deps tbody').innerHTML = shown.length
      ? shown.map((d) => `<tr><td>${esc(titleCase(d.nome))}</td><td>${esc(d.partido)}</td><td>${esc(d.uf)}</td><td class="num">${BRL.format(d.total)}</td><td class="acao"><a class="lnk" href="#/detalhe?dep=${encodeURIComponent(d.id)}${state.year === 'todos' ? '' : '&ano=' + state.year}">Ver despesas</a></td></tr>`).join('')
      : '<tr><td colspan="5">Nenhum deputado encontrado. Tente outro nome ou limpe os filtros.</td></tr>';
    $('#t-count').textContent = `${NUM.format(shown.length)} de ${NUM.format(rows.length)} deputados`;
    $('#t-more').hidden = shown.length >= rows.length;
    document.querySelectorAll('#t-deps th').forEach((th) => {
      const b = th.querySelector('button');
      const on = b && b.dataset.sort === t.sort;
      th.classList.toggle('sorted', !!on);
      th.classList.toggle('asc', !!on && t.dir === 'asc');
      th.setAttribute('aria-sort', on ? (t.dir === 'asc' ? 'ascending' : 'descending') : 'none');
    });
  }

  function fillFilters() {
    const partidos = [...new Set(state.data.deputados.map((r) => r[3]))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const ufs = [...new Set(state.data.deputados.map((r) => r[4]).filter((u) => u && u !== '—'))].sort();
    $('#f-partido').insertAdjacentHTML('beforeend', partidos.map((p) => `<option>${esc(p)}</option>`).join(''));
    $('#f-uf').insertAdjacentHTML('beforeend', ufs.map((u) => `<option>${esc(u)}</option>`).join(''));
  }

  /* ---------------- Orquestração ---------------- */

  function renderAll() {
    renderAnos();
    renderStats();
    renderHemi();
    renderTop();
    renderInsights();
    renderEvolucao();
    renderHeat();
    renderCategoriasFornecedores();
    renderConcentracao();
    renderPartidos();
    renderEstados();
    renderDeputados();
  }

  function setupEvents() {
    $('#anos').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-year]');
      if (!b) return;
      state.year = b.dataset.year === 'todos' ? 'todos' : Number(b.dataset.year);
      state.table.shown = 25;
      renderAll();
    });
    $('#evo-toggle').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mode]');
      if (!b) return;
      state.evoMode = b.dataset.mode;
      document.querySelectorAll('#evo-toggle button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      renderEvolucao();
    });
    $('#uf-toggle').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-metric]');
      if (!b) return;
      state.ufMetric = b.dataset.metric;
      document.querySelectorAll('#uf-toggle button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      renderEstados();
    });
    $('#tilemap').addEventListener('click', (e) => {
      const b = e.target.closest('.tile[data-uf]');
      if (!b) return;
      state.ufSel = b.dataset.uf;
      document.querySelectorAll('.tile[data-uf]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      renderUfDetail();
    });
    $('#tilemap').addEventListener('mousemove', (e) => {
      const b = e.target.closest('.tile[data-uf]');
      if (!b) return hideTip();
      const d = ufData().get(b.dataset.uf);
      if (d) showTip(`<b>${esc(UF_NOME[b.dataset.uf])}</b>Média: ${BRL.format(d.avg)}<br>Total: ${BRL_C.format(d.total)}`, e);
    });
    $('#tilemap').addEventListener('mouseleave', hideTip);
    $('#uf-detail').addEventListener('click', (e) => {
      if (!e.target.closest('#uf-filtrar')) return;
      state.table.uf = state.ufSel; state.table.q = ''; state.table.partido = ''; state.table.shown = 25;
      $('#f-uf').value = state.ufSel; $('#q').value = ''; $('#f-partido').value = '';
      renderDeputados();
      $('#deputados').scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth' });
    });

    $('#q').addEventListener('input', (e) => { state.table.q = e.target.value; state.table.shown = 25; renderDeputados(); });
    $('#f-partido').addEventListener('change', (e) => { state.table.partido = e.target.value; state.table.shown = 25; renderDeputados(); });
    $('#f-uf').addEventListener('change', (e) => { state.table.uf = e.target.value; state.table.shown = 25; renderDeputados(); });
    $('#t-more').addEventListener('click', () => { state.table.shown += 25; renderDeputados(); });
    document.querySelectorAll('#t-deps th button').forEach((b) =>
      b.addEventListener('click', () => {
        const t = state.table, key = b.dataset.sort;
        if (t.sort === key) t.dir = t.dir === 'asc' ? 'desc' : 'asc';
        else { t.sort = key; t.dir = key === 'total' ? 'desc' : 'asc'; }
        renderDeputados();
      }));

    setupHemiEvents();
    setupHeatEvents();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (!state.data) return;
      renderAll();
      window.dispatchEvent(new Event('gp:theme'));
    });
  }

  function showError(html) {
    const e = $('#erro');
    e.hidden = false;
    e.innerHTML = html;
  }

  async function init() {
    if (typeof Chart === 'undefined') {
      showError('Não foi possível carregar a biblioteca de gráficos (Chart.js). Verifique a conexão e recarregue a página.');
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
    fillFilters();
    setupEvents();
    renderAll();

    // Ponto de integração com as abas de detalhamento (detalhe.js).
    window.GP = {
      state,
      ready: true,
      util: { esc, norm, titleCase, fmtCnpj, css, draw, tooltipBase, scaleBase, seq, BRL, BRL_C, NUM, PCT, MESES, MESES_LONGOS },
    };
    window.dispatchEvent(new Event('gp:ready'));
  }

  init();
})();
