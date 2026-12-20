"""Consulta as fotografias oficiais dos deputados em Dados Abertos da Câmara."""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

API = "https://dadosabertos.camara.leg.br/api/v2/deputados"
FONTE = "https://dadosabertos.camara.leg.br/"
USER_AGENT = "GastoParlamentar/1.0 (dados publicos; GitHub Pages)"
ITENS = 100


def _json(url: str, abrir=urllib.request.urlopen, timeout: int = 25) -> dict:
    req = urllib.request.Request(url, headers={
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    })
    with abrir(req, timeout=timeout) as resposta:
        return json.loads(resposta.read().decode("utf-8"))


def coletar_fotos(abrir=urllib.request.urlopen, dormir=time.sleep) -> dict:
    """Retorna metadados dos deputados atualmente em exercício, indexados pelo ID.

    A listagem é paginada para respeitar o limite da API. Se a API falhar, a exceção
    é propagada para que o chamador decida se mantém uma versão anterior.
    """
    pagina = 1
    fotos = {}
    while True:
        params = urllib.parse.urlencode({
            "itens": ITENS, "pagina": pagina, "ordem": "ASC", "ordenarPor": "nome"
        })
        payload = _json(f"{API}?{params}", abrir=abrir)
        registros = payload.get("dados", [])
        if not isinstance(registros, list):
            raise ValueError("Resposta inesperada da API da Câmara: campo 'dados' inválido")
        for deputado in registros:
            if not isinstance(deputado, dict):
                continue
            ident = deputado.get("id")
            foto = deputado.get("urlFoto")
            if ident is None or not isinstance(foto, str) or not foto.startswith("https://"):
                continue
            fotos[str(ident)] = {
                "foto": foto,
                "nome": str(deputado.get("nome") or ""),
                "partido": str(deputado.get("siglaPartido") or ""),
                "uf": str(deputado.get("siglaUf") or ""),
            }
        if len(registros) < ITENS:
            break
        pagina += 1
        dormir(0.15)
    return {
        "fonte": FONTE,
        "atualizado_em": datetime.now(timezone.utc).isoformat(),
        "deputados": fotos,
    }


def gravar(destino: Path, cache_path: Path | None = None, max_idade_horas: int = 24,
           abrir=urllib.request.urlopen, dormir=time.sleep) -> dict:
    """Gera o JSON público e reutiliza cache local recente para não consultar a API a cada workflow."""
    dados = None
    if cache_path and cache_path.exists():
        try:
            cache = json.loads(cache_path.read_text(encoding="utf-8"))
            atualizado = datetime.fromisoformat(cache.get("atualizado_em", ""))
            idade = (datetime.now(timezone.utc) - atualizado).total_seconds()
            if idade < max_idade_horas * 3600 and isinstance(cache.get("deputados"), dict):
                dados = cache
        except (ValueError, OSError, TypeError):
            pass
    if dados is None:
        dados = coletar_fotos(abrir=abrir, dormir=dormir)

    texto = json.dumps(dados, ensure_ascii=False, separators=(",", ":")) + "\\n"
    destino.parent.mkdir(parents=True, exist_ok=True)
    destino.write_text(texto, encoding="utf-8")
    if cache_path:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(texto, encoding="utf-8")
    return dados
