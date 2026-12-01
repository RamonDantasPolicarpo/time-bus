# Pesquisa Técnica: Previsão de Chegada (ETA), Rastreamento GPS e Auditoria de Bugs do Time Bus

**Data:** 2026-12-01  
**Contexto:** Preparação de base técnica para reestruturação do backend, confiabilidade de rastreamento, sincronização e decisões de produto/UX do **Time Bus** (DF / SEMOB / Mobilibus).

---

## Parte 1 — Como os grandes apps resolvem ETA, GPS ruidoso e confiança

### 1. Google Maps (GTFS-RT + Timeline Units + ML)
Segundo a documentação técnica da Google Research e especificações GTFS/GTFS-RT:
- **Separação entre Grade (GTFS) e Tempo Real (GTFS-RT):** O horário programado estático serve como linha de base estrutural, mas em ambientes urbanos sujeitos a tráfego misto o Google Research observou que a grade estática sozinha contribui pouco para prever atrasos reais; o modelo dá peso muito maior à dinâmica viária atual e à velocidade recente dos trechos.
- **Arquitetura em Unidades de Linha do Tempo (*Timeline Units*):** O trajeto é quebrado em pequenos segmentos sequenciais (quadras ou trechos entre paradas). Cada segmento prevê seu tempo de travessia considerando velocidade do tráfego local, perfil histórico por faixa horária/dia da semana e características de ônibus (aceleração/desaceleração mais lenta, paradas frequentes e eventuais faixas exclusivas). O ETA total é a soma agregada desses segmentos futuros.
- **UX de confiança e atraso:**
  - Horário ao vivo é destacado em **verde** com indicação explícita de desvio (ex.: `"12 min (1 min late)"` / `"Delayed"`), enquanto horário puramente programado fica em cor neutra/preta com rótulo de programado.
  - Se um veículo perde o sinal de GPS ou ultrapassa a janela sem transmissão confiável, o ícone ao vivo é removido do mapa e a interface recua para a próxima viagem confiável em vez de manter um "ônibus fantasma" congelado.

*Referências consultadas:* Google Research (Bus Delay Prediction), GTFS / GTFS-RT Specs (`gtfs.org`).

---

### 2. Moovit (Fusão multicamada + Escala de Confiança de Sinal)
O Moovit combina quatro camadas de dados:
1. **Feed oficial (GTFS / GTFS-RT)** quando disponível;
2. **Telemetria crowdsourced** (GPS, velocidade e direção anônima de passageiros embarcados);
3. **Histórico de desempenho da linha** por horário e dia da semana (incluindo *dwell time* — tempo parado embarcando/desembarcando — e gargalos recorrentes);
4. **Grade estática** como último recurso.

**Diferencial importante de produto/UX no Moovit:**
- **Mapeamento explícito de qualidade/confiança do sinal:**
  - **Verde (Alta confiança):** GPS frequente e consistente.
  - **Amarelo (Confiança média):** Sinais menos frequentes; previsão complementada com histórico.
  - **Vermelho (Baixa confiança / Desvio):** Sinal esparso ou veículo fora da rota mapeada.
  - **Preto (Sem sinal ao vivo):** Grade estática ou ajuste histórico sem GPS.
- **Horários passados:** Viagens cuja janela já passou e não têm confirmação ao vivo são rebaixadas, esmaecidas ou removidas da fila principal de espera.

*Referências consultadas:* Moovit Engineering / Support (`moovit.com`, `moovitapp.com`).

---

### 3. Waze (Grafo de Segmentos + Decaimento Espacial/Temporal + Histórico em Buckets)
Embora focado em tráfego veicular geral, a engenharia de ETA do Waze traz dois conceitos diretamente aplicáveis ao Time Bus:
- **Time-bucketing histórico:** A semana é dividida em janelas curtas (ex.: blocos de 30 minutos por dia da semana, diferenciando dias úteis normais de fins de semana/feriados).
- **Decaimento da telemetria em tempo real (*Spatial/Temporal Decay*):**
  - O dado ao vivo (média móvel de ~5 min) tem peso máximo para os trechos **imediatos** à frente do veículo.
  - Quanto mais distante no tempo ou no espaço estiver um segmento futuro (ex.: daqui a 30–40 min), menor o peso da velocidade instantânea atual e maior o peso do perfil histórico esperado para aquele horário naquele trecho.
