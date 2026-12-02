package com.timebus.df.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import androidx.annotation.LayoutRes
import androidx.compose.ui.graphics.toArgb
import com.timebus.df.R
import com.timebus.df.data.RotinaPreferences
import com.timebus.df.data.TrajetoCache
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.ui.MainActivity
import com.timebus.df.ui.PresentationFormatters
import com.timebus.df.ui.SemanticColors
import com.timebus.df.worker.BusUpdateWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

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
        runDirectRefresh(context)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        when (intent.action) {
            ACTION_MANUAL_REFRESH -> {
                RotinaPreferences(context).ativarModoRapido()
                runDirectRefresh(context)
            }
            ACTION_ALARM_REFRESH -> {
                runDirectRefresh(context)
            }
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                BusUpdateWorker.ensurePeriodicScheduled(context)
                runDirectRefresh(context)
            }
        }
    }

    private fun runDirectRefresh(context: Context) {
        val pendingResult = goAsync()
        val appCtx = context.applicationContext
        CoroutineScope(Dispatchers.IO).launch {
            try {
                BusUpdateWorker.refreshAllWidgetsNow(appCtx)
            } catch (_: Exception) {
                BusUpdateWorker.enqueueImmediate(appCtx)
            } finally {
                runCatching { pendingResult.finish() }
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

        fun renderWidget(
            context: Context,
            manager: AppWidgetManager,
            widgetId: Int,
            estado: EstadoTrajeto
        ) {
            val providerClass = manager.getAppWidgetInfo(widgetId)?.provider?.className
            val layoutId = layoutForProvider(providerClass)
            val is1x2 = layoutId == R.layout.widget_bus_1x2
            val is2x2 = layoutId == R.layout.widget_bus_2x2
            val isDark = SemanticColors.isSystemDark(context)
            val palette = SemanticColors.palette(isDark)

            val views = RemoteViews(context.packageName, layoutId)
            val nowMs = System.currentTimeMillis()
            val proximo = estado.proximo
            val idadeSegundos = PresentationFormatters.calcularIdadeAtualizacaoSegundos(
                atualizadoEmMs = estado.atualizadoEmMs,
                idadeSnapshotSegundos = estado.idadeSnapshotSegundos,
                nowMs = nowMs
            )
            val frescorCurto = PresentationFormatters.formatarFrescorCurto(idadeSegundos)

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
            views.setTextViewText(R.id.txt_parada, PresentationFormatters.nomeExibicaoParada(estado.trajeto))
            views.setTextViewText(R.id.txt_sentido, estado.trajeto.sentido)

            if (proximo != null) {
                val remainingMin = proximo.minutosRestantes(nowMs)
                val proxColor = SemanticColors.proximityColorArgb(remainingMin, context)

                val mainLabel = when {
                    remainingMin < 1L -> if (is1x2) "Agora" else "Chegando"
                    remainingMin <= 90L -> "$remainingMin min"
                    else -> proximo.horarioFormatado
                }
                views.setTextViewText(R.id.txt_minutos, mainLabel)
                views.setTextColor(R.id.txt_minutos, proxColor)

                val horarioLabel = when {
                    is1x2 -> if (idadeSegundos != null) {
                        "${proximo.horarioFormatado} · $frescorCurto"
                    } else {
                        proximo.horarioFormatado
                    }
                    layoutId == R.layout.widget_bus && proximo.horarioProgramadoFormatado != null ->
                        "às ${proximo.horarioFormatado} (prog. ${proximo.horarioProgramadoFormatado})"
                    else -> "às ${proximo.horarioFormatado}"
                }
                views.setTextViewText(R.id.txt_horario_proximo, horarioLabel)

                val confiancaLabel = "● ${PresentationFormatters.confiancaWidgetLabel(proximo.confianca)}"
                views.setTextViewText(R.id.txt_fonte, confiancaLabel)
                views.setTextColor(
                    R.id.txt_fonte,
                    SemanticColors.confiancaColorArgb(proximo.confianca, context)
                )
            } else {
                views.setTextViewText(R.id.txt_minutos, "--")
                views.setTextColor(R.id.txt_minutos, primaryInt)
                views.setTextViewText(
                    R.id.txt_horario_proximo,
                    when {
                        is1x2 && idadeSegundos != null -> "--:-- · $frescorCurto"
                        is1x2 -> "--:--"
                        else -> "Sem viagens"
                    }
                )
                views.setTextViewText(R.id.txt_fonte, "● ${PresentationFormatters.confiancaWidgetLabel(null)}")
                views.setTextColor(R.id.txt_fonte, SemanticColors.confiancaColorArgb(null, context))
            }

            val seguinte = estado.seguinte
            if (seguinte != null) {
                val segMin = seguinte.minutosRestantes(nowMs)
                val segLabel = if (is1x2 || is2x2) {
                    "Seg: ${seguinte.horarioFormatado}"
                } else {
                    val segConf = PresentationFormatters.confiancaWidgetLabel(seguinte.confianca)
                    "Seguinte: ${seguinte.horarioFormatado} (${segMin} min · $segConf)"
                }
                views.setTextViewText(R.id.txt_seguinte, segLabel)
            } else {
                views.setTextViewText(R.id.txt_seguinte, if (is1x2 || is2x2) "Seg: --:--" else "Sem próximo hoje")
            }

            val updatedLabel = if (is2x2) {
                frescorCurto
            } else {
                PresentationFormatters.formatarFrescor(idadeSegundos)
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
