package com.timebus.df.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.LayoutRes
import androidx.compose.ui.graphics.toArgb
import com.timebus.df.R
import com.timebus.df.data.RotinaPreferences
import com.timebus.df.data.TrajetoCache
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.FonteHorario
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.ui.MainActivity
import com.timebus.df.ui.SemanticColors
import com.timebus.df.worker.BusUpdateWorker
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

open class BusWidgetProvider : AppWidgetProvider() {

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
            val providerClass = manager.getAppWidgetInfo(widgetId)?.provider?.className
            val layoutId = layoutForProvider(providerClass)
            val is1x2 = layoutId == R.layout.widget_bus_1x2
            val isDark = SemanticColors.isSystemDark(context)
            val palette = SemanticColors.palette(isDark)

            val views = RemoteViews(context.packageName, layoutId)
            val nowMs = System.currentTimeMillis()
            val proximo = estado.proximo

            // Aplica fundo e cores de texto explicitamente para garantir contraste no claro/escuro
            views.setInt(
                R.id.widget_root,
                "setBackgroundResource",
                if (isDark) R.drawable.widget_bg_dark else R.drawable.widget_bg_light
            )
            val primaryInt = palette.textPrimary.toArgb()
            val secondaryInt = palette.textSecondary.toArgb()
            val mutedInt = palette.textMuted.toArgb()

            views.setTextColor(R.id.txt_linha, primaryInt)
            views.setInt(R.id.txt_linha, "setBackgroundColor", palette.surfaceVariant.toArgb())
            views.setTextColor(R.id.txt_parada, primaryInt)
            views.setTextColor(R.id.txt_sentido, secondaryInt)
            views.setTextColor(R.id.txt_horario_proximo, secondaryInt)
            views.setTextColor(R.id.txt_seguinte, secondaryInt)
            views.setTextColor(R.id.txt_atualizado, mutedInt)
            views.setTextColor(R.id.btn_refresh, secondaryInt)

            views.setTextViewText(R.id.txt_linha, estado.trajeto.linha)
            views.setTextViewText(R.id.txt_parada, estado.trajeto.paradaCurta)
            views.setTextViewText(R.id.txt_sentido, estado.trajeto.sentido)

            if (proximo != null) {
                val remainingMs = (proximo.horarioEpochMs - nowMs).coerceAtLeast(0L)
                val remainingMin = remainingMs / 60_000L
                val proxColor = SemanticColors.proximityColorArgb(remainingMin, context)

                if (remainingMin in 0..90) {
                    views.setViewVisibility(R.id.chronometer_proximo, View.VISIBLE)
                    views.setViewVisibility(R.id.txt_sem_previsao, View.GONE)
                    views.setTextColor(R.id.chronometer_proximo, proxColor)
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
                    views.setTextColor(R.id.txt_sem_previsao, palette.textPrimary.toArgb())
                }

                val horarioLabel = when {
                    is1x2 -> proximo.horarioFormatado
                    layoutId == R.layout.widget_bus && proximo.horarioProgramadoFormatado != null ->
                        "às ${proximo.horarioFormatado} (prev. ${proximo.horarioProgramadoFormatado})"
                    else -> "às ${proximo.horarioFormatado}"
                }
                views.setTextViewText(R.id.txt_horario_proximo, horarioLabel)

                val isGps = proximo.fonte == FonteHorario.TEMPO_REAL
                val fonteLabel = when {
                    is1x2 -> "●"
                    isGps -> "● GPS"
                    else -> "● Tabela"
                }
                views.setTextViewText(R.id.txt_fonte, fonteLabel)
                views.setTextColor(
                    R.id.txt_fonte,
                    if (isGps) palette.green.toArgb() else palette.amber.toArgb()
                )
            } else {
                views.setViewVisibility(R.id.chronometer_proximo, View.GONE)
                views.setViewVisibility(R.id.txt_sem_previsao, View.VISIBLE)
                views.setTextViewText(R.id.txt_sem_previsao, "--:--")
                views.setTextViewText(R.id.txt_horario_proximo, if (is1x2) "--:--" else "Sem viagens")
                views.setTextViewText(R.id.txt_fonte, if (is1x2) "●" else "● Offline")
                views.setTextColor(R.id.txt_fonte, palette.red.toArgb())
            }

            val seguinte = estado.seguinte
            if (seguinte != null) {
                val segMin = ((seguinte.horarioEpochMs - nowMs) / 60_000L).coerceAtLeast(0L)
                val segLabel = if (is1x2 || layoutId == R.layout.widget_bus_2x2) {
                    "Seg: ${seguinte.horarioFormatado}"
                } else {
                    "Seguinte: ${seguinte.horarioFormatado} (${segMin} min)"
                }
                views.setTextViewText(R.id.txt_seguinte, segLabel)
            } else {
                views.setTextViewText(R.id.txt_seguinte, if (is1x2) "Seg: --:--" else "Sem próximo hoje")
            }

            val updatedLabel = if (estado.atualizadoEmMs > 0L) {
                Instant.ofEpochMilli(estado.atualizadoEmMs).atZone(zone).format(timeFmt)
            } else {
                "--:--"
            }
            views.setTextViewText(R.id.txt_atualizado, updatedLabel)

            val refreshIntent = Intent(context, BusWidgetProvider::class.java).apply {
                action = ACTION_MANUAL_REFRESH
            }
            val refreshPending = PendingIntent.getBroadcast(
                context,
                widgetId,
                refreshIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            if (is1x2) {
                // No 1x2 sem botão ↻, tocar no card dispara atualização imediata
                views.setOnClickPendingIntent(R.id.widget_root, refreshPending)
            } else {
                views.setOnClickPendingIntent(R.id.btn_refresh, refreshPending)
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
            }

            manager.updateAppWidget(widgetId, views)
        }

        @LayoutRes
        private fun layoutForProvider(className: String?): Int = when (className) {
            BusWidget2x2Provider::class.java.name -> R.layout.widget_bus_2x2
            BusWidget1x2Provider::class.java.name -> R.layout.widget_bus_1x2
            else -> R.layout.widget_bus
        }
    }
}

class BusWidget2x2Provider : BusWidgetProvider()

class BusWidget1x2Provider : BusWidgetProvider()
