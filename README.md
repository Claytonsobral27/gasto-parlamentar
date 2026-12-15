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
- Dados atualizados automaticamente toda semana

## Como funciona

```
GitHub Actions (toda segunda) ──► scripts/build_data.py ──► site/data/dados.json ──► GitHub Pages
                                   baixa camara.leg.br/cotas/Ano-AAAA.csv.zip
```

O arquivo `dados.json` **não é versionado**: ele é gerado a cada execução do workflow, então os números do site sempre vêm direto da fonte oficial.

## Publicar no GitHub Pages

1. Crie um repositório no GitHub e envie estes arquivos para a branch `main`.
2. Em **Settings → Pages**, em *Build and deployment → Source*, escolha **GitHub Actions**.
3. Vá na aba **Actions**, abra *Atualizar dados e publicar no GitHub Pages* e clique em **Run workflow** (o push na `main` também dispara a primeira execução).
4. Em poucos minutos o site estará em `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

## Rodar localmente

```bash
python scripts/build_data.py          # baixa a CEAP e gera site/data/dados.json
python -m http.server -d site 8000    # abre em http://localhost:8000
```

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
- Os números mostram o que foi declarado dentro das regras da cota e **não indicam, por si só, irregularidade**.

## Fonte

[Câmara dos Deputados — Gastos parlamentares (CEAP)](https://www.camara.leg.br/transparencia/gastos-parlamentares)
