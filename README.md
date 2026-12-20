# Gasto parlamentar em números

Painel interativo (site estático para GitHub Pages) com os gastos da **Cota para o Exercício da Atividade Parlamentar (CEAP)** dos deputados federais, a partir dos dados abertos da Câmara dos Deputados.

- Abertura com um plenário de pontos: cada ponto é um deputado, agrupado por partido e colorido pelo gasto
- Quatro conclusões calculadas automaticamente para o período escolhido
- Evolução mensal (linha do tempo ou comparação entre anos) e calendário de gastos
- Categorias de despesa e maiores fornecedores (apenas empresas)
- Concentração do gasto (curva de Lorenz e índice de Gini) e ranking dos deputados
- Bolhas por partido (bancada x gasto médio x gasto total) e mapa de blocos dos estados
- Tabela pesquisável com todos os deputados
- Seletor de ano fixo no topo, modo claro/escuro e layout para celular
- **Detalhamento de Despesas**: escolha um deputado e veja cada lançamento (data, tipo, fornecedor, CNPJ, valor bruto e líquido, nº do documento e link do comprovante oficial), com filtros (ano, mês, categoria, fornecedor, faixa de valor), ordenação, paginação e gráficos
- **Consulta por fornecedor**: busca por nome ou CNPJ, deputados que contrataram, total recebido e lançamentos individuais
- **Alertas estatísticos**: possíveis duplicidades, valores acima do padrão da categoria, repetições incomuns, lançamentos incompletos e concentração de fornecedores. São indícios estatísticos, **nunca prova de irregularidade**; cada alerta traz o motivo e leva ao lançamento original
- **Notícias**: as 10 mais recentes sobre governo e política (Agência Brasil, Agência Câmara e Agência Senado), só título, resumo curto e link para a matéria original. As fontes ficam em `scripts/noticias_fontes.json` e podem ser editadas; uma fonte fora do ar não derruba as outras
- Dados atualizados automaticamente **todos os dias, às 6h de Brasília**, com a data da última atualização bem-sucedida exibida no painel

## Como funciona

```
GitHub Actions (todo dia, 09:00 UTC = 06:00 Brasília)
  └─ testes ─► scripts/build_data.py ─► scripts/validate_data.py ─► GitHub Pages
               baixa camara.leg.br/cotas/Ano-AAAA.csv.zip
```

- Todo dia o ano atual e o anterior são baixados de novo; anos fechados usam cache (renovado a cada 31 dias).
- Tudo é reconstruído a partir dos arquivos oficiais (idempotente: rodar duas vezes dá o mesmo resultado, sem duplicar lançamentos).
- **Trava de regressão:** o resultado é comparado ao `dados.json` já publicado; se algum ano perder mais de 2% das linhas ou do valor, a execução falha e o site anterior continua no ar.
- A saída é escrita numa pasta temporária e trocada de uma vez só; só publica se o validador passar.
- Erros e contagens ficam no log da execução (artefato `logs-coleta` e resumo do job). `404` só é tolerado para o ano corrente ainda não publicado.
- `manifest.json` registra a última atualização bem-sucedida, o `sha256` de cada arquivo oficial e a contagem de linhas; cada lançamento guarda o número do registro no arquivo de origem.

### Executar manualmente

Em **Actions → Atualizar dados e publicar → Run workflow**. Opções: `full_refresh` (ignora o cache), `force` (ignora a trava de regressão) e `publicar` (desmarque para só validar, sem publicar; recomendado na primeira execução com dados reais).

### Estrutura dos dados (`site/data/`, não versionada)

| Arquivo | Conteúdo |
|---|---|
| `dados.json` | consolidado do painel (formato v1, mais `meta.schema`) |
| `manifest.json` | última atualização, fontes e hashes, totais |
| `despesas/{ano}/{idDeputado}.json` | lançamentos de um deputado (carregado sob demanda) |
| `fornecedores/indice.json`, `fornecedores/{ano}/{NN}.json` | índice de busca e 64 fatias por CNPJ (só pessoas jurídicas) |
| `noticias.json` | notícias coletadas (renovadas a cada ~3 h pelo workflow) |
| `alertas/{ano}.json`, `alertas/indice.json` | alertas estatísticos com o motivo de cada um |

## Publicar no GitHub Pages

