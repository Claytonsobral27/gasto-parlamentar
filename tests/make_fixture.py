"""Gera arquivos Ano-AAAA.csv.zip SINTÉTICOS no layout da CEAP, só para testes.

Nada aqui é dado real: nomes, CNPJs e valores são inventados. Os arquivos servem para
exercitar o pipeline sem rede e nunca são publicados.

Cada ano recebe, de propósito, casos que o pipeline precisa tratar:
  * linhas idênticas repetidas COM id de documento (devem ser descartadas) e SEM id (devem ficar);
  * lançamentos de liderança, sem deputado; linha sem período; período recuperado pela data;
  * valores com vírgula decimal, estorno (valor negativo), fornecedores pessoa física (CPF);
  * possível duplicidade, valor muito acima da categoria, repetição no mês, informação incompleta;
  * fornecedor com 100% do valor de um deputado e fornecedor com várias grafias de nome.
"""

from __future__ import annotations

import csv
import io
import random
import zipfile
from pathlib import Path

CABECALHO = [
    "txNomeParlamentar", "cpf", "ideCadastro", "nuCarteiraParlamentar", "nuLegislatura", "sgUF", "sgPartido",
    "codLegislatura", "numSubCota", "txtDescricao", "numEspecificacaoSubCota", "txtDescricaoEspecificacao",
    "txtFornecedor", "txtCNPJCPF", "txtNumero", "indTipoDocumento", "datEmissao", "vlrDocumento", "vlrGlosa",
    "vlrLiquido", "numMes", "numAno", "numParcela", "txtPassageiro", "txtTrecho", "numLote", "numRessarcimento",
    "datPagamentoRestituicao", "vlrRestituicao", "nuDeputadoId", "ideDocumento", "urlDocumento",
]
CATEGORIAS = [
    ("COMBUSTÍVEIS E LUBRIFICANTES.", 1500), ("MANUTENÇÃO DE ESCRITÓRIO DE APOIO À ATIVIDADE PARLAMENTAR.", 3500),
    ("DIVULGAÇÃO DA ATIVIDADE PARLAMENTAR.", 8000), ("PASSAGEM AÉREA - SIGEPA", 1800),
    ("LOCAÇÃO OU FRETAMENTO DE VEÍCULOS AUTOMOTORES", 6000), ("TELEFONIA", 300),
    ("SERVIÇO DE TÁXI, PEDÁGIO E ESTACIONAMENTO", 90),
]
PARTIDOS = ["ALFA", "BETA", "GAMA", "DELTA", "ÔMEGA"]
UFS = ["SP", "RJ", "MG", "BA", "RS", "PE", "AM", "DF"]


def _cnpj(rng: random.Random) -> str:
    return "".join(str(rng.randint(0, 9)) for _ in range(14))


