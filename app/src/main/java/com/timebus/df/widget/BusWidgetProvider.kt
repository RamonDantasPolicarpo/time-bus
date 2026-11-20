package com.timebus.df.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.SystemClock
import android.view.View
import android.widget.RemoteViews
import com.timebus.df.R
import com.timebus.df.data.RotinaPreferences
import com.timebus.df.data.TrajetoCache
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.FonteHorario
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.ui.MainActivity
import com.timebus.df.worker.BusUpdateWorker
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

class BusWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        val prefs = RotinaPreferences(context)
        val cache = TrajetoCache(context)

        for (widgetId in appWidgetIds) {
            val trajeto = PresetTrajetos.porId(prefs.getWidgetTrajetoId(widgetId))
            val snapshot = cache.getSnapshot(trajeto.id) ?: EstadoTrajeto(trajeto = trajeto)
            renderWidget(context, appWidgetManager, widgetId, snapshot)
        }

        BusUpdateWorker.ensurePeriodicScheduled(context)
        BusUpdateWorker.enqueueImmediate(context)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        when (intent.action) {
            ACTION_MANUAL_REFRESH -> {
                RotinaPreferences(context).activateBoost()
                BusUpdateWorker.enqueueImmediate(context)
            }
            ACTION_ALARM_REFRESH -> {
                BusUpdateWorker.enqueueImmediate(context)
            }
        }
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val prefs = RotinaPreferences(context)
        appWidgetIds.forEach { prefs.removeWidget(it) }
    }

    companion object {
        const val ACTION_MANUAL_REFRESH = "com.timebus.df.ACTION_MANUAL_REFRESH"
        const val ACTION_ALARM_REFRESH = "com.timebus.df.ACTION_ALARM_REFRESH"
        const val EXTRA_TRAJETO_ID = "extra_trajeto_id"

        private val zone = ZoneId.of("America/Sao_Paulo")
        private val timeFmt = DateTimeFormatter.ofPattern("HH:mm")

        fun renderWidget(
            context: Context,
            manager: AppWidgetManager,
            widgetId: Int,
            estado: EstadoTrajeto
        ) {
            val views = RemoteViews(context.packageName, R.layout.widget_bus)
            val nowMs = System.currentTimeMillis()
            val proximo = estado.proximo

            views.setTextViewText(R.id.txt_linha, estado.trajeto.linha)
            views.setTextViewText(R.id.txt_parada, estado.trajeto.paradaCurta)
            views.setTextViewText(R.id.txt_sentido, estado.trajeto.sentido)

            if (proximo != null) {
                val remainingMs = (proximo.horarioEpochMs - nowMs).coerceAtLeast(0L)
                val remainingMin = remainingMs / 60_000L

                if (remainingMin in 0..90) {
                    views.setViewVisibility(R.id.chronometer_proximo, View.VISIBLE)
                    views.setViewVisibility(R.id.txt_sem_previsao, View.GONE)
                    views.setChronometerCountDown(R.id.chronometer_proximo, true)
                    views.setChronometer(
                        R.id.chronometer_proximo,
                        SystemClock.elapsedRealtime() + remainingMs,
                        null,
                        true
                    )
                } else {
                    views.setViewVisibility(R.id.chronometer_proximo, View.GONE)
                    views.setViewVisibility(R.id.txt_sem_previsao, View.VISIBLE)
                    views.setTextViewText(R.id.txt_sem_previsao, proximo.horarioFormatado)
                }

                views.setTextViewText(R.id.txt_horario_proximo, "às ${proximo.horarioFormatado}")

                val isGps = proximo.fonte == FonteHorario.TEMPO_REAL
                views.setTextViewText(R.id.txt_fonte, if (isGps) "GPS" else "Tabela")
                views.setTextColor(
                    R.id.txt_fonte,
                    if (isGps) Color.parseColor("#4ADE80") else Color.parseColor("#FBBF24")
                )
            } else {
                views.setViewVisibility(R.id.chronometer_proximo, View.GONE)
                views.setViewVisibility(R.id.txt_sem_previsao, View.VISIBLE)
                views.setTextViewText(R.id.txt_sem_previsao, "--:--")
                views.setTextViewText(R.id.txt_horario_proximo, "Sem viagens hoje")
                views.setTextViewText(R.id.txt_fonte, "Offline")
                views.setTextColor(R.id.txt_fonte, Color.parseColor("#94A3B8"))
            }

            val seguinte = estado.seguinte
            if (seguinte != null) {
                val segMin = ((seguinte.horarioEpochMs - nowMs) / 60_000L).coerceAtLeast(0L)
                views.setTextViewText(
                    R.id.txt_seguinte,
                    "Seguinte: ${seguinte.horarioFormatado} (${segMin} min)"
                )
            } else {
                views.setTextViewText(R.id.txt_seguinte, "Sem próximo horário hoje")
            }

            val updatedLabel = if (estado.atualizadoEmMs > 0L) {
                val t = Instant.ofEpochMilli(estado.atualizadoEmMs).atZone(zone).format(timeFmt)
                "Atualizado $t"
            } else {
                "Toque ↻ para atualizar"
            }
            views.setTextViewText(R.id.txt_atualizado, updatedLabel)

            // Botão atualizar
            val refreshIntent = Intent(context, BusWidgetProvider::class.java).apply {
                action = ACTION_MANUAL_REFRESH
            }
            val refreshPending = PendingIntent.getBroadcast(
                context,
                widgetId,
                refreshIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.btn_refresh, refreshPending)

            // Toque no widget abre o app focado no trajeto
            val openAppIntent = Intent(context, MainActivity::class.java).apply {
                putExtra(EXTRA_TRAJETO_ID, estado.trajeto.id)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val openPending = PendingIntent.getActivity(
                context,
                widgetId + 1000,
                openAppIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_root, openPending)

            manager.updateAppWidget(widgetId, views)
        }
    }
}
