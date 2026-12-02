# Contrato HTTP — Time Bus Backend (`/v1`)

Todas as rotas `/v1/*` exigem o header `X-App-Key` com valor igual ao segredo `APP_KEY` configurado no Worker. Ausência ou divergência retorna `401 Unauthorized` com `{ "error": "..." }`.

## `GET /v1/estado`

- **Query opcional:** `trajetoId=<id>`
  - Com `trajetoId`: retorna `200 OK` com `EstadoTrajetoDto` (ou `404` se inexistente/inativo).
  - Sem `trajetoId`: retorna `200 OK` com `{ "trajetos": EstadoTrajetoDto[], "atualizadoEmMs": number }`.
- **Refresh sob demanda:** se o snapshot do trajeto não existir ou tiver mais de **20 segundos** (`coletado_em_ms`), o backend dispara coleta na Mobilibus antes de responder (respeitando o fallback para o último snapshot caso a Mobilibus falhe).

### `EstadoTrajetoDto`

```json
{
  "trajeto": {
    "id": "0053_helio_prates",
    "linha": "0.053",
    "sentido": "Samambaia Sul (via Hélio Prates)",
    "paradaNome": "Av. Hélio Prates - QNG 1 (CFAP/PMDF)",
    "paradaCurta": "Hélio Prates • CFAP",
    "apelidoParada": null,
    "routeId": "ktsd",
    "tripId": "3gq4a",
    "directionId": 0,
    "stopId": "kpj8k",
    "stopOffsetSeconds": 1981,
    "inboundTripId": null
  },
  "proximo": {
    "horarioEpochMs": 1733090600000,
    "horarioFormatado": "07:30",
    "confianca": "AO_VIVO",
    "veiculoId": "v-123",
    "idadeSinalSegundos": 25,
    "horarioProgramadoFormatado": "07:25",
    "horarioRealistaFormatado": "07:28",
    "atrasoMinutos": 2
  },
  "seguinte": null,
  "chegadas": [],
  "passagensHoje": [
    {
      "id": "passagem-1",
      "horarioPrevistoEpochMs": 1733088000000,
      "horarioPrevistoFormatado": "06:40",
      "horarioRealEpochMs": 1733088300000,
      "horarioRealFormatado": "06:45",
      "atrasoMinutos": 5,
      "status": "CONFIRMADO_GPS",
      "veiculoId": "v-123"
    }
  ],
  "progresso": {
    "paradaAtualNome": "Parada X",
    "paradasRestantes": 4,
    "distanciaRestanteKm": 2.3,
    "progressoFracao": 0.65,
    "timeline": [
      { "stopId": "s1", "nome": "Parada X", "passou": false, "atual": true, "alvo": false }
    ]
  },
  "atualizadoEmMs": 1733090000000,
  "idadeSnapshotSegundos": 4,
  "refreshSobDemanda": false
}
```

### Enums oficiais (`GLOSSARY.md`)

- `NivelConfianca`: `"AO_VIVO"` | `"SINAL_FRACO"` | `"ESTIMADO_SEM_GPS"` | `"HORARIO_PROGRAMADO"`
- `StatusPassagem`: `"CONFIRMADO_GPS"` | `"GPS_PERDIDO"` | `"NAO_CONFIRMADO"`

## `GET /v1/trajetos`

Lista todos os **Trajetos Monitorados** ativos no D1 (já com `apelidoParada` associado via `apelidos_parada`).

- **Resposta `200 OK`:** `{ "trajetos": TrajetoMonitorado[] }`

## `POST /v1/trajetos`

Cria (ou reativa, se anteriormente removido) um **Trajeto Monitorado** no D1.

- **Payload JSON:**
  ```json
  {
    "id": "0110_rodoviaria",
    "linha": "0.110",
    "sentido": "Rodoviária do Plano Piloto",
    "paradaNome": "EPNB - Taguatinga Centro",
    "paradaCurta": "Taguatinga Centro",
    "routeId": "r110",
    "tripId": "t110a",
    "directionId": 0,
    "stopId": "s110",
    "stopOffsetSeconds": 900,
    "inboundTripId": null
  }
  ```
  - Campos opcionais: `id` (gerado automaticamente se omitido), `paradaCurta` (usa `paradaNome` se omitido), `stopOffsetSeconds` (padrão `0`), `inboundTripId` (padrão `null`).
- **Respostas:** `201 Created` (`TrajetoMonitorado`), `400 Bad Request` (payload inválido), `409 Conflict` (`id` já ativo).

## `PUT /v1/trajetos/:id`

Atualiza parcialmente ou integralmente um **Trajeto Monitorado** ativo e invalida seu snapshot em cache.

- **Respostas:** `200 OK` (`TrajetoMonitorado`), `400 Bad Request`, `404 Not Found`.

## `DELETE /v1/trajetos/:id`

Desativa logicamente (`ativo = 0`) um **Trajeto Monitorado**, preservando o histórico de passagens registradas.

- **Respostas:** `200 OK` (`{ "id": string, "deleted": true }`), `404 Not Found`.

## `GET /v1/apelidos`

Lista todos os **Apelidos de Parada** cadastrados.

- **Resposta `200 OK`:** `{ "apelidos": [{ "stopId": string, "apelido": string, "atualizadoEmMs": number }] }`

## `PUT /v1/apelidos/:stopId`

Cria ou atualiza o **Apelido de Parada** para `stopId`.

- **Payload JSON:** `{ "apelido": "Shopping" }`
- **Respostas:** `200 OK` (`{ "stopId": string, "apelido": string, "atualizadoEmMs": number }`), `400 Bad Request`.

## `DELETE /v1/apelidos/:stopId`

Remove o **Apelido de Parada** de `stopId`.

- **Respostas:** `200 OK` (`{ "stopId": string, "deleted": true }`), `404 Not Found`.

## `GET /v1/descoberta/linhas?q=<termo>`

Proxy autenticado de busca de **Linhas** na Mobilibus (projeto DF `3c189`).

- **Query obrigatória:** `q` (código ou descrição da linha).
- **Respostas:** `200 OK` (`{ "linhas": [{ "routeId": string, "linha": string, "descricao": string }] }`), `400 Bad Request`, `502 Bad Gateway`.

## `GET /v1/descoberta/sentidos?routeId=<id>`

Proxy autenticado que consulta **Sentidos** e **Paradas** de uma Linha via Mobilibus (`timetable` + `trip-details`), já enriquecendo as paradas com `apelidoParada` salvo no D1.

- **Query obrigatória:** `routeId`.
- **Respostas:** `200 OK`:
  ```json
  {
    "routeId": "ktsd",
    "linha": "0.053",
    "sentidos": [
      {
        "directionId": 0,
        "sentido": "Samambaia Sul",
        "tripId": "3gq4a",
        "paradas": [
          {
            "stopId": "kpj8k",
            "nome": "Hélio Prates • CFAP",
            "apelidoParada": null,
            "lat": -15.8,
            "lng": -48.03,
            "stopOffsetSeconds": 1981
          }
        ]
      }
    ]
  }
  ```
  - Erros: `400 Bad Request`, `502 Bad Gateway`.

## `GET /health`

Rota pública leve para verificação de vida do Worker (`200 OK` `{ "status": "ok" }`).
