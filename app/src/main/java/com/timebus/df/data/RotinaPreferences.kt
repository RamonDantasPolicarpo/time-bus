package com.timebus.df.data

import android.content.Context
import com.timebus.df.domain.JanelaRotina
import com.timebus.df.domain.PresetTrajetos
import java.util.Calendar
import java.util.TimeZone
import kotlinx.serialization.encodeToString

class RotinaPreferences(context: Context) {
    private val prefs = context.getSharedPreferences("time_bus_prefs", Context.MODE_PRIVATE)
    private val brasiliaTz = TimeZone.getTimeZone("America/Sao_Paulo")

    fun getWidgetTrajetoId(widgetId: Int): String =
        prefs.getString("widget_$widgetId", null) ?: PresetTrajetos.todos.first().id

    fun setWidgetTrajetoId(widgetId: Int, trajetoId: String) {
        prefs.edit().putString("widget_$widgetId", trajetoId).apply()
    }

    fun removeWidget(widgetId: Int) {
        prefs.edit().remove("widget_$widgetId").apply()
    }

    fun ativarModoRapido(durationMs: Long = MODO_RAPIDO_DURACAO_MS) {
        prefs.edit().putLong(KEY_MODO_RAPIDO_ATE, System.currentTimeMillis() + durationMs).apply()
    }

    fun isModoRapidoAtivo(nowMs: Long = System.currentTimeMillis()): Boolean =
        prefs.getLong(KEY_MODO_RAPIDO_ATE, 0L) > nowMs

    fun getRotinas(): List<JanelaRotina> {
        val raw = prefs.getString(KEY_ROTINAS, null) ?: return emptyList()
        return runCatching { AppJson.decodeFromString<List<JanelaRotina>>(raw) }.getOrDefault(emptyList())
    }

    fun saveRotinas(rotinas: List<JanelaRotina>) {
        prefs.edit().putString(KEY_ROTINAS, AppJson.encodeToString(rotinas)).apply()
    }

    fun isInHighFrequencyMode(nowMs: Long = System.currentTimeMillis()): Boolean {
        if (isModoRapidoAtivo(nowMs)) return true
        val cal = Calendar.getInstance(brasiliaTz).apply { timeInMillis = nowMs }
        val day = cal.get(Calendar.DAY_OF_WEEK)
        val minuteOfDay = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)

        return getRotinas().any { rotina ->
            if (!rotina.ativa || day !in rotina.diasSemana) return@any false
            if (rotina.horaInicioMin <= rotina.horaFimMin) {
                minuteOfDay in rotina.horaInicioMin..rotina.horaFimMin
            } else {
                minuteOfDay >= rotina.horaInicioMin || minuteOfDay <= rotina.horaFimMin
            }
        }
    }

    fun isMadrugada(nowMs: Long = System.currentTimeMillis()): Boolean =
        isMadrugadaAt(nowMs)

    companion object {
        private const val KEY_MODO_RAPIDO_ATE = "boost_until_ms"
        private const val KEY_ROTINAS = "janelas_rotina"
        const val MODO_RAPIDO_DURACAO_MS = 15 * 60 * 1000L
        private const val MADRUGADA_INICIO_MIN = 30      // 00:30
        private const val MADRUGADA_FIM_MIN = 4 * 60 + 30 // 04:30
        private val BRASILIA_TZ: TimeZone = TimeZone.getTimeZone("America/Sao_Paulo")

        fun isMadrugadaAt(nowMs: Long): Boolean {
            val cal = Calendar.getInstance(BRASILIA_TZ).apply { timeInMillis = nowMs }
            val minuteOfDay = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
            return minuteOfDay in MADRUGADA_INICIO_MIN until MADRUGADA_FIM_MIN
        }

        /**
         * Calcula o próximo instante exato de despertar às 04:30 (horário de Brasília)
         * para retomar as atualizações dos widgets após a janela da madrugada (00:30–04:30).
         */
        fun nextMorningWakeupMs(nowMs: Long): Long {
            val cal = Calendar.getInstance(BRASILIA_TZ).apply {
                timeInMillis = nowMs
                set(Calendar.HOUR_OF_DAY, 4)
                set(Calendar.MINUTE, 30)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }
            if (cal.timeInMillis <= nowMs) {
                cal.add(Calendar.DAY_OF_YEAR, 1)
            }
            return cal.timeInMillis
        }
    }
}
