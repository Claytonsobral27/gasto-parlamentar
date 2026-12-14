#!/usr/bin/env python3
"""Gera o arquivo de dados do site a partir da CEAP (dados abertos da Câmara).

Fonte oficial:
    https://www.camara.leg.br/cotas/Ano-{ano}.csv.zip
    (Cota para o Exercício da Atividade Parlamentar, um arquivo por ano)

Saída:
    site/data/dados.json

Usa apenas a biblioteca padrão do Python (sem pandas).

Variáveis de ambiente (todas opcionais):
    START_YEAR   primeiro ano a baixar          (padrão: 2019)
    END_YEAR     último ano a baixar            (padrão: ano atual)
    OUT_DIR      pasta de saída                 (padrão: site/data)
    CACHE_DIR    pasta dos .zip baixados        (padrão: .cache)
    USE_CACHE    "1" reaproveita .zip existentes sem baixar de novo
"""

import csv
import datetime as dt
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path

BASE_URL = "https://www.camara.leg.br/cotas/Ano-{year}.csv.zip"
FONTE = "https://www.camara.leg.br/transparencia/gastos-parlamentares"

START_YEAR = int(os.environ.get("START_YEAR", "2019"))
END_YEAR = int(os.environ.get("END_YEAR", dt.date.today().year))
OUT_DIR = Path(os.environ.get("OUT_DIR", "site/data"))
CACHE_DIR = Path(os.environ.get("CACHE_DIR", ".cache"))
USE_CACHE = os.environ.get("USE_CACHE") == "1"

TOP_FORNECEDORES_POR_ANO = 100

csv.field_size_limit(10**7)


