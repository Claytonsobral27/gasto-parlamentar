"""Leitura e normalização das linhas da CEAP.

Princípios:
  * Valores em centavos (int): somas exatas, sem erro de ponto flutuante.
  * Nada é inventado: campo ausente na fonte fica vazio (ou None para valores).
  * CPF nunca é guardado. Fornecedor pessoa física mantém só o nome e uma marca `tdoc=CPF`.
  * Dados de passageiros e trechos de passagens (campos pessoais) não são lidos.
"""

from __future__ import annotations

import csv
import datetime as dt
import hashlib
import io
import re
import zipfile
from contextlib import contextmanager
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

csv.field_size_limit(10**7)

# Tipo do documento do fornecedor
DOC_VAZIO, DOC_CNPJ, DOC_CPF, DOC_INVALIDO = 0, 1, 2, 3

# Colunas que o script precisa para existir. Sem elas a execução falha (layout mudou).
COLS_OBRIGATORIAS = ("numano", "nummes", "txtdescricao", "vlrliquido", "txnomeparlamentar")
COLS_ID_DEPUTADO = ("nudeputadoid", "idecadastro")  # pelo menos uma
# Colunas desejáveis: se faltarem, o dado correspondente fica vazio e isso é registrado.
COLS_OPCIONAIS = (
    "sgpartido", "sguf", "txtfornecedor", "txtcnpjcpf", "txtnumero", "datemissao",
    "vlrdocumento", "vlrglosa", "idedocumento", "urldocumento",
)

SIGLAS = {"rpa": "RPA", "sigepa": "SIGEPA", "cd": "CD", "tv": "TV", "gps": "GPS"}


class LayoutInesperado(Exception):
    """O CSV não tem as colunas mínimas esperadas."""


class Lanc:
    """Um lançamento da cota parlamentar (uma linha do CSV oficial)."""

    __slots__ = ("ano", "mes", "dep", "nome", "partido", "uf", "cat", "data", "forn", "cnpj", "tdoc",
                 "vd", "vl", "num", "idoc", "url", "reg", "flags")

    def __init__(self, **kw):
        for k in self.__slots__:
            setattr(self, k, kw.get(k))
        if self.flags is None:
            self.flags = 0

    @property
    def rid(self) -> str:
        """Identificador estável do lançamento: id oficial do documento, ou hash do conteúdo."""
        if self.idoc:
            return self.idoc
        base = "|".join(str(x) for x in (self.dep, self.ano, self.mes, self.data, self.forn, self.cnpj,
                                         self.vd, self.vl, self.num, self.cat, self.reg))
        return "h" + hashlib.blake2b(base.encode(), digest_size=5).hexdigest()


# --------------------------------------------------------------------------
# Conversões
# --------------------------------------------------------------------------
def centavos(s) -> int | None:
    """'123.45' ou '1.234,56' -> centavos. Vazio/ilegível -> None."""
    s = (s or "").strip()
    if not s:
        return None
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    try:
        d = Decimal(s)
    except InvalidOperation:
        return None
    if not d.is_finite():
        return None
    return int((d * 100).to_integral_value(rounding=ROUND_HALF_UP))


def reais(c: int | None) -> float | None:
    return None if c is None else c / 100


def ano_mes(row: dict):
    """(ano, mes) da competência; se numAno/numMes faltarem, usa a data de emissão."""
    try:
        ano, mes = int(row.get("numano") or 0), int(row.get("nummes") or 0)
    except ValueError:
        ano, mes = 0, 0
    if not (2000 <= ano <= 2100 and 1 <= mes <= 12):
        m = re.match(r"^(\d{4})-(\d{2})", row.get("datemissao") or "")
        if not m:
            return None
        ano, mes = int(m.group(1)), int(m.group(2))
        if not (2000 <= ano <= 2100 and 1 <= mes <= 12):
            return None
    return ano, mes


def data_iso(s: str) -> str:
    """Data de emissão como AAAA-MM-DD, ou '' se ausente/inválida."""
    s = (s or "").strip()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        a, me, d = (int(x) for x in m.groups())
    else:
        m = re.match(r"^(\d{2})/(\d{2})/(\d{4})", s)
        if not m:
            return ""
        d, me, a = (int(x) for x in m.groups())
    try:
        return dt.date(a, me, d).isoformat()
    except ValueError:
        return ""


def limpar_categoria(txt: str) -> str:
    txt = (txt or "").strip().rstrip(".").strip()
    if not txt:
        return "Não informada"
    txt = txt.capitalize()
    return re.sub(r"\b(\w+)\b", lambda m: SIGLAS.get(m.group(1).lower(), m.group(1)), txt)


def id_deputado(row: dict) -> str:
    for campo in COLS_ID_DEPUTADO:
        v = (row.get(campo) or "").strip()
        if v and v != "0":
            return v
    return ""


def classificar_doc(s: str) -> tuple[int, str]:
    """(tipo, cnpj). O CPF é descartado: devolve cnpj='' para pessoa física."""
    d = re.sub(r"\D", "", s or "")
    if not d:
        return DOC_VAZIO, ""
    if len(d) == 14:
        return DOC_CNPJ, d
    if len(d) == 11:
        return DOC_CPF, ""
    return DOC_INVALIDO, ""


