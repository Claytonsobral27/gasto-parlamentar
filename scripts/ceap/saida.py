"""Gravação dos arquivos JSON do site (tudo estático, carregado sob demanda).

Estrutura em `site/data/`:

    dados.json                        consolidado (formato v1, usado pelo painel)
    manifest.json                     metadados, fontes, última atualização bem-sucedida
    execucao.json                     resumo e avisos da última execução
    despesas/{ano}/{deputado}.json    lançamentos de um deputado em um ano
    fornecedores/indice.json          índice de busca por nome/CNPJ (empresas)
    fornecedores/{ano}/{NN}.json      detalhe dos fornecedores do ano, em 64 fatias por CNPJ
    alertas/{ano}.json                alertas estatísticos do ano
    alertas/indice.json               contagem de alertas por ano

Formato de um lançamento (array, nesta ordem):
    despesas:      [data, mes, cat, forn, valor_doc, valor_liq, num_doc, id_doc, url, registro, flags]
    fornecedores:  [deputado, data, cat, valor_liq, id_doc, flags]

  * `cat` indexa `cats`; `forn` indexa `fs` = [[nome, cnpj], ...] (cnpj vazio = sem CNPJ).
  * `url`: "" sem link; 1 = igual a `ub + "/" + id_doc + ".pdf"` (`ub` é o diretório mais comum
    dos links do arquivo, calculado a partir dos próprios dados); texto = link completo.
  * `registro` é o nº da linha (1 = primeira após o cabeçalho) no CSV oficial do ano; junto com
    o sha256 do arquivo no manifest, identifica a origem exata do lançamento.
  * Nas fatias de fornecedores, os demais campos ficam no arquivo do deputado (mesmo ano e id_doc).
"""

from __future__ import annotations

import json
import os
from collections import Counter, defaultdict
from pathlib import Path

from .normaliza import DOC_CNPJ, Lanc, reais

N_SHARDS = 64
VERSAO_SCHEMA = 2


def shard_cnpj(cnpj: str) -> int:
    return int(cnpj) % N_SHARDS


