"""Alertas estatísticos sobre os lançamentos da CEAP.

IMPORTANTE: tudo aqui é *indício estatístico*, nunca prova de irregularidade. Despesas
repetidas, valores altos ou fornecedores concentrados têm, muitas vezes, explicações
legítimas. Cada alerta traz o motivo em texto e aponta para o lançamento original.

Cada lançamento recebe também uma máscara de bits (`flags`) usada pelo detalhamento:
    1 = informação incompleta   2 = possível duplicidade
    4 = valor atípico           8 = repetição incomum
   16 = fornecedor pessoa física (informativo, não é alerta)
"""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict

from .normaliza import DOC_CNPJ, DOC_CPF, Lanc

F_INC, F_DUP, F_ALTO, F_REP, F_PF = 1, 2, 4, 8, 16
MASCARA_ALERTA = F_INC | F_DUP | F_ALTO | F_REP

MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto",
         "setembro", "outubro", "novembro", "dezembro"]

# Critérios (exibidos no painel e gravados em cada arquivo de alertas)
CRITERIOS = {
    "dup_min_lancamentos": 2,
    "alto_min_amostra_categoria": 50,
    "alto_multiplo_mediana": 10,
    "alto_multiplo_p99": 1.5,
    "alto_piso_reais": 1000,
    "rep_min_lancamentos": 5,
    "inc_piso_parcela_deputado": 0.25,
    "inc_min_lancamentos_deputado": 20,
    "forn_conc_dep_total_reais": 200000,
    "forn_conc_dep_parcela": 0.90,
    "forn_conc_dep_min_lancamentos": 12,
    "forn_conc_mes_total_reais": 200000,
    "forn_conc_mes_parcela": 0.70,
    "forn_conc_mes_min_lancamentos": 8,
    "forn_nomes_distintos": 3,
}
LIMITE_ITENS_POR_TIPO = 300


def brl(c: int) -> str:
    s = f"{abs(c) / 100:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return ("−" if c < 0 else "") + "R$ " + s


