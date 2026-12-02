# VehicleFlow QA API — Backend e simulador veicular

> MVP local implementado — 2 de dezembro de 2026.
> Somente localhost; dados em memória; sem commit ou push.

## Executar a versão local

Requisito: Node.js 24+ e npm.

```powershell
npm ci
Copy-Item .env.example .env # somente se ainda não houver .env
npm run dev
```

O script inicia primeiro o simulador (http://127.0.0.1:3002) e depois a API (http://127.0.0.1:3001). Usar Ctrl+C para encerrar ambos. O .env local já foi preparado nesta implementação. Por padrão, sem .env, os controles de demonstração ficam desabilitados; o exemplo os habilita explicitamente com ENABLE_DEMO_CONTROLS=true.

Também é possível usar npm run dev:simulator e npm run dev:api em terminais separados, nessa ordem. Esses dois comandos acompanham alterações nos arquivos; o comando conjunto npm run dev exige reinício após alterações no código.

### Verificações

```powershell
npm run typecheck
npm test
npm run build
npm run format
npm run format:check
```

Os testes de domínio usam relógio controlado. Os testes de integração abrem Express e simulador em portas de loopback alocadas automaticamente e fecham ambos ao final. Os testes de navegador ficam no repositório da interface.

### Stack e estado da implementação

Express 5 + Zod, conforme escolha do projeto. Helmet aplica cabeçalhos de proteção, o corpo JSON é limitado a 16 KB, origens diferentes de WEB_ORIGIN são rejeitadas e todas as entradas de comandos/cenários/resultados têm schemas estritos. Isso não substitui autenticação: uso exclusivo em localhost com dados fictícios.

API e simulador são processos separados por HTTP. SSE conecta a API à interface. Domínio, contratos, configuração e adaptadores estão separados em src/domain/, src/contracts.ts, src/config.ts, src/http.ts, src/api/ e src/simulator/. O armazenamento em memória e a política sem fila offline estão implementados. Reiniciar a API também reseta o simulador para alinhar as gerações; não há persistência ou recuperação de sessão após reinício.

Injeção de falhas, dois atrasos independentes, counters, reset e rastreamento por commandId implementados. Até 100 comandos são projetados no snapshot; o histórico interno da sessão fica em memória até reset. Não há garantia de disponibilidade após queda de um processo: reiniciar o conjunto e resetar antes de nova demonstração. A conectividade apresentada representa o cenário configurado do simulador, não um monitor de saúde contínuo do processo.

Prettier 3.10.1 fixado em versão exata, configuração explícita (aspas simples em JS/TS e JSX, indentação de 2 espaços, largura preferida de 80 colunas, ponto e vírgula, vírgulas finais e LF), scripts de escrita/verificação e exclusão dos artefatos gerados. Referência: https://prettier.io/docs/install. Os contratos abaixo documentam esta primeira versão; diretórios mais granulares permanecem como referência de evolução.

## Objetivo e responsabilidades

Fornecer o backend e um simulador veicular de software para demonstrar validação E2E de comandos distribuídos. A API recebe pedidos de travamento/destravamento, aplica regras, acompanha resultados e fornece eventos rastreáveis.

A interface e os testes de navegador ficam em [vehicleflow-qa](https://github.com/PSjoon/vehicleflow-qa). Seu README contém a referência funcional e as regras de negócio RN-01 a RN-14. Este documento descreve como garanti-las no servidor; os dois documentos devem evoluir juntos.

## Componentes e fluxo

```text
Interface → API → Simulador de software
              ← resultado do comando
Interface ← SSE: snapshot e atualizações de estado na API
```

API e simulador serão processos separados. A comunicação entre eles usa HTTP nesta versão. SSE está definido exclusivamente para API → interface; a interface cria comandos por HTTP. A API não assume sucesso pelo aceite do simulador: precisa receber confirmação de execução válida.

- **API:** valida entradas, controla idempotência, estados, prazo e histórico.
- **Simulador:** representa conexão e portas do veículo, executa a ação ou produz a falha configurada.
- **Testes:** verificam regras de domínio, contratos HTTP e integração entre os processos.
- **Interface:** exibe dados retornados pela API; não é autoridade para estados ou prazos.

## Stack e estrutura propostas

Node.js + TypeScript + Express e Zod. Estado em memória para reduzir o escopo inicial; reiniciar o processo limpa os dados. Essa escolha está implementada no MVP. Sem integração real com veículo ou serviço cloud.

```text
src/
  api/
    server.ts           # Inicialização e configuração
    app.ts              # Composição das rotas
    routes/             # Veículos, comandos e eventos
  domain/               # Regras, estados e validações de negócio
  application/          # Casos de uso e coordenação do fluxo
  infrastructure/
    repositories/       # Armazenamento em memória
    simulator/          # Cliente HTTP do simulador
    logging/            # Logs estruturados e correlação
  simulator/
    server.ts           # Processo independente
    vehicle.ts          # Estado e execução simulada
    scenarios.ts        # Normal, offline, atraso e falha
  contracts/            # Schemas de entrada e saída
  config/
tests/
  unit/                 # Regras e transições com relógio controlado
  integration/          # Rotas, idempotência e comunicação HTTP
  fixtures/             # Massa e preparação isoladas
# Pipelines remotos ficam fora da estrutura do MVP local.
```

Estrutura ilustrativa. O transporte não deve contaminar as regras de domínio. Um relógio substituível permite testar expiração sem aguardar segundos reais em testes unitários.

## Modelo mínimo de dados

| Entidade                  | Campos propostos                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Veículo                   | id, name, connectionStatus, knownDoorState, lastConfirmedAt                                                  |
| Comando                   | id, vehicleId, action, status, idempotencyKey, createdAt, expiresAt, completedAt, failureCode                |
| Evento                    | id, commandId, vehicleId, type, occurredAt, details                                                          |
| Configuração do simulador | mode, executionDelayMs, resultDelayMs, scenarioVersion, receivedCount, executionAttemptCount, executionCount |

Ações: LOCK e UNLOCK. Portas: LOCKED, UNLOCKED ou UNKNOWN. Conexão: ONLINE ou OFFLINE.

A API mantém o último estado conhecido. O simulador mantém seu próprio estado de portas; ter estados separados permite detectar divergências em testes. Estado interno do simulador só fica disponível em endpoints de suporte da demonstração/testes.

## Máquina de estados e regras no servidor

```text
PENDING → CONFIRMED
        → FAILED
        → EXPIRED
```

- Validação de veículo e ação ocorre antes de criar o comando.
- Criação e reserva do comando pendente devem ser atômicas por veículo.
- Proposta de prazo: 5.000 ms após a criação, medidos pela API.
- Resultado recebido em ou após expiresAt é tardio e não confirma o comando.
- Verificar idempotência antes de recusar outro comando pendente: repetir o pedido original deve retornar o comando existente.
- Mesma chave e mesmo conteúdo retornam o mesmo commandId, inclusive após conclusão. Conteúdo diferente retorna conflito.
- Nova chave com ação já satisfeita pelo estado conhecido retorna 409 (DOOR_ALREADY_IN_STATE), sem criar comando, reservar chave ou acionar o simulador. A verificação ocorre após idempotência e concorrência; a chave original ainda retorna seu recurso com 200.
- Apenas um comando pendente por veículo; nova chave enquanto houver pendência retorna conflito.
- Veículo offline rejeita novos comandos com 409 (VEHICLE_OFFLINE). Entregas anteriores ainda não executadas são canceladas e expiram na API; nenhuma fila é retomada ao reconectar.
- Falha explícita do simulador dentro do prazo produz FAILED.
- Confirmação válida produz CONFIRMED e atualiza portas e lastConfirmedAt.
- Confirmação deve corresponder ao commandId, veículo e ação esperada.
- Resultados duplicados, desconhecidos, incompatíveis ou tardios não alteram estado e geram registro diagnóstico.
- Falha HTTP ao enviar ao simulador não comprova que ele deixou de executar. Não reenviar automaticamente sem garantia de deduplicação; manter pendência até confirmação válida ou expiração.
- O simulador também deduplica por commandId para não repetir uma execução recebida duas vezes.
- IA não participa de cálculos, transições ou decisão de sucesso/falha.

Garantias em memória valem apenas durante a vida dos processos. Persistência e retomada após reinício são evoluções futuras.

## Contrato HTTP público proposto

Prefixo /api. Identificadores e datas retornados pelo backend; datas em ISO 8601 UTC.

| Método | Rota                              | Finalidade / resultado                                       |
| ------ | --------------------------------- | ------------------------------------------------------------ |
| GET    | /health                           | Disponibilidade do processo da API                           |
| GET    | /ready                            | Prontidão para a demonstração, incluindo simulador acessível |
| GET    | /api/vehicles                     | Listar veículos                                              |
| GET    | /api/vehicles/:vehicleId          | Estado conhecido e conexão                                   |
| GET    | /api/vehicles/:vehicleId/stream   | Conexão SSE com snapshot inicial e atualizações              |
| POST   | /api/vehicles/:vehicleId/commands | Criar pedido com action e cabeçalho Idempotency-Key          |
| GET    | /api/commands/:commandId          | Estado, horários e motivo de falha                           |
| GET    | /api/vehicles/:vehicleId/commands | Histórico do veículo, com limite explícito                   |
| GET    | /api/commands/:commandId/events   | Eventos correlacionados                                      |

Pedido de comando:

```json
{ "action": "LOCK" }
```

Resposta resumida de criação (202):

```json
{
  "id": "command-id",
  "vehicleId": "vehicle-01",
  "action": "LOCK",
  "status": "PENDING",
  "createdAt": "2026-12-02T12:00:00.000Z",
  "expiresAt": "2026-12-02T12:00:05.000Z"
}
```

Repetição idempotente retorna 200 com o recurso existente e sem efeitos adicionais. Consultas retornam 200; entrada inválida, 400; recurso inexistente, 404; conflito de chave ou comando concorrente, 409; falha inesperada, 500 sem detalhes internos.

FAILED e EXPIRED são resultados de negócio consultáveis com HTTP 200, não erros HTTP da consulta. Erros usam formato consistente: code, message e requestId.

## Contrato SSE definido para a interface

GET /api/vehicles/:vehicleId/stream mantém uma resposta HTTP aberta com Content-Type text/event-stream. Validar o veículo antes de abrir o stream (404 quando inexistente). Comandos continuam sendo criados pelo POST já descrito; não são enviados pelo SSE.

| Evento         | Conteúdo / finalidade                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------- |
| state.snapshot | Projeção consistente inicial: vehicle, commands e histórico limitado de 100 comandos, incluindo o pendente se houver |
| state.updated  | Mesma projeção completa após criação, conclusão, expiração ou mudança de conexão do veículo                          |

Cada evento inclui streamEpoch, revision e occurredAt. A projeção contém commandId nos comandos e estados conhecidos da API; não expõe estado interno do simulador nem chaves de idempotência. A consulta detalhada aos eventos de auditoria continua disponível por HTTP.

Regras de entrega:

- Registrar a assinatura e capturar o snapshot de forma coordenada, sem janela de perda de atualização. Serializar as mensagens em ordem para cada conexão.
- Incrementar revision a cada alteração da projeção; usar nova streamEpoch a cada reset ou reinício. Comandos e eventos de auditoria mantêm sua correlação própria.
- Ao reconectar, sempre enviar um novo snapshot. No MVP não há replay por Last-Event-ID nem garantia de entrega de cada evento intermediário; a garantia pretendida é recuperar o estado atual. Auditoria completa é consultada separadamente enquanto existir em memória.
- Publicar somente depois de aplicar a mudança no domínio. Uma falha no envio SSE não desfaz a operação nem altera seu resultado.
- Enviar comentário heartbeat em intervalo configurável (proposta: 15 segundos), sem modificar revision. Desabilitar cache e buffering do stream; liberar listeners e timers ao fechar a conexão.
- Limitar buffers de escrita por cliente e encerrar conexões lentas quando ultrapassarem o limite; o cliente reconecta e recebe snapshot atualizado.
- Aplicar a origem permitida também ao stream. Não incluir credenciais ou segredos no payload.
- Se o reset ocorrer com stream aberto, enviar state.snapshot da nova geração. Tarefas anteriores devem continuar invalidadas pelas regras de reset.
- O prazo e a expiração dos comandos são processados no backend mesmo sem clientes SSE conectados.

Testes de integração previstos: headers e framing SSE, snapshot inicial, ordem/revisão, atualizações de sucesso/falha/expiração, reconexão com snapshot atual, reset de geração, limpeza de recursos e cliente lento. Testes de navegador validam a atualização da tela e distinguem queda do SSE de veículo offline.

## Contrato interno e controles de demonstração

| Processo  | Rota proposta                          | Finalidade                                             |
| --------- | -------------------------------------- | ------------------------------------------------------ |
| Simulador | GET /health                            | Verificar processo                                     |
| Simulador | POST /internal/commands                | Receber commandId, vehicleId, action e expiresAt       |
| API       | POST /internal/simulator/results       | Receber confirmação ou falha correlacionada            |
| Simulador | GET /internal/vehicles/:vehicleId      | Inspecionar estado real simulado para testes           |
| API       | PUT /demo/vehicles/:vehicleId/scenario | Configurar modo normal, offline, atraso ou falha       |
| API       | POST /demo/reset                       | Restaurar API e simulador para massa inicial conhecida |

Aceite interno também não comprova execução. O simulador verifica prazo antes de executar e não guarda comandos offline para executar na reconexão. Entrega de resultado pode ser atrasada para testar eventos tardios.

Modo normal confirma após pequeno atraso configurável; modo delay separa executionDelayMs de resultDelayMs; modo failure devolve erro explícito; modo offline não executa nem confirma. executionCount registra execuções bem-sucedidas e permite comprovar ausência de execução duplicada.

Endpoints internos e de demonstração são exclusivos de localhost e precisam de configuração explícita. O reset deve limpar comandos, chaves, eventos e tarefas agendadas dos dois processos, impedindo que callbacks de um cenário anterior afetem o seguinte. Falha parcial no reset deve falhar a preparação do teste.

## Injeção de falhas para testes negativos

Os controles locais são parte da infraestrutura de testes, com contrato explícito e resultados reproduzíveis. A matriz NEG-01 a NEG-08 do README da interface é a referência de aceitação. Não alterar o resultado do domínio artificialmente para fazer um teste passar: provocar a falha no simulador ou no canal correspondente e observar as regras reais.

| Controle proposto                    | Efeito e confirmação necessária                                                                                                                                                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| mode: offline                        | Simulador não executa nem confirma; API publica conexão OFFLINE. Reconexão não deve executar comandos recebidos durante a indisponibilidade.                                                                           |
| mode: failure                        | Retornar falha de execução com código estável SIMULATED_EXECUTION_FAILURE, antes do prazo e sem alterar portas.                                                                                                        |
| executionDelayMs                     | Atrasar a execução; verificar expiresAt antes de alterar portas. Se vencido, não executar.                                                                                                                             |
| resultDelayMs                        | Atrasar apenas a entrega do resultado, após a execução. Permite comprovar tratamento de confirmação tardia e possível divergência entre estado simulado e conhecido.                                                   |
| Interrupção SSE por cliente de teste | Suspender reconexão desse cliente e encerrar seu stream; ao liberar, enviar snapshot atual. Não derrubar HTTP, o simulador ou outros clientes. Pode ser implementado no harness/proxy de testes, sem rota de produção. |
| Reset coordenado                     | Invalidar tarefas anteriores nos dois processos, limpar contadores e dados, trocar streamEpoch e publicar snapshot da nova geração.                                                                                    |

Detalhamento do contrato PUT /demo/vehicles/:vehicleId/scenario: receber mode (normal, offline, delay ou failure), executionDelayMs e resultDelayMs. Validar atrasos como inteiros não negativos com teto proposto de 30.000 ms. Rejeitar valores inválidos com 400 sem alterar a configuração anterior. Os dois atrasos substituem o campo ambíguo responseDelayMs da proposta inicial.

Retornar 200 apenas após aplicar o cenário no veículo. A configuração passa a ser autoridade do simulador e é publicada no snapshot SSE. O comando guarda a versão de criação para auditoria, mas a execução revalida a condição atual. Mudanças de atraso reagendam tarefas não executadas; falha impede sua execução; offline cancela entregas pendentes e confirmações ainda não enviadas. Uma execução já concluída não é desfeita.

Proposta de inspeção GET /demo/vehicles/:vehicleId/scenario: expor configuração efetiva, scenarioVersion e contadores para a preparação/verificação dos testes locais. Distinguir receivedCount, executionAttemptCount e executionCount (execuções bem-sucedidas que aplicaram a ação). Duplicatas não iniciam outra tentativa; failure pode ter tentativa sem execução bem-sucedida; offline não tem execução. O reset zera os contadores.

Registrar scenarioVersion e geração nas evidências; callback de tarefa de geração antiga é descartado antes de alterar qualquer estado. Testes de expiração unitários usam relógio controlado; testes entre processos usam eventos/barreiras e prazos limitados. Um teste negativo passa ao confirmar o tratamento esperado; cenário mal preparado deve falhar com diagnóstico, sem ser confundido com comportamento correto do produto.

Esses controles estão implementados; interrupção SSE é oferecida pelo harness E2E. Endpoints de suporte permanecem restritos à execução local com ENABLE_DEMO_CONTROLS explícito.

## Logs e evidências

Registrar eventos estruturados, por exemplo: COMMAND_CREATED, COMMAND_DISPATCHED, VEHICLE_EXECUTED, COMMAND_CONFIRMED, COMMAND_FAILED, COMMAND_EXPIRED e RESULT_IGNORED.

Incluir requestId quando aplicável, commandId, vehicleId, timestamp, etapa e motivo. Não registrar tokens, cookies ou segredos. Evidências de teste devem permitir seguir um comando entre API e simulador.

## Estratégia de testes locais

- **Unitários:** transições, limite exato do prazo, idempotência, conflito, confirmação incompatível e estado das portas.
- **Integração:** contratos HTTP, comunicação com simulador, expiração, duplicidade e falhas de transporte.
- **E2E:** ficam no repositório da interface e verificam o fluxo completo com serviços reais locais.
- Isolar instâncias ou executar cenários de um veículo sequencialmente.
- Controlar relógio em testes unitários e usar espera por condição nos testes entre processos.
- Scripts locais propostos: instalar dependências, checar tipos, executar testes, gerar build e salvar relatórios/logs de falha no disco local.
- Falhas retornam código de saída diferente de zero nos scripts locais. Não usar sucesso parcial para esconder testes quebrados.
- Registrar as revisões locais da API e da interface usadas na execução E2E.

## Infraestrutura definida: somente localhost

O MVP executará inteiramente na máquina do desenvolvedor: interface em http://127.0.0.1:5173, API em http://127.0.0.1:3001 e simulador em http://127.0.0.1:3002. Usar 127.0.0.1 de forma consistente nos scripts, URLs e WEB_ORIGIN; os processos devem escutar apenas no loopback.

Inicialização, build, testes e geração de relatórios são feitos pelos scripts locais documentados acima. SSE funciona nessa arquitetura sem serviço externo. Evidências ficam no disco local; dados em memória são reinicializados ao encerrar os processos.

Não fazem parte da entrega atual: deploy, serviços cloud, Docker, GitHub Actions ou qualquer pipeline remoto. Essas integrações ficam como evoluções futuras. A execução da demonstração não exige serviços pagos ou chamadas externas; a preparação inicial ainda pode exigir internet para instalar dependências.

## Configuração prevista

| Variável              | Valor / finalidade proposta                  |
| --------------------- | -------------------------------------------- |
| HOST                  | 127.0.0.1                                    |
| API_PORT              | 3001                                         |
| SIMULATOR_PORT        | 3002                                         |
| SIMULATOR_BASE_URL    | http://127.0.0.1:3002                        |
| API_INTERNAL_BASE_URL | http://127.0.0.1:3001, callback do simulador |
| WEB_ORIGIN            | http://127.0.0.1:5173                        |
| COMMAND_TIMEOUT_MS    | 5000                                         |
| ENABLE_DEMO_CONTROLS  | Habilitação explícita dos controles locais   |

CORS não substitui autenticação. As rotas internas e de demonstração não devem ser expostas em rede. Segredos futuros ficam fora do Git; .env.example deve conter apenas exemplos. Comandos executáveis e requisito Node.js 24+ estão documentados no início deste README.

## Fora do escopo e decisões em aberto

Fora do MVP: controle de veículo físico, mobile/Appium, deploy cloud, IAM de produção, persistência, MQTT, Kafka, telemetria contínua e integrações com gestão de testes.

Decisões implementadas: armazenamento em memória, prazo padrão de 5 segundos, política offline sem fila e proibição de concorrência por veículo. Os contratos podem evoluir após revisão. Evoluções futuras podem incluir Docker, persistência, reconciliação de estado, autenticação e análise assistida por IA das evidências. SSE para interface já está definido; HTTP está implementado entre API e simulador; WebSocket é evolução futura.

## Contrato de resposta e padrão AAA

Todas as respostas JSON de sucesso da API e do simulador contêm message não vazia e os dados em data, inclusive listagens e health checks:

```json
{ "message": "OK", "data": { "status": "ok" } }
```

Erros preservam message descritiva, code e requestId. Mensagens SSE de estado também contêm message: "OK", mantendo os campos de snapshot na raiz. Heartbeats SSE são comentários de protocolo, não respostas JSON. HTTP 202 significa apenas aceite do pedido, não confirmação de execução.

Os consumidores desembrulham data no cliente HTTP. Os exemplos de recurso anteriores representam o conteúdo desse campo. A suíte segue o padrão [AAA](tests/README.md), com setup e evidências separados das verificações de negócio.

## Espaçamento automático no Prettier

O plugin @luzixu/prettier-plugin-block-padding (versão exata 0.0.26) está registrado em .prettierrc.json. Ele aplica uma linha em branco ao redor de blocos e expressões multilinha (incluindo funções e schemas Zod) e entre membros de classe. A regra roda pelo próprio npm run format e pela extensão Prettier ao salvar; não há inserção manual ou ESLint. Aspas simples e indentação de 2 espaços permanecem.

## Cenário como condição real do veículo

Aplicar um cenário não trava ou destrava portas. O controle altera o estado do simulador: offline bloqueia novos pedidos (409 VEHICLE_OFFLINE), failure faz a tentativa falhar sem mover portas e delay atrasa execução/resultado. Normal restaura a disponibilidade sem enviar comandos automaticamente.

O simulador usa sua configuração efetiva, não aceita cenário dentro do payload de comando e revalida trabalhos pendentes. O snapshot SSE inclui scenario, sincronizando carro, indicador e controles em todas as abas. Se o veículo ficar offline depois de executar, uma confirmação ainda não enviada é descartada e o comando pode expirar com estado físico incerto; a execução física nunca é desfeita artificialmente.