def url_segura(s: str) -> str:
    s = (s or "").strip()
    return s if re.match(r"^https?://", s, re.I) else ""


RE_CPF_FORMATADO = re.compile(r"\b\d{3}\.\d{3}\.\d{3}-\d{2}\b")


def limpar_texto(s: str) -> str:
    """Normaliza espaços e mascara CPF formatado que apareça dentro de um texto livre
    (alguns nomes de fornecedor e números de documento trazem o CPF no próprio texto)."""
    return RE_CPF_FORMATADO.sub("***.***.***-**", " ".join((s or "").split()))


# --------------------------------------------------------------------------
# Leitura
# --------------------------------------------------------------------------
@contextmanager
def abrir_csv(zip_path: Path):
    """Abre o CSV dentro do zip como DictReader com colunas em minúsculas."""
    with zipfile.ZipFile(zip_path) as z:
        nome = next(n for n in z.namelist() if n.lower().endswith(".csv"))
        with z.open(nome) as bruto:
            texto = io.TextIOWrapper(bruto, encoding="utf-8-sig", newline="")
            leitor = csv.DictReader(texto, delimiter=";", quotechar='"')
            if leitor.fieldnames is None:
                raise LayoutInesperado("CSV vazio ou sem cabeçalho")
            leitor.fieldnames = [(c or "").strip().lower() for c in leitor.fieldnames]
            yield leitor


def conferir_colunas(colunas: list[str]) -> dict:
    """Valida o cabeçalho. Levanta LayoutInesperado se faltar coluna indispensável."""
    cols = set(colunas)
    faltam = [c for c in COLS_OBRIGATORIAS if c not in cols]
    if not any(c in cols for c in COLS_ID_DEPUTADO):
        faltam.append("nudeputadoid/idecadastro")
    if faltam:
        raise LayoutInesperado(f"colunas indispensáveis ausentes no CSV: {', '.join(faltam)}. "
                               f"Colunas encontradas: {', '.join(colunas)}")
    return {
        "presentes": sorted(cols),
        "opcionais_ausentes": [c for c in COLS_OPCIONAIS if c not in cols],
    }


def ler_lancamentos(zip_path: Path, stats: dict, pool: dict, *, dedup_exatas: bool = True):
    """Gera os `Lanc` válidos de um zip, atualizando `stats` (contadores do ano).

    Linhas sem período, sem deputado (lideranças etc.) e duplicatas exatas são contadas
    em `stats` e não são devolvidas. Duplicata exata = todas as colunas iguais E com
    id de documento preenchido; linhas sem id nunca são descartadas.
    """
    intern = lambda s: pool.setdefault(s, s)
    vistos: set[bytes] = set()
    for k in ("linhas_lidas", "sem_periodo", "sem_deputado", "sem_deputado_centavos",
              "duplicadas_exatas", "duplicadas_exatas_centavos", "validas"):
        stats.setdefault(k, 0)

    with abrir_csv(zip_path) as leitor:
        info = conferir_colunas(leitor.fieldnames)
        stats["colunas"] = info
        for reg, row in enumerate(leitor, start=1):
            row.pop(None, None)  # campos excedentes
            stats["linhas_lidas"] += 1
            periodo = ano_mes(row)
            if periodo is None:
                stats["sem_periodo"] += 1
                continue
            ano, mes = periodo
            vl = centavos(row.get("vlrliquido")) or 0
            dep = id_deputado(row)
            if not dep:
                stats["sem_deputado"] += 1
                stats["sem_deputado_centavos"] += vl
                continue

            idoc = (row.get("idedocumento") or "").strip()
            if idoc in ("", "0"):
                idoc = ""
            elif dedup_exatas:
                chave = hashlib.blake2b(
                    "\x1f".join((v or "") for v in row.values()).encode("utf-8", "replace"), digest_size=8
                ).digest()
                if chave in vistos:
                    stats["duplicadas_exatas"] += 1
                    stats["duplicadas_exatas_centavos"] += vl
                    continue
                vistos.add(chave)

            tdoc, cnpj = classificar_doc(row.get("txtcnpjcpf"))
            stats["validas"] += 1
            yield Lanc(
                ano=ano, mes=mes, dep=dep,
                nome=intern(limpar_texto(row.get("txnomeparlamentar"))),
                partido=intern(limpar_texto(row.get("sgpartido")) or "Sem partido"),
                uf=intern(limpar_texto(row.get("sguf")) or "—"),
                cat=intern(limpar_categoria(row.get("txtdescricao"))),
                data=data_iso(row.get("datemissao")),
                forn=intern(limpar_texto(row.get("txtfornecedor"))),
                cnpj=cnpj, tdoc=tdoc,
                vd=centavos(row.get("vlrdocumento")), vl=vl,
                num=limpar_texto(row.get("txtnumero")),
                idoc=idoc, url=url_segura(row.get("urldocumento")), reg=reg,
            )
