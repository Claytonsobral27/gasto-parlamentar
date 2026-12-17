#!/usr/bin/env python3
"""Valida a consistência dos arquivos gerados em site/data (rodar depois de build_data.py).

    python scripts/validate_data.py [pasta]        # padrão: site/data

Confere, entre outras coisas:
  * soma e contagem dos arquivos por deputado == dados.json, ano a ano;
  * cada deputado-ano de dados.json tem arquivo (e vice-versa);
  * formato de cada lançamento (data, valores, ids, links, flags);
  * fatias de fornecedores batem com os lançamentos de empresas dos deputados;
  * todo alerta aponta para um lançamento que existe;
  * nenhum CPF foi publicado.
Sai com código 1 se houver qualquer inconsistência.
"""

from __future__ import annotations

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

RE_DATA = re.compile(r"^\d{4}-\d{2}-\d{2}$")
RE_CPF_FORMATADO = re.compile(r"\b\d{3}\.\d{3}\.\d{3}-\d{2}\b")
N_COLS_DESPESA = 11
N_COLS_FORN = 6


def _ler(p: Path):
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def _c(x) -> int:
    return round((x or 0) * 100)


def validar(pasta: Path) -> list[str]:
    erros: list[str] = []
    err = erros.append

    def exige(path: Path):
        if not path.exists():
            err(f"arquivo ausente: {path}")
            return None
        return _ler(path)

    dados = exige(pasta / "dados.json")
    manifest = exige(pasta / "manifest.json")
    if dados is None or manifest is None:
        return erros

    anos = [a["ano"] for a in dados["anos"]]
    if anos != manifest.get("anos"):
        err(f"anos divergem entre dados.json {anos} e manifest {manifest.get('anos')}")
    if not manifest.get("ultima_atualizacao_sucesso"):
        err("manifest sem ultima_atualizacao_sucesso")

    esperados = {(d[0], d[1]): d for d in dados["deputados"]}
    achados: set[tuple[int, str]] = set()
    ids_por_dep: dict[tuple[int, str], set[str]] = {}
    linhas_forn_ano: dict[int, list[int]] = defaultdict(lambda: [0, 0])  # [n, centavos] de linhas com CNPJ

    for a in dados["anos"]:
        ano = a["ano"]
        dir_ano = pasta / "despesas" / str(ano)
        n_ano = 0
        liq_ano = 0
        arquivos = sorted(dir_ano.glob("*.json")) if dir_ano.exists() else []
        if not arquivos:
            err(f"{ano}: nenhuma pasta/arquivo de despesas")
        for arq in arquivos:
            obj = _ler(arq)
            dep = obj["id"]
            if arq.stem != dep or obj["ano"] != ano:
                err(f"{arq}: nome/ano do arquivo não bate com o conteúdo")
            achados.add((ano, dep))
            rows = obj["r"]
            cats = obj["cats"]
            fs = obj["fs"]
            ub = obj.get("ub", "")
            soma = 0
            vistos = set()
            for r in rows:
                if len(r) != N_COLS_DESPESA:
                    err(f"{arq}: lançamento com {len(r)} colunas (esperado {N_COLS_DESPESA})")
                    continue
                data, mes, c, fi, vd, vl, num, idoc, url, reg, fl = r
                if not (isinstance(fi, int) and 0 <= fi < len(fs)):
                    err(f"{arq}: fornecedor fora do dicionário ({fi})")
                    continue
                cnpj = fs[fi][1]
                if data and not RE_DATA.match(data):
                    err(f"{arq}: data inválida {data!r}")
                if not (1 <= mes <= 12):
                    err(f"{arq}: mês inválido {mes}")
                if not (isinstance(c, int) and 0 <= c < len(cats)):
                    err(f"{arq}: categoria fora do dicionário ({c})")
                if cnpj and not re.fullmatch(r"\d{14}", cnpj):
                    err(f"{arq}: documento de fornecedor fora do padrão (possível CPF?): {cnpj!r}")
                if url == 1:
                    if not (ub and idoc):
                        err(f"{arq}: url compacta sem diretório base ou sem id de documento")
                elif url and not re.match(r"^https?://", url):
                    err(f"{arq}: url inválida {url!r}")
                if not isinstance(fl, int) or fl < 0 or fl > 31:
                    err(f"{arq}: flags inválidas {fl!r}")
                if not isinstance(vl, (int, float)):
                    err(f"{arq}: valor líquido não numérico {vl!r}")
                    continue
                if (idoc, reg) in vistos:
                    err(f"{arq}: lançamento repetido (id {idoc}, registro {reg})")
                vistos.add((idoc, reg))
                soma += _c(vl)
                if cnpj:
                    linhas_forn_ano[ano][0] += 1
                    linhas_forn_ano[ano][1] += _c(vl)
            if soma != _c(obj["tot"]["liq"]):
                err(f"{arq}: soma dos lançamentos {soma / 100:.2f} != tot.liq {obj['tot']['liq']}")
            if len(rows) != obj["tot"]["n"]:
                err(f"{arq}: {len(rows)} lançamentos != tot.n {obj['tot']['n']}")
            esp = esperados.get((ano, dep))
            if esp is None:
                err(f"{arq}: deputado-ano ausente em dados.json")
            else:
                if _c(esp[5]) != soma:
                    err(f"{ano}/{dep}: dados.json {esp[5]} != arquivo {soma / 100:.2f}")
                if len(esp) > 6 and esp[6] != len(rows):
                    err(f"{ano}/{dep}: dados.json n={esp[6]} != arquivo {len(rows)}")
            ids_por_dep[(ano, dep)] = {r[7] for r in rows}
            n_ano += len(rows)
            liq_ano += soma
        if n_ano != a["docs"]:
            err(f"{ano}: soma de lançamentos {n_ano} != dados.json docs {a['docs']}")
        if liq_ano != _c(a["total"]):
            err(f"{ano}: soma dos valores {liq_ano / 100:.2f} != dados.json total {a['total']}")
        mensal = sum(_c(m[2]) for m in dados["mensal"] if m[0] == ano)
        if mensal != liq_ano:
            err(f"{ano}: soma mensal {mensal / 100:.2f} != soma dos lançamentos {liq_ano / 100:.2f}")
        cats_tot = sum(_c(c[2]) for c in dados["categorias"] if c[0] == ano)
        if cats_tot != liq_ano:
            err(f"{ano}: soma por categoria {cats_tot / 100:.2f} != soma dos lançamentos {liq_ano / 100:.2f}")

    faltando = set(esperados) - achados
    if faltando:
        err(f"{len(faltando)} deputado-ano de dados.json sem arquivo, ex.: {sorted(faltando)[:3]}")
    if manifest["totais"]["lancamentos"] != sum(a["docs"] for a in dados["anos"]):
        err("manifest.totais.lancamentos != soma de dados.json")

    # Fornecedores ------------------------------------------------------------
    n_shards = manifest.get("shards_fornecedores", 64)
    for ano in anos:
        q_tot = 0
        t_tot = 0
        pasta_f = pasta / "fornecedores" / str(ano)
        for arq in sorted(pasta_f.glob("*.json")) if pasta_f.exists() else []:
            obj = _ler(arq)
            fatia = int(arq.stem)
            for cnpj, f in obj["f"].items():
                if not re.fullmatch(r"\d{14}", cnpj):
                    err(f"{arq}: CNPJ inválido {cnpj!r}")
                    continue
                if int(cnpj) % n_shards != fatia:
                    err(f"{arq}: {cnpj} está na fatia errada")
                if f["q"] != len(f["r"]):
                    err(f"{arq}: {cnpj} q={f['q']} != {len(f['r'])} lançamentos")
                soma = sum(_c(r[3]) for r in f["r"])
                if soma != _c(f["t"]):
                    err(f"{arq}: {cnpj} soma {soma / 100:.2f} != t {f['t']}")
                if sum(_c(d[1]) for d in f["dep"]) != soma:
                    err(f"{arq}: {cnpj} soma por deputado != total")
                for r in f["r"]:
                    if len(r) != N_COLS_FORN:
                        err(f"{arq}: lançamento de fornecedor com {len(r)} colunas")
                        break
                    if r[4] not in ids_por_dep.get((ano, r[0]), ()):
                        err(f"{arq}: lançamento {r[4]} não existe no arquivo do deputado {r[0]}")
                        break
                q_tot += f["q"]
                t_tot += soma
        esperado_n, esperado_v = linhas_forn_ano[ano]
        if q_tot != esperado_n or t_tot != esperado_v:
            err(f"{ano}: fornecedores somam {q_tot} lançamentos / {t_tot / 100:.2f}; "
                f"deputados com CNPJ somam {esperado_n} / {esperado_v / 100:.2f}")

    idx = exige(pasta / "fornecedores" / "indice.json")
    if idx:
        totais = [d[2] for d in idx["d"]]
        if totais != sorted(totais, reverse=True):
            err("índice de fornecedores fora de ordem")
        if idx["incluidos"] != len(idx["d"]) or idx["total_fornecedores"] < idx["incluidos"]:
            err("índice de fornecedores com contagens inconsistentes")
        if any(not re.fullmatch(r"\d{14}", d[0]) for d in idx["d"]):
            err("índice de fornecedores com CNPJ inválido")

    # Alertas -----------------------------------------------------------------
    for ano in anos:
        al = exige(pasta / "alertas" / f"{ano}.json")
        if not al:
            continue
        for it in al["itens"]:
            if not it.get("m"):
                err(f"alertas/{ano}: alerta sem motivo ({it.get('t')})")
            alvo = ids_por_dep.get((it["ano"], it["dep"]))
            if alvo is None:
                err(f"alertas/{ano}: deputado {it['dep']} sem arquivo")
                continue
            for rid in it.get("ids") or ([it["id"]] if it.get("id") else []):
                if rid not in alvo:
                    err(f"alertas/{ano}: lançamento {rid} do deputado {it['dep']} não existe")
        for it in al["fornecedores"]:
            if not re.fullmatch(r"\d{14}", it["j"]):
                err(f"alertas/{ano}: fornecedor com CNPJ inválido {it['j']!r}")
    exige(pasta / "alertas" / "indice.json")

    # Notícias (opcional) ----------------------------------------------------------
    arq_not = pasta / "noticias.json"
    if arq_not.exists():
        try:
            nj = json.loads(arq_not.read_text(encoding="utf-8"))
            for it in nj.get("itens", []):
                if not str(it.get("l", "")).lower().startswith(("http://", "https://")):
                    err(f"noticias.json: link inválido: {str(it.get('l'))[:60]!r}")
                if not it.get("t"):
                    err("noticias.json: notícia sem título")
            if len(nj.get("itens", [])) > 60:
                err("noticias.json: itens demais")
        except ValueError as e:
            err(f"noticias.json ilegível: {e}")

    # Privacidade: nenhum CPF formatado em nenhum arquivo ------------------------
    achou_cpf = 0
    for p in pasta.rglob("*.json"):
        if RE_CPF_FORMATADO.search(p.read_text(encoding="utf-8")):
            achou_cpf += 1
            err(f"{p}: contém texto no formato de CPF")
            if achou_cpf >= 5:
                break
    return erros


def main() -> int:
    pasta = Path(sys.argv[1] if len(sys.argv) > 1 else "site/data")
    erros = validar(pasta)
    if erros:
        print(f"VALIDAÇÃO FALHOU: {len(erros)} problema(s)", file=sys.stderr)
        for e in erros[:60]:
            print(" -", e, file=sys.stderr)
        if len(erros) > 60:
            print(f" … e mais {len(erros) - 60}", file=sys.stderr)
        return 1
    print(f"Validação OK: {pasta}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
