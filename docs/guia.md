# ScrollShot

by [Markware](https://markware.com.br/)

Extensão em português para Google Chrome 116 ou posterior, com Manifest V3. Capture páginas, edite imagens e guarde o histórico no próprio navegador. Não exige conta, servidor nem dependências de execução externas.

## Instalação e atualização

1. Baixe o [ScrollShot.zip](https://github.com/lippelima5/ScrollShot/releases/latest/download/ScrollShot.zip) e extraia o conteúdo em uma pasta permanente.
2. Abra `chrome://extensions`, ative **Modo do desenvolvedor** e clique em **Carregar sem compactação**.
3. Selecione a pasta que contém `manifest.json`. Fixe o ícone do ScrollShot na barra do navegador.

Se já usa a versão anterior, **atualize os arquivos na mesma pasta e clique em Recarregar no cartão da extensão**. Não desinstale a extensão para atualizar. O histórico pertence à instalação e ao perfil do navegador. Remover a extensão apaga seus dados locais. Guarde cópias exportadas do que for importante.

## Captura em um clique

Clique no ícone ou pressione **Alt + Shift + S**. A captura completa começa no topo e fotografa à medida que avança, sem um percurso de pré-carregamento. Mantenha a aba de origem selecionada. É possível fechar o popup e abri-lo de novo para acompanhar o mesmo trabalho. Dar foco a outra janela não interrompe a captura.

- **Finalizar aqui** guarda o trecho percorrido após completar a linha atual. É útil em feeds longos.
- **Cancelar captura** descarta o trabalho incompleto. Durante a rolagem ou a seleção, também é possível pressionar **Esc** na página.
- Ao terminar, o ScrollShot restaura os estilos e, por padrão, a posição original. Em caso de interrupção, tenta devolver a página ao ponto anterior mesmo com essa preferência desativada.
- Para guardar uma sequência de capturas sem abrir o editor, desative a abertura automática nas opções e mantenha o histórico ligado.

Clique com o botão direito no ícone para acessar outros modos.

| Comando | Uso |
|---|---|
| Capturar área visível | Fotografa a tela na posição atual. |
| Selecionar região | Arraste para delimitar a imagem. Somente os pixels do recorte são gravados. |
| Escolher painel rolável | Aponte e clique no painel desejado em páginas com várias áreas de rolagem. |
| Histórico de capturas | Abre as imagens guardadas sem iniciar outra captura. |
| Reabrir última captura | Retoma a captura mais recente com as edições salvas. |
| Opções de captura | Configura espera, temporizador, barras, posição, histórico e formato de exportação. |

Em `chrome://extensions/shortcuts`, personalize o atalho principal ou atribua atalhos para área visível, região e histórico.

## Histórico e privacidade

Capturas concluídas e imagens importadas ficam no IndexedDB do perfil. O histórico abre pelo menu do ícone, pelo editor ou pelas opções. Localize imagens por nome ou domínio, filtre por modo e período, ordene, alterne entre grade e lista, renomeie e marque favoritas. Clique na miniatura para reabrir, copiar ou exportar. A indicação de espaço soma o tamanho das imagens e miniaturas. A ocupação física do banco pode ser diferente.

A exclusão individual ou em lote remove as partes, as miniaturas e as edições locais dos itens selecionados. Arquivos já baixados e cópias independentes permanecem no computador. As opções de retenção automática de 7, 30 ou 90 dias exigem confirmação e preservam as favoritas. O padrão é guardar até a exclusão manual. A extensão verifica a retenção na inicialização do processo de fundo e ao ativar a preferência. Itens abertos ficam protegidos durante a verificação.

Com o histórico desligado, as novas imagens ficam temporárias e o editor abre ao concluir. **Exporte antes de fechar ou substituir uma imagem temporária.** Essa preferência preserva as capturas anteriores. Use **Limpar temporários** nas opções para remover resíduos de operações interrompidas.

A extensão guarda título, horário, modo, dimensões e, por padrão, apenas o domínio da página. Se você habilitar a gravação do endereço, também guarda o caminho, que pode conter dados pessoais. Parâmetros de consulta, fragmentos e caminhos de arquivos locais ficam de fora das novas capturas. Registros antigos podem conter URLs completas. Não há sincronização, telemetria ou envio das imagens a serviços externos.

| Permissão | Finalidade |
|---|---|
| `activeTab` | Usar temporariamente a aba autorizada pelo usuário. |
| `scripting` | Operar a seleção e a rolagem no documento autorizado. |
| `storage` | Guardar preferências, progresso e referência à última imagem. |
| `unlimitedStorage` | Guardar imagens grandes, limitado ao espaço disponível no disco. |
| `clipboardWrite` | Gravar o PNG na área de transferência quando solicitado. |
| `contextMenus` | Oferecer os comandos no menu do ícone. |

## Editar e exportar

- Desenhe, destaque, numere ou insira retângulos, elipses e setas. Com a ferramenta de seleção, mova, redimensione ou apague anotações com **Delete**.
- Para inserir ou corrigir um texto, escolha **Texto** e clique na imagem ou na anotação. **Enter** quebra a linha, **Ctrl + Enter** confirma e **Esc** cancela. Use a alça para mover.
- Para recortar, arraste a área a manter. Para baixar só uma região sem alterar o original, use a ferramenta de exportar área.
- **Ctrl + Z** desfaz. **Ctrl + Shift + Z** ou **Ctrl + Y** refaz. No macOS, use Command. Ajuste o zoom com o controle ou **Ctrl + roda do mouse** e mova a imagem com **Espaço + arraste**.
- **Ocultar** substitui a área selecionada por preto. A confirmação consolida as edições e elimina o histórico de desfazer da parte afetada. Verifique o resultado antes de compartilhar. Cópias anteriores e arquivos já exportados continuam contendo os pixels antigos.
- Importe PNG, JPEG ou WebP estático pelo botão, por arraste ou com **Ctrl + V**. O limite por arquivo é de 96 MiB, 96 milhões de pixels e 65.535 pixels por eixo. A leitura inicial de cabeçalhos usa até 4 MiB.
- As edições são salvas automaticamente. Se houver conflito entre abas, exporte a versão que deseja preservar antes de recarregar.
- **Copiar** envia a parte atual como PNG. Mantenha o editor em foco. **Exportar** baixa o formato escolhido. Ajuste a qualidade do JPEG, o papel A4 ou Carta e a orientação do PDF nas opções.

Cada parte comporta até 12.000 pixels por eixo e 48 milhões de pixels. As partes seguem por coluna, de cima para baixo. PNG e JPG geram arquivos numerados, sujeitos à autorização de múltiplos downloads do Chrome. O PDF reúne todas as partes em um documento com anotações rasterizadas.

## Limitações e recuperação

O Chrome protege páginas internas, a loja de extensões e certos visualizadores. Para `file://`, habilite o acesso a URLs de arquivo nos detalhes da extensão. Painéis em Shadow DOM aberto e iframes de mesma origem podem ser percorridos. Quadros de outra origem entram somente como aparecem na tela.

Páginas dinâmicas podem carregar conteúdo lentamente ou descartar linhas fora da área visível. A extensão aguarda os trechos em exibição e pode corrigir pontualmente blocos iniciais se uma conversa mudar durante a captura. O limite de crescimento de feeds é configurável em 8, 16 ou 32 expansões. Confira os trechos sinalizados. Para páginas lentas, aumente a espera nas opções. Conteúdo que exige cliques ou ainda está sendo gerado pode exigir outra captura.

Troca ou fechamento da aba, navegação, mudança de zoom e geometria incompatível podem interromper a operação. O trabalho incompleto é descartado. Em caso de queda abrupta, a limpeza é retomada na próxima ativação. Durante a rolagem, um temporizador de segurança restaura a página após 15 segundos sem comunicação. O limite de espera para selecionar uma região ou painel é de dois minutos.

## Licença

Código original sob licença ISC. Consulte `LICENSE` para os termos.