# --------------------------------------------------------------------------
# Download
# --------------------------------------------------------------------------
def baixar(ano: int):
    """Baixa o zip do ano. Retorna o caminho ou None se não existir ainda."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    destino = CACHE_DIR / f"Ano-{ano}.csv.zip"
    if USE_CACHE and destino.exists():
        print(f"[{ano}] usando cache: {destino}")
        return destino

    url = BASE_URL.format(year=ano)
    req = urllib.request.Request(url, headers={"User-Agent": "gasto-parlamentar/1.0"})
    for tentativa in range(1, 4):
        try:
            print(f"[{ano}] baixando {url} (tentativa {tentativa})")
            with urllib.request.urlopen(req, timeout=120) as resp, open(destino, "wb") as f:
                while True:
                    bloco = resp.read(1 << 20)
                    if not bloco:
                        break
                    f.write(bloco)
            return destino
        except urllib.error.HTTPError as e:
            if e.code == 404:
                print(f"[{ano}] arquivo ainda não publicado (404), ignorando.")
                return None
            print(f"[{ano}] erro HTTP {e.code}")
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            print(f"[{ano}] erro de rede: {e}")
        time.sleep(3 * tentativa)
    print(f"[{ano}] falhou após 3 tentativas.", file=sys.stderr)
    return None


# --------------------------------------------------------------------------
# Leitura e normalização
# --------------------------------------------------------------------------
def ler_linhas(zip_path: Path):
    """Itera as linhas do CSV (dentro do zip) como dicts com chaves em minúsculas."""
    with zipfile.ZipFile(zip_path) as z:
        nome = next(n for n in z.namelist() if n.lower().endswith(".csv"))
        with z.open(nome) as bruto:
            texto = io.TextIOWrapper(bruto, encoding="utf-8-sig", newline="")
            leitor = csv.DictReader(texto, delimiter=";", quotechar='"')
            leitor.fieldnames = [(c or "").strip().lower() for c in leitor.fieldnames]
            yield from leitor


def valor(s) -> float:
    """Converte '123.45' ou '1.234,56' em float."""
    s = (s or "").strip()
    if not s:
        return 0.0
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return 0.0


def ano_mes(row):
    """Ano e mês da despesa (numAno/numMes; se faltar, usa a data de emissão)."""
    try:
        ano, mes = int(row.get("numano") or 0), int(row.get("nummes") or 0)
    except ValueError:
        ano, mes = 0, 0
    if not (2000 <= ano <= 2100 and 1 <= mes <= 12):
        data = (row.get("datemissao") or "")[:7]  # AAAA-MM
        m = re.match(r"^(\d{4})-(\d{2})$", data)
        if not m:
            return None
        ano, mes = int(m.group(1)), int(m.group(2))
        if not (2000 <= ano <= 2100 and 1 <= mes <= 12):
            return None
    return ano, mes


SIGLAS = {"rpa": "RPA", "sigepa": "SIGEPA", "cd": "CD", "tv": "TV", "gps": "GPS"}


def limpar_categoria(txt: str) -> str:
    txt = (txt or "").strip().rstrip(".").strip()
    if not txt:
        return "Não informada"
    txt = txt.capitalize()
    return re.sub(r"\b(\w+)\b", lambda m: SIGLAS.get(m.group(1).lower(), m.group(1)), txt)


def id_deputado(row) -> str:
    for campo in ("nudeputadoid", "idecadastro"):
        v = (row.get(campo) or "").strip()
        if v and v != "0":
            return v
    return ""


# --------------------------------------------------------------------------
# Agregação
# --------------------------------------------------------------------------
def main() -> int:
    mensal = defaultdict(float)  # (ano, mes) -> total
    categorias = defaultdict(float)  # (ano, categoria) -> total
    docs = defaultdict(int)  # ano -> nº de linhas (documentos)
    deputados = {}  # (ano, id) -> dict
    fornecedores = defaultdict(float)  # (ano, cnpj, nome) -> total
    excluido = {"linhas": 0, "valor": 0.0}
    anos_ok = []
    total_linhas = 0

    for ano_arquivo in range(START_YEAR, END_YEAR + 1):
        caminho = baixar(ano_arquivo)
        if caminho is None:
            continue
        anos_ok.append(ano_arquivo)
        n = 0
        for row in ler_linhas(caminho):
            n += 1
            v = valor(row.get("vlrliquido"))
            periodo = ano_mes(row)
            if periodo is None:
                continue
            ano, mes = periodo
            dep = id_deputado(row)
            if not dep:
                # Lideranças partidárias e outros lançamentos sem deputado:
                # ficam fora dos recortes por deputado/partido/UF.
                excluido["linhas"] += 1
                excluido["valor"] += v
                continue

            mensal[(ano, mes)] += v
            categorias[(ano, limpar_categoria(row.get("txtdescricao")))] += v
            docs[ano] += 1

            chave = (ano, dep)
            d = deputados.get(chave)
            if d is None:
                d = deputados[chave] = {"nome": "", "partido": "", "uf": "", "total": 0.0, "ult": (0, 0)}
            d["total"] += v
            if (ano, mes) >= d["ult"]:  # partido/UF mais recentes dentro do ano
                d["ult"] = (ano, mes)
                d["nome"] = (row.get("txnomeparlamentar") or "").strip() or d["nome"]
                d["partido"] = (row.get("sgpartido") or "").strip() or "Sem partido"
                d["uf"] = (row.get("sguf") or "").strip() or "—"

            # Fornecedores: só pessoas jurídicas (CNPJ, 14 dígitos). Pessoas físicas
            # (CPF) ficam fora do ranking por privacidade.
            doc = re.sub(r"\D", "", row.get("txtcnpjcpf") or "")
            if len(doc) == 14:
                nome_f = (row.get("txtfornecedor") or "").strip().upper()
                fornecedores[(ano, doc, nome_f)] += v
        total_linhas += n
        print(f"[{ano_arquivo}] {n:,} linhas lidas")

    if not anos_ok:
        print("Nenhum arquivo foi baixado/lido; nada a gerar.", file=sys.stderr)
        return 1

    anos = sorted({a for a, _ in mensal})
    r2 = lambda x: round(x, 2)

    # Top fornecedores por ano
    por_ano = defaultdict(list)
    for (ano, doc, nome), tot in fornecedores.items():
        por_ano[ano].append((tot, doc, nome))
    forn_out = []
    for ano, lst in por_ano.items():
        for tot, doc, nome in sorted(lst, reverse=True)[:TOP_FORNECEDORES_POR_ANO]:
            forn_out.append([ano, doc, nome, r2(tot)])

    dados = {
        "meta": {
            "gerado_em": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            "fonte": FONTE,
            "anos": anos,
            "linhas_lidas": total_linhas,
            "excluidos_sem_deputado": {"linhas": excluido["linhas"], "valor": r2(excluido["valor"])},
        },
        "anos": [
            {"ano": a, "total": r2(sum(v for (aa, _), v in mensal.items() if aa == a)), "docs": docs[a]}
            for a in anos
        ],
        "mensal": [[a, m, r2(v)] for (a, m), v in sorted(mensal.items())],
        "categorias": [[a, c, r2(v)] for (a, c), v in sorted(categorias.items())],
        "deputados": [
            [a, i, d["nome"], d["partido"], d["uf"], r2(d["total"])]
            for (a, i), d in sorted(deputados.items())
        ],
        "fornecedores": sorted(forn_out),
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    destino = OUT_DIR / "dados.json"
    with open(destino, "w", encoding="utf-8") as f:
        json.dump(dados, f, ensure_ascii=False, separators=(",", ":"))
    print(f"OK: {destino} ({destino.stat().st_size / 1024:.0f} KB), anos {anos[0]}–{anos[-1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
