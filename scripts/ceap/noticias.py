"""Coleta de notícias de governo e política para a aba "Notícias".

Roda no GitHub Actions (o navegador não consegue ler RSS de outros sites por causa do CORS).
Guarda só título, resumo curto, fonte, data e o link da matéria original. Cada fonte é
independente: se uma falha, as outras seguem; se todas falham, reaproveita as notícias do
último site publicado. Falha de notícias nunca derruba a atualização dos gastos.
"""

from __future__ import annotations

import datetime as dt
import html
import json
import logging
import re
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from pathlib import Path

log = logging.getLogger("noticias")

USER_AGENT = "gasto-parlamentar/2.0 (+https://github.com/claytonsobral27/gasto-parlamentar)"
MAX_BYTES = 3_000_000
TOP = 10
GUARDADAS = 30
RESUMO_MAX = 220
ARQ_FONTES = Path(__file__).resolve().parent.parent / "noticias_fontes.json"


def baixar(url: str, timeout: int = 20) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        dados = r.read(MAX_BYTES + 1)
    if len(dados) > MAX_BYTES:
        raise ValueError("feed grande demais")
    return dados


def _tag(el: ET.Element) -> str:
    return el.tag.rsplit("}", 1)[-1].lower()


def _texto(el: ET.Element | None) -> str:
    return "".join(el.itertext()).strip() if el is not None else ""


def limpar_html(s: str) -> str:
    s = re.sub(r"<[^>]+>", " ", html.unescape(s or ""))
    s = html.unescape(s)
    return " ".join(s.split())


def _resumir(s: str) -> str:
    s = limpar_html(s)
    if len(s) <= RESUMO_MAX:
        return s
    corte = s[:RESUMO_MAX].rsplit(" ", 1)[0].rstrip(",;:. ")
    return corte + "…"


def _data(s: str) -> dt.datetime | None:
    s = (s or "").strip()
    if not s:
        return None
    try:
        d = parsedate_to_datetime(s)
    except (TypeError, ValueError):
        try:
            d = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=dt.timezone.utc)
    return d.astimezone(dt.timezone.utc)


def _link_seguro(u: str) -> str:
    u = (u or "").strip()
    return u if re.match(r"^https?://", u, re.I) else ""


def _imagem(el: ET.Element, descricao_html: str) -> str:
    """Primeira imagem https do item: enclosure/media:content/media:thumbnail ou o primeiro <img> do texto."""
    achados = []
    for c in el.iter():
        t = _tag(c)
        u = c.get("url") or ""
        tipo = (c.get("type") or "").lower()
        medio = (c.get("medium") or "").lower()
        if t == "enclosure" and u and (tipo.startswith("image/") or re.search(r"\.(jpe?g|png|webp)(\?|$)", u, re.I)):
            achados.append(u)
        elif t in ("content", "thumbnail") and u and (t == "thumbnail" or medio == "image" or tipo.startswith("image/")):
            achados.append(u)
    m = re.search(r"""<img[^>]+src=["']([^"']+)["']""", html.unescape(descricao_html or ""), re.I)
    if m:
        achados.append(m.group(1))
    for u in achados:
        u = u.strip()
        if u.lower().startswith("http://"):
            u = "https://" + u[7:]
        if u.lower().startswith("https://") and len(u) <= 500:
            return u
    return ""


def interpretar(conteudo: bytes, fonte: str) -> list[dict]:
    """RSS 2.0 ou Atom -> lista de itens. Rejeita DOCTYPE/ENTITY (ataques de expansão de entidades)."""
    if re.search(rb"<!(DOCTYPE|ENTITY)", conteudo, re.I):
        raise ValueError("feed com DOCTYPE/ENTITY recusado por segurança")
    raiz = ET.fromstring(conteudo)
    itens = []
    for el in raiz.iter():
        if _tag(el) not in ("item", "entry"):
            continue
        campos = {}
        for c in el:
            t = _tag(c)
            if t == "link" and c.get("href"):
                if c.get("rel") in (None, "alternate"):
                    campos.setdefault("link", c.get("href"))
            elif t in ("title", "link", "description", "summary", "pubdate", "published", "updated", "date"):
                campos.setdefault(t, _texto(c))
        titulo = limpar_html(campos.get("title", ""))
        link = _link_seguro(campos.get("link", ""))
        data = _data(campos.get("pubdate") or campos.get("published") or campos.get("updated") or campos.get("date"))
        if not titulo or not link or not data:
            continue
        bruto = campos.get("description") or campos.get("summary") or ""
        item = {"t": titulo, "l": link, "f": fonte, "d": data.isoformat(timespec="seconds"), "r": _resumir(bruto)}
        img = _imagem(el, bruto)
        if img:
            item["i"] = img
        itens.append(item)
    return itens


