# Roadmap — Time Bus

## Concluído (MVP + Pacote 1)
- **Previsão multicritério + estabilidade:** Cálculo urbano por distância viária, hierarquia de via, paradas, semáforos e `delay` ao vivo em `EtaCalculator.kt`, com filtro EMA + trava monotônica e rastreio de viagem anterior (`inboundTripId`) para paradas iniciais.
- **Widgets (`4×2`, `2×2`, `1×2`):** XML `RemoteViews` nativo em minutos (`TextView`), tema claro/escuro explícito, escala semântica de proximidade e atualização direta via `goAsync()` + `setExactAndAllowWhileIdle` (Modo Rápido 30s por 15 min / Standby 4 min, com pausa na madrugada `00:30–04:30`).
- **App Jetpack Compose:** Seletor horizontal dos 4 trajetos fixos, `HeroCard` com atraso real e barra de progresso + timeline expansível das paradas restantes, e separação clara entre veículos GPS e grade teórica SEMOB.

## Próximos Passos (Pacote 2 — Pós-MVP)
1. **Adicionar qualquer Linha, Sentido e Parada + Mapa (MapLibre Native):**
   - Fluxo: **Linha** (`/api/routes?project_hash=3c189`) → **Sentido** (`/api/timetable?v=2`) → **Mapa MapLibre** (tiles gratuitos claro/escuro sem API key) exibindo o traçado (`shape`) e paradas da linha, destacando a parada mais próxima do GPS do usuário.
   - Salvar trajetos dinamicamente sem depender dos presets fixos (`PresetTrajetos`).
2. **Apelido de Parada:**
   - Campo para o usuário dar nomes curtos/populares às paradas (termo já definido em [GLOSSARY.md](./GLOSSARY.md)).
3. **Aprendizado contínuo / Histórico real (Fase futura):**
   - Avaliar backend leve (ex.: Cloudflare Worker + D1, Turso ou Supabase) para registrar passagens reais com GPS ao longo dos dias e compartilhar apelidos de paradas entre aparelhos.
4. **Refino de feedback em uso real:**
   - Ajustar pesos de velocidade/margem de segurança em `EtaCalculator.kt` após validação diária da namorada nos horários de pico.
