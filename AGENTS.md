# Regras de Colaboração — Time Bus

1. **Comunicação direta e crítica:** Responda de forma direta e objetiva, sem enrolações, mas sem resumir ou cortar informações relevantes. Não concorde cegamente: conteste e sugira alternativas melhores quando uma ideia não fizer sentido, houver equívoco ou existir solução tecnicamente superior.
2. **Commits contínuos:** Commite tudo conforme formos avançando, sempre no padrão **Conventional Commits** (`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`).
3. **Sessões de perguntas:** Sempre use perguntas interativas (`ask_question`) e apresente todo o contexto/análise necessária **antes** de exibir as perguntas.
4. **Código enxuto e seguro:** Escreva código objetivo, limpo e focado em segurança, arquitetura e boas práticas. Não escreva dezenas de linhas para algo que pode ser resolvido de forma clara e segura em poucas linhas.
5. **Vocabulário e decisões:** Mantenha [GLOSSARY.md](./GLOSSARY.md) e [docs/adr/](./docs/adr/) atualizados conforme novos termos de domínio ou decisões arquiteturais relevantes surgirem.

## Agent skills

### Issue tracker

Issues live in GitHub (`RamonDantasPolicarpo/time-bus`, via `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
