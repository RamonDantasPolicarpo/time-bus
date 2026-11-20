# Roadmap Pós-MVP — Time Bus

Ideias e evoluções planejadas para depois da validação do MVP em uso real:

1. **Acompanhamento visual do ônibus no trajeto (App):**
   - Exibir uma **barra de progresso da rota** (ou mapa/timeline das paradas) mostrando em tempo real em que ponto do itinerário o ônibus está e o avanço dele até a **Parada** monitorada.
   - Aproveitar `stops` e `shape` já retornados por `/api/trip-details?v=2` junto com as coordenadas de `/api/vehicles`.

2. **Widgets e trajetos dinâmicos:**
   - Busca livre de qualquer **Linha**, **Sentido** e **Parada** do DF (via `/api/routes?project_hash=3c189` e `/api/trip-details?v=2`) para criar novos widgets sem depender de presets fixos no código.

3. **Refino de GPS em linhas circulares:**
   - Usar `heading` / projeção no `shape` para desambiguar veículos em sentidos opostos quando ida e volta compartilham o mesmo `tripId` (ex.: `0.053`, `355.2`).