def _sem_acento(s: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFD", s) if unicodedata.category(ch) != "Mn")


def _nome_normalizado(s: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", _sem_acento(s).upper())


def _quem(l: Lanc) -> str:
    """Chave do fornecedor: CNPJ quando existe; senão o nome normalizado."""
    return l.cnpj or _nome_normalizado(l.forn)


def faltas(l: Lanc) -> list[str]:
    """Campos ausentes/inválidos num lançamento (usado no flag e no texto do alerta)."""
    f = []
    if not l.data:
        f.append("data de emissão")
    if not l.forn:
        f.append("nome do fornecedor")
    if l.tdoc not in (DOC_CNPJ, DOC_CPF):
        f.append("CNPJ/CPF do fornecedor (ausente ou inválido)")
    if not l.num:
        f.append("número do documento")
    return f


def _item_base(l: Lanc, tipo: str) -> dict:
    return {"t": tipo, "dep": l.dep, "ano": l.ano, "id": l.rid, "d": l.data, "cat": l.cat,
            "f": l.forn, "j": l.cnpj, "v": l.vl / 100}


def analisar_ano(lancs: list[Lanc], ano: int) -> dict:
    """Marca os `flags` dos lançamentos do ano e devolve o conteúdo de alertas/{ano}.json."""
    itens: dict[str, list] = {"dup": [], "alto": [], "rep": [], "inc": [], "inc_dep": []}
    total_flag = {"inc": 0, "dup": 0, "alto": 0, "rep": 0}

    for l in lancs:
        if l.tdoc == DOC_CPF:
            l.flags |= F_PF

    # 1) Informações incompletas ------------------------------------------------
    por_dep_inc: dict[str, list[int]] = defaultdict(lambda: [0, 0])  # dep -> [n, incompletos]
    inc_rows = []
    for l in lancs:
        por_dep_inc[l.dep][0] += 1
        if faltas(l):
            l.flags |= F_INC
            total_flag["inc"] += 1
            por_dep_inc[l.dep][1] += 1
            inc_rows.append(l)
    inc_rows.sort(key=lambda x: (-abs(x.vl or 0), x.rid))
    for l in inc_rows[:LIMITE_ITENS_POR_TIPO]:
        it = _item_base(l, "inc")
        it["m"] = ("Lançamento com informação ausente na base oficial: " + "; ".join(faltas(l)) +
                   ". Isso não indica irregularidade por si só, mas dificulta a conferência.")
        itens["inc"].append(it)

    n_tot = sum(v[0] for v in por_dep_inc.values())
    n_inc = sum(v[1] for v in por_dep_inc.values())
    taxa_nac = n_inc / n_tot if n_tot else 0
    corte = max(CRITERIOS["inc_piso_parcela_deputado"], min(0.9, 2 * taxa_nac))
    inc_dep = []
    for dep, (n, k) in por_dep_inc.items():
        if n >= CRITERIOS["inc_min_lancamentos_deputado"] and k / n >= corte:
            inc_dep.append((k / n, dep, n, k))
    inc_dep.sort(key=lambda x: (-x[0], x[1]))
    for parcela, dep, n, k in inc_dep[:LIMITE_ITENS_POR_TIPO]:
        itens["inc_dep"].append({
            "t": "inc_dep", "dep": dep, "ano": ano, "k": k, "n": n,
            "m": (f"{k} de {n} lançamentos ({parcela:.0%}) têm informação ausente, "
                  f"contra {taxa_nac:.0%} na média dos deputados em {ano}.")})

    # 2) Possíveis duplicidades -------------------------------------------------
    grupos: dict[tuple, list[Lanc]] = defaultdict(list)
    for l in lancs:
        if not l.vl or l.vl <= 0 or not l.data:
            continue
        q = _quem(l)
        if q:
            grupos[(l.dep, q, l.data, l.vl, l.cat)].append(l)
    dups = []
    for g in grupos.values():
        if len(g) < CRITERIOS["dup_min_lancamentos"]:
            continue
        nums = [x.num for x in g if x.num]
        forte = len(nums) != len(set(nums))
        for x in g:
            x.flags |= F_DUP
            total_flag["dup"] += 1
        dups.append((forte, g))
    dups.sort(key=lambda t: (not t[0], -(t[1][0].vl * len(t[1])), t[1][0].rid))
    for forte, g in dups[:LIMITE_ITENS_POR_TIPO]:
        l = g[0]
        it = _item_base(l, "dup")
        it.update({"ids": [x.rid for x in g], "k": len(g), "s": "forte" if forte else "moderado"})
        extra = " Além disso, o mesmo número de documento aparece mais de uma vez." if forte else ""
        it["m"] = (f"{len(g)} lançamentos do mesmo deputado, para o mesmo fornecedor, na mesma data "
                   f"({l.data[8:10]}/{l.data[5:7]}/{l.data[:4]}), na mesma categoria e com o mesmo valor "
                   f"({brl(l.vl)}).{extra} Pode ser registro repetido, mas também despesas legítimas e semelhantes.")
        itens["dup"].append(it)

    # 3) Valores muito acima do típico da categoria -------------------------------
    por_cat: dict[str, list[int]] = defaultdict(list)
    for l in lancs:
        if l.vl and l.vl > 0:
            por_cat[l.cat].append(l.vl)
    limites: dict[str, tuple] = {}
    for cat, vals in por_cat.items():
        if len(vals) < CRITERIOS["alto_min_amostra_categoria"]:
            continue
        vals.sort()
        med = vals[len(vals) // 2]
        p99 = vals[min(len(vals) - 1, int(0.99 * len(vals)))]
        limite = max(int(p99 * CRITERIOS["alto_multiplo_p99"]), med * CRITERIOS["alto_multiplo_mediana"],
                     CRITERIOS["alto_piso_reais"] * 100)
        limites[cat] = (med, p99, limite)
    altos = []
    for l in lancs:
        lim = limites.get(l.cat)
        if lim and l.vl and l.vl > lim[2]:
            l.flags |= F_ALTO
            total_flag["alto"] += 1
            altos.append(l)
    altos.sort(key=lambda x: (-x.vl, x.rid))
    for l in altos[:LIMITE_ITENS_POR_TIPO]:
        med, p99, _ = limites[l.cat]
        it = _item_base(l, "alto")
        it["m"] = (f"Valor líquido de {brl(l.vl)}, {l.vl / med:.1f} vezes a mediana da categoria "
                   f"«{l.cat}» em {ano} (mediana {brl(med)}; 99% dos lançamentos da categoria ficaram "
                   f"abaixo de {brl(p99)}). Valores altos podem ter justificativa, como contratos de maior porte.")
        itens["alto"].append(it)

    # 4) Repetição incomum: mesmo fornecedor e mesmo valor várias vezes no mês ------
    reps: dict[tuple, list[Lanc]] = defaultdict(list)
    for l in lancs:
        if not l.vl or l.vl <= 0:
            continue
        q = _quem(l)
        if q:
            reps[(l.dep, q, l.mes, l.vl)].append(l)
    rep_lista = []
    for g in reps.values():
        if len(g) >= CRITERIOS["rep_min_lancamentos"]:
            for x in g:
                x.flags |= F_REP
                total_flag["rep"] += 1
            rep_lista.append(g)
    rep_lista.sort(key=lambda g: (-(g[0].vl * len(g)), g[0].rid))
    for g in rep_lista[:LIMITE_ITENS_POR_TIPO]:
        l = g[0]
        it = _item_base(l, "rep")
        it.update({"ids": [x.rid for x in g], "k": len(g), "mes": l.mes})
        it["m"] = (f"{len(g)} lançamentos de {brl(l.vl)} para o mesmo fornecedor em {MESES[l.mes - 1]} "
                   f"de {ano}, todos com o mesmo valor. Repetições assim podem ser rotina (por exemplo, "
                   f"abastecimentos) ou registro duplicado; vale conferir os documentos.")
        itens["rep"].append(it)

    # 5) Fornecedores com padrão atípico (só empresas, por CNPJ) -------------------
    forn: dict[str, dict] = {}
    for l in lancs:
        if l.tdoc != DOC_CNPJ or not l.vl:
            continue
        f = forn.get(l.cnpj)
        if f is None:
            f = forn[l.cnpj] = {"nome": l.forn, "total": 0, "n": 0, "deps": defaultdict(int),
                                "meses": defaultdict(int), "nomes": set()}
        f["total"] += l.vl
        f["n"] += 1
        f["deps"][l.dep] += l.vl
        f["meses"][l.mes] += l.vl
        if l.forn:
            f["nomes"].add(_nome_normalizado(l.forn))
    alertas_forn = []
    for cnpj, f in forn.items():
        total, n = f["total"], f["n"]
        base = {"j": cnpj, "f": f["nome"], "ano": ano, "v": total / 100, "n": n}
        dep_top, v_dep = max(f["deps"].items(), key=lambda kv: (kv[1], kv[0]))
        if (total >= CRITERIOS["forn_conc_dep_total_reais"] * 100 and n >= CRITERIOS["forn_conc_dep_min_lancamentos"]
                and total > 0 and v_dep / total >= CRITERIOS["forn_conc_dep_parcela"]):
            alertas_forn.append({**base, "t": "forn_dep", "dep": dep_top, "m": (
                f"{v_dep / total:.0%} do que a empresa recebeu em {ano} ({brl(v_dep)} de {brl(total)}, "
                f"em {n} lançamentos) veio de um único deputado. Concentração não é irregularidade por si só.")})
        mes_top, v_mes = max(f["meses"].items(), key=lambda kv: (kv[1], kv[0]))
        if (total >= CRITERIOS["forn_conc_mes_total_reais"] * 100 and n >= CRITERIOS["forn_conc_mes_min_lancamentos"]
                and total > 0 and v_mes / total >= CRITERIOS["forn_conc_mes_parcela"]):
            alertas_forn.append({**base, "t": "forn_mes", "mes": mes_top, "m": (
                f"{v_mes / total:.0%} do que a empresa recebeu em {ano} ({brl(v_mes)} de {brl(total)}) "
                f"concentrou-se em {MESES[mes_top - 1]}. Contratos pontuais ou sazonais costumam ter esse perfil.")})
        if len(f["nomes"]) >= CRITERIOS["forn_nomes_distintos"]:
            alertas_forn.append({**base, "t": "forn_nome", "m": (
                f"O mesmo CNPJ aparece com {len(f['nomes'])} grafias diferentes de nome na base oficial em {ano}. "
                f"Em geral é só variação de digitação, mas dificulta o rastreio.")})
    alertas_forn.sort(key=lambda a: (a["t"], -a["v"], a["j"]))
    por_tipo_forn: dict[str, list] = defaultdict(list)
    for a in alertas_forn:
        por_tipo_forn[a["t"]].append(a)
    forn_out = []
    forn_totais = {}
    for t, lst in por_tipo_forn.items():
        forn_totais[t] = len(lst)
        forn_out.extend(lst[:LIMITE_ITENS_POR_TIPO])

    resumo = {
        "lancamentos_analisados": len(lancs),
        # lançamentos marcados com cada tipo de alerta (o detalhamento mostra a marca em cada linha)
        "lancamentos_marcados": total_flag,
        # quantos alertas (grupos, fornecedores ou deputados) foram detectados no ano, por tipo
        "detectados": {"dup": len(dups), "alto": len(altos), "rep": len(rep_lista), "inc": total_flag["inc"],
                       "inc_dep": len(inc_dep), **forn_totais},
        # a lista abaixo traz no máximo este número de itens por tipo, os de maior valor/relevância
        "exibidos_no_maximo_por_tipo": LIMITE_ITENS_POR_TIPO,
    }
    plano = []
    for t in ("dup", "alto", "rep", "inc", "inc_dep"):
        plano.extend(itens[t])
    return {"v": 1, "ano": ano, "criterios": CRITERIOS, "resumo": resumo, "itens": plano, "fornecedores": forn_out}
