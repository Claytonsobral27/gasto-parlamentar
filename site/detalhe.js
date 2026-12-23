/* Gasto Parlamentar em Números — v2
 * Abas: Detalhamento de despesas, consulta por fornecedor e alertas estatísticos.
 * Carrega os JSONs sob demanda (data/despesas, data/fornecedores, data/alertas) e nunca o histórico inteiro.
 * Depende do que app.js expõe em window.GP (evento "gp:ready"). Os dados são sempre os arquivos oficiais
 * da Câmara processados pelo pipeline; nada aqui inventa ou completa valores. */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const PAGE = 25;
  // Foto do deputado (opcional). Deixe vazio para mostrar só as iniciais.
  // Para usar fotos, informe um endereço com {id}, por exemplo "https://exemplo.gov.br/fotos/{id}.jpg".
  const FOTO_URL = '';
  const FLAGS = [
    [1, 'incompleto', 'Falta alguma informação do lançamento na base oficial.'],
    [2, 'possível duplicidade', 'Há outro lançamento do mesmo deputado, fornecedor, data e valor.'],
    [4, 'valor alto', 'O valor é muito maior que o típico da categoria.'],
    [8, 'repetição', 'O mesmo valor se repetiu várias vezes no mês para o mesmo fornecedor.'],
  ];
  const TIPOS = {
    dup: ['Possíveis duplicidades', 'lançamentos'],
    alto: ['Valores acima do padrão da categoria', 'lançamentos'],
    rep: ['Repetições incomuns', 'grupos'],
    inc: ['Lançamentos incompletos', 'lançamentos'],
    inc_dep: ['Deputados com muitos lançamentos incompletos', 'deputados'],
    forn_dep: ['Fornecedor concentrado em um deputado', 'fornecedores'],
    forn_mes: ['Fornecedor concentrado em um mês', 'fornecedores'],
    forn_nome: ['Fornecedor com várias grafias de nome', 'fornecedores'],
  };
  const ROTULO_CRITERIO = {
    dup_min_lancamentos: 'Duplicidade: mínimo de lançamentos idênticos (deputado, fornecedor, data, valor)',
    alto_min_amostra_categoria: 'Valor alto: mínimo de lançamentos na categoria para calcular o padrão',
    alto_multiplo_mediana: 'Valor alto: múltiplo mínimo da mediana da categoria',
    alto_multiplo_p99: 'Valor alto: múltiplo mínimo do percentil 99 da categoria',
    alto_piso_reais: 'Valor alto: valor mínimo (R$)',
    rep_min_lancamentos: 'Repetição: mínimo de lançamentos iguais no mês para o mesmo fornecedor',
    inc_piso_parcela_deputado: 'Incompletos por deputado: parcela mínima dos lançamentos',
    inc_min_lancamentos_deputado: 'Incompletos por deputado: mínimo de lançamentos no ano',
    forn_conc_dep_total_reais: 'Concentração em um deputado: total mínimo recebido (R$)',
    forn_conc_dep_parcela: 'Concentração em um deputado: parcela mínima do total',
    forn_conc_dep_min_lancamentos: 'Concentração em um deputado: mínimo de lançamentos',
    forn_conc_mes_total_reais: 'Concentração em um mês: total mínimo recebido (R$)',
    forn_conc_mes_parcela: 'Concentração em um mês: parcela mínima do total',
    forn_conc_mes_min_lancamentos: 'Concentração em um mês: mínimo de lançamentos',
    forn_nomes_distintos: 'Várias grafias: mínimo de nomes diferentes para o mesmo CNPJ',
  };

  let U = null; // utilitários do app.js
  let manifest = null;
  let deps = null; // Map id -> {id,nome,partido,uf,anos:[...]}
  let anosDisp = [];
  const cache = new Map();

  /* ---------------- utilidades ---------------- */

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const digits = (s) => String(s || '').replace(/\D/g, '');
  const pad2 = (n) => String(n).padStart(2, '0');
  const brl2 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const money = (v) => (v == null ? '—' : brl2.format(v));
  const titulo = (s) => (s ? U.titleCase(s) : '—');
  const cnpjFmt = (c) => (/^\d{14}$/.test(c || '') ? U.fmtCnpj(c) : '—');
  const dataBR = (d) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : 'sem data');
  const urlOk = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : '');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function parseBR(s) {
    s = String(s || '').replace(/R\$|\s/g, '');
    if (!s) return null;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  async function getJSON(path) {
    if (cache.has(path)) return cache.get(path);
    const p = fetch(path, { cache: 'no-cache' }).then((r) => {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(path + ' → HTTP ' + r.status);
      return r.json();
    });
    cache.set(path, p);
    try {
      return await p;
    } catch (e) {
      cache.delete(path);
      throw e;
    }
  }

  function debounce(fn, ms) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }

  function show(el, on) { if (el) el.hidden = !on; }
  function msgErro(id, texto) { const el = $(id); el.textContent = texto || ''; show(el, !!texto); }

  function qs(params) {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.set(k, v);
    const s = u.toString();
    return s ? '?' + s : '';
  }
  const linkDetalhe = (dep, ano, extra = {}) => '#/detalhe' + qs({ dep, ano, ...extra });
  const linkForn = (cnpj, ano) => '#/fornecedores' + qs({ cnpj, ano });

  function chipsFlags(mask) {
    return FLAGS.filter(([b]) => mask & b)
      .map(([, nome, dica]) => `<span class="chip chip-alerta" title="${esc(dica)}">${esc(nome)}</span>`).join(' ');
  }

  /* ---------------- dados de apoio ---------------- */

  function montarDeputados() {
    deps = new Map();
    const rows = [...GP.state.data.deputados].sort((a, b) => a[0] - b[0]);
    for (const [ano, id, nome, partido, uf] of rows) {
      const k = String(id);
      let d = deps.get(k);
      if (!d) d = deps.set(k, { id: k, nome, partido, uf, anos: [] }).get(k);
      d.nome = nome; d.partido = partido; d.uf = uf; // o último ano vence
      if (!d.anos.includes(ano)) d.anos.push(ano);
    }
    anosDisp = [...GP.state.data.meta.anos].sort((a, b) => a - b);
  }
  function avatar(d, cls) {
    const nome = d ? d.nome : '';
    const partes = norm(nome).split(/\s+/).filter((x) => x.length > 2 || /^[a-z]$/.test(x));
    const ini = ((partes[0] || '?')[0] + (partes.length > 1 ? partes[partes.length - 1][0] : '')).toUpperCase();
    let h = 0;
    for (const c of (d ? d.partido : '') || '') h = (h * 31 + c.charCodeAt(0)) % 360;
    const foto = FOTO_URL && d ? esc(FOTO_URL.replace('{id}', encodeURIComponent(d.id))) : '';
    return `<span class="avatar ${cls || ''}" style="--h:${h}" aria-hidden="true"><b>${esc(ini)}</b>${foto ? `<img src="${foto}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>`;
  }
  const nomeDep = (id) => (deps.get(String(id)) ? titulo(deps.get(String(id)).nome) : 'Deputado ' + id);

  function preencherAtualizacao() {
    if (!manifest) return;
    const iso = manifest.ultima_atualizacao_sucesso;
    const quando = new Date(iso);
    if (isNaN(quando)) return;
    const fmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(quando);
    const dias = (Date.now() - quando.getTime()) / 86400000;
    const ult = manifest.lancamento_mais_recente;
    const velho = dias >= 3;
    let txt = `Última atualização bem-sucedida: ${fmt} (horário de Brasília).`;
    if (ult) txt += ` Lançamento mais recente na base: ${dataBR(ult)}.`;
    if (velho) txt += ' Atenção: a atualização automática não conclui há alguns dias; os números podem estar defasados.';
    const hero = $('#atualizacao');
    hero.textContent = txt;
    hero.classList.toggle('velho', velho);
    show(hero, true);
    const foot = $('#foot-atualizacao');
    foot.textContent = txt;
    show(foot, true);
    const bar = $('.bar-in');
    if (bar && !$('#chip-up')) {
      const c = document.createElement('span');
      c.id = 'chip-up';
      c.className = 'chip-up' + (velho ? ' velho' : '');
      c.textContent = 'Atualizado em ' + fmt.split(',')[0].split(' ')[0];
      c.title = txt;
      bar.appendChild(c);
    }
  }

  /* ---------------- roteador ---------------- */

  const VIEWS = ['panorama', 'detalhe', 'comparar', 'fornecedores', 'alertas', 'noticias'];
  const TITULOS = {
    panorama: null, detalhe: 'Detalhamento de despesas', fornecedores: 'Fornecedores', alertas: 'Alertas estatísticos', noticias: 'Notícias', comparar: 'Comparar deputados',
  };
  const titleBase = document.title;
  let viewAtual = 'panorama';
  let primeiraRota = true;

  function parseHash() {
    const h = location.hash || '';
    if (!h.startsWith('#/')) return { view: 'panorama', params: new URLSearchParams(), ancora: h.length > 1 ? h : '' };
    const [path, q] = h.slice(2).split('?');
    const view = VIEWS.includes(path) ? path : 'panorama';
    return { view, params: new URLSearchParams(q || ''), ancora: '' };
  }

  function posicionarIndicador() {
    const ind = $('.tab-ind');
    const at = $('#tabs [aria-current="page"]');
    if (!ind || !at || at.classList.contains('tab-news')) { if (ind) ind.style.opacity = '0'; return; }
    ind.style.opacity = '1';
    ind.style.width = at.offsetWidth + 'px';
    ind.style.transform = `translateX(${at.offsetLeft}px)`;
  }
  window.addEventListener('resize', debounce(posicionarIndicador, 100));
  window.addEventListener('load', posicionarIndicador);

  function mostrarView(view) {
    for (const v of VIEWS) {
      const el = $('#view-' + v);
      if (el) el.hidden = v !== view;
    }
    document.body.dataset.view = view;
    document.querySelectorAll('.bar [data-view]').forEach((a) => {
      if (a.dataset.view === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    posicionarIndicador();
    document.title = TITULOS[view] ? TITULOS[view] + ' · ' + titleBase : titleBase;
  }

  async function rotear() {
    const { view, params, ancora } = parseHash();
    const mudou = view !== viewAtual;
    const inicial = primeiraRota;
    primeiraRota = false;
    viewAtual = view;
    mostrarView(view);
    if (view === 'panorama') {
      if (ancora) {
        const alvo = document.getElementById(decodeURIComponent(ancora.slice(1)));
        if (alvo) alvo.scrollIntoView();
      } else if (mudou) {
        window.scrollTo(0, 0);
      }
      return;
    }
    if (mudou) {
      window.scrollTo(0, 0);
      const h = $('#view-' + view + ' h2');
      if (h && !inicial) h.focus({ preventScroll: true });
    }
    try {
      if (view === 'detalhe') await rotaDetalhe(params);
      else if (view === 'fornecedores') await rotaFornecedores(params);
      else if (view === 'alertas') await rotaAlertas(params);
      else if (view === 'noticias') await rotaNoticias();
      else if (view === 'comparar') await rotaComparar(params);
    } catch (e) {
      console.error(e);
      const alvo = { detalhe: '#d-erro', fornecedores: '#f-erro', alertas: '#a-erro', noticias: '#n-erro', comparar: '#c-erro' }[view];
      msgErro(alvo, 'Não foi possível carregar estes dados agora. Tente recarregar a página; se persistir, a atualização diária pode estar em andamento.');
    }
  }

  /* ---------------- diálogo de lançamento ---------------- */

  function abrirDialogo(tit, campos, extraHtml) {
    $('#dlg-titulo').textContent = tit;
    $('#dlg-body').innerHTML =
      '<dl class="campos">' + campos.map(([r, v]) => `<div><dt>${esc(r)}</dt><dd>${v}</dd></div>`).join('') + '</dl>' + (extraHtml || '');
    const dlg = $('#dlg');
    if (!dlg.open) dlg.showModal();
  }

  async function motivosDoLancamento(ano, id, flags) {
    let html = '';
    try {
      const al = await getJSON(`data/alertas/${ano}.json`);
      const achados = al ? al.itens.filter((it) => it.id === id || (it.ids || []).includes(id)) : [];
      if (achados.length) {
        html = achados.map((it) => `<li><strong>${esc(TIPOS[it.t] ? TIPOS[it.t][0] : it.t)}.</strong> ${esc(it.m)}</li>`).join('');
      }
    } catch (e) { /* sem alertas: mostramos só as marcas */ }
    if (!html && flags & 15) {
      html = FLAGS.filter(([b]) => flags & b).map(([, n, d]) => `<li><strong>${esc(n)}.</strong> ${esc(d)}</li>`).join('');
    }
    return html;
  }

  function origemHtml(ano, reg) {
    const f = manifest && manifest.fontes && manifest.fontes[ano];
    if (!f) return '<span class="mut">indisponível</span>';
    const col = f.coletado_em ? new Date(f.coletado_em) : null;
    const quando = col && !isNaN(col) ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(col) : '—';
    return `Arquivo oficial da Câmara <code>${esc(f.arquivo)}</code>, registro nº ${esc(reg ?? '—')}; coletado em ${esc(quando)}. <br><span class="mut">SHA-256 do arquivo: <code>${esc((f.sha256 || '').slice(0, 16))}…</code></span>`;
  }

  async function abrirLancamentoDeputado(r) {
    const d = deps.get(String(r.dep));
    const url = urlOk(r.url);
    const glosa = r.vd != null && r.vl != null ? Math.round((r.vd - r.vl) * 100) / 100 : null;
    const campos = [
      ['Deputado', esc(nomeDep(r.dep)) + (d ? ` (${esc(d.partido)}-${esc(d.uf)})` : '')],
      ['Data de emissão', esc(dataBR(r.data))],
      ['Competência', r.mes ? `${U.MESES_LONGOS[r.mes - 1]} de ${r.ano}` : String(r.ano)],
      ['Tipo de despesa', esc(titulo(r.cat))],
      ['Fornecedor', esc(titulo(r.forn))],
      ['CNPJ', esc(cnpjFmt(r.cnpj))],
      ['Valor do documento', esc(money(r.vd))],
      ['Glosa (valor não reembolsado)', glosa == null ? '—' : esc(money(glosa))],
      ['Valor líquido', esc(money(r.vl))],
      ['Nº do documento', esc(r.num || '—')],
      ['Comprovante', url ? `<a class="lnk" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Abrir comprovante oficial</a>` : '<span class="mut">sem link na base oficial</span>'],
      ['Origem dos dados', origemHtml(r.ano, r.reg)],
    ];
    abrirDialogo('Lançamento ' + dataBR(r.data), campos, '<div id="dlg-alertas"></div>');
    const mot = await motivosDoLancamento(r.ano, r.id, r.flags);
    const alvo = $('#dlg-alertas');
    if (alvo && mot) {
      alvo.innerHTML = `<h4 class="mini">Alertas estatísticos neste lançamento</h4><ul class="motivos">${mot}</ul><p class="note">Indícios estatísticos, não prova de irregularidade.</p>`;
    }
  }

  /* ---------------- paginação simples ---------------- */

  function pager(el, pagina, total, onGo) {
    const paginas = Math.max(1, Math.ceil(total / PAGE));
    if (paginas <= 1) { el.innerHTML = ''; return; }
    el.innerHTML = `<button type="button" class="btn btn-sm" data-go="-1" ${pagina <= 1 ? 'disabled' : ''}>Anterior</button>` +
      `<span>Página ${pagina} de ${paginas}</span>` +
      `<button type="button" class="btn btn-sm" data-go="1" ${pagina >= paginas ? 'disabled' : ''}>Próxima</button>`;
    el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => onGo(pagina + Number(b.dataset.go))));
  }

  /* =========================================================
   *  DETALHAMENTO
   * ========================================================= */

  const D = {
    dep: null, ano: null, rows: [], sig: '', lSet: null, flMask: 0,
    f: { mes: '', cat: '', forn: '', min: null, max: null, alerta: false },
    ord: 'data:desc', page: 1, view: [],
  };

  async function rotaDetalhe(params) {
    const dep = params.get('dep');
    if (!dep || !deps.has(dep)) {
      show($('#d-corpo'), false);
      show($('#d-vazio'), true);
      msgErro('#d-erro', dep ? 'Deputado não encontrado nesta base.' : '');
      D.dep = null; D.sig = '';
      return;
    }
    const info = deps.get(dep);
    let ano = params.get('ano');
    ano = ano === 'todos' ? 'todos' : info.anos.includes(Number(ano)) ? Number(ano) : Math.max(...info.anos);
    const l = params.get('l') || '';
    const fl = Number(params.get('fl') || 0) || 0;
    const sig = [dep, ano, l, fl].join('|');
    if (sig === D.sig) return;
    const mudouDep = dep !== D.dep;
    D.sig = sig;
    D.dep = dep;
    D.ano = ano;
    D.lSet = l ? new Set(l.split(',')) : null;
    D.flMask = fl;
    if (mudouDep) {
      D.f = { mes: '', cat: '', forn: '', min: null, max: null, alerta: false };
      D.ord = 'data:desc';
    }
    D.page = 1;
    msgErro('#d-erro', '');
    show($('#d-vazio'), false);
    $('#g-busca').value = titulo(info.nome);
    $('#d-comparar').href = '#/comparar' + qs({ deps: dep, ano: ano === 'todos' ? '' : ano });
    show($('#d-corpo'), true);
    $('#d-nome').textContent = titulo(info.nome);
    $('#d-avatar').outerHTML = avatar(info, 'avatar-lg').replace('<span ', '<span id="d-avatar" ');
    $('#d-sub').textContent = `${info.partido} · ${info.uf} · carregando despesas…`;

    const anos = ano === 'todos' ? info.anos : [ano];
    const arqs = await Promise.all(anos.map((a) => getJSON(`data/despesas/${a}/${dep}.json`).then((f) => [a, f])));
    if (D.sig !== sig) return; // o usuário já foi para outra tela
    const rows = [];
    for (const [a, f] of arqs) {
      if (!f) continue;
      for (const r of f.r) {
        const fo = f.fs[r[3]] || ['', ''];
        rows.push({
          dep, ano: a, data: r[0], mes: r[1], cat: f.cats[r[2]] || '', forn: fo[0], cnpj: fo[1], vd: r[4], vl: r[5],
          num: r[6], id: r[7], url: r[8] === 1 ? `${f.ub}/${r[7]}.pdf` : r[8] || '', reg: r[9], flags: r[10] || 0,
        });
      }
    }
    D.rows = rows;
    // selects
    const selAno = $('#d-ano');
    selAno.innerHTML = '<option value="todos">Todos os anos</option>' + info.anos.slice().sort((a, b) => b - a).map((a) => `<option value="${a}">${a}</option>`).join('');
    selAno.value = String(ano);
    $('#d-mes').innerHTML = '<option value="">Todos</option>' + U.MESES_LONGOS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
    const cats = [...new Set(rows.map((r) => r.cat).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    $('#d-cat').innerHTML = '<option value="">Todas</option>' + cats.map((c) => `<option value="${esc(c)}">${esc(titulo(c))}</option>`).join('');
    if (!cats.includes(D.f.cat)) D.f.cat = '';
    sincronizarCampos();
    $('#d-sub').textContent = `${info.partido} · ${info.uf} · ${ano === 'todos' ? 'todos os anos (' + info.anos.slice().sort().join(', ') + ')' : 'ano de referência ' + ano}`;
    renderDetalhe();
  }

  function sincronizarCampos() {
    $('#d-mes').value = D.f.mes;
    $('#d-cat').value = D.f.cat;
    $('#d-forn').value = D.f.forn;
    $('#d-min').value = D.f.min == null ? '' : String(D.f.min).replace('.', ',');
    $('#d-max').value = D.f.max == null ? '' : String(D.f.max).replace('.', ',');
    $('#d-alerta').checked = D.f.alerta;
    $('#d-ord').value = D.ord;
  }

  function filtrar() {
    const f = D.f;
    const q = norm(f.forn.trim());
    const qd = digits(f.forn);
    let out = D.rows.filter((r) => {
      if (D.lSet && !D.lSet.has(r.id)) return false;
      if (D.flMask && !(r.flags & D.flMask)) return false;
      if (f.mes && r.mes !== Number(f.mes)) return false;
      if (f.cat && r.cat !== f.cat) return false;
      if (q && !(norm(r.forn).includes(q) || (qd.length >= 3 && (r.cnpj || '').includes(qd)))) return false;
      if (f.min != null && !(r.vl != null && r.vl >= f.min)) return false;
      if (f.max != null && !(r.vl != null && r.vl <= f.max)) return false;
      if (f.alerta && !(r.flags & 15)) return false;
      return true;
    });
    const [campo, dir] = D.ord.split(':');
    const m = dir === 'asc' ? 1 : -1;
    out = out.slice().sort((a, b) => {
      if (campo === 'valor') return ((a.vl ?? -Infinity) - (b.vl ?? -Infinity)) * m || a.reg - b.reg;
      if (!a.data !== !b.data) return a.data ? -1 : 1; // sem data sempre por último
      return (a.data < b.data ? -1 : a.data > b.data ? 1 : 0) * m || (a.reg - b.reg) * m;
    });
    return out;
  }

  function renderDetalhe() {
    const out = filtrar();
    D.view = out;
    const only = $('#d-only');
    if (D.lSet || D.flMask) {
      const motivo = D.lSet ? `${D.lSet.size} lançamento(s) apontado(s) por um alerta estatístico` : 'lançamentos com informação ausente';
      only.innerHTML = `Mostrando apenas ${esc(motivo)}. <a class="lnk" href="${esc(linkDetalhe(D.dep, D.ano))}">Mostrar todos os lançamentos</a>`;
      show(only, true);
    } else show(only, false);

    // KPIs
    const comValor = out.filter((r) => r.vl != null);
    const total = comValor.reduce((s, r) => s + r.vl, 0);
    const maior = comValor.reduce((m, r) => (m == null || r.vl > m.vl ? r : m), null);
    const kp = [
      ['Total líquido', money(total)],
      ['Lançamentos', U.NUM.format(out.length)],
      ['Média por lançamento', comValor.length ? money(total / comValor.length) : '—'],
      ['Maior lançamento', maior ? money(maior.vl) : '—'],
    ];
    $('#d-kpis').innerHTML = kp.map(([t, v]) => `<div class="kpi"><dt>${t}</dt><dd>${esc(v)}</dd></div>`).join('');
    const semVd = out.filter((r) => r.vd == null).length;
    $('#d-kpi-nota').textContent = (out.length === D.rows.length ? 'Todos os lançamentos do período. ' : 'Calculado sobre os lançamentos filtrados. ') +
      (semVd ? `${semVd} lançamento(s) sem valor de documento na base oficial.` : '');

    renderGraficosDetalhe(out);

    // tabela
    const pag = Math.min(D.page, Math.max(1, Math.ceil(out.length / PAGE)));
    D.page = pag;
    const fatia = out.slice((pag - 1) * PAGE, pag * PAGE);
    const tb = $('#t-det tbody');
    if (!fatia.length) {
      tb.innerHTML = '<tr><td colspan="8" class="vazio">Nenhum lançamento com estes filtros.</td></tr>';
    } else {
      tb.innerHTML = fatia.map((r, i) => {
        const url = urlOk(r.url);
        return `<tr>
          <td data-l="Data"><button type="button" class="lnk" data-i="${i}" aria-label="Ver detalhes do lançamento de ${esc(dataBR(r.data))}">${esc(dataBR(r.data))}</button> ${chipsFlags(r.flags)}</td>
          <td data-l="Tipo">${esc(titulo(r.cat))}</td>
          <td data-l="Fornecedor">${esc(titulo(r.forn))}</td>
          <td data-l="CNPJ">${esc(cnpjFmt(r.cnpj))}</td>
          <td data-l="Documento" class="num">${esc(money(r.vd))}</td>
          <td data-l="Líquido" class="num">${esc(money(r.vl))}</td>
          <td data-l="Nº">${esc(r.num || '—')}</td>
          <td data-l="Comprovante">${url ? `<a class="lnk" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Abrir<span class="vh"> comprovante (nova aba)</span></a>` : '<span class="mut" title="Sem link na base oficial">—</span>'}</td>
        </tr>`;
      }).join('');
      tb.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => abrirLancamentoDeputado(fatia[Number(b.dataset.i)])));
    }
    $('#d-count').textContent = out.length
      ? `${U.NUM.format((pag - 1) * PAGE + 1)}–${U.NUM.format(Math.min(pag * PAGE, out.length))} de ${U.NUM.format(out.length)} lançamentos`
      : '0 lançamentos';
    pager($('#d-pager'), pag, out.length, (p) => { D.page = p; renderDetalhe(); $('#t-det').scrollIntoView({ block: 'start' }); });
    // setas de ordenação
    document.querySelectorAll('#t-det th button[data-sort]').forEach((b) => {
      const [c, d] = D.ord.split(':');
      const th = b.closest('th');
      th.setAttribute('aria-sort', b.dataset.sort === c ? (d === 'asc' ? 'ascending' : 'descending') : 'none');
    });
  }

  function renderGraficosDetalhe(out) {
    if (typeof Chart === 'undefined') return;
    // categorias
    const porCat = new Map();
    for (const r of out) if (r.vl != null) porCat.set(r.cat || 'Sem categoria', (porCat.get(r.cat || 'Sem categoria') || 0) + r.vl);
    const top = [...porCat.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const box = $('#d-box-cat');
    box.style.height = Math.max(160, top.length * 34 + 50) + 'px';
    U.draw('c-d-cat', {
      type: 'bar',
      data: { labels: top.map(([c]) => titulo(c).slice(0, 38)), datasets: [{ data: top.map(([, v]) => v), backgroundColor: top.map((_, i) => U.seq(1 - i * 0.09).css), borderRadius: 4 }] },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false, animation: false,
        plugins: { legend: { display: false }, tooltip: { ...U.tooltipBase(), callbacks: { title: (it) => titulo(top[it[0].dataIndex][0]), label: (c) => ' ' + money(c.parsed.x) } } },
        scales: { x: U.scaleBase({ ticks: { color: U.css('--muted'), callback: (v) => U.BRL_C.format(v) } }), y: { grid: { display: false }, border: { display: false }, ticks: { color: U.css('--muted') } } },
      },
    });
    // histórico mensal
    const mapa = new Map();
    for (const r of out) {
      if (r.vl == null || !r.mes) continue;
      const k = r.ano * 100 + r.mes;
      mapa.set(k, (mapa.get(k) || 0) + r.vl);
    }
    const chaves = [...mapa.keys()].sort((a, b) => a - b);
    U.draw('c-d-hist', {
      type: 'bar',
      data: { labels: chaves.map((k) => `${U.MESES[(k % 100) - 1]}/${String(Math.floor(k / 100)).slice(2)}`), datasets: [{ data: chaves.map((k) => mapa.get(k)), backgroundColor: U.css('--accent'), borderRadius: 3 }] },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        plugins: { legend: { display: false }, tooltip: { ...U.tooltipBase(), callbacks: { title: (it) => { const k = chaves[it[0].dataIndex]; return `${U.MESES_LONGOS[(k % 100) - 1]} de ${Math.floor(k / 100)}`; }, label: (c) => ' ' + money(c.parsed.y) } } },
        scales: { x: { grid: { display: false }, border: { display: false }, ticks: { color: U.css('--muted'), maxRotation: 0, autoSkip: true } }, y: U.scaleBase({ ticks: { color: U.css('--muted'), callback: (v) => U.BRL_C.format(v) } }) },
      },
    });
  }

  function ligarDetalhe() {
    // combobox
    const inp = $('#g-busca'), lista = $('#g-sug');
    let sug = [], ativo = -1;
    const fechar = () => { show(lista, false); inp.setAttribute('aria-expanded', 'false'); ativo = -1; inp.removeAttribute('aria-activedescendant'); };
    const marcar = () => {
      lista.querySelectorAll('li').forEach((li, i) => li.setAttribute('aria-selected', i === ativo ? 'true' : 'false'));
      if (ativo >= 0) inp.setAttribute('aria-activedescendant', 'sug-' + ativo);
    };
    const escolher = (d) => { fechar(); location.hash = linkDetalhe(d.id, ''); };
    const abrir = () => {
      const q = norm(inp.value.trim());
      const termos = q.split(/\s+/).filter(Boolean);
      sug = [...deps.values()].filter((d) => {
        if (!termos.length) return false;
        const n = norm(d.nome) + ' ' + norm(d.partido) + ' ' + norm(d.uf);
        return termos.every((t) => n.includes(t));
      }).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).slice(0, 12);
      if (!sug.length) {
        lista.innerHTML = termos.length ? '<li class="sem" role="option" aria-disabled="true">Nenhum deputado encontrado</li>' : '';
        show(lista, !!termos.length);
        inp.setAttribute('aria-expanded', termos.length ? 'true' : 'false');
        return;
      }
      lista.innerHTML = sug.map((d, i) => `<li id="sug-${i}" role="option" aria-selected="false" data-i="${i}">${avatar(d, 'avatar-sm')}<span class="sug-t"><strong>${esc(titulo(d.nome))}</strong> <span>${esc(d.partido)} · ${esc(d.uf)}</span></span></li>`).join('');
      show(lista, true);
      inp.setAttribute('aria-expanded', 'true');
      ativo = -1;
    };
    inp.addEventListener('input', abrir);
    inp.addEventListener('focus', () => { if (inp.value && !(deps.get(D.dep) && inp.value === titulo(deps.get(D.dep).nome))) abrir(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (lista.hidden) abrir(); ativo = Math.min(sug.length - 1, ativo + 1); marcar(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); ativo = Math.max(0, ativo - 1); marcar(); }
      else if (e.key === 'Enter') { if (sug.length) { e.preventDefault(); escolher(sug[ativo >= 0 ? ativo : 0]); } }
      else if (e.key === 'Escape') fechar();
    });
    lista.addEventListener('mousedown', (e) => {
      const li = e.target.closest('li[data-i]');
      if (li) { e.preventDefault(); escolher(sug[Number(li.dataset.i)]); }
    });
    inp.addEventListener('blur', () => setTimeout(fechar, 120));

    const refiltrar = () => { D.page = 1; renderDetalhe(); };
    const deb = debounce(() => {
      D.f.forn = $('#d-forn').value;
      D.f.min = parseBR($('#d-min').value);
      D.f.max = parseBR($('#d-max').value);
      refiltrar();
    }, 220);
    $('#d-forn').addEventListener('input', deb);
    $('#d-min').addEventListener('input', deb);
    $('#d-max').addEventListener('input', deb);
    $('#d-mes').addEventListener('change', (e) => { D.f.mes = e.target.value; refiltrar(); });
    $('#d-cat').addEventListener('change', (e) => { D.f.cat = e.target.value; refiltrar(); });
    $('#d-alerta').addEventListener('change', (e) => { D.f.alerta = e.target.checked; refiltrar(); });
    $('#d-ord').addEventListener('change', (e) => { D.ord = e.target.value; refiltrar(); });
    $('#d-ano').addEventListener('change', (e) => { location.hash = linkDetalhe(D.dep, e.target.value); });
    $('#d-limpar').addEventListener('click', () => {
      D.f = { mes: '', cat: '', forn: '', min: null, max: null, alerta: false };
      D.ord = 'data:desc';
      sincronizarCampos();
      refiltrar();
    });
    document.querySelectorAll('#t-det th button[data-sort]').forEach((b) => b.addEventListener('click', () => {
      const [c, d] = D.ord.split(':');
      const novo = b.dataset.sort;
      D.ord = c === novo ? `${novo}:${d === 'asc' ? 'desc' : 'asc'}` : `${novo}:desc`;
      $('#d-ord').value = D.ord;
      refiltrar();
    }));
  }

  /* =========================================================
   *  FORNECEDORES
   * ========================================================= */

  const F = { idx: null, cnpj: null, ano: 'todos', dados: null, depsShown: PAGE, lancPage: 1, sig: '' };

  async function carregarIndiceForn() {
    if (F.idx) return F.idx;
    F.idx = await getJSON('data/fornecedores/indice.json');
    return F.idx;
  }

  function anosDoIndice() { return (F.idx && F.idx.anos) || anosDisp; }

  async function rotaFornecedores(params) {
    const idx = await carregarIndiceForn();
    if (!idx) { msgErro('#f-erro', 'O índice de fornecedores ainda não foi publicado.'); return; }
    msgErro('#f-erro', '');
    const sel = $('#f-ano');
    if (!sel.options.length) {
      sel.innerHTML = '<option value="todos">Todos os anos</option>' + anosDoIndice().slice().sort((a, b) => b - a).map((a) => `<option value="${a}">${a}</option>`).join('');
    }
    const ano = params.get('ano') && anosDoIndice().includes(Number(params.get('ano'))) ? Number(params.get('ano')) : params.get('ano') === 'todos' || !params.get('ano') ? 'todos' : 'todos';
    sel.value = String(ano);
    F.ano = ano;
    const cnpj = digits(params.get('cnpj'));
    if (cnpj.length === 14) {
      const sig = cnpj + '|' + ano;
      if (sig !== F.sig) { F.sig = sig; await abrirFornecedor(cnpj, ano); }
    } else {
      F.sig = '';
      show($('#f-det'), false);
      listarFornecedores();
    }
  }

  function listarFornecedores() {
    const idx = F.idx;
    const bruto = $('#f-busca').value.trim();
    const q = norm(bruto), qd = digits(bruto);
    const bit = F.ano === 'todos' ? null : 1 << (F.ano - idx.ano_base);
    let lista = idx.d.filter((r) => bit == null || (r[5] & bit));
    let nota;
    if (!q) {
      lista = lista.slice(0, 20);
      nota = 'Maiores fornecedores por valor recebido no período. Digite um nome ou CNPJ para buscar.';
    } else {
      lista = lista.filter((r) => norm(r[1]).includes(q) || (qd.length >= 3 && r[0].includes(qd)));
      nota = `${U.NUM.format(lista.length)} resultado(s)` + (lista.length > 30 ? '; mostrando os 30 de maior valor.' : '.');
      lista = lista.slice(0, 30);
    }
    if (idx.incluidos < idx.total_fornecedores) nota += ` A busca por nome cobre os ${U.NUM.format(idx.incluidos)} maiores de ${U.NUM.format(idx.total_fornecedores)} fornecedores; qualquer CNPJ completo (14 dígitos) pode ser consultado diretamente.`;
    $('#f-nota-res').textContent = nota;
    const ol = $('#f-res');
    ol.innerHTML = lista.map((r) => `<li><a href="${esc(linkForn(r[0], F.ano))}"><strong>${esc(titulo(r[1]) || 'Sem nome')}</strong>
      <span>CNPJ ${esc(U.fmtCnpj(r[0]))} · ${esc(money(r[2]))} · ${U.NUM.format(r[3])} lançamentos · ${U.NUM.format(r[4])} deputado(s)</span></a></li>`).join('');
    if (q && qd.length === 14 && !lista.length) {
      ol.innerHTML = `<li><a href="${esc(linkForn(qd, F.ano))}"><strong>Consultar o CNPJ ${esc(U.fmtCnpj(qd))}</strong><span>Abre os lançamentos deste CNPJ direto dos arquivos do ano.</span></a></li>`;
    }
  }

  async function abrirFornecedor(cnpj, ano) {
    F.cnpj = cnpj;
    $('#f-res').innerHTML = '';
    $('#f-nota-res').textContent = '';
    $('#f-busca').value = '';
    const anos = ano === 'todos' ? anosDoIndice() : [ano];
    const shard = Number(BigInt(cnpj) % BigInt(F.idx.shards || 64));
    const arqs = await Promise.all(anos.map((a) => getJSON(`data/fornecedores/${a}/${pad2(shard)}.json`).then((f) => [a, f])));
    if (F.sig !== cnpj + '|' + ano) return;
    let nome = '', total = 0, q = 0;
    const porDep = new Map(), porAno = new Map(), rows = [];
    const nomes = new Map();
    for (const [a, f] of arqs) {
      const e = f && f.f[cnpj];
      if (!e) continue;
      if (e.n) nomes.set(e.n, (nomes.get(e.n) || 0) + e.q);
      total += e.t; q += e.q;
      porAno.set(a, (porAno.get(a) || 0) + e.t);
      for (const [d, t, n] of e.dep) { const x = porDep.get(d) || [d, 0, 0]; x[1] += t; x[2] += n; porDep.set(d, x); }
      for (const r of e.r) rows.push({ ano: a, dep: r[0], data: r[1], cat: f.cats[r[2]] || '', vl: r[3], id: r[4], flags: r[5] || 0 });
    }
    nome = [...nomes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    if (!rows.length) {
      show($('#f-det'), false);
      msgErro('#f-erro', 'Nenhum lançamento encontrado para este CNPJ no período. Pessoas físicas não fazem parte da consulta.');
      return;
    }
    msgErro('#f-erro', '');
    rows.sort((a, b) => (a.data < b.data ? 1 : a.data > b.data ? -1 : 0));
    F.dados = { nome, total, q, deps: [...porDep.values()].sort((a, b) => b[1] - a[1]), porAno, rows, anos: [...porAno.keys()] };
    F.depsShown = PAGE; F.lancPage = 1;
    $('#f-nome').textContent = titulo(nome) === '—' ? 'Fornecedor sem nome' : titulo(nome);
    $('#f-sub').textContent = `CNPJ ${U.fmtCnpj(cnpj)} · ${ano === 'todos' ? 'todos os anos' : ano}` + (nomes.size > 1 ? ` · ${nomes.size} grafias de nome na base` : '');
    const kp = [['Total recebido', money(total)], ['Lançamentos', U.NUM.format(q)], ['Deputados', U.NUM.format(F.dados.deps.length)], ['Média por lançamento', money(q ? total / q : 0)]];
    $('#f-kpis').innerHTML = kp.map(([t, v]) => `<div class="kpi"><dt>${t}</dt><dd>${esc(v)}</dd></div>`).join('');
    show($('#f-det'), true);
    renderFornecedor();
    $('#f-det').scrollIntoView({ block: 'start' });
  }

  function renderFornecedor() {
    const d = F.dados;
    if (!d) return;
    const mostra = d.deps.slice(0, F.depsShown);
    $('#t-f-deps tbody').innerHTML = mostra.map(([dep, t, n]) => `<tr>
      <td data-l="Deputado">${esc(nomeDep(dep))}</td><td data-l="Total" class="num">${esc(money(t))}</td><td data-l="Lançamentos" class="num">${U.NUM.format(n)}</td>
      <td><a class="lnk" href="${esc(linkDetalhe(dep, F.ano))}">Ver despesas</a></td></tr>`).join('');
    $('#f-deps-count').textContent = `${mostra.length} de ${d.deps.length} deputados`;
    show($('#f-deps-mais'), d.deps.length > F.depsShown);

    const pag = Math.min(F.lancPage, Math.max(1, Math.ceil(d.rows.length / PAGE)));
    F.lancPage = pag;
    const fatia = d.rows.slice((pag - 1) * PAGE, pag * PAGE);
    $('#t-f-lanc tbody').innerHTML = fatia.map((r, i) => `<tr>
      <td data-l="Data">${esc(dataBR(r.data))} ${chipsFlags(r.flags)}</td>
      <td data-l="Deputado">${esc(nomeDep(r.dep))}</td>
      <td data-l="Tipo">${esc(titulo(r.cat))}</td>
      <td data-l="Líquido" class="num">${esc(money(r.vl))}</td>
      <td data-l="Documento">${esc(r.id && !String(r.id).startsWith('h') ? r.id : '—')}</td>
      <td><button type="button" class="lnk" data-i="${i}">Detalhes<span class="vh"> do lançamento de ${esc(dataBR(r.data))}</span></button></td></tr>`).join('');
    $('#t-f-lanc tbody').querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => {
      const r = fatia[Number(b.dataset.i)];
      abrirDialogo('Lançamento ' + dataBR(r.data), [
        ['Fornecedor', esc(titulo(d.nome))], ['CNPJ', esc(U.fmtCnpj(F.cnpj))], ['Deputado', esc(nomeDep(r.dep))],
        ['Data de emissão', esc(dataBR(r.data))], ['Tipo de despesa', esc(titulo(r.cat))], ['Valor líquido', esc(money(r.vl))],
        ['Origem dos dados', origemHtml(r.ano, null).replace('registro nº —; ', '')],
      ], `<p><a class="lnk" href="${esc(linkDetalhe(r.dep, r.ano, { l: r.id }))}" data-fecha>Ver o lançamento completo, com comprovante, no detalhamento do deputado</a></p>`);
    }));
    $('#f-count').textContent = `${U.NUM.format((pag - 1) * PAGE + 1)}–${U.NUM.format(Math.min(pag * PAGE, d.rows.length))} de ${U.NUM.format(d.rows.length)} lançamentos`;
    pager($('#f-pager'), pag, d.rows.length, (p) => { F.lancPage = p; renderFornecedor(); });

    if (typeof Chart !== 'undefined') {
      const anos = [...d.porAno.keys()].sort();
      U.draw('c-f-ano', {
        type: 'bar',
        data: { labels: anos.map(String), datasets: [{ data: anos.map((a) => d.porAno.get(a)), backgroundColor: U.css('--accent'), borderRadius: 4 }] },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          plugins: { legend: { display: false }, tooltip: { ...U.tooltipBase(), callbacks: { label: (c) => ' ' + money(c.parsed.y) } } },
          scales: { x: { grid: { display: false }, border: { display: false }, ticks: { color: U.css('--muted') } }, y: U.scaleBase({ ticks: { color: U.css('--muted'), callback: (v) => U.BRL_C.format(v) } }) },
        },
      });
    }
  }

  function ligarFornecedores() {
    const deb = debounce(async () => {
      if (!F.idx) return;
      if (F.cnpj && location.hash.includes('cnpj=')) { F.sig = ''; location.hash = '#/fornecedores' + qs({ ano: F.ano }); return; }
      listarFornecedores();
    }, 200);
    $('#f-busca').addEventListener('input', deb);
    $('#f-ano').addEventListener('change', (e) => {
      const cnpj = digits(new URLSearchParams((location.hash.split('?')[1]) || '').get('cnpj'));
      location.hash = '#/fornecedores' + qs({ cnpj: cnpj.length === 14 ? cnpj : '', ano: e.target.value });
      if (cnpj.length !== 14) { F.ano = e.target.value === 'todos' ? 'todos' : Number(e.target.value); if (F.idx) listarFornecedores(); }
    });
    $('#f-deps-mais').addEventListener('click', () => { F.depsShown += PAGE; renderFornecedor(); });
    $('#f-busca').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const qd = digits($('#f-busca').value);
      if (qd.length === 14) location.hash = linkForn(qd, F.ano);
    });
  }

  /* =========================================================
   *  ALERTAS
   * ========================================================= */

  const A = { ano: null, tipo: null, dados: null, shown: 20, itens: [] };

  async function rotaAlertas(params) {
    const anos = (manifest && manifest.anos) || anosDisp;
    const sel = $('#a-ano');
    if (!sel.options.length) sel.innerHTML = anos.slice().sort((a, b) => b - a).map((a) => `<option value="${a}">${a}</option>`).join('');
    let ano = Number(params.get('ano'));
    if (!anos.includes(ano)) ano = Math.max(...anos);
    sel.value = String(ano);
    msgErro('#a-erro', '');
    if (A.ano !== ano || !A.dados) {
      A.dados = await getJSON(`data/alertas/${ano}.json`);
      A.ano = ano;
      if (!A.dados) { msgErro('#a-erro', 'Os alertas deste ano ainda não foram publicados.'); $('#a-lista').innerHTML = ''; return; }
    }
    const det = A.dados.resumo.detectados;
    const tipos = Object.keys(TIPOS);
    let t = params.get('t');
    if (!tipos.includes(t)) t = A.tipo && tipos.includes(A.tipo) ? A.tipo : tipos.find((k) => det[k] > 0) || 'dup';
    A.tipo = t;
    A.shown = 20;
    renderAlertas();
  }

  function itensDoTipo(t) {
    const d = A.dados;
    return (t.startsWith('forn_') ? d.fornecedores : d.itens).filter((it) => it.t === t);
  }

  function renderAlertas() {
    const d = A.dados, det = d.resumo.detectados;
    $('#a-tipos').innerHTML = Object.entries(TIPOS).map(([k, [nome]]) =>
      `<button type="button" data-t="${k}" aria-pressed="${k === A.tipo}">${esc(nome)} <span class="qtd">${U.NUM.format(det[k] || 0)}</span></button>`).join('');
    $('#a-tipos').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { location.hash = '#/alertas' + qs({ ano: A.ano, t: b.dataset.t }); }));
    const itens = itensDoTipo(A.tipo);
    A.itens = itens;
    const [nome, unidade] = TIPOS[A.tipo];
    const total = det[A.tipo] || 0;
    $('#a-resumo').textContent = `${U.NUM.format(d.resumo.lancamentos_analisados)} lançamentos de ${A.ano} analisados. ${nome}: ${U.NUM.format(total)} ${unidade} detectado(s)` +
      (itens.length < total ? `; a lista mostra os ${U.NUM.format(itens.length)} de maior relevância.` : '.');
    const mostra = itens.slice(0, A.shown);
    $('#a-lista').innerHTML = mostra.length ? mostra.map(cartaoAlerta).join('') : '<li class="vazio">Nenhum alerta deste tipo neste ano.</li>';
    $('#a-count').textContent = itens.length ? `${Math.min(A.shown, itens.length)} de ${itens.length} exibidos` : '';
    show($('#a-mais'), itens.length > A.shown);
    const crit = d.criterios || {};
    $('#a-criterios-lista').innerHTML = Object.entries(crit).map(([k, v]) => `<li>${esc(ROTULO_CRITERIO[k] || k)}: <strong>${esc(typeof v === 'number' ? U.NUM.format(v) : v)}</strong></li>`).join('') +
      '<li>Os valores usados são sempre o líquido (já descontadas as glosas) em reais nominais.</li>';
  }

  function cartaoAlerta(it) {
    const links = [];
    const ids = it.ids || (it.id ? [it.id] : []);
    if (ids.length && it.dep) links.push(`<a class="lnk" href="${esc(linkDetalhe(it.dep, it.ano, { l: ids.join(',') }))}">Ver lançamento${ids.length > 1 ? 's' : ''} original${ids.length > 1 ? 'is' : ''}</a>`);
    if (it.t === 'inc_dep') links.push(`<a class="lnk" href="${esc(linkDetalhe(it.dep, it.ano, { fl: 1 }))}">Ver lançamentos incompletos</a>`);
    if (/^\d{14}$/.test(it.j || '')) links.push(`<a class="lnk" href="${esc(linkForn(it.j, it.ano))}">Ver fornecedor</a>`);
    if (it.dep && !ids.length && it.t !== 'inc_dep') links.push(`<a class="lnk" href="${esc(linkDetalhe(it.dep, it.ano))}">Ver deputado</a>`);
    const meta = [];
    if (it.dep) meta.push(esc(nomeDep(it.dep)));
    if (it.f) meta.push(esc(titulo(it.f)));
    if (it.d) meta.push(esc(dataBR(it.d)));
    if (it.v != null && it.t !== 'inc_dep') meta.push(esc(money(it.v)));
    const sel = it.s ? `<span class="chip chip-alerta">${esc(it.s)}</span>` : '';
    return `<li class="alerta-card"><p class="alerta-tipo">${esc(TIPOS[it.t][0])} ${sel}</p>
      <p class="alerta-meta">${meta.join(' · ')}</p>
      <p class="alerta-motivo">${esc(it.m)}</p>
      <p class="alerta-links">${links.join(' ')}</p></li>`;
  }

  function ligarAlertas() {
    $('#a-ano').addEventListener('change', (e) => { location.hash = '#/alertas' + qs({ ano: e.target.value }); });
    $('#a-mais').addEventListener('click', () => { A.shown += 20; renderAlertas(); });
  }

  /* =========================================================
   *  NOTÍCIAS
   * ========================================================= */

  const N = { dados: null, shown: 10 };

  function haQuanto(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const min = Math.round((Date.now() - d.getTime()) / 60000);
    if (min < 1) return 'agora há pouco';
    if (min < 60) return `há ${min} min`;
    if (min < 60 * 24) return `há ${Math.round(min / 60)} h`;
    if (min < 60 * 24 * 7) return `há ${Math.round(min / 1440)} dia(s)`;
    return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(d);
  }

  async function rotaNoticias() {
    if (!N.dados) N.dados = await getJSON('data/noticias.json');
    msgErro('#n-erro', '');
    renderNoticias();
  }

  function renderNoticias() {
    const d = N.dados;
    if (!d || !d.itens || !d.itens.length) {
      $('#n-lista').innerHTML = '';
      $('#n-count').textContent = '';
      show($('#n-mais'), false);
      $('#n-status').textContent = '';
      msgErro('#n-erro', 'Ainda não há notícias coletadas. Elas aparecem após a próxima atualização automática.');
      return;
    }
    const quando = new Date(d.gerado_em);
    const fmt = isNaN(quando) ? '' : new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(quando);
    const off = (d.fontes || []).filter((f) => !f.ok).map((f) => f.nome);
    let st = `Coletado em ${fmt} (horário de Brasília).`;
    if (d.desatualizado_desde) st += ' As agências não responderam na última coleta; mostrando as notícias anteriores.';
    else if (off.length) st += ` Fonte(s) fora do ar na última coleta: ${off.join(', ')}.`;
    $('#n-status').textContent = st;
    const itens = d.itens.slice(0, N.shown);
    const img = (it, cls) => {
      const u = urlOk(it.i);
      return `<span class="n-img ${cls || ''}" data-ini="${esc((it.f || '?').replace(/^Agência /, '')[0])}">${u ? `<img src="${esc(u)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>`;
    };
    const meta = (it) => `<p class="noticia-meta"><span class="chip chip-fonte">${esc(it.f)}</span> <time datetime="${esc(it.d)}">${esc(haQuanto(it.d))}</time></p>`;
    const link = (it) => `<a href="${esc(urlOk(it.l))}" target="_blank" rel="noopener noreferrer">${esc(it.t)}<span class="vh"> (abre em nova aba)</span></a>`;
    const corpo = (it) => `<div class="n-corpo">${meta(it)}<h3>${link(it)}</h3>${it.r ? `<p class="noticia-r">${esc(it.r)}</p>` : ''}</div>`;
    $('#n-lista').innerHTML = itens.map((it, i) => {
      if (i === 0) return `<li class="noticia n-hero">${img(it)}${corpo(it)}</li>`;
      if (i <= 3) return `<li class="noticia n-card">${img(it)}${corpo(it)}</li>`;
      return `<li class="noticia n-row">${corpo(it)}${img(it, 'n-img-sm')}</li>`;
    }).join('');
    $('#n-count').textContent = `${itens.length} de ${d.itens.length} notícias`;
    show($('#n-mais'), d.itens.length > N.shown);
  }

  /* =========================================================
   *  COMPARAR DEPUTADOS
   * ========================================================= */

  const CORES = ['#2f7fb5', '#e08a00', '#7a5cc9', '#1f9d7a'];
  const MAXC = 4;
  const C = { ids: [], ano: null, dados: new Map(), sig: '' };

  function comboGenerico(inp, lista, onPick, excluir) {
    let sug = [], ativo = -1;
    const fechar = () => { show(lista, false); inp.setAttribute('aria-expanded', 'false'); ativo = -1; inp.removeAttribute('aria-activedescendant'); };
    const marcar = () => {
      lista.querySelectorAll('li').forEach((li, i) => li.setAttribute('aria-selected', i === ativo ? 'true' : 'false'));
      if (ativo >= 0) inp.setAttribute('aria-activedescendant', lista.id + '-' + ativo);
    };
    const escolher = (d) => { fechar(); inp.value = ''; onPick(d); };
    const abrir = () => {
      const termos = norm(inp.value.trim()).split(/\s+/).filter(Boolean);
      const fora = new Set(excluir());
      sug = [...deps.values()].filter((d) => !fora.has(d.id) && termos.length && termos.every((t) => (norm(d.nome) + ' ' + norm(d.partido) + ' ' + norm(d.uf)).includes(t)))
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).slice(0, 12);
      if (!sug.length) {
        lista.innerHTML = termos.length ? '<li class="sem" role="option" aria-disabled="true">Nenhum deputado encontrado</li>' : '';
        show(lista, !!termos.length);
        inp.setAttribute('aria-expanded', termos.length ? 'true' : 'false');
        return;
      }
      lista.innerHTML = sug.map((d, i) => `<li id="${lista.id}-${i}" role="option" aria-selected="false" data-i="${i}">${avatar(d, 'avatar-sm')}<span class="sug-t"><strong>${esc(titulo(d.nome))}</strong> <span>${esc(d.partido)} · ${esc(d.uf)}</span></span></li>`).join('');
      show(lista, true);
      inp.setAttribute('aria-expanded', 'true');
      ativo = -1;
    };
    inp.addEventListener('input', abrir);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (lista.hidden) abrir(); ativo = Math.min(sug.length - 1, ativo + 1); marcar(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); ativo = Math.max(0, ativo - 1); marcar(); }
      else if (e.key === 'Enter') { if (sug.length && !lista.hidden) { e.preventDefault(); escolher(sug[ativo >= 0 ? ativo : 0]); } }
      else if (e.key === 'Escape') fechar();
    });
    lista.addEventListener('mousedown', (e) => {
      const li = e.target.closest('li[data-i]');
      if (li) { e.preventDefault(); escolher(sug[Number(li.dataset.i)]); }
    });
    inp.addEventListener('blur', () => setTimeout(fechar, 120));
  }

  const linkComparar = (ids, ano) => '#/comparar' + qs({ deps: ids.join(','), ano: ano === 'todos' ? 'todos' : ano });

  async function rotaComparar(params) {
    const ids = [...new Set((params.get('deps') || '').split(',').filter((x) => deps.has(x)))].slice(0, MAXC);
    let ano = params.get('ano');
    ano = ano === 'todos' ? 'todos' : anosDisp.includes(Number(ano)) ? Number(ano) : Math.max(...anosDisp);
    const sel = $('#c-ano');
    if (!sel.options.length) sel.innerHTML = '<option value="todos">Todos os anos</option>' + anosDisp.slice().sort((a, b) => b - a).map((a) => `<option value="${a}">${a}</option>`).join('');
    sel.value = String(ano);
    C.ids = ids; C.ano = ano;
    renderSelecionados();
    msgErro('#c-erro', '');
    show($('#c-vazio'), ids.length === 0);
    show($('#c-corpo'), ids.length > 0);
    if (!ids.length) return;
    const sig = ids.join(',') + '|' + ano;
    C.sig = sig;
    // carrega só o que falta
    const tarefas = [];
    for (const id of ids) {
      const info = deps.get(id);
      const anos = (ano === 'todos' ? info.anos : info.anos.filter((a) => a === ano));
      for (const a of anos) {
        const k = `${id}|${a}`;
        if (!C.dados.has(k)) tarefas.push(getJSON(`data/despesas/${a}/${id}.json`).then((f) => C.dados.set(k, f)));
      }
    }
    await Promise.all(tarefas);
    if (C.sig !== sig) return;
    renderComparacao();
  }

  function renderSelecionados() {
    $('#c-sel').innerHTML = C.ids.map((id, i) => {
      const d = deps.get(id);
      return `<li class="cmp-chip" style="--cor:${CORES[i]}">${avatar(d, 'avatar-sm')}<span><strong>${esc(titulo(d.nome))}</strong><small>${esc(d.partido)} · ${esc(d.uf)}</small></span>
        <button type="button" data-rm="${esc(id)}" aria-label="Remover ${esc(titulo(d.nome))} da comparação">×</button></li>`;
    }).join('');
    $('#c-sel').querySelectorAll('button[data-rm]').forEach((b) => b.addEventListener('click', () => {
      location.hash = linkComparar(C.ids.filter((x) => x !== b.dataset.rm), C.ano);
    }));
  }

  function metricas(id) {
    const info = deps.get(id);
    const anos = C.ano === 'todos' ? info.anos : info.anos.filter((a) => a === C.ano);
    const rows = [];
    for (const a of anos) {
      const f = C.dados.get(`${id}|${a}`);
      if (!f) continue;
      for (const r of f.r) rows.push({ ano: a, mes: r[1], cat: f.cats[r[2]] || 'Sem categoria', vl: r[5] });
    }
    const v = rows.filter((r) => r.vl != null);
    const total = v.reduce((s, r) => s + r.vl, 0);
    const cats = new Map(), mensal = new Map();
    let maior = 0;
    for (const r of v) {
      cats.set(r.cat, (cats.get(r.cat) || 0) + r.vl);
      if (r.mes) mensal.set(r.ano * 100 + r.mes, (mensal.get(r.ano * 100 + r.mes) || 0) + r.vl);
      if (r.vl > maior) maior = r.vl;
    }
    return { id, info, n: rows.length, total, media: v.length ? total / v.length : 0, maior, cats, mensal, temDados: rows.length > 0 };
  }

  function referencias() {
    // totais por deputado no período, a partir do dados.json (já carregado)
    const tot = new Map();
    for (const [ano, id, , , , total] of GP.state.data.deputados) {
      if (C.ano !== 'todos' && ano !== C.ano) continue;
      tot.set(String(id), (tot.get(String(id)) || 0) + total);
    }
    const lista = [...tot.entries()].sort((a, b) => b[1] - a[1]);
    const pos = new Map(lista.map(([id], i) => [id, i + 1]));
    const media = (ids) => (ids.length ? ids.reduce((s, id) => s + tot.get(id), 0) / ids.length : null);
    const todos = [...tot.keys()];
    return {
      n: lista.length, pos, mediaCamara: media(todos),
      mediaPartido: (p) => media(todos.filter((id) => deps.get(id) && deps.get(id).partido === p)),
      mediaUF: (u) => media(todos.filter((id) => deps.get(id) && deps.get(id).uf === u)),
      tot,
    };
  }

  function pctTxt(v, ref, rotulo) {
    if (!ref) return '';
    const p = Math.round((v / ref - 1) * 100);
    if (Math.abs(p) < 1) return `<span class="ref">na média ${rotulo}</span>`;
    return `<span class="ref ${p > 0 ? 'acima' : 'abaixo'}">${Math.abs(p)}% ${p > 0 ? 'acima' : 'abaixo'} da média ${rotulo}</span>`;
  }

  function renderComparacao() {
    const ref = referencias();
    const ms = C.ids.map(metricas);
    const escopo = C.ano === 'todos' ? 'todos os anos' : String(C.ano);
    $('#c-cards').innerHTML = ms.map((m, i) => {
      const d = m.info;
      const totalRef = ref.tot.get(m.id);
      const corpo = m.temDados ? `
        <p class="cmp-total">${esc(money(m.total))}</p>
        <p class="cmp-pos">${ref.pos.get(m.id) ? `${ref.pos.get(m.id)}º de ${U.NUM.format(ref.n)} em gasto (${esc(escopo)})` : 'sem posição no período'}</p>
        <p class="cmp-refs">${pctTxt(totalRef, ref.mediaCamara, 'da Câmara')}${pctTxt(totalRef, ref.mediaPartido(d.partido), 'do partido')}${pctTxt(totalRef, ref.mediaUF(d.uf), 'do estado')}</p>
        <dl class="cmp-mini"><div><dt>Lançamentos</dt><dd>${U.NUM.format(m.n)}</dd></div><div><dt>Média por lançamento</dt><dd>${esc(money(m.media))}</dd></div><div><dt>Maior lançamento</dt><dd>${esc(money(m.maior))}</dd></div></dl>`
        : `<p class="vazio">Sem despesas registradas em ${esc(escopo)}.</p>`;
      return `<article class="cmp-card" style="--cor:${CORES[i]}">
        <header>${avatar(d, 'avatar-md')}<div><h3>${esc(titulo(d.nome))}</h3><p>${esc(d.partido)} · ${esc(d.uf)}</p></div></header>${corpo}
        <p><a class="lnk" href="${esc(linkDetalhe(d.id, C.ano))}">Ver todos os lançamentos</a></p></article>`;
    }).join('');
    $('#c-cards').style.setProperty('--n', ms.length);
    renderTabelaCategorias(ms);
    renderGraficosComparacao(ms);
  }

  function categoriasUniao(ms, limite) {
    const soma = new Map();
    for (const m of ms) for (const [c, v] of m.cats) soma.set(c, (soma.get(c) || 0) + v);
    return [...soma.entries()].sort((a, b) => b[1] - a[1]).slice(0, limite).map(([c]) => c);
  }

  function renderTabelaCategorias(ms) {
    const cats = categoriasUniao(ms, 12);
    $('#t-cmp thead').innerHTML = '<tr><th scope="col">Categoria</th>' + ms.map((m, i) => `<th scope="col" class="num"><span class="dot" style="background:${CORES[i]}"></span>${esc(titulo(m.info.nome))}</th>`).join('') + '</tr>';
    const linha = (rot, vals, cls) => {
      const mx = Math.max(...vals.map((v) => v || 0));
      return `<tr${cls ? ` class="${cls}"` : ''}><th scope="row" data-l="Categoria">${esc(rot)}</th>${vals.map((v, i) => `<td class="num${v && v === mx && ms.length > 1 ? ' max' : ''}" data-l="${esc(titulo(ms[i].info.nome))}">${v ? esc(money(v)) : '—'}</td>`).join('')}</tr>`;
    };
    $('#t-cmp tbody').innerHTML = cats.map((c) => linha(titulo(c), ms.map((m) => m.cats.get(c) || 0))).join('') + linha('Total', ms.map((m) => m.total), 'tot');
  }

  function renderGraficosComparacao(ms) {
    if (typeof Chart === 'undefined') return;
    const eixoY = { y: U.scaleBase({ ticks: { color: U.css('--muted'), callback: (v) => U.BRL_C.format(v) } }) };
    const tip = (fmt) => ({ ...U.tooltipBase(), callbacks: { label: fmt } });
    const leg = { position: 'bottom', labels: { color: U.css('--muted'), usePointStyle: true, boxWidth: 8 } };
    // total por ano (dados.json)
    const anos = anosDisp;
    const porAno = (id, a) => GP.state.data.deputados.filter((r) => String(r[1]) === id && r[0] === a).reduce((s, r) => s + r[5], 0);
    U.draw('c-c-ano', {
      type: 'bar',
      data: { labels: anos.map(String), datasets: ms.map((m, i) => ({ label: titulo(m.info.nome), data: anos.map((a) => porAno(m.id, a) || null), backgroundColor: CORES[i], borderRadius: 3 })) },
      options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: leg, tooltip: tip((c) => ` ${c.dataset.label}: ${money(c.parsed.y)}`) },
        scales: { x: { grid: { display: false }, border: { display: false }, ticks: { color: U.css('--muted') } }, ...eixoY } },
    });
    // mensal
    const chaves = [...new Set(ms.flatMap((m) => [...m.mensal.keys()]))].sort((a, b) => a - b);
    U.draw('c-c-mes', {
      type: 'line',
      data: { labels: chaves.map((k) => `${U.MESES[(k % 100) - 1]}/${String(Math.floor(k / 100)).slice(2)}`),
        datasets: ms.map((m, i) => ({ label: titulo(m.info.nome), data: chaves.map((k) => m.mensal.get(k) ?? null), borderColor: CORES[i], backgroundColor: CORES[i], borderWidth: 2.5, pointRadius: chaves.length > 24 ? 0 : 3, tension: 0.25, spanGaps: true })) },
      options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false }, plugins: { legend: leg, tooltip: tip((c) => ` ${c.dataset.label}: ${money(c.parsed.y)}`) },
        scales: { x: { grid: { display: false }, border: { display: false }, ticks: { color: U.css('--muted'), maxRotation: 0, autoSkip: true } }, ...eixoY } },
    });
    // categorias
    const cats = categoriasUniao(ms, 8);
    $('#c-box-cat').style.height = Math.max(220, cats.length * (ms.length * 15 + 18) + 70) + 'px';
    U.draw('c-c-cat', {
      type: 'bar',
      data: { labels: cats.map((c) => titulo(c).slice(0, 34)), datasets: ms.map((m, i) => ({ label: titulo(m.info.nome), data: cats.map((c) => m.cats.get(c) || 0), backgroundColor: CORES[i], borderRadius: 3 })) },
      options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: leg, tooltip: tip((c) => ` ${c.dataset.label}: ${money(c.parsed.x)}`) },
        scales: { x: U.scaleBase({ ticks: { color: U.css('--muted'), callback: (v) => U.BRL_C.format(v) } }), y: { grid: { display: false }, border: { display: false }, ticks: { color: U.css('--muted') } } } },
    });
  }

  function ligarComparar() {
    comboGenerico($('#c-busca'), $('#c-sug'), (d) => {
      if (C.ids.length >= MAXC) { msgErro('#c-erro', `Você pode comparar até ${MAXC} deputados ao mesmo tempo. Remova um para adicionar outro.`); return; }
      location.hash = linkComparar([...C.ids, d.id], C.ano || Math.max(...anosDisp));
    }, () => C.ids);
    $('#c-ano').addEventListener('change', (e) => { location.hash = linkComparar(C.ids, e.target.value === 'todos' ? 'todos' : Number(e.target.value)); });
    $('#c-limpar').addEventListener('click', () => { location.hash = '#/comparar' + qs({ ano: C.ano === 'todos' ? 'todos' : C.ano }); });
  }

  /* ---------------- inicialização ---------------- */

  async function iniciar() {
    U = GP.util;
    montarDeputados();
    ligarDetalhe();
    const gb = $('#g-busca');
    gb.disabled = false;
    gb.placeholder = 'Buscar deputado…';
    document.addEventListener('keydown', (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || document.activeElement.isContentEditable) return;
      e.preventDefault();
      gb.focus();
      gb.select();
    });
    ligarFornecedores();
    ligarAlertas();
    ligarComparar();
    document.querySelectorAll('#tabs a').forEach((a) => { a.title = a.textContent.trim(); });
    $('#n-mais').addEventListener('click', () => { N.shown += 10; renderNoticias(); });
    $('#dlg-fechar').addEventListener('click', () => $('#dlg').close());
    $('#dlg').addEventListener('click', (e) => {
      if (e.target === $('#dlg') || e.target.closest('[data-fecha]')) $('#dlg').close();
    });
    window.addEventListener('hashchange', rotear);
    window.addEventListener('gp:theme', () => {
      if (viewAtual === 'detalhe' && D.dep) renderGraficosDetalhe(D.view);
      else if (viewAtual === 'fornecedores' && F.dados) renderFornecedor();
      else if (viewAtual === 'comparar' && C.ids.length && C.sig) renderComparacao();
    });
    try { manifest = await getJSON('data/manifest.json'); } catch (e) { manifest = null; }
    preencherAtualizacao();
    await rotear();
  }

  if (window.GP && window.GP.ready) iniciar(); else window.addEventListener('gp:ready', iniciar, { once: true });
})();
