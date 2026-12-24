# Changelog

Todas as mudanças notáveis deste projeto estão documentadas aqui. O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o versionamento segue o [Semantic Versioning](https://semver.org/lang/pt-BR/).

## [0.6.3] - 2026-12-23

### Added
- Execução de blocos shell `sh`, `bash`, `zsh` e `shell` no terminal persistente da sessão pelo botão de play na barra do bloco, sem abrir aba nem roubar foco.
- Caixa de saída ao vivo abaixo do bloco com exit code, botão "Abrir terminal" e botão para copiar a saída.
- Detecção de espera por entrada do script, com toast e campo inline "Responder ao script" para responder sem abrir a aba.
- Alerta à sessão do agente ao fim do script: mensagem sintética com exit code e rabo da saída, com `resume: true`, para o agente reagir na hora.
- Toast de erro persistente com "Copiar erro": sessão, status, id do terminal, estado do snapshot e stack.
- Reabertura e foco da aba do terminal do script, com oferta de re-executar quando o pty não existe mais.

### Changed
- A aba do terminal não fecha mais ao fim do script: o pty entrega para um shell interativo e o exit code é lido de arquivo de estado, sem marcadores extras no terminal.
- O pty é redimensionado para 100x40 na criação, melhorando a quebra de linha da saída.
- O plugin passa a desenhar a própria barra de ações do bloco (play e copiar), pois registrar um CodeBlock esconde a barra nativa.

### Fixed
- Encerramento do script com a aba aberta não vira mais erro de snapshot; a caixa mostra o exit code.
- Execuções cuja aba nunca foi aberta são fechadas ao terminar; as que foram abertas mantêm a aba.
- Terminal morto sem exit code aparece como "interrompido", com orientação e opção de rodar de novo.
