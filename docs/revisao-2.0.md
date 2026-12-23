# Revisão do ScrollShot 2.0.0

A captura normal percorre a página uma única vez. Em 10.000 px, o editor ficou pronto em **6,50 s**, ante 14,02 s na referência. O histórico local mostra somente imagens finalizadas. Cancelar ou perder a página descarta o trabalho em curso. A ação **Finalizar aqui** permite guardar um trecho deliberadamente.

Versão de referência 1.3.1. Ensaios em Windows, Node.js 24.15.0 e Chromium 156.0.8078.4. Foram usados perfis temporários e páginas controladas.

## O que motivou as correções

| Comportamento constatado ou risco de projeto | Tratamento e verificação |
|---|---|
| A seleção de região gravava a foto da tela inteira antes de recortar. | A foto fica em memória durante a composição. Para a seleção de 375 × 250, o teste encontrou apenas a parte recortada e a miniatura de 320 × 200. |
| A imagem montada conservava os blocos originais. | Publicação e remoção dos blocos agora usam a mesma transação. Na atualização de uma captura antiga já montada, a limpeza verifica se todas as partes existem antes de remover os blocos. |
| O estado pronto era gravado antes da montagem. Uma importação podia gravar partes antes de existir o respectivo registro. | Os dois caminhos começam com um registro temporário. A extensão descarta resíduos e usa bloqueios por captura para preservar trabalhos ativos. Foram simuladas falha de codificação e falta de espaço na escrita final. |
| O recorte se perdia ao refazer e recarregar imediatamente. A suíte inicial falhou duas vezes, devolvendo 1.250 × 5.000 em lugar de 600 × 400. | O processo de fundo grava as mudanças em ordem. O editor aguarda escritas pendentes antes de abrir a imagem. O recorte e os pixels foram preservados ao recarregar. |
| Duas abas podiam gravar a mesma versão ou uma escrita tardia podia recriar um registro excluído. | Cada gravação verifica a existência e a revisão do registro. Conflitos são sinalizados sem substituir a gravação da outra aba. |
| A URL completa podia incluir informações privadas. | Novas capturas guardam o domínio por padrão. Salvar o caminho é opcional. Consultas, fragmentos e caminhos de arquivos locais ficam de fora. URLs de capturas anteriores não foram reescritas. |
| A captura da janela depende da aba ativa. | As operações usam o documento autorizado e conferem a origem antes e depois da foto. Toda mudança real de aba ou zoom interrompe a operação. Um evento com zoom inalterado não interrompe o trabalho. |
| Uma importação podia iniciar a decodificação de imagem grande sem limites prévios. | A leitura de cabeçalho verifica o formato, tamanho comprimido e dimensões. Os limites são 96 MiB, 96 MP, 65.535 px por lado e 4 MiB para procurar os metadados necessários. |
| Uma tarja reversível poderia deixar a informação original na captura. | O comando Ocultar exige confirmação, consolida a parte editada, remove as operações reversíveis dessa parte e substitui seus pixels e a miniatura aplicável. Cópias e arquivos exportados anteriormente permanecem intactos. |

A revisão manteve as seis permissões justificadas no [guia de uso](guia.md), sem acesso permanente a sites ou permissão para ler downloads. A política das páginas da extensão bloqueia conexões e recursos externos. As mensagens de captura e edição verificam o contexto de origem. O armazenamento de preferências é limitado aos contextos confiáveis da extensão. O `npm audit` informou zero vulnerabilidades conhecidas entre as dependências instaladas. Essa verificação não certifica a ausência de defeitos no código ou no navegador.

## Desempenho

As células com seta comparam **1.3.1 → 2.0.0**. Os tempos estão em milissegundos. A redução de tempo considera o intervalo do acionamento até o editor estar utilizável.

| Cenário | Primeira foto | Editor pronto | Redução de tempo | Pico estimado em MiB | Redução em bytes de imagens |
|---|---:|---:|---:|---:|---:|
| Página curta | 1960 → 425 | 2224 → 616 | 72,3% | 612 → 589 | 14,5% |
| 10.000 px | 7093 → 526 | 14023 → 6495 | 53,7% | 863 → 736 | 22,9% |
| 15.000 elementos | 6767 → 511 | 13819 → 6548 | 52,6% | 926 → 798 | 19,4% |
| Conversa em painel | 6832 → 433 | 13875 → 6303 | 54,6% | 888 → 744 | 22,9% |
| Feed com quatro lotes | 12336 → 377 | 19712 → 6567 | 66,7% | 862 → 746 | 22,9% |
| Escala de 200% | 5372 → 830 | 8898 → 3832 | 56,9% | 1129 → 837 | 21,2% |
| 50.000 px | 16278 → 441 | 54255 → 32844 | 39,5% | 1118 → 871 | 23,7% |
| 100.000 px | 27970 → 420 | 104511 → 65869 | 37,0% | 1058 → 830 | 23,9% |

| Cenário | Fotos por versão | Montagem e abertura | Desfazer | PDF | Imagens no IndexedDB em bytes |
|---|---:|---:|---:|---:|---:|
| Página curta | 1 | 264 → 191 | 56 → 55 | 191 → 220 | 47419 → 40521 |
| 10.000 px | 11 | 346 → 341 | 56 → 57 | 411 → 387 | 495591 → 382300 |
| 15.000 elementos | 11 | 435 → 441 | 56 → 57 | 499 → 449 | 704586 → 568122 |
| Conversa em painel | 11 | 430 → 298 | 48 → 58 | 442 → 389 | 495591 → 382300 |
| Feed com quatro lotes | 11 | 624 → 502 | 41 → 55 | 585 → 486 | 495591 → 382300 |
| Escala de 200% | 5 | 613 → 750 | 56 → 55 | 348 → 356 | 766881 → 604461 |
| 50.000 px | 57 | 1067 → 908 | 57 → 56 | 1589 → 1562 | 2498499 → 1905568 |
| 100.000 px | 115 | 1666 → 1300 | 58 → 56 | 3170 → 2942 | 5006141 → 3808426 |

