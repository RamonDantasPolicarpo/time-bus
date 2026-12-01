# 0002 — Backend na nuvem com Cloudflare Workers + D1 para coleta e histórico compartilhado

**Status:** accepted

Movemos a coleta contínua na Mobilibus, o filtro cinemático de GPS, o pareamento com Horários Programados, o registro de Passagens Registradas e o cálculo de Horário Realista para um backend em Cloudflare Workers + D1 (SQLite na borda), mantendo o app Android como cliente fino (uma chamada por atualização, com fallback direto na Mobilibus apenas em indisponibilidade da nuvem). Alternativas avaliadas e descartadas: banco apenas na nuvem com cálculo no celular (perde passagens quando o Android entra em economia de bateria e não coleta 24/7), Next.js na Vercel Hobby (cron gratuito limitado a 1x/dia), Supabase separado (latência extra entre serviços, teto de 500 MB e pausa após 7 dias sem SQL) e VPS/celular caseiro (manutenção de máquina/bateria ou risco de custo).

## Consequences

- O Cron Trigger gratuito da Cloudflare roda a cada 1 minuto (pausado na madrugada), combinado com refresh sob demanda de 20s quando o app ou widget consulta um snapshot mais antigo que 20s.
- Como o plano gratuito impõe teto de 50 subrequisições e 10 ms de CPU por invocação além de 100k linhas escritas/dia no D1, o coletor monitora apenas os Trajetos Monitorados cadastrados em frequência adaptativa e grava no D1 apenas eventos relevantes (passagens, mudanças de estado e snapshots consolidados).
