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

## `GET /health`

Rota pública leve para verificação de vida do Worker (`200 OK` `{ "status": "ok" }`).
