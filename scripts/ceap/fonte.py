"""Download dos arquivos oficiais da CEAP, com cache, verificação e metadados.

Fonte: https://www.camara.leg.br/cotas/Ano-{ano}.csv.zip (um arquivo por ano).

Regras de robustez:
  * HTTP 404 significa "ano ainda não publicado" (AnoNaoPublicado). Só isso é ignorado.
  * Qualquer outro erro (rede, 5xx, zip corrompido ou truncado) levanta FonteIndisponivel.
    Quem chama decide; no fluxo normal a execução falha, em vez de publicar um ano faltando.
  * O download vai para um arquivo temporário e só vira definitivo depois de validado,
    então uma falha no meio nunca corrompe o cache.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import os
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

log = logging.getLogger("ceap")

BASE_URL = "https://www.camara.leg.br/cotas/Ano-{ano}.csv.zip"
USER_AGENT = "gasto-parlamentar/2.0 (+https://github.com/claytonsobral27/gasto-parlamentar)"


class AnoNaoPublicado(Exception):
    """A Câmara respondeu 404: o arquivo daquele ano ainda não existe."""


class FonteIndisponivel(Exception):
    """Falha real ao obter o arquivo (rede, servidor ou arquivo inválido)."""


def agora_utc() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def sha256_arquivo(caminho: Path) -> str:
    h = hashlib.sha256()
    with open(caminho, "rb") as f:
        for bloco in iter(lambda: f.read(1 << 20), b""):
            h.update(bloco)
    return h.hexdigest()


def zip_valido(caminho: Path) -> bool:
    """Confere a integridade do zip (CRC de todos os membros) e se há um CSV dentro."""
    try:
        with zipfile.ZipFile(caminho) as z:
            if z.testzip() is not None:
                return False
            return any(n.lower().endswith(".csv") for n in z.namelist())
    except (zipfile.BadZipFile, OSError):
        return False


def _meta_path(zip_path: Path) -> Path:
    return zip_path.with_name(zip_path.name + ".json")


def ler_meta(zip_path: Path) -> dict:
    try:
        return json.loads(_meta_path(zip_path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _gravar_meta(zip_path: Path, meta: dict) -> None:
    _meta_path(zip_path).write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")


def baixar(ano: int, destino: Path, *, url: str | None = None, tentativas: int = 4,
           timeout: int = 180, abrir=urllib.request.urlopen, dormir=time.sleep) -> dict:
    """Baixa o zip do ano para `destino`. Retorna os metadados do download.

    `abrir` e `dormir` existem para permitir testes sem rede.
    """
    url = url or BASE_URL.format(ano=ano)
    destino.parent.mkdir(parents=True, exist_ok=True)
    temporario = destino.with_name(destino.name + ".part")
    ultimo_erro = "desconhecido"

    for tentativa in range(1, tentativas + 1):
        try:
            log.info("[%s] baixando %s (tentativa %d/%d)", ano, url, tentativa, tentativas)
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with abrir(req, timeout=timeout) as resp:
                cab = resp.headers
                esperado = cab.get("Content-Length")
                total = 0
                with open(temporario, "wb") as f:
                    while True:
                        bloco = resp.read(1 << 20)
                        if not bloco:
                            break
                        f.write(bloco)
                        total += len(bloco)
            if esperado and esperado.isdigit() and int(esperado) != total:
                raise FonteIndisponivel(f"download truncado: {total} de {esperado} bytes")
            if not zip_valido(temporario):
                raise FonteIndisponivel("o arquivo baixado não é um zip válido com CSV")
            os.replace(temporario, destino)
            meta = {
                "ano": ano,
                "url": url,
                "arquivo": destino.name,
                "bytes": total,
                "sha256": sha256_arquivo(destino),
                "etag": cab.get("ETag"),
                "last_modified": cab.get("Last-Modified"),
                "coletado_em": agora_utc().isoformat(),
            }
            _gravar_meta(destino, meta)
            log.info("[%s] ok: %.1f MB, sha256 %s…", ano, total / 1e6, meta["sha256"][:12])
            return meta
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise AnoNaoPublicado(f"{url} respondeu 404") from e
            ultimo_erro = f"HTTP {e.code}"
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError, FonteIndisponivel) as e:
            ultimo_erro = str(e) or e.__class__.__name__
        log.warning("[%s] falha: %s", ano, ultimo_erro)
        temporario.unlink(missing_ok=True)
        if tentativa < tentativas:
            dormir(4 * tentativa)

    raise FonteIndisponivel(f"[{ano}] não foi possível baixar {url}: {ultimo_erro}")


def obter_zip(ano: int, cache_dir: Path, *, ano_atual: int, forcar_download: bool = False,
              usar_cache: bool = False, max_idade_dias: int = 31, **kw) -> tuple[Path, dict]:
    """Devolve (caminho_do_zip, metadados), baixando ou reaproveitando o cache.

    Política:
      * `usar_cache` (desenvolvimento local): usa o que existir, sem baixar.
      * Ano atual e anterior: sempre baixados (a Câmara pode lançar despesas com atraso).
      * Anos mais antigos: cache de até `max_idade_dias`, salvo `forcar_download`.
    """
    destino = cache_dir / f"Ano-{ano}.csv.zip"
    if usar_cache and destino.exists() and zip_valido(destino):
        meta = ler_meta(destino) or {"ano": ano, "arquivo": destino.name, "sha256": sha256_arquivo(destino)}
        meta["origem_cache"] = True
        log.info("[%s] usando cache local (USE_CACHE=1)", ano)
        return destino, meta

    recente = ano >= ano_atual - 1
    if not forcar_download and not recente and destino.exists() and zip_valido(destino):
        idade = time.time() - destino.stat().st_mtime
        if idade <= max_idade_dias * 86400:
            meta = ler_meta(destino) or {"ano": ano, "arquivo": destino.name, "sha256": sha256_arquivo(destino)}
            meta["origem_cache"] = True
            log.info("[%s] ano fechado, usando cache de %.0f dia(s)", ano, idade / 86400)
            return destino, meta

    try:
        meta = baixar(ano, destino, **kw)
    except FonteIndisponivel:
        # Falha de rede com cache válido de ano fechado: melhor usar o cache do que perder o ano.
        if not recente and destino.exists() and zip_valido(destino):
            meta = ler_meta(destino) or {"ano": ano, "arquivo": destino.name, "sha256": sha256_arquivo(destino)}
            meta["origem_cache"] = True
            meta["aviso"] = "download falhou; usado o cache anterior"
            log.warning("[%s] download falhou; mantendo o cache existente deste ano fechado", ano)
            return destino, meta
        raise
    meta["origem_cache"] = False
    return destino, meta