def gerar(pasta: Path, anos=(2023, 2024, 2025), n_deputados: int = 40, seed: int = 7,
          volume: tuple = (18, 30)) -> dict:
    """Cria `Ano-{ano}.csv.zip` em `pasta` e devolve o que foi injetado, para os testes conferirem."""
    pasta.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)
    deputados = [{"id": str(100000 + i), "cad": str(500 + i), "nome": f"DEPUTADO FICTICIO {i:02d}",
                  "partido": PARTIDOS[i % len(PARTIDOS)], "uf": UFS[i % len(UFS)]} for i in range(n_deputados)]
    empresas = [{"cnpj": _cnpj(rng), "nome": f"EMPRESA TESTE {i:02d} LTDA"} for i in range(30)]
    pessoas = [{"cpf": "".join(str(rng.randint(0, 9)) for _ in range(11)), "nome": f"PESSOA FISICA TESTE {i}"}
               for i in range(5)]
    cnpj_conc = _cnpj(rng)      # recebe só de um deputado, valor alto
    cnpj_nomes = _cnpj(rng)     # várias grafias
    prox_id = [7_000_000]
    esperado = {}

    def novo_id() -> str:
        prox_id[0] += 1
        return str(prox_id[0])

    for ano in anos:
        linhas: list[dict] = []

        def add(dep, *, mes, dia=None, cat=None, forn=None, doc=None, num=None, vd=None, vl=None, idoc=None,
                data="auto", url=True, ano_col=None, mes_col=None):
            cat = cat or rng.choice(CATEGORIAS)[0]
            if forn is None:
                e = rng.choice(empresas)
                forn, doc = e["nome"], e["cnpj"]
            dia = dia or rng.randint(1, 28)
            if vd is None:
                base = dict(CATEGORIAS)[cat]
                vd = round(rng.lognormvariate(0, 0.6) * base / 3, 2)
            vl = vd if vl is None else vl
            idoc = novo_id() if idoc is None else idoc
            if data == "auto":
                data = f"{ano}-{mes:02d}-{dia:02d}T00:00:00"
            linhas.append({
                "txNomeParlamentar": dep["nome"] if dep else "LIDERANÇA DO ALFA", "cpf": "00000000000",
                "ideCadastro": dep["cad"] if dep else "", "nuCarteiraParlamentar": "1", "nuLegislatura": "2023",
                "sgUF": dep["uf"] if dep else "NA", "sgPartido": dep["partido"] if dep else "ALFA",
                "codLegislatura": "57", "numSubCota": "1", "txtDescricao": cat, "numEspecificacaoSubCota": "0",
                "txtDescricaoEspecificacao": "", "txtFornecedor": forn, "txtCNPJCPF": doc or "",
                "txtNumero": num if num is not None else str(rng.randint(100, 99999)),
                "indTipoDocumento": "0", "datEmissao": data, "vlrDocumento": vd if isinstance(vd, str) else f"{vd:.2f}",
                "vlrGlosa": "0.00", "vlrLiquido": vl if isinstance(vl, str) else f"{vl:.2f}",
                "numMes": str(mes_col if mes_col is not None else mes),
                "numAno": str(ano_col if ano_col is not None else ano), "numParcela": "0",
                "txtPassageiro": "NOME DE PASSAGEIRO NAO DEVE SAIR", "txtTrecho": "", "numLote": "1",
                "numRessarcimento": "", "datPagamentoRestituicao": "", "vlrRestituicao": "",
                "nuDeputadoId": dep["id"] if dep else "", "ideDocumento": idoc,
                "urlDocumento": (f"https://www.camara.leg.br/cota-parlamentar/documentos/publ/"
                                 f"{dep['id'] if dep else 0}/{ano}/{idoc}.pdf") if url and idoc not in ("", "0") else "",
            })

        # Volume normal
        for dep in deputados:
            for _ in range(rng.randint(*volume)):
                if rng.random() < 0.06:
                    p = rng.choice(pessoas)
                    add(dep, mes=rng.randint(1, 12), forn=p["nome"], doc=p["cpf"])
                else:
                    add(dep, mes=rng.randint(1, 12))
        d0, d1, d2, d3 = deputados[0], deputados[1], deputados[2], deputados[3]

        # (a) Duplicatas exatas COM id: 3 linhas repetidas. Registradas depois do volume normal.
        base = linhas[10:13]
        exatas = [dict(b) for b in base]
        # (k) Idênticas SEM id: devem ser mantidas (2 linhas iguais com ideDocumento 0).
        posto = _cnpj(rng)
        for _ in range(2):
            add(d0, mes=5, dia=10, forn="POSTO SEM ID", doc=posto, cat=CATEGORIAS[0][0], num="55", vd=80.0,
                idoc="0", url=False)
        # (b) Possível duplicidade forte: mesmo dia, valor, fornecedor, nº de documento; ids diferentes.
        e = empresas[0]
        add(d1, mes=3, dia=7, forn=e["nome"], doc=e["cnpj"], cat=CATEGORIAS[1][0], num="9001", vd=1234.56)
        add(d1, mes=3, dia=7, forn=e["nome"], doc=e["cnpj"], cat=CATEGORIAS[1][0], num="9001", vd=1234.56)
        # (c) Valor muito acima da categoria
        add(d2, mes=8, dia=15, cat=CATEGORIAS[0][0], vd=900000.00)
        # (d) Repetição incomum: 6 lançamentos de R$ 50,00 no mesmo mês para o mesmo fornecedor
        e = empresas[1]
        for dia in range(1, 7):
            add(d3, mes=9, dia=dia, forn=e["nome"], doc=e["cnpj"], cat=CATEGORIAS[6][0], num=str(8000 + dia), vd=50.00)
        # (e) Informação incompleta
        add(d0, mes=2, data="", num="777", vd=300.0)
        add(d0, mes=2, dia=3, num="", vd=310.0)
        add(d0, mes=2, dia=4, forn="", doc="", vd=320.0)
        # (g) Estorno (negativo) e (h) vírgula decimal
        add(d1, mes=4, dia=9, vd=-120.50)
        add(d1, mes=4, dia=10, vd="1.234,56", vl="1.234,56")
        # (i) Período recuperado pela data de emissão; (j) linha sem período algum
        add(d0, mes=6, dia=5, mes_col=0, ano_col=0, vd=222.22)
        add(d0, mes=6, data="", mes_col=0, ano_col=0, vd=111.11)
        # (f) Liderança sem deputado
        for i in range(5):
            add(None, mes=i + 1, forn="GRAFICA DA LIDERANCA LTDA", doc=_cnpj(rng), vd=1000.0 + i)
        # (l) Fornecedor 100% de um deputado: 15 x R$ 15.000
        for i in range(15):
            add(d2, mes=(i % 12) + 1, dia=2 + i % 20, forn="CONSULTORIA CONCENTRADA LTDA", doc=cnpj_conc,
                cat=CATEGORIAS[2][0], vd=15000.0)
        # (m) Mesmo CNPJ com três grafias
        for i, nome in enumerate(["ALFA LTDA", "ALFA COMERCIO LTDA", "ALFA SERVICOS LTDA"]):
            add(deputados[4 + i], mes=7, dia=11 + i, forn=nome, doc=cnpj_nomes, vd=400.0 + i)

        linhas.extend(exatas)  # duplicatas exatas ao fim do arquivo
        rng.shuffle(linhas)

        buf = io.StringIO()
        w = csv.writer(buf, delimiter=";", quotechar='"', quoting=csv.QUOTE_ALL, lineterminator="\r\n")
        w.writerow(CABECALHO)
        for l in linhas:
            w.writerow([l[c] for c in CABECALHO])
        dest = pasta / f"Ano-{ano}.csv.zip"
        with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr(f"Ano-{ano}.csv", "﻿" + buf.getvalue())

        esperado[ano] = {
            "linhas": len(linhas), "duplicadas_exatas": len(exatas), "sem_deputado": 5, "sem_periodo": 1,
            "validas": len(linhas) - len(exatas) - 5 - 1,
        }
    esperado["cnpj_concentrado"] = cnpj_conc
    esperado["cnpj_nomes"] = cnpj_nomes
    esperado["cpfs"] = [p["cpf"] for p in pessoas]
    esperado["deputados"] = deputados
    return esperado


if __name__ == "__main__":
    import sys
    destino = Path(sys.argv[1] if len(sys.argv) > 1 else ".cache-teste")
    info = gerar(destino)
    print(f"Arquivos sintéticos gerados em {destino}/ (anos {sorted(k for k in info if isinstance(k, int))})")