def _chave_titulo(t: str) -> str:
    return re.sub(r"[^a-z0-9]", "", t.lower())


def escolher(itens: list[dict], agora: dt.datetime, max_por_fonte: int, dias: int) -> list[dict]:
    """Mais recentes primeiro, sem repetidos e com no máximo `max_por_fonte` por fonte nas primeiras posições."""
    limite = agora - dt.timedelta(days=dias)
    vistos_l, vistos_t = set(), set()
    validos = []
    for it in sorted(itens, key=lambda x: x["d"], reverse=True):
        d = dt.datetime.fromisoformat(it["d"])
        if d < limite or d > agora + dt.timedelta(hours=6):  # descarta muito antigas e datas no futuro
            continue
        kl, kt = it["l"].split("#")[0].rstrip("/"), _chave_titulo(it["t"])
        if kl in vistos_l or kt in vistos_t:
            continue
        vistos_l.add(kl)
        vistos_t.add(kt)
        validos.append(it)
    contagem: dict[str, int] = {}
    principais, resto = [], []
    for it in validos:
        n = contagem.get(it["f"], 0)
        if n < max_por_fonte and len(principais) < GUARDADAS:
            contagem[it["f"]] = n + 1
            principais.append(it)
        else:
            resto.append(it)
    return (principais + resto)[:GUARDADAS]


def carregar_config(caminho: Path = ARQ_FONTES) -> dict:
    return json.loads(caminho.read_text(encoding="utf-8"))


def coletar(cfg: dict, agora: dt.datetime | None = None, baixar_fn=baixar) -> dict:
    agora = agora or dt.datetime.now(dt.timezone.utc)
    todos, status = [], []
    for f in cfg["fontes"]:
        try:
            itens = interpretar(baixar_fn(f["url"]), f["nome"])
            todos.extend(itens)
            status.append({"nome": f["nome"], "ok": True, "itens": len(itens)})
            log.info("notícias: %s: %d itens", f["nome"], len(itens))
        except (urllib.error.URLError, TimeoutError, ValueError, OSError, ET.ParseError) as e:
            status.append({"nome": f["nome"], "ok": False, "itens": 0, "erro": str(e)[:160]})
            log.warning("notícias: %s falhou: %s", f["nome"], e)
    itens = escolher(todos, agora, int(cfg.get("max_por_fonte", 4)), int(cfg.get("dias_validade", 10)))
    return {"v": 1, "gerado_em": agora.isoformat(timespec="seconds"), "top": TOP, "fontes": status, "itens": itens}


def gravar(pasta: Path, cfg: dict | None = None, anterior: dict | None = None, baixar_fn=baixar,
           agora: dt.datetime | None = None) -> dict:
    """Escreve `noticias.json`. Se nenhuma fonte entregou nada, reaproveita `anterior` (marcado como desatualizado)."""
    cfg = cfg or carregar_config()
    r = coletar(cfg, agora, baixar_fn)
    if not r["itens"] and anterior and anterior.get("itens"):
        log.warning("notícias: nenhuma fonte respondeu; mantendo as notícias da publicação anterior")
        r["itens"] = anterior["itens"]
        r["desatualizado_desde"] = anterior.get("gerado_em")
    elif not r["itens"]:
        log.warning("notícias: nenhuma notícia coletada e não há publicação anterior")
    caminho = pasta / "noticias.json"
    caminho.parent.mkdir(parents=True, exist_ok=True)
    caminho.write_text(json.dumps(r, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return r