- **Map-matching (HMM):** Coordenadas GPS ruidosas não são ligadas em linha reta cega; são projetadas sobre os segmentos da via/rota para evitar "teleporte" para ruas paralelas.

*Referências consultadas:* Waze Engineering / Routing & ETA docs (`waze.com`).

---

### 4. Padrões de Engenharia para Trânsito em Tempo Real (GTFS-RT Best Practices, OneBusAway e Transit App)

#### A. Combate a "Ônibus Fantasmas" (*Ghost Buses*) e GPS Intermitente
1. **Regra de obsolescência (*Stale Timeout* — GTFS-RT Best Practices):**
   - Feeds devem ser consultados a cada ~30s, mas **cada entidade individual** deve ter sua própria idade verificada.
   - **> 90 segundos sem novo ping (`positionTime`):** o dado já é considerado obsoleto (*stale*).
   - **90s a 3 min (Período de graça / interpolação):** não descartar o ônibus imediatamente num túnel ou sombra de 4G! Mantém o veículo em estado degradado (ex.: sinal fraco / última posição conhecida) sem deixar o usuário achar que ele sumiu.
   - **> 3 a 5 min sem atualização:** descartar da camada "ao vivo" (ou rebaixar explicitamente para estimativa sem GPS). **Nunca** exibir um ping de 2 horas atrás como se fosse tempo real.
2. **Suavização de estado com Filtro de Kalman (ou filtro de velocidade/posição ao longo da rota):**
   - Em vez de suavizar só o *resultado final* em minutos (EMA no timestamp), o padrão de ITS (OneBusAway / pesquisas acadêmicas de previsão de ônibus) mantém um estado por veículo: **posição projetada ao longo da rota ($s$), velocidade estimada ($v$) e incerteza**.
   - Quando chega um ping plausível dentro da física do trajeto, o filtro corrige $s$ e $v$; quando um ping salta impossivelmente para frente/trás (ruído multipath ou GPS voltando de outra rua), ele é rejeitado ou amortecido.
3. **Histerese para evitar "pisca-pisca" de veículos:**
   - Exigir consistência mínima (ou período de graça de 2–3 ciclos) antes de fazer um veículo desaparecer ou trocar a ordem do próximo ônibus, evitando que 3 ônibus oscilando fiquem trocando de lugar na tela a cada 30 segundos.

#### B. Reconciliação de Viagem (*Trip Matching*) e Múltiplos Ônibus
1. **Hierarquia de pareamento entre GPS e Grade Programada:**
   - 1º: `trip_id` / `start_date` exatos.
   - 2º: `route_id` + `direction_id` + `start_time` (identifica qual partida da tabela aquele veículo está cumprindo, mesmo que esteja 35 minutos atrasado!).
   - 3º: Projeção espacial no traçado da linha + sequência de paradas.
   - Quando um veículo ao vivo é pareado a uma partida da grade (ex.: partida das `07:00` que está atrasada e só passa às `07:35`), **essa partida da tabela é substituída/absorvida pelo veículo ao vivo** — nunca exibida em duplicidade com um horário teórico próximo.
2. **Detecção explícita de Adiantamento vs. Atraso:**
   - Usuários toleram melhor um atraso informado com honestidade do que perder o ônibus porque ele passou **adiantado** (atraso negativo). Desvios negativos relevantes devem ter alerta visual claro.

