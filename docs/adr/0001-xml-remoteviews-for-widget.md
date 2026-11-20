# 0001 — XML RemoteViews para o Widget em vez de Jetpack Glance

**Status:** accepted

O app usa Jetpack Compose nas telas principais, mas o widget na tela inicial será implementado com XML `RemoteViews` clássico. Essa escolha evita a sobrecarga de abstração do Jetpack Glance, reduz o tamanho do APK e dá acesso direto ao `Chronometer` nativo em contagem regressiva, permitindo atualizar o tempo restante na tela inicial sem acordar a rede nem o processo do app.