**Interpretação.** O ganho principal veio da remoção da passagem preparatória. As oito páginas exigiram o mesmo número de fotografias nas duas versões. Os 115 blocos da página de 100.000 px deram origem a nove partes, sem blocos intermediários restantes. A redução do pico estimado foi de 21,6% nessa página e de 22,1% na de 50.000 px.

A meta de primeira foto abaixo de 500 ms foi atingida em cinco dos oito cenários. A montagem com abertura de 100.000 px caiu de 1.666 para 1.300 ms, cerca de 22%, abaixo da meta de 25%. No caso de 200% de escala, essa etapa passou de 613 para 750 ms, embora o total tenha caído de 8.898 para 3.832 ms. A exportação de PDF também variou, com aumento de 29 ms na página curta. Desfazer ficou em até 58 ms na nova amostra. O teste não mede toda interação possível do editor.

### Método e reprodução

Para reproduzir, instale as dependências de desenvolvimento conforme o [guia de desenvolvimento](desenvolvimento.md). Execute `node tests/benchmark.cjs <pasta-da-versão>` para cada pasta descompactada. Para limitar o ensaio, acrescente um argumento como `10k,50k,100k`. Os arquivos JSON ficam em `test-results`.

Cada linha usa um perfil novo, janela de 800 × 1.400, escala 1 ou 2, navegador sem interface e conteúdo servido em loopback. A página curta preenche uma foto. A conversa simula um painel com compositor. O feed adiciona quatro lotes. A escala de 200% gera 1.600 × 8.400 pixels. A versão de referência foi extraída do Git e executada com o mesmo programa de medição.

O intervalo de montagem e abertura começa ao receber a última foto e termina com o editor disponível. Inclui a gravação final e a abertura da aba. Desfazer usa um retângulo criado com o mouse e aguarda dois quadros. O PDF é medido até concluir o download. O tamanho armazenado soma os blobs da captura, inclusive a miniatura. O pico é a soma amostrada a cada 300 ms dos conjuntos de trabalho dos processos daquela instância do Chromium. Inclui o navegador e pode contar páginas de memória compartilhadas mais de uma vez. Houve outros testes na máquina durante as medições. Os valores representam uma execução por versão e cenário, com variação esperada entre execuções.

## Matriz de validação

| Suíte | Cobertura verificada | Resultado |
|---|---|---|
| `tests/imaging.test.js` e `tests/image-input.test.js` | Divisão por área, emendas em seis escalas de 100% a 200%, histórico, cabeçalhos e limites de imagens | 11 testes unitários passaram |
| `tests/e2e.cjs` | Ação do ícone, pixels e última linha, painéis, conversa, substituição de conteúdo, lista virtualizada, rolagem horizontal, barras, Shadow DOM, iframes, regiões, editor, cópia e opções | 46 verificações passaram |
| `tests/panel.cjs` | Trajetória sem pré-rolagem, painel manual, limite de feed, conclusão antecipada em duas colunas e restauração | 5 verificações passaram |
| `tests/lifecycle.cjs` | Cancelamentos, concorrência, interrupção real do worker, falha durante montagem, reinício do perfil, migração e exclusão | 12 verificações passaram |
| `tests/history.cjs` | Busca, agrupamento, filtros, miniaturas, favoritos, exclusão em lote, preferências, limpeza, retenção e reversão após erro de cota | 2 verificações agrupadas passaram |
| `tests/editor.cjs` | Importação, desenho, texto, recorte, conflitos entre abas, tarja, exportação por área, PNG com transparência, JPG com fundo branco e PDF de 44 páginas | 11 verificações passaram |

A suíte integrada `npm test` completou 11 testes unitários e 75 verificações de navegador. A verificação adicional de cota e retenção entrou depois e passou no histórico da versão extraída. As cinco suítes de navegador passaram também contra a pasta extraída do ZIP, com 76 verificações ao todo. O projeto usa `npm run check` para a sintaxe e não define um comando separado de lint. O pacote é gerado por `npm run package`. Os 29 arquivos tiveram seus CRCs verificados e seus conteúdos comparados byte a byte com a árvore local.

## Limitações e próximos testes recomendados

- As conversas e os feeds são reproduções controladas. Sites reais podem alterar os elementos ou exigir autenticação, clique ou espera adicional. Uma troca completa de painel pode demandar a correção pontual de até três blocos iniciais. Se a geometria ficar incompatível, o trabalho incompleto é descartado.
- Os testes exercitam a ação real da extensão e os comandos compartilhados com o menu. O clique nativo no menu de contexto e as combinações de teclado do sistema não foram automatizados. Vale conferir ambos no Chrome estável com o perfil de uso habitual.
- Uma queda do navegador impede limpeza imediata. O próximo início retoma a limpeza. A verificação de falta de espaço simulou o erro do banco, sem encher o disco físico.
- Antes de atualizar, preserve a pasta de instalação e o perfil. A extensão não recupera dados de outra instalação que tenha sido removida. Confirme os dados e as imagens importantes antes de ativar uma regra de retenção automática.