#### C. UX de Sincronização, Horários Passados e Confiança
- **Frescor explícito e contagem viva:** Mostrar há quantos segundos/minutos o dado foi realmente atualizado (`"Atualizado há 20s"` vs `"14:32"`) e atualizar a contagem regressiva na tela enquanto o app estiver aberto, sem exigir clique manual.
- **Horários passados:**
  - Separação clara entre **viagem que passou na tabela teórica** (mas cujo ônibus atrasado ainda pode estar vindo!) e **viagem que realmente já passou pela parada** (confirmada por passagem de GPS ou janela segura expirada).

---

## Parte 2 — Catálogo Completo de Bugs e Problemas Encontrados no Backend e Sincronização Atuais

Abaixo estão todos os problemas verificados diretamente nos arquivos do repositório atual.

### Bug 1 — Ping de GPS congelado/velho é tratado como tempo real ativo ("Ônibus Fantasma")
- **Onde:** [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L369-L386) (`calcularIdadePingSegundos`) e [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L264-L266).
- **Comportamento atual:** `calcularIdadePingSegundos` calcula `(agoraMs - pingMs) / 1000L` e aplica `.coerceIn(0, 120)`.
- **Impacto:** Se um ônibus parou de transmitir há 40 minutos ou 3 horas (e a API da Mobilibus ainda retorna esse registro), o cálculo finge que o ping tem apenas `120s`, subtrai 2 min e exibe esse veículo como `FonteHorario.TEMPO_REAL` válido. Isso gera ônibus fantasmas e múltiplos veículos falsos na tela.

### Bug 2 — Desaparecimento e reaparecimento súbito de veículos ao cruzar curvas ou paradas posteriores
- **Onde:** [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L199-L206) (`resolverIndiceParada`) e [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L388-L406) (`encontrarParadaMaisProxima`).
- **Comportamento atual:**
  1. `resolverIndiceParada` confia cegamente em `veiculo.seq?.let { it - 1 }` se estiver em `0..targetIndex`. Quando a API oscila `seq` entre `null` e um valor (ou envia `seq` defasado), o índice do ônibus salta entre `seq - 1` e `encontrarParadaMaisProxima`.
  2. `encontrarParadaMaisProxima` procura a parada mais próxima entre **todas** as paradas da lista (`for (i in paradas.indices)`); se a mais próxima tiver `bestIdx > maxIndex` (mesmo que o ônibus esteja só contornando uma quadra ou em rua paralela próxima do trecho de retorno) ou `bestDist > 1500.0`, retorna `null` e **apaga** o veículo. No ping seguinte, volta a cair em `<= maxIndex` e reaparece "do nada".
  3. Não há verificação de direção/sentido (`heading`) nem memória de continuidade entre pings (filtro de estado / histerese).

