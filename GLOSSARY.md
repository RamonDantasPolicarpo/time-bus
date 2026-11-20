# Time Bus

Domínio de acompanhamento de horários e previsões de chegada de ônibus do Distrito Federal (SEMOB / DF no Ponto) em widget Android leve.

## Language

**Linha**:
Código identificador de um itinerário de ônibus no sistema da SEMOB (ex.: `0.053`).
_Avoid_: Rota, ônibus, trajeto

**Sentido**:
Direção operacional de uma Linha (ex.: Ida/Volta, origem → destino).
_Avoid_: Direção, mão, lado

**Parada**:
Ponto físico de embarque ou desembarque identificado por código/nome na rede da SEMOB (ex.: Hélio Prates — Centro de Treinamento de Polícia).
_Avoid_: Ponto, estação, local

**Apelido de Parada**:
Nome curto ou popular definido pelo usuário para substituir ou complementar o nome oficial da SEMOB em uma Parada.
_Avoid_: Nome customizado, label, tag

**Trajeto Monitorado**:
Combinação específica de Linha, Sentido e Parada acompanhada por um widget ou exibida no app.
_Avoid_: Favorito, rota, card, configuração

**Previsão em Tempo Real**:
Estimativa de horário de chegada de um veículo específico em uma Parada, calculada a partir da posição de GPS transmitida pela frota.
_Avoid_: Horário exato, cálculo, tempo real

**Horário Programado**:
Horário teórico de saída ou passagem previsto na tabela oficial da SEMOB, usado como fallback quando não há Previsão em Tempo Real disponível.
_Avoid_: Tabela, horário fixo, grade

**Janela de Rotina**:
Faixa de horário e dias configurada pelo usuário para que um Trajeto Monitorado seja atualizado em alta frequência automaticamente.
_Avoid_: Alarme, agendamento, polling

**Modo Rápido**:
Estado temporário ativado por um toque no widget (ou por uma Janela de Rotina) que reduz o intervalo de atualização para acompanhamento quase em tempo real até a chegada do ônibus.
_Avoid_: Boost, turbo, polling rápido