def escrever_json(caminho: Path, obj) -> int:
    caminho.parent.mkdir(parents=True, exist_ok=True)
    with open(caminho, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    return caminho.stat().st_size


def _dir_url(l: Lanc) -> str:
    """Diretório do link do comprovante, se ele terminar em /{id_doc}.pdf; senão ''."""
    sufixo = f"/{l.idoc}.pdf"
    if l.url and l.idoc and l.url.endswith(sufixo):
        return l.url[: -len(sufixo)]
    return ""


def _url_compacta(l: Lanc, ub: str):
    if not l.url:
        return ""
    if ub and l.idoc and l.url == f"{ub}/{l.idoc}.pdf":
        return 1
    return l.url


def linha_despesa(l: Lanc, cats: dict[str, int], forn: dict[tuple, int], ub: str) -> list:
    return [l.data, l.mes, cats[l.cat], forn[(l.forn, l.cnpj)], reais(l.vd), reais(l.vl), l.num, l.rid,
            _url_compacta(l, ub), l.reg, l.flags]


def _ordem(l: Lanc):
    # mais recentes primeiro; sem data por último; desempate estável pelo registro
    return (l.data == "", _inverter(l.data), l.reg)


def _inverter(s: str) -> tuple:
    return tuple(-ord(c) for c in s)


def resumir_deputados(lancs: list[Lanc]) -> dict[str, dict]:
    """Resumo por deputado no ano. Partido/UF/nome vêm do lançamento mais recente do ano."""
    out: dict[str, dict] = {}
    for l in lancs:
        d = out.get(l.dep)
        if d is None:
            d = out[l.dep] = {"nome": "", "partido": "", "uf": "", "liq": 0, "doc": 0, "n": 0,
                              "sem_vd": 0, "ult": (0, 0)}
        d["liq"] += l.vl or 0
        d["n"] += 1
        if l.vd is None:
            d["sem_vd"] += 1
        else:
            d["doc"] += l.vd
        if (l.ano, l.mes) >= d["ult"]:
            d["ult"] = (l.ano, l.mes)
            d["nome"] = l.nome or d["nome"]
            d["partido"], d["uf"] = l.partido, l.uf
    return out


def gravar_despesas_ano(raiz: Path, ano: int, lancs: list[Lanc], resumos: dict[str, dict]) -> dict:
    por_dep: dict[str, list[Lanc]] = defaultdict(list)
    for l in lancs:
        por_dep[l.dep].append(l)
    arquivos = 0
    bytes_ = 0
    for dep, lista in por_dep.items():
        lista.sort(key=_ordem)
        cats_ord = sorted({l.cat for l in lista})
        cats = {c: i for i, c in enumerate(cats_ord)}
        fs_ord = sorted({(l.forn, l.cnpj) for l in lista})
        forn = {k: i for i, k in enumerate(fs_ord)}
        dirs = Counter(d for d in (_dir_url(l) for l in lista) if d)
        ub = dirs.most_common(1)[0][0] if dirs else ""
        r = resumos[dep]
        obj = {
            "v": VERSAO_SCHEMA, "ano": ano, "id": dep, "nome": r["nome"], "partido": r["partido"], "uf": r["uf"],
            "tot": {"liq": reais(r["liq"]), "doc": reais(r["doc"]), "n": r["n"], "sem_valor_doc": r["sem_vd"]},
            "cats": cats_ord,
            "fs": [[n, c] for n, c in fs_ord],
            "ub": ub,
            "r": [linha_despesa(l, cats, forn, ub) for l in lista],
        }
        bytes_ += escrever_json(raiz / "despesas" / str(ano) / f"{dep}.json", obj)
        arquivos += 1
    return {"arquivos": arquivos, "bytes": bytes_}


def gravar_fornecedores_ano(raiz: Path, ano: int, lancs: list[Lanc]) -> dict:
    """Detalhe por empresa (CNPJ) do ano, em fatias. Pessoas físicas não entram."""
    fatias: dict[int, dict[str, list[Lanc]]] = defaultdict(lambda: defaultdict(list))
    for l in lancs:
        if l.tdoc == DOC_CNPJ and l.cnpj:
            fatias[shard_cnpj(l.cnpj)][l.cnpj].append(l)
    arquivos = 0
    bytes_ = 0
    n_forn = 0
    for s, por_cnpj in fatias.items():
        cats_ord = sorted({l.cat for lista in por_cnpj.values() for l in lista})
        cats = {c: i for i, c in enumerate(cats_ord)}
        forn = {}
        for cnpj, lista in por_cnpj.items():
            lista.sort(key=_ordem)
            nome = Counter(l.forn for l in lista if l.forn).most_common(1)
            deps: dict[str, list] = {}
            for l in lista:
                d = deps.setdefault(l.dep, [l.dep, 0, 0])
                d[1] += l.vl or 0
                d[2] += 1
            forn[cnpj] = {
                "n": nome[0][0] if nome else "",
                "t": reais(sum(l.vl or 0 for l in lista)),
                "q": len(lista),
                "dep": [[d[0], reais(d[1]), d[2]] for d in sorted(deps.values(), key=lambda x: (-x[1], x[0]))],
                "r": [[l.dep, l.data, cats[l.cat], reais(l.vl), l.rid, l.flags] for l in lista],
            }
            n_forn += 1
        bytes_ += escrever_json(raiz / "fornecedores" / str(ano) / f"{s:02d}.json",
                                {"v": VERSAO_SCHEMA, "ano": ano, "cats": cats_ord, "f": forn})
        arquivos += 1
    return {"arquivos": arquivos, "bytes": bytes_, "fornecedores": n_forn}


def acumular_fornecedores(acum: dict, lancs: list[Lanc], ano: int) -> None:
    """Soma, entre anos, os dados necessários para o índice de busca de fornecedores."""
    for l in lancs:
        if l.tdoc != DOC_CNPJ or not l.cnpj:
            continue
        a = acum.get(l.cnpj)
        if a is None:
            a = acum[l.cnpj] = {"nomes": Counter(), "total": 0, "q": 0, "deps": set(), "anos": set()}
        if l.forn:
            a["nomes"][l.forn] += 1
        a["total"] += l.vl or 0
        a["q"] += 1
        a["deps"].add(l.dep)
        a["anos"].add(ano)


def gravar_indice_fornecedores(raiz: Path, acum: dict, anos: list[int], max_entradas: int) -> dict:
    ano_base = min(anos)
    linhas = []
    for cnpj, a in acum.items():
        nome = a["nomes"].most_common(1)
        mascara = 0
        for ano in a["anos"]:
            mascara |= 1 << (ano - ano_base)
        linhas.append([cnpj, nome[0][0] if nome else "", a["total"], a["q"], len(a["deps"]), mascara])
    linhas.sort(key=lambda x: (-x[2], x[0]))
    total = len(linhas)
    incluidos = linhas[:max_entradas]
    corte = reais(incluidos[-1][2]) if incluidos and total > max_entradas else 0
    d = [[c, n, reais(t), q, nd, m] for c, n, t, q, nd, m in incluidos]
    tam = escrever_json(raiz / "fornecedores" / "indice.json", {
        "v": VERSAO_SCHEMA, "ano_base": ano_base, "anos": anos,
        "campos": ["cnpj", "nome", "total", "lancamentos", "deputados", "anos_mascara"],
        "total_fornecedores": total, "incluidos": len(incluidos), "corte_minimo": corte,
        "shards": N_SHARDS, "d": d,
    })
    return {"fornecedores": total, "incluidos": len(incluidos), "corte_minimo": corte, "bytes": tam}


def gravar_alertas(raiz: Path, ano: int, conteudo: dict) -> int:
    return escrever_json(raiz / "alertas" / f"{ano}.json", conteudo)


def gravar_indice_alertas(raiz: Path, por_ano: dict[int, dict]) -> int:
    return escrever_json(raiz / "alertas" / "indice.json", {
        "v": VERSAO_SCHEMA,
        "anos": {str(a): {"detectados": r["resumo"]["detectados"], "marcados": r["resumo"]["lancamentos_marcados"]}
                 for a, r in sorted(por_ano.items())},
    })


def medir_pasta(raiz: Path) -> dict:
    n = 0
    b = 0
    for dp, _, fs in os.walk(raiz):
        for f in fs:
            n += 1
            b += os.path.getsize(os.path.join(dp, f))
    return {"arquivos": n, "bytes": b}
