# Time Bus

Aplicativo Android nativo para acompanhamento de horários e previsões de chegada de ônibus do Distrito Federal (**SEMOB / DF no Ponto**), com foco em widgets leves na tela inicial.

## Funcionalidades

- **Previsão multicritério (ETA):** Cálculo urbano considerando distância viária, hierarquia de via, paradas, semáforos e `delay` ao vivo (`EtaCalculator.kt`), com filtro EMA, trava monotônica e rastreio de viagem anterior (`inboundTripId`) para paradas iniciais.
- **Widgets nativos (`4×2`, `2×2`, `1×2`):** Construídos com XML `RemoteViews`, tema claro/escuro explícito, escala semântica de proximidade e atualização via `goAsync()` + `setExactAndAllowWhileIdle` (Modo Rápido de 30s por 15 min / Standby de 4 min, com pausa na madrugada `00:30–04:30`).
- **App em Jetpack Compose:** Seletor horizontal de trajetos, card principal com atraso real e barra de progresso, timeline expansível das paradas restantes e separação entre veículos com GPS em tempo real e grade horária teórica da SEMOB.

## Stack

- **Linguagem:** Kotlin (JVM 17)
- **UI do App:** Jetpack Compose + Material 3
- **Widgets:** XML `RemoteViews`
- **Background & Rede:** WorkManager, AlarmManager, Kotlinx Coroutines & Kotlinx Serialization
- **SDK:** `minSdk 26` / `targetSdk 35` / `compileSdk 36`

## Documentação

- [GLOSSARY.md](./GLOSSARY.md) — Vocabulário de domínio do projeto
- [docs/ROADMAP.md](./docs/ROADMAP.md) — O que já foi concluído e próximos passos
- [docs/adr/0001-xml-remoteviews-for-widget.md](./docs/adr/0001-xml-remoteviews-for-widget.md) — Decisão arquitetural sobre `RemoteViews` em XML
