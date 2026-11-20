# Time Bus

Domínio de acompanhamento de horários e previsões de chegada de ônibus do Distrito Federal (SEMOB / DF no Ponto) em widget Android leve.

## Language

**Linha**:
Código identificador de um itinerário de ônibus no sistema da SEMOB (ex.: `0.053`).
_Avoid_: Rota, ônibus, trajeto

**Parada**:
Ponto físico de embarque ou desembarque identificado por código/nome na rede da SEMOB (ex.: Hélio Prates — Centro de Treinamento de Polícia).
_Avoid_: Ponto, estação, local

**Previsão em Tempo Real**:
Estimativa de horário de chegada de um veículo específico em uma Parada, calculada a partir da posição de GPS transmitida pela frota.
_Avoid_: Horário exato, cálculo, tempo real

**Horário Programado**:
Horário teórico de saída ou passagem previsto na tabela oficial da SEMOB, usado como fallback quando não há Previsão em Tempo Real disponível.
_Avoid_: Tabela, horário fixo, grade
