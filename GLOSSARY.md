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
Horário teórico de saída do terminal ou passagem previsto na tabela oficial da SEMOB, usado como base estrutural ou fallback quando não há Previsão em Tempo Real nem Horário Realista disponível.
_Avoid_: Tabela, horário fixo, grade

**Horário Realista**:
Estimativa de passagem em uma Parada calculada a partir dos Horários Programados ajustados pelo tempo real observado em Passagens Registradas para aquela faixa horária e tipo de dia.
_Avoid_: Média, tabela aprendida, previsão histórica

**Passagem Registrada**:
Registro de uma viagem que cruzou ou concluiu a janela de passagem por uma Parada, guardando o horário previsto, o horário real e se houve confirmação por GPS.
_Avoid_: Histórico, passado, log

**Sinal Obsoleto**:
Estado de um veículo cujo último registro de GPS ultrapassou a janela de frescor aceitável, entrando em período de graça ou sendo descartado como falso positivo.
_Avoid_: Ônibus fantasma, GPS congelado, lag

**Nível de Confiança**:
Classificação da confiabilidade e origem de uma previsão exibida ao usuário (Ao Vivo, Sinal Fraco, Estimado sem GPS ou Horário Programado).
_Avoid_: Status, fonte, cor

**Janela de Rotina**:
Faixa de horário e dias configurada pelo usuário para que um Trajeto Monitorado seja atualizado em alta frequência automaticamente.
_Avoid_: Alarme, agendamento, polling

**Modo Rápido**:
Estado temporário ativado por um toque no widget (ou por uma Janela de Rotina) que reduz o intervalo de atualização para acompanhamento quase em tempo real até a chegada do ônibus.
_Avoid_: Boost, turbo, polling rápido
