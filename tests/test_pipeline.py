"""Testes do pipeline de dados (sem rede, sem dependências além da biblioteca padrão).

    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import io
import json
import shutil
import sys
import tempfile
import unittest
import urllib.error
import zipfile
from pathlib import Path
from unittest import mock

RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ / "scripts"))
sys.path.insert(0, str(RAIZ / "tests"))

import build_data  # noqa: E402
import make_fixture  # noqa: E402
import validate_data  # noqa: E402
from ceap import alertas as al  # noqa: E402
from ceap import fonte  # noqa: E402
from ceap import normaliza as nz  # noqa: E402
from ceap import noticias as nt  # noqa: E402

ANOS = (2023, 2024, 2025)


def zip_bytes(csv_texto="a;b\n1;2\n") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("x.csv", csv_texto)
    return buf.getvalue()


class RespostaFalsa:
    def __init__(self, corpo: bytes, cabecalhos=None):
        self._b = io.BytesIO(corpo)
        self.headers = cabecalhos or {"Content-Length": str(len(corpo)), "ETag": '"abc"'}

    def read(self, n=-1):
        return self._b.read(n)

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class TestConversoes(unittest.TestCase):
    def test_cpf_dentro_de_texto_e_mascarado(self):
        self.assertEqual(nz.limpar_texto("JOAO  SILVA 123.456.789-09 ME"), "JOAO SILVA ***.***.***-** ME")
        self.assertEqual(nz.limpar_texto("EMPRESA 12.345.678/0001-90"), "EMPRESA 12.345.678/0001-90")

    def test_centavos(self):
        casos = {"123.45": 12345, "1.234,56": 123456, "-120.50": -12050, "0": 0, "7": 700, " 10.5 ": 1050,
                 "": None, "abc": None, "NaN": None, "Infinity": None, None: None}
        for entrada, esperado in casos.items():
            self.assertEqual(nz.centavos(entrada), esperado, repr(entrada))

    def test_soma_exata(self):
        # 0.1 + 0.2 em ponto flutuante dá 0.30000000000000004; em centavos é exato
        self.assertEqual(nz.centavos("0.1") + nz.centavos("0.2"), nz.centavos("0.3"))

    def test_data_iso(self):
        self.assertEqual(nz.data_iso("2025-03-05T00:00:00"), "2025-03-05")
        self.assertEqual(nz.data_iso("05/03/2025"), "2025-03-05")
        self.assertEqual(nz.data_iso("2025-02-30"), "")
        self.assertEqual(nz.data_iso(""), "")
        self.assertEqual(nz.data_iso("lixo"), "")

    def test_documento_do_fornecedor(self):
        self.assertEqual(nz.classificar_doc("12.345.678/0001-95"), (nz.DOC_CNPJ, "12345678000195"))
        self.assertEqual(nz.classificar_doc("12345678909"), (nz.DOC_CPF, ""))  # CPF nunca é guardado
        self.assertEqual(nz.classificar_doc("123.456.789-09"), (nz.DOC_CPF, ""))
        self.assertEqual(nz.classificar_doc(""), (nz.DOC_VAZIO, ""))
        self.assertEqual(nz.classificar_doc("123"), (nz.DOC_INVALIDO, ""))

    def test_periodo_recuperado_pela_data(self):
        self.assertEqual(nz.ano_mes({"numano": "2024", "nummes": "7"}), (2024, 7))
        self.assertEqual(nz.ano_mes({"numano": "0", "nummes": "0", "datemissao": "2024-09-03T00:00:00"}), (2024, 9))
        self.assertIsNone(nz.ano_mes({"numano": "", "nummes": "", "datemissao": ""}))

    def test_url_so_http(self):
        self.assertEqual(nz.url_segura("javascript:alert(1)"), "")
        self.assertEqual(nz.url_segura(" https://x.gov.br/a.pdf "), "https://x.gov.br/a.pdf")

    def test_categoria(self):
        self.assertEqual(nz.limpar_categoria("COMBUSTÍVEIS E LUBRIFICANTES."), "Combustíveis e lubrificantes")
        self.assertEqual(nz.limpar_categoria("PASSAGEM AÉREA - SIGEPA"), "Passagem aérea - SIGEPA")
        self.assertEqual(nz.limpar_categoria(""), "Não informada")


class TestDownload(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.dormiu = []

    def baixar(self, abrir, **kw):
        return fonte.baixar(2025, self.tmp / "Ano-2025.csv.zip", abrir=abrir, dormir=self.dormiu.append, **kw)

    def test_sucesso_grava_metadados(self):
        meta = self.baixar(lambda req, timeout: RespostaFalsa(zip_bytes()))
        self.assertEqual(len(meta["sha256"]), 64)
        self.assertEqual(meta["etag"], '"abc"')
        self.assertTrue(fonte.zip_valido(self.tmp / "Ano-2025.csv.zip"))
        self.assertFalse((self.tmp / "Ano-2025.csv.zip.part").exists())

    def test_404_significa_nao_publicado(self):
        def abrir(req, timeout):
            raise urllib.error.HTTPError(req.full_url, 404, "nf", {}, None)
        with self.assertRaises(fonte.AnoNaoPublicado):
            self.baixar(abrir)

    def test_erro_de_servidor_nao_e_ignorado(self):
        chamadas = []

        def abrir(req, timeout):
            chamadas.append(1)
            raise urllib.error.HTTPError(req.full_url, 503, "x", {}, None)
        with self.assertRaises(fonte.FonteIndisponivel):
            self.baixar(abrir, tentativas=3)
        self.assertEqual(len(chamadas), 3)
        self.assertEqual(len(self.dormiu), 2)  # espera entre as tentativas

    def test_erro_de_rede_nao_e_ignorado(self):
        def abrir(req, timeout):
            raise urllib.error.URLError("sem rede")
        with self.assertRaises(fonte.FonteIndisponivel):
            self.baixar(abrir, tentativas=2)

    def test_download_truncado_e_repetido(self):
        corpo = zip_bytes()
        respostas = [RespostaFalsa(corpo[:-5], {"Content-Length": str(len(corpo))}), RespostaFalsa(corpo)]
        meta = self.baixar(lambda req, timeout: respostas.pop(0))
        self.assertEqual(meta["bytes"], len(corpo))

    def test_arquivo_que_nao_e_zip(self):
        with self.assertRaises(fonte.FonteIndisponivel):
            self.baixar(lambda req, timeout: RespostaFalsa(b"<html>erro</html>"), tentativas=2)

    def test_ano_fechado_usa_cache_se_o_download_falhar(self):
        destino = self.tmp / "Ano-2020.csv.zip"
        destino.write_bytes(zip_bytes())

        def abrir(req, timeout):
            raise urllib.error.URLError("fora do ar")
        with mock.patch.object(fonte, "baixar", side_effect=fonte.FonteIndisponivel("x")):
            caminho, meta = fonte.obter_zip(2020, self.tmp, ano_atual=2026, forcar_download=True)
        self.assertEqual(caminho, destino)
        self.assertTrue(meta["origem_cache"])
        self.assertIn("aviso", meta)

    def test_ano_recente_nao_cai_para_cache_silenciosamente(self):
        (self.tmp / "Ano-2026.csv.zip").write_bytes(zip_bytes())
        with mock.patch.object(fonte, "baixar", side_effect=fonte.FonteIndisponivel("x")):
            with self.assertRaises(fonte.FonteIndisponivel):
                fonte.obter_zip(2026, self.tmp, ano_atual=2026)


class TestLayout(unittest.TestCase):
    def test_csv_sem_colunas_indispensaveis_falha(self):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        z = tmp / "Ano-2025.csv.zip"
        z.write_bytes(zip_bytes("foo;bar\n1;2\n"))
        with self.assertRaises(nz.LayoutInesperado):
            list(nz.ler_lancamentos(z, {}, {}))


class TestPipeline(unittest.TestCase):
    """Roda o pipeline inteiro sobre os dados sintéticos."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.esperado = make_fixture.gerar(cls.tmp / "cache", anos=ANOS)
        cls.out = cls.tmp / "out"
        cls.manifest = cls.rodar(cls.out)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    @classmethod
    def config(cls, out: Path, **extra) -> build_data.Config:
        env = {"START_YEAR": str(ANOS[0]), "END_YEAR": str(ANOS[-1]), "CACHE_DIR": str(cls.tmp / "cache"),
               "OUT_DIR": str(out), "USE_CACHE": "1", "PREV_DADOS_URL": "", "NOTICIAS": "0"}
        env.update(extra)
        return build_data.Config(env)

    @classmethod
    def rodar(cls, out: Path, **extra) -> dict:
        rc = build_data.gerar(cls.config(out, **extra), build_data.Coletor())
        assert rc == 0
        return json.loads((out / "manifest.json").read_text(encoding="utf-8"))

    def ler(self, rel: str):
        return json.loads((self.out / rel).read_text(encoding="utf-8"))

    # --- ingestão -------------------------------------------------------------
    def test_contagens_de_ingestao(self):
        for ano in ANOS:
            f = self.manifest["fontes"][str(ano)]
            e = self.esperado[ano]
            self.assertEqual(f["linhas_lidas"], e["linhas"], ano)
            self.assertEqual(f["duplicadas_exatas"], e["duplicadas_exatas"], ano)
            self.assertEqual(f["sem_deputado"], e["sem_deputado"], ano)
            self.assertEqual(f["sem_periodo"], e["sem_periodo"], ano)
            self.assertEqual(f["validas"], e["validas"], ano)

    def test_validador_aprova(self):
        self.assertEqual(validate_data.validar(self.out), [])

    def test_totais_batem_entre_arquivos(self):
        dados = self.ler("dados.json")
        for a in dados["anos"]:
            soma = 0
            n = 0
            for p in (self.out / "despesas" / str(a["ano"])).glob("*.json"):
                d = json.loads(p.read_text(encoding="utf-8"))
                soma += round(d["tot"]["liq"] * 100)
                n += d["tot"]["n"]
            self.assertEqual(soma, round(a["total"] * 100))
            self.assertEqual(n, a["docs"])

    def test_formato_v1_do_dados_json_preservado(self):
        dados = self.ler("dados.json")
        self.assertEqual(set(dados), {"meta", "anos", "mensal", "categorias", "deputados", "fornecedores"})
        self.assertTrue({"gerado_em", "fonte", "anos", "linhas_lidas", "excluidos_sem_deputado"} <= set(dados["meta"]))
        a, i, nome, partido, uf, total = dados["deputados"][0][:6]  # o painel desestrutura estes 6 campos
        self.assertIsInstance(a, int)
        self.assertEqual(len(dados["mensal"][0]), 3)
        self.assertEqual(len(dados["fornecedores"][0]), 4)

    # --- duplicatas -----------------------------------------------------------
    def test_duplicata_exata_com_id_e_removida_e_sem_id_e_mantida(self):
        d = self.ler("despesas/2025/100000.json")
        sem_id = [r for r in d["r"] if r[6] == "55"]  # as duas linhas idênticas sem ideDocumento
        self.assertEqual(len(sem_id), 2)
        self.assertTrue(all(str(r[7]).startswith("h") for r in sem_id))  # id derivado de hash
        self.assertTrue(all(r[10] & al.F_DUP for r in sem_id))  # mantidas, mas sinalizadas

    def test_valores_especiais(self):
        d = self.ler("despesas/2025/100001.json")
        liquidos = [r[5] for r in d["r"]]
        self.assertIn(-120.5, liquidos)   # estorno preservado com sinal
        self.assertIn(1234.56, liquidos)  # vírgula decimal convertida

    # --- privacidade ------------------------------------------------------------
    def test_nenhum_cpf_ou_passageiro_publicado(self):
        textos = "".join(p.read_text(encoding="utf-8") for p in self.out.rglob("*.json"))
        for cpf in self.esperado["cpfs"]:
            self.assertNotIn(cpf, textos)
        self.assertNotIn("NOME DE PASSAGEIRO", textos)

    def test_pessoa_fisica_fica_fora_do_indice_de_fornecedores(self):
        idx = self.ler("fornecedores/indice.json")
        self.assertTrue(all(len(d[0]) == 14 for d in idx["d"]))
        nomes = " ".join(d[1] for d in idx["d"])
        self.assertNotIn("PESSOA FISICA TESTE", nomes)

    # --- alertas --------------------------------------------------------------
    def test_alertas_detectam_os_casos_injetados(self):
        a = self.ler("alertas/2025.json")
        por_tipo = {}
        for it in a["itens"]:
            por_tipo.setdefault(it["t"], []).append(it)
        dup = [i for i in por_tipo["dup"] if i["dep"] == "100001"]
        self.assertEqual(len(dup), 1)
        self.assertEqual((dup[0]["k"], dup[0]["s"], dup[0]["v"]), (2, "forte", 1234.56))
        self.assertTrue(any(i["v"] == 900000.0 and i["dep"] == "100002" for i in por_tipo["alto"]))
        rep = [i for i in por_tipo["rep"] if i["dep"] == "100003"]
        self.assertEqual((len(rep), rep[0]["k"], rep[0]["v"]), (1, 6, 50.0))
        self.assertEqual(len(por_tipo["inc"]), 3)
        tipos_forn = {(i["t"], i["j"]) for i in a["fornecedores"]}
        self.assertIn(("forn_dep", self.esperado["cnpj_concentrado"]), tipos_forn)
        self.assertIn(("forn_nome", self.esperado["cnpj_nomes"]), tipos_forn)

    def test_todo_alerta_explica_o_motivo_sem_acusar(self):
        proibidas = ("fraude", "irregular", "ilegal", "desvio", "corrup", "crime")
        for ano in ANOS:
            a = self.ler(f"alertas/{ano}.json")
            for it in a["itens"] + a["fornecedores"]:
                self.assertTrue(it["m"].strip())
                texto = it["m"].lower()
                for p in proibidas:
                    if p in texto:  # só admitimos a palavra em frases que negam a acusação
                        self.assertRegex(texto, r"não (é|indica) irregularidade", it["m"])

    def test_alerta_aponta_para_lancamento_existente(self):
        a = self.ler("alertas/2025.json")
        for it in a["itens"]:
            if it["t"] == "inc_dep":
                continue
            d = self.ler(f"despesas/{it['ano']}/{it['dep']}.json")
            ids = {r[7] for r in d["r"]}
            for rid in it.get("ids") or [it["id"]]:
                self.assertIn(rid, ids)

    def test_flags_marcam_os_lancamentos(self):
        d = self.ler("despesas/2025/100002.json")
        alto = [r for r in d["r"] if r[5] == 900000.0]
        self.assertEqual(len(alto), 1)
        self.assertTrue(alto[0][10] & al.F_ALTO)

    # --- idempotência e trava -------------------------------------------------
    def test_rodar_duas_vezes_gera_o_mesmo_resultado(self):
        out2 = self.tmp / "out2"
        self.rodar(out2)
        for sub in ("despesas", "fornecedores", "alertas"):
            a = sorted(p.relative_to(self.out) for p in (self.out / sub).rglob("*.json"))
            b = sorted(p.relative_to(out2) for p in (out2 / sub).rglob("*.json"))
            self.assertEqual(a, b)
            for rel in a:
                self.assertEqual((self.out / rel).read_bytes(), (out2 / rel).read_bytes(), str(rel))
        d1, d2 = self.ler("dados.json"), json.loads((out2 / "dados.json").read_text(encoding="utf-8"))
        d1["meta"].pop("gerado_em"), d2["meta"].pop("gerado_em")
        self.assertEqual(d1, d2)

    def _previo(self, docs_extra=0, total_extra=0.0) -> str:
        dados = self.ler("dados.json")
        for a in dados["anos"]:
            a["docs"] += docs_extra
            a["total"] += total_extra
        p = self.tmp / "previo.json"
        p.write_text(json.dumps(dados), encoding="utf-8")
        return p.as_uri()

    def test_trava_impede_publicar_menos_dados_que_o_site_atual(self):
        url = self._previo(docs_extra=5000)  # o site publicado teria 5000 lançamentos a mais por ano
        with self.assertRaises(build_data.GuardaFalhou):
            build_data.gerar(self.config(self.tmp / "out3", PREV_DADOS_URL=url), build_data.Coletor())
        self.assertFalse((self.tmp / "out3").exists())  # nada foi escrito

    def test_trava_pode_ser_ignorada_de_forma_explicita(self):
        url = self._previo(docs_extra=5000)
        rc = build_data.gerar(self.config(self.tmp / "out4", PREV_DADOS_URL=url, FORCE="1"), build_data.Coletor())
        self.assertEqual(rc, 0)

    def test_trava_aceita_crescimento_e_igualdade(self):
        url = self._previo()
        rc = build_data.gerar(self.config(self.tmp / "out5", PREV_DADOS_URL=url), build_data.Coletor())
        self.assertEqual(rc, 0)

    def test_falha_ao_ler_site_publicado_nao_bloqueia(self):
        rc = build_data.gerar(self.config(self.tmp / "out6", PREV_DADOS_URL=(self.tmp / "nao-existe.json").as_uri()),
                              build_data.Coletor())
        self.assertEqual(rc, 0)

    # --- disponibilidade da fonte ---------------------------------------------
    def test_ano_corrente_ainda_nao_publicado_e_ignorado(self):
        orig = fonte.obter_zip

        def falso(ano, *a, **k):
            if ano == ANOS[-1]:
                raise fonte.AnoNaoPublicado("404")
            return orig(ano, *a, **k)
        cfg = self.config(self.tmp / "out7", PREV_DADOS_URL="")
        cfg.ano_atual = ANOS[-1]
        with mock.patch.object(fonte, "obter_zip", falso):
            self.assertEqual(build_data.gerar(cfg, build_data.Coletor()), 0)
        m = json.loads((self.tmp / "out7" / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(m["anos"], list(ANOS[:-1]))

    def test_404_em_ano_encerrado_e_erro(self):
        orig = fonte.obter_zip

        def falso(ano, *a, **k):
            if ano == ANOS[0]:
                raise fonte.AnoNaoPublicado("404")
            return orig(ano, *a, **k)
        cfg = self.config(self.tmp / "out8")
        cfg.ano_atual = ANOS[-1]
        with mock.patch.object(fonte, "obter_zip", falso):
            with self.assertRaises(fonte.FonteIndisponivel):
                build_data.gerar(cfg, build_data.Coletor())

    def test_manifest_registra_origem_e_ultima_atualizacao(self):
        m = self.manifest
        self.assertTrue(m["ultima_atualizacao_sucesso"].endswith("+00:00"))
        self.assertTrue(m["ultima_atualizacao_brasilia"].endswith("-03:00"))
        self.assertEqual(m["lancamento_mais_recente"][:4], "2025")
        for ano in ANOS:
            self.assertEqual(len(m["fontes"][str(ano)]["sha256"]), 64)
if __name__ == "__main__":
    unittest.main()


RSS = b"""<?xml version="1.0"?><rss version="2.0"><channel>
<item><title>Governo anuncia medida</title><link>https://exemplo.gov.br/a</link>
<description>&lt;p&gt;Texto &lt;b&gt;longo&lt;/b&gt; da noticia&lt;/p&gt;</description><pubDate>Wed, 16 Dec 2026 12:00:00 -0300</pubDate></item>
<item><title>Link perigoso</title><link>javascript:alert(1)</link><pubDate>Wed, 16 Dec 2026 12:00:00 -0300</pubDate></item>
<item><title>Sem data</title><link>https://exemplo.gov.br/b</link></item>
</channel></rss>"""
ATOM = b"""<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Entrada atom</title>
<link rel="alternate" href="https://exemplo.gov.br/c"/><updated>2026-12-16T10:00:00Z</updated><summary>Resumo</summary></entry></feed>"""


class TestNoticias(unittest.TestCase):
    AGORA = nt.dt.datetime(2026, 12, 17, 12, 0, tzinfo=nt.dt.timezone.utc)

    def test_rss_limpa_html_e_descarta_itens_invalidos(self):
        it = nt.interpretar(RSS, "X")
        self.assertEqual([i["t"] for i in it], ["Governo anuncia medida"])
        self.assertEqual(it[0]["r"], "Texto longo da noticia")
        self.assertTrue(it[0]["d"].startswith("2026-12-16T15:00:00"))

    def test_imagem_do_item(self):
        x = (b'<rss xmlns:media="http://search.yahoo.com/mrss/"><channel>'
             b'<item><title>A</title><link>https://e.gov/a</link><pubDate>Wed, 16 Dec 2026 12:00:00 -0300</pubDate>'
             b'<enclosure url="http://img.e.gov/a.jpg" type="image/jpeg"/></item>'
             b'<item><title>B</title><link>https://e.gov/b</link><pubDate>Wed, 16 Dec 2026 12:00:00 -0300</pubDate>'
             b'<description>&lt;img src="https://img.e.gov/b.png"&gt; texto</description></item>'
             b'<item><title>C</title><link>https://e.gov/c</link><pubDate>Wed, 16 Dec 2026 12:00:00 -0300</pubDate>'
             b'<enclosure url="javascript:x" type="image/jpeg"/></item></channel></rss>')
        it = {i["t"]: i.get("i") for i in nt.interpretar(x, "X")}
        self.assertEqual(it, {"A": "https://img.e.gov/a.jpg", "B": "https://img.e.gov/b.png", "C": None})

    def test_atom(self):
        it = nt.interpretar(ATOM, "Y")
        self.assertEqual(it[0]["l"], "https://exemplo.gov.br/c")

    def test_recusa_entidades_externas(self):
        mau = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "bbbb">]><rss><channel><item><title>&a;</title></item></channel></rss>'
        with self.assertRaises(ValueError):
            nt.interpretar(mau, "Z")

    def test_escolher_ordena_deduplica_e_limita_por_fonte(self):
        def mk(i, f, h):
            d = (self.AGORA - nt.dt.timedelta(hours=h)).isoformat(timespec="seconds")
            return {"t": f"Titulo {i}", "l": f"https://e.gov/{i}", "f": f, "d": d, "r": ""}
        itens = [mk(i, "A", i) for i in range(8)] + [mk(100 + i, "B", 20 + i) for i in range(3)]
        itens.append({**mk(0, "B", 1), "l": "https://e.gov/0/"})  # mesmo link e mesmo título
        itens.append(mk(900, "A", 24 * 30))  # velha demais
        r = nt.escolher(itens, self.AGORA, 4, 10)
        self.assertEqual(len(r), len({i["l"].rstrip("/") for i in r}))
        self.assertNotIn("https://e.gov/900", [i["l"] for i in r])
        self.assertEqual(sum(1 for i in r[:7] if i["f"] == "A"), 4)  # B entra antes dos A excedentes
        self.assertEqual(r[0]["t"], "Titulo 0")

    def test_fonte_com_erro_nao_derruba_as_outras(self):
        def fake(url):
            if "ruim" in url:
                raise urllib.error.URLError("fora do ar")
            return RSS
        cfg = {"fontes": [{"nome": "Ruim", "url": "http://ruim"}, {"nome": "Boa", "url": "http://boa"}]}
        r = nt.coletar(cfg, self.AGORA, fake)
        self.assertEqual([s["ok"] for s in r["fontes"]], [False, True])
        self.assertEqual(len(r["itens"]), 1)

    def test_todas_falham_reaproveita_anterior(self):
        def fake(url):
            raise urllib.error.URLError("off")
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        ant = {"gerado_em": "2026-12-16T00:00:00+00:00", "itens": [{"t": "Velha", "l": "https://e.gov/v", "f": "A", "d": "2026-12-15T00:00:00+00:00", "r": ""}]}
        r = nt.gravar(tmp, {"fontes": [{"nome": "A", "url": "http://x"}]}, ant, fake, self.AGORA)
        self.assertEqual(r["itens"][0]["t"], "Velha")
        self.assertEqual(r["desatualizado_desde"], "2026-12-16T00:00:00+00:00")
        self.assertTrue((tmp / "noticias.json").exists())

    def test_arquivo_de_fontes_valido(self):
        cfg = nt.carregar_config()
        self.assertTrue(all(f["url"].startswith("https://") for f in cfg["fontes"]))


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