### Bug 3 — Falha na colisão de `vehicleId` vazio
- **Onde:** [`TrajetoRepository.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/data/TrajetoRepository.kt#L92-L101), [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L61-L73) e [`MainActivity.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/ui/MainActivity.kt#L336-L338).
- **Comportamento atual:** `VehicleDto.toDomain()` converte `vehicleId ?: ""`.
- **Impacto:** Se a API omitir `vehicleId` para 2 veículos, ambos terão `vehicleId = ""`, colidindo no mapa `anterioresPorVeiculo` da suavização EMA e podendo colidir na `key` da lista Compose caso caiam no mesmo minuto.

### Bug 4 — Reconciliação quebrada entre GPS e Horário Programado (duplicatas e ordem confusa com atrasos/múltiplos ônibus)
- **Onde:** [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L76-L87).
- **Comportamento atual:**
  ```kotlin
  val restoProgramado = futurasProgramadas.filter {
      it.horarioEpochMs > primeiraReal.horarioEpochMs + 8 * 60_000L
  }
  ```
- **Impacto:**
  1. Só usa `emTempoReal.first()` para filtrar a grade! Se há **2 ou 3 ônibus com GPS**, o 2º e o 3º ônibus não filtram seus correspondentes da grade programada — gerando **viagens duplicadas** (um item GPS + um item Tabela representando o mesmo carro ou um carro intermediário fantasma) e fazendo `seguinte` apontar para um horário teórico que na prática já está representado por um GPS atrasado.
  2. Não faz *trip matching* real usando `veiculo.startTime`: uma partida da tabela (ex.: `07:00`) que está atrasada e foi assumida por um veículo GPS continua competindo ou sumindo conforme a hora da tabela, em vez de ser ligada diretamente àquele veículo.
  3. Se o GPS de um ônibus atrasado (cuja hora teórica na parada já passou) cair por 1 ciclo de rede, `futurasProgramadas` já escondeu aquela viagem porque `chegadaMs < agoraMs`, fazendo o app pular bruscamente para um ônibus 30–50 min à frente ("o sistema fica mandando pra frente e enganando a gente").

### Bug 5 — Trechos > 1.500m têm tempo de percurso ZERADO no cálculo cinemático
- **Onde:** [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L351-L355) (`estimarTrechoSegundos`).
- **Comportamento atual:** `if (straightDistMeters <= 1.0 || fullSpacingMeters > 1500.0) return 0.0`.
- **Impacto:** Qualquer trecho entre paradas com mais de 1,5 km (comum em vias expressas/rurais/EPTG/EPCT do DF) recebe **0 segundos** de estimativa cinemática, fazendo o algoritmo subestimar fortemente o `kinematicRemaining` e cair de volta no `tableRemaining` sintético (~40 km/h).

### Bug 6 — Distorção no atraso exibido (`atrasoMinutos`) por confiar no `offsetSeconds` sintético da API
- **Onde:** [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L269-L273) e [`EtaCalculatorTest.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/test/java/com/timebus/df/domain/EtaCalculatorTest.kt#L160-L164).
- **Comportamento atual:** Usa `veiculo.startTime + targetOffset` como referência do horário programado na parada, mas o `int` (`offsetSeconds`) da Mobilibus é sintético (assume ~40 km/h constantes sem paradas/semáforos), enquanto a operação real leva bem mais tempo. Além disso, `veiculo.delay` da API compara contra o mesmo cronograma sintético, fazendo ônibus normais parecerem constantemente muito atrasados em relação à tabela teórica.

### Bug 7 — Rastreio de viagem anterior (`inboundTripId`) só roda quando não há nenhum veículo na viagem atual
- **Onde:** [`TrajetoRepository.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/data/TrajetoRepository.kt#L32-L42).
- **Comportamento atual:** Só consulta `inboundTripId` se `veiculos.isEmpty()`.
- **Impacto:** Em linhas onde há um carro iniciando no terminal e outro chegando na viagem de ida, ou quando `veiculos` retorna um fantasma, o próximo veículo vindo da viagem anterior é ignorado. Além disso, o cálculo usa `inboundDetails` direto como se o último ponto da viagem de ida tivesse o mesmo `stopId` da parada inicial da volta (o que falha se os `stopId`s dos sentidos opostos forem diferentes).

### Bug 8 — EMA + Trava Monotônica sem proteção contra repetição do mesmo ping e sem lock de escrita
- **Onde:** [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L114-L143) e [`TrajetoRepository.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/data/TrajetoRepository.kt#L77-L88).
- **Comportamento atual:**
  1. Se o GPS não enviou novo ping entre duas consultas, `estabilizarPrevisao` ainda aplica EMA sobre a própria leitura anterior repetida.
  2. Quando `deltaEpochMs` ultrapassa `120_000L` (ex.: após a trava monotônica segurar 120s no semáforo e na leitura seguinte passar para +125s), o código muda bruscamente do ramo `minOf` para a EMA `0.65/0.35`, causando salto repentino.
  3. Não há `Mutex` por `trajetoId` em `TrajetoRepository`: se App e Widget (ou `BusUpdateWorker` + `recarregar`) atualizarem ao mesmo tempo, leem o mesmo `snap_*.json` antigo e sobrescrevem um ao outro.

### Bug 9 — "Horários passados" mostra apenas teoria de relógio, não passagens reais
- **Onde:** [`EtaCalculator.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/EtaCalculator.kt#L233) e [`MainActivity.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/ui/MainActivity.kt#L295-L297), [`L359-L395`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/ui/MainActivity.kt#L359-L395).
- **Comportamento atual:** `passou = chegadaMs < agoraMs` só compara o horário teórico da tabela com o relógio atual.
- **Impacto:** Um ônibus das `18:00` que está atrasado e só vai passar às `18:20` é movido para `"horários passados da tabela"` às `18:01`. E não existe nenhum registro/exibição de **qual ônibus realmente passou** na parada e a que horas passou.

### Bug 10 — Sincronização quebrada no App e frágil em Background (causa direta da falta de confiança)
- **Onde:** [`MainActivity.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/ui/MainActivity.kt#L123-L151), [`BusWidgetProvider.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/widget/BusWidgetProvider.kt#L62-L74), [`BusUpdateWorker.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/worker/BusUpdateWorker.kt#L47-L80).
- **Problemas encontrados:**
  1. **Zero auto-refresh com o app aberto:** `LaunchedEffect(selected.id)` em `MainActivity` só chama `recarregar(selected)` uma vez. Não há loop periódico enquanto a tela está visível.
  2. **Zero refresh ao voltar para o app (`ON_RESUME`):** `LifecycleEventObserver` em `MainActivity.kt` (L124-128) só re-verifica permissões de bateria/alarme, **não** recarrega o trajeto e **não** lê atualizações que o `BusUpdateWorker` possa ter salvo no cache.
  3. **Contagem regressiva estática na UI:** `val nowMs = System.currentTimeMillis()` dentro de `HeroCard` (L446) e `ArrivalRow` (L700) só reavalia quando há recomposição; sem ticker de segundo/minuto, `"em X min"` congela na tela.
  4. **Race condition ao trocar de trajeto ou clicar "Atualizar":** `recarregar` (L134-145) não cancela a coroutine anterior, permitindo que uma resposta lenta antiga sobrescreva o trajeto recém-selecionado. Além disso, com `modoRapido = true`, dispara `BusUpdateWorker.enqueueImmediate` em paralelo com `repo.atualizarTrajeto`, duplicando requisições e disputando escrita no cache.
  5. **Risco de morte do `goAsync()` no Widget:** `BusWidgetProvider.runDirectRefresh` usa `goAsync()` (limite rígido de ~10s no Android) para atualizar todos os trajetos configurados. Se a rede demorar (>10s), o sistema mata o broadcast antes de `scheduleNextAlarm` executar, quebrando o ciclo automático do widget até o `WorkManager` de 15 min (que pode sofrer atraso do Doze mode).
  6. **Pausa da madrugada sem alarme de retomada:** Entre `00:30` e `04:30`, `BusUpdateWorker.refreshAllWidgetsNow` (L77-79) simplesmente não agenda nenhum `AlarmManager`, dependendo exclusivamente do `PeriodicWorkRequest` de 15 min para acordar de manhã.
  7. **Feriados ignorados na grade:** `calcularHorariosProgramados` (L214) só olha o dia da semana (`hoje.dayOfWeek`), exibindo grade de dia útil em feriados no DF.

### Bug 11 — Sem persistência histórica própria e dependência de `PresetTrajetos` hardcoded
- **Onde:** [`Models.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/domain/Models.kt#L89-L144) e [`TrajetoCache.kt`](file:///C:/Users/ramon/OneDrive/Documentos/GitHub/time-bus/app/src/main/java/com/timebus/df/data/TrajetoCache.kt).
- **Comportamento atual:** Só guarda o último snapshot (`snap_<id>.json`), sem histórico de passagens reais observadas na parada nem tempos reais de percurso por faixa horária.
- **Sobre extrair dados do Moovit:** O Moovit não disponibiliza API pública aberta de dados históricos/crowdsourced para terceiros (é plataforma proprietária fechada). Porém, observando o próprio feed da Mobilibus ao longo dos dias (ou via coleta leve em backend próprio + armazenamento local), o Time Bus pode construir seu **próprio histórico real** de passagens e tempos por faixa horária no DF.
