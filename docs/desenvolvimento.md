# Desenvolvimento e distribuição

O ScrollShot usa Manifest V3 e não requer compilação para rodar no Chrome. O desenvolvimento requer Node.js 20 ou superior. O fluxo de distribuição usa Node.js 24 e o Chromium completo do Playwright.

## Testar localmente

```powershell
npm ci --ignore-scripts
npx playwright install chromium
npm run check
npm test
```

A suíte usa perfis descartáveis e páginas controladas. Para escolher um Chromium compatível, defina `CHROMIUM_PATH`. A variável `EXTENSION_DIR` aponta os testes de navegador para uma extensão extraída. `npm run benchmark` mede o tempo até a primeira foto, a montagem, a abertura, o desfazer e o PDF. A amostragem de memória está disponível no Windows. Arquivos de teste ficam em `test-results/`.

## Gerar os arquivos

```powershell
npm run assets
```

| Arquivo em `dist/` | Finalidade |
|---|---|
| `ScrollShot.zip` | Extensão pronta para extrair e carregar no Chrome, com o guia de uso. |
| `ScrollShot.zip.sha256` | Soma de verificação do ZIP. |
| `ScrollShot.png` | Print do editor com marcações reais. |
| `Historico.png` | Print da tela de histórico. |

`npm run package` gera apenas o ZIP e a soma de verificação. O empacotador usa uma lista explícita de arquivos e inclui [o guia](guia.md) como `README.md` dentro do ZIP. Os scripts, os testes e os prints ficam fora da extensão.

Para atualizar o print exibido no GitHub, execute `npm run assets -- --readme`, confira `docs/assets/scrollshot.png` e versione essa imagem. O script abre um perfil vazio, serve `tools/demo.html` em memória, aciona a extensão, edita a captura e reabre o resultado. O processo não usa o histórico pessoal do navegador.

## Publicar uma versão

1. Atualize a mesma versão numérica, como `2.0.1`, em `manifest.json`, `package.json` e `package-lock.json` (raiz e pacote principal).
2. Confira os testes e os arquivos gerados antes de levar a mudança à `main`.
3. Acompanhe [Distribuir ScrollShot](../.github/workflows/release.yml) na aba **Actions**. O fluxo também aceita execução manual na `main`.
4. Confira o [download direto da última versão](https://github.com/lippelima5/ScrollShot/releases/latest/download/ScrollShot.zip) e a instalação a partir do ZIP publicado.

A cada atualização da `main`, o GitHub Actions gera os arquivos, extrai o ZIP e executa a suíte contra a pasta extraída. Se as verificações passarem, o segundo job confere a integridade e publica a Release com o prefixo `v` no commit testado. A permissão de escrita fica restrita à publicação com o token automático do GitHub.

Uma Release existente é preservada. Se a tag já existir sem uma Release disponível, confira a tag e eventuais rascunhos antes de publicar. Se a `main` já tiver avançado, a execução antiga não publica. O download direto requer uma Release publicada com o arquivo chamado exatamente `ScrollShot.zip`. Para baixar sem autenticação, o repositório precisa estar público.