1. Crie um repositório no GitHub e envie estes arquivos para a branch `main`.
2. Em **Settings → Pages**, em *Build and deployment → Source*, escolha **GitHub Actions**.
3. Vá na aba **Actions**, abra *Atualizar dados e publicar no GitHub Pages* e clique em **Run workflow** (o push na `main` também dispara a primeira execução).
4. Em poucos minutos o site estará em `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

## Rodar localmente

```bash
python scripts/build_data.py          # baixa a CEAP e gera site/data/
python scripts/validate_data.py site/data   # confere a consistência
python -m http.server -d site 8000    # abre em http://localhost:8000
python -m unittest discover -s tests  # testes (usam dados sintéticos, sem rede)
```

Para testar o detalhamento: abra a aba **Detalhamento**, digite o nome de um deputado (ou use "Ver despesas" na tabela do Panorama), filtre e clique na data de um lançamento para ver o comprovante e a origem.

Requer apenas Python 3.9+ (sem dependências externas). Variáveis opcionais:

| Variável | Padrão | Descrição |
|---|---|---|
| `START_YEAR` | `2019` | primeiro ano a baixar |
| `END_YEAR` | ano atual | último ano a baixar |
| `OUT_DIR` | `site/data` | pasta de saída |
| `CACHE_DIR` | `.cache` | onde guardar os `.zip` |
| `USE_CACHE` | — | `1` reaproveita `.zip` já baixados |

## Formato do `dados.json`

```jsonc
{
  "meta":         { "gerado_em", "fonte", "anos", "linhas_lidas", "excluidos_sem_deputado" },
  "anos":         [ { "ano", "total", "docs" } ],
  "mensal":       [ [ano, mes, total] ],
  "categorias":   [ [ano, categoria, total] ],
  "deputados":    [ [ano, id, nome, partido, uf, total] ],
  "fornecedores": [ [ano, cnpj, nome, total] ]   // 100 maiores de cada ano, só CNPJ
}
```

Partido e estado por deputado vêm do lançamento mais recente dentro de cada ano.

## Decisões e limites

- **Valor usado:** `vlrLiquido` (já descontadas as glosas), em reais nominais, sem correção pela inflação.
- **Lideranças partidárias** e outros lançamentos sem deputado ficam fora dos recortes; a contagem aparece em `meta.excluidos_sem_deputado`.
- **Fornecedores:** pessoas físicas (CPF) não entram no ranking, por privacidade.
- **Ano em andamento** é parcial; o painel avisa quando o período selecionado o inclui.
- **Limites da fonte:** `vlrDocumento` e o link do comprovante podem faltar; o ano corrente é parcial; o índice de fornecedores guarda os 60 mil maiores (qualquer CNPJ completo pode ser consultado direto); cada tipo de alerta mostra no máximo 300 itens.
- Os números mostram o que foi declarado dentro das regras da cota e **não indicam, por si só, irregularidade**.

## Fonte

[Câmara dos Deputados — Gastos parlamentares (CEAP)](https://www.camara.leg.br/transparencia/gastos-parlamentares)

## Avaliação do site

O site tem uma seção "Avalie este site" (nota de 1 a 5 e comentário opcional). Como o GitHub Pages é estático, as respostas são gravadas numa planilha do Google por um Google Apps Script. Nenhum dado pessoal é pedido; ficam registrados nota, comentário, rota da página, idioma e tamanho da tela.

Para ativar (uma vez, cerca de 3 minutos):

1. Crie uma planilha no Google Planilhas e abra **Extensões → Apps Script**.
2. Cole o conteúdo de `scripts/avaliacoes.gs` e salve.
3. Clique em **Implantar → Nova implantação → Aplicativo da web**. Em "Executar como" escolha **Eu** e em "Quem pode acessar" escolha **Qualquer pessoa**. Autorize e copie o endereço terminado em `/exec`.
4. Cole o endereço na constante `AVALIACAO_URL` de `site/avaliar.js` e publique.

Sem o endereço, a seção fica oculta. As avaliações aparecem na aba `Avaliacoes` da planilha. Proteções: um envio por navegador a cada 24 h, campo isca contra robôs, limite de 500 caracteres e neutralização de fórmulas na planilha. Como o Apps Script não responde com CORS, o navegador não lê a resposta: "sem erro de rede" é tratado como enviado. Se alterar o script, faça uma nova implantação (o endereço muda ou use "Gerenciar implantações → Editar").
