#!/usr/bin/env python3
"""Gera os arquivos de dados do site a partir da CEAP (dados abertos da Câmara).

Fonte oficial (um arquivo por ano, com todos os lançamentos):
    https://www.camara.leg.br/cotas/Ano-{ano}.csv.zip

Saídas em `site/data/` (ver scripts/ceap/saida.py para o formato):
    dados.json (consolidado, compatível com a v1), manifest.json, execucao.json,
    despesas/{ano}/{deputado}.json, fornecedores/…, alertas/…

Como a atualização funciona
    A cada execução os arquivos oficiais dos anos recentes são baixados de novo e tudo é
    regerado a partir deles. Isso torna o processo idempotente: rodar duas vezes sobre a mesma
    fonte dá exatamente o mesmo resultado, sem acumular duplicatas. O histórico vem do próprio
    arquivo oficial de cada ano, e uma trava compara o resultado com o site já publicado para
    nunca substituir dados históricos por um arquivo truncado ou incompleto.

Usa apenas a biblioteca padrão do Python.

Variáveis de ambiente (todas opcionais):
    START_YEAR        primeiro ano a baixar                       (padrão: 2019)
    END_YEAR          último ano a baixar                         (padrão: ano atual, fuso de Brasília)
    OUT_DIR           pasta de saída                              (padrão: site/data)
    CACHE_DIR         pasta dos .zip baixados e dos logs          (padrão: .cache)
    USE_CACHE         "1" usa os .zip do cache sem baixar         (desenvolvimento local)
    FULL_REFRESH      "1" baixa de novo também os anos fechados
    FORCE             "1" ignora a trava de regressão (use só se a queda for esperada)
    PREV_DADOS_URL    dados.json publicado, base da trava         (padrão: o do GitHub Pages; vazio desliga)
    DEDUP_EXATAS      "0" mantém linhas idênticas repetidas       (padrão: 1)
    FORN_INDEX_MAX    máx. de empresas no índice de busca         (padrão: 60000)
    GUARD_TOLERANCIA  queda máxima aceita por ano, em fração      (padrão: 0.02)
    SIZE_BUDGET_MB    limite de tamanho de site/data              (padrão: 700)
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path

from ceap import alertas as al
from ceap import fonte, noticias, saida
from ceap.normaliza import DOC_CNPJ, LayoutInesperado, ler_lancamentos, reais

FONTE_PUBLICA = "https://www.camara.leg.br/transparencia/gastos-parlamentares"
PREV_DADOS_URL_PADRAO = "https://claytonsobral27.github.io/gasto-parlamentar/data/dados.json"
BRASILIA = dt.timezone(dt.timedelta(hours=-3))  # sem horário de verão desde 2019
TOP_FORNECEDORES_POR_ANO = 100

log = logging.getLogger("ceap")


class GuardaFalhou(Exception):
    """O resultado novo é pior que o publicado; a publicação foi interrompida."""


class Config:
    def __init__(self, env=os.environ):
        agora = dt.datetime.now(BRASILIA)
        self.ano_atual = agora.year
        self.start = int(env.get("START_YEAR", "2019"))
        self.end = int(env.get("END_YEAR", self.ano_atual))
        self.out_dir = Path(env.get("OUT_DIR", "site/data"))
        self.cache_dir = Path(env.get("CACHE_DIR", ".cache"))
        self.usar_cache = env.get("USE_CACHE") == "1"
        self.full_refresh = env.get("FULL_REFRESH") == "1"
        self.force = env.get("FORCE") == "1"
        self.prev_url = env.get("PREV_DADOS_URL", PREV_DADOS_URL_PADRAO).strip()
        self.noticias = env.get("NOTICIAS", "1") != "0"
        self.dedup = env.get("DEDUP_EXATAS", "1") != "0"
        self.forn_max = int(env.get("FORN_INDEX_MAX", "60000"))
        self.tolerancia = float(env.get("GUARD_TOLERANCIA", "0.02"))
        self.budget_mb = int(env.get("SIZE_BUDGET_MB", "700"))
        self.evento = env.get("GITHUB_EVENT_NAME", "local")
        self.run_id = env.get("GITHUB_RUN_ID", "")
        repo = env.get("GITHUB_REPOSITORY", "")
        self.run_url = (f"{env.get('GITHUB_SERVER_URL', 'https://github.com')}/{repo}/actions/runs/{self.run_id}"
                        if repo and self.run_id else "")


class Coletor(logging.Handler):
    """Guarda as mensagens da execução para publicar um resumo em execucao.json."""

    def __init__(self):
        super().__init__(level=logging.INFO)
        self.eventos: list[dict] = []
        self.avisos: list[str] = []

    def emit(self, record):
        msg = record.getMessage()
        if len(self.eventos) < 400:
            self.eventos.append({"nivel": record.levelname, "msg": msg})
        if record.levelno >= logging.WARNING:
            self.avisos.append(msg)


def configurar_log(cfg: Config) -> Coletor:
    (cfg.cache_dir / "logs").mkdir(parents=True, exist_ok=True)
    arquivo = cfg.cache_dir / "logs" / f"build-{dt.datetime.now(dt.timezone.utc):%Y%m%dT%H%M%SZ}.log"
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(message)s", "%H:%M:%S")
    raiz = logging.getLogger("ceap")
    raiz.handlers.clear()
    raiz.setLevel(logging.INFO)
    for h in (logging.StreamHandler(sys.stdout), logging.FileHandler(arquivo, encoding="utf-8")):
        h.setFormatter(fmt)
        raiz.addHandler(h)
    coletor = Coletor()
    raiz.addHandler(coletor)
    log.info("log desta execução: %s", arquivo)
    return coletor


# --------------------------------------------------------------------------
# Trava contra regressão
# --------------------------------------------------------------------------
def buscar_json(url: str, timeout: int = 30) -> dict | None:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": fonte.USER_AGENT})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, ValueError, OSError) as e:
        log.warning("trava: não foi possível ler os dados já publicados (%s): %s", url, e)
        return None


def conferir_trava(novos: dict[int, dict], cfg: Config, anterior: dict | None) -> list[str]:
    """Compara o resultado novo com o publicado. Devolve as violações encontradas."""
    if anterior is None:
        return []
    violacoes = []
    for p in anterior.get("anos", []):
        a = p.get("ano")
        n = novos.get(a)
        if n is None:
            violacoes.append(f"{a}: o ano estava publicado ({p.get('docs')} lançamentos) e não veio nesta coleta")
            continue
        if p.get("docs", 0) > 1000 and n["docs"] < p["docs"] * (1 - cfg.tolerancia):
            violacoes.append(f"{a}: lançamentos caíram de {p['docs']} para {n['docs']}")
        if p.get("total", 0) > 0 and n["total"] < p["total"] * (1 - cfg.tolerancia):
            violacoes.append(f"{a}: valor total caiu de {p['total']:.2f} para {n['total']:.2f}")
    return violacoes


# --------------------------------------------------------------------------
# Execução
# --------------------------------------------------------------------------
def coletar(cfg: Config):
    """Baixa/lê os arquivos e devolve (lançamentos por ano, metadados das fontes)."""
    por_ano: dict[int, list] = defaultdict(list)
    fontes: dict[int, dict] = {}
    pool: dict = {}
    for ano_arq in range(cfg.start, cfg.end + 1):
        try:
            caminho, meta = fonte.obter_zip(
                ano_arq, cfg.cache_dir, ano_atual=cfg.ano_atual,
                forcar_download=cfg.full_refresh, usar_cache=cfg.usar_cache)
        except fonte.AnoNaoPublicado:
            if ano_arq >= cfg.ano_atual:
                log.info("[%s] arquivo ainda não publicado (404); ano ignorado nesta execução.", ano_arq)
                continue
            raise fonte.FonteIndisponivel(f"[{ano_arq}] a Câmara respondeu 404 para um ano já encerrado")

        stats: dict = {}
        t0 = time.time()
        for l in ler_lancamentos(caminho, stats, pool, dedup_exatas=cfg.dedup):
            por_ano[l.ano].append(l)
        info = stats.pop("colunas")
        meta.update(stats)
        meta["opcionais_ausentes"] = info["opcionais_ausentes"]
        meta["colunas"] = info["presentes"]
        meta["leitura_s"] = round(time.time() - t0, 1)
        fontes[ano_arq] = meta
        log.info("[%s] %s linhas lidas; %s válidas; %s sem deputado (liderança etc.); %s duplicadas exatas "
                 "removidas; %s sem período", ano_arq, f"{stats['linhas_lidas']:,}", f"{stats['validas']:,}",
                 f"{stats['sem_deputado']:,}", f"{stats['duplicadas_exatas']:,}", f"{stats['sem_periodo']:,}")
        if info["opcionais_ausentes"]:
            log.warning("[%s] colunas opcionais ausentes no CSV (o dado correspondente fica vazio): %s",
                        ano_arq, ", ".join(info["opcionais_ausentes"]))
    return por_ano, fontes


def gerar(cfg: Config, coletor: Coletor) -> int:
    inicio = time.time()
    agora = fonte.agora_utc()
    por_ano, fontes = coletar(cfg)
    if not por_ano:
        log.error("Nenhum arquivo foi baixado/lido; nada a gerar.")
        return 1

    anos = sorted(por_ano)
    r2 = lambda c: round(c / 100, 2)

    # ---- agregados do dados.json (formato v1) --------------------------------
    mensal: dict = defaultdict(int)
    categorias: dict = defaultdict(int)
    docs: dict = defaultdict(int)
    total_ano: dict = defaultdict(int)
    forn_ano: dict = defaultdict(int)
    deputados_json = []
    resumos_por_ano: dict[int, dict] = {}
    for ano in anos:
        resumos = saida.resumir_deputados(por_ano[ano])
        resumos_por_ano[ano] = resumos
        for l in por_ano[ano]:
            mensal[(ano, l.mes)] += l.vl or 0
            categorias[(ano, l.cat)] += l.vl or 0
            docs[ano] += 1
            total_ano[ano] += l.vl or 0
            if l.tdoc == DOC_CNPJ:
                forn_ano[(ano, l.cnpj, l.forn.upper())] += l.vl or 0
        for dep, r in sorted(resumos.items()):
            deputados_json.append([ano, dep, r["nome"], r["partido"], r["uf"], r2(r["liq"]), r["n"]])

    novos = {a: {"docs": docs[a], "total": total_ano[a] / 100} for a in anos}
    anterior = buscar_json(cfg.prev_url) if cfg.prev_url else None
    violacoes = conferir_trava(novos, cfg, anterior)
    if violacoes:
        msg = "; ".join(violacoes)
        if cfg.force:
            log.warning("TRAVA IGNORADA via FORCE=1: %s", msg)
        else:
            raise GuardaFalhou(
                "A coleta traz menos dados do que o site já publicado, então a publicação foi interrompida "
                f"para preservar o histórico. Detalhes: {msg}. Se a queda é esperada, rode de novo com "
                "FORCE=1 (no GitHub: Run workflow > marcar 'ignorar trava').")
    elif anterior is not None:
        log.info("trava: nenhum ano publicado regrediu (tolerância de %.0f%%).", cfg.tolerancia * 100)

    # ---- gravação em pasta temporária, trocada só no fim -----------------------
    tmp = cfg.cache_dir / "saida-nova"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)

    alertas_por_ano: dict[int, dict] = {}
    acum_forn: dict = {}
    contagem = {"despesas": 0, "fornecedores": 0}
    for ano in anos:
        lancs = por_ano[ano]
        alertas_por_ano[ano] = al.analisar_ano(lancs, ano)  # marca os flags antes de gravar
        d = saida.gravar_despesas_ano(tmp, ano, lancs, resumos_por_ano[ano])
        f = saida.gravar_fornecedores_ano(tmp, ano, lancs)
        saida.gravar_alertas(tmp, ano, alertas_por_ano[ano])
        saida.acumular_fornecedores(acum_forn, lancs, ano)
        contagem["despesas"] += d["arquivos"]
        contagem["fornecedores"] += f["arquivos"]
        r = alertas_por_ano[ano]["resumo"]["detectados"]
        log.info("[%s] %s arquivos de deputados, %s fatias de fornecedores; alertas detectados: %s",
                 ano, d["arquivos"], f["arquivos"], ", ".join(f"{k}={v}" for k, v in sorted(r.items())) or "nenhum")
    saida.gravar_indice_alertas(tmp, alertas_por_ano)
    if cfg.noticias:  # nunca derruba a atualização dos gastos
        try:
            ant = buscar_json(cfg.prev_url.rsplit("/", 1)[0] + "/noticias.json") if cfg.prev_url else None
            noticias.gravar(tmp, anterior=ant)
        except Exception as e:  # noqa: BLE001
            log.warning("notícias: falha inesperada, seguindo sem elas: %s", e)
    idx = saida.gravar_indice_fornecedores(tmp, acum_forn, anos, cfg.forn_max)
    if idx["corte_minimo"]:
        log.warning("índice de fornecedores limitado a %s de %s empresas (total mínimo R$ %.2f); as demais "
                    "continuam acessíveis pelo CNPJ.", f"{idx['incluidos']:,}", f"{idx['fornecedores']:,}",
                    idx["corte_minimo"])

    ult_data = max((l.data for a in anos for l in por_ano[a] if l.data), default="")
    por_ano_forn: dict = defaultdict(list)
    for (ano, cnpj, nome), tot in forn_ano.items():
        por_ano_forn[ano].append((tot, cnpj, nome))
    forn_out = []
    for ano, lst in por_ano_forn.items():
        for tot, cnpj, nome in sorted(lst, reverse=True)[:TOP_FORNECEDORES_POR_ANO]:
            forn_out.append([ano, cnpj, nome, r2(tot)])

    sem_dep_l = sum(m["sem_deputado"] for m in fontes.values())
    sem_dep_v = sum(m["sem_deputado_centavos"] for m in fontes.values())
    dup_l = sum(m["duplicadas_exatas"] for m in fontes.values())
    dup_v = sum(m["duplicadas_exatas_centavos"] for m in fontes.values())
    linhas_lidas = sum(m["linhas_lidas"] for m in fontes.values())

    dados = {
        "meta": {
            "gerado_em": agora.isoformat(),
            "fonte": FONTE_PUBLICA,
            "anos": anos,
            "linhas_lidas": linhas_lidas,
            "excluidos_sem_deputado": {"linhas": sem_dep_l, "valor": r2(sem_dep_v)},
            "duplicadas_exatas_removidas": {"linhas": dup_l, "valor": r2(dup_v)},
            "lancamento_mais_recente": ult_data,
            "schema": saida.VERSAO_SCHEMA,
        },
        "anos": [{"ano": a, "total": r2(total_ano[a]), "docs": docs[a]} for a in anos],
        "mensal": [[a, m, r2(v)] for (a, m), v in sorted(mensal.items())],
        "categorias": [[a, c, r2(v)] for (a, c), v in sorted(categorias.items())],
        "deputados": deputados_json,
        "fornecedores": sorted(forn_out),
    }
    saida.escrever_json(tmp / "dados.json", dados)

    manifest = {
        "schema": saida.VERSAO_SCHEMA,
        "ultima_atualizacao_sucesso": agora.isoformat(),
        "ultima_atualizacao_brasilia": agora.astimezone(BRASILIA).isoformat(),
        "execucao": {"evento": cfg.evento, "run_id": cfg.run_id, "run_url": cfg.run_url,
                     "duracao_s": round(time.time() - inicio, 1)},
        "anos": anos,
        "lancamento_mais_recente": ult_data,
        "totais": {"lancamentos": sum(docs.values()), "valor_liquido": r2(sum(total_ano.values()))},
        "fontes": {str(a): _meta_fonte(m) for a, m in sorted(fontes.items())},
        "fornecedores_indice": {k: idx[k] for k in ("fornecedores", "incluidos", "corte_minimo")},
        "shards_fornecedores": saida.N_SHARDS,
        "politicas": {
            "valor": "vlrLiquido (líquido de glosas), em reais nominais",
            "duplicadas_exatas": ("linhas idênticas em todas as colunas e com id de documento são contadas uma vez; "
                                  "linhas sem id de documento nunca são descartadas") if cfg.dedup else "desativado",
            "lideranca_sem_deputado": "fora dos recortes por deputado, partido e UF",
            "pessoa_fisica": "CPF não é publicado; o nome do fornecedor aparece só no detalhe do deputado",
        },
        "trava": {"base": cfg.prev_url or None, "forcada": cfg.force, "violacoes": violacoes,
                  "comparada": anterior is not None},
    }
    saida.escrever_json(tmp / "manifest.json", manifest)

    tam = saida.medir_pasta(tmp)
    execucao = {
        "status": "ok", "gerado_em": agora.isoformat(), "duracao_s": round(time.time() - inicio, 1),
        "tamanho": tam, "avisos": coletor.avisos[:60], "eventos": coletor.eventos[-250:],
    }
    saida.escrever_json(tmp / "execucao.json", execucao)
    tam = saida.medir_pasta(tmp)
    mb = tam["bytes"] / 1e6
    log.info("saída: %s arquivos, %.1f MB (limite %d MB)", f"{tam['arquivos']:,}", mb, cfg.budget_mb)
    if mb > cfg.budget_mb:
        raise RuntimeError(f"site/data ficou com {mb:.0f} MB, acima do orçamento de {cfg.budget_mb} MB "
                           "(o GitHub Pages limita o site a 1 GB). Reduza o escopo ou aumente SIZE_BUDGET_MB.")

    if cfg.out_dir.exists():
        shutil.rmtree(cfg.out_dir)
    cfg.out_dir.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(tmp), str(cfg.out_dir))

    _escrever_resumo_md(cfg, manifest, tam, coletor)
    log.info("OK: %s (anos %s–%s, lançamento mais recente %s)", cfg.out_dir, anos[0], anos[-1], ult_data or "—")
    return 0


def _meta_fonte(m: dict) -> dict:
    chaves = ("arquivo", "url", "sha256", "bytes", "etag", "last_modified", "coletado_em", "origem_cache", "aviso",
              "linhas_lidas", "validas", "sem_periodo", "sem_deputado", "duplicadas_exatas", "opcionais_ausentes")
    return {k: m[k] for k in chaves if k in m}


def _escrever_resumo_md(cfg: Config, manifest: dict, tam: dict, coletor: Coletor) -> None:
    linhas = ["## Atualização dos dados da cota parlamentar", "",
              f"- Última atualização: `{manifest['ultima_atualizacao_brasilia']}` (Brasília)",
              f"- Anos: {manifest['anos'][0]}–{manifest['anos'][-1]}",
              f"- Lançamento mais recente na fonte: `{manifest['lancamento_mais_recente'] or '—'}`",
              f"- Lançamentos: {manifest['totais']['lancamentos']:,} | arquivos gerados: {tam['arquivos']:,} "
              f"({tam['bytes'] / 1e6:.1f} MB)", "",
              "| Ano | Linhas lidas | Válidas | Sem deputado | Duplicadas exatas | Origem |", "|---|---|---|---|---|---|"]
    for a, f in manifest["fontes"].items():
        linhas.append(f"| {a} | {f.get('linhas_lidas', 0):,} | {f.get('validas', 0):,} | {f.get('sem_deputado', 0):,} | "
                      f"{f.get('duplicadas_exatas', 0):,} | {'cache' if f.get('origem_cache') else 'download'} |")
    if coletor.avisos:
        linhas += ["", "### Avisos"] + [f"- {a}" for a in coletor.avisos[:40]]
    (cfg.cache_dir / "logs").mkdir(parents=True, exist_ok=True)
    (cfg.cache_dir / "logs" / "resumo.md").write_text("\n".join(linhas) + "\n", encoding="utf-8")


def main() -> int:
    cfg = Config()
    coletor = configurar_log(cfg)
    try:
        return gerar(cfg, coletor)
    except GuardaFalhou as e:
        log.error("TRAVA DE SEGURANÇA: %s", e)
    except fonte.FonteIndisponivel as e:
        log.error("FONTE INDISPONÍVEL: %s. Nada foi publicado; o site continua com os dados anteriores.", e)
    except LayoutInesperado as e:
        log.error("LAYOUT DO CSV MUDOU: %s", e)
    except Exception:
        log.exception("erro inesperado")
    return 1


if __name__ == "__main__":
    sys.exit(main())
