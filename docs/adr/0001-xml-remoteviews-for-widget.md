# 0001 — XML RemoteViews para o Widget em vez de Jetpack Glance

**Status:** accepted

O app usa Jetpack Compose nas telas principais, mas os widgets (`4×2`, `2×2` e `1×2`) são implementados com XML `RemoteViews` clássico. Essa escolha evita a sobrecarga de abstração do Jetpack Glance, reduz o tamanho do APK e renderiza texto nativo em minutos (`TextView`) com cores explícitas de claro/escuro, sem gerar bitmaps e sem sofrer contagem negativa após zerar.
