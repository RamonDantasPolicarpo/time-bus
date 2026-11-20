package com.timebus.df.data

import android.content.Context
import com.timebus.df.domain.JanelaRotina
import com.timebus.df.domain.PresetTrajetos
import java.util.Calendar
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

class RotinaPreferences(context: Context) {
    private val prefs = context.getSharedPreferences("time_bus_prefs", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    fun getWidgetTrajetoId(widgetId: Int): String =
        prefs.getString("widget_$widgetId", null) ?: PresetTrajetos.todos.first().id

    fun setWidgetTrajetoId(widgetId: Int, trajetoId: String) {
        prefs.edit().putString("widget_$widgetId", trajetoId).apply()
    }

    fun removeWidget(widgetId: Int) {
        prefs.edit().remove("widget_$widgetId").apply()
    }

    fun activateBoost(durationMs: Long = BOOST_DURATION_MS) {
        prefs.edit().putLong(KEY_BOOST_UNTIL, System.currentTimeMillis() + durationMs).apply()
    }

    fun isBoostActive(nowMs: Long = System.currentTimeMillis()): Boolean =
        prefs.getLong(KEY_BOOST_UNTIL, 0L) > nowMs

    fun getRotinas(): List<JanelaRotina> {
        val raw = prefs.getString(KEY_ROTINAS, null) ?: return emptyList()
        return runCatching { json.decodeFromString<List<JanelaRotina>>(raw) }.getOrDefault(emptyList())
    }

    fun saveRotinas(rotinas: List<JanelaRotina>) {
        prefs.edit().putString(KEY_ROTINAS, json.encodeToString(rotinas)).apply()
    }

    fun isInHighFrequencyMode(nowMs: Long = System.currentTimeMillis()): Boolean {
        if (isBoostActive(nowMs)) return true
        val cal = Calendar.getInstance().apply { timeInMillis = nowMs }
        val day = cal.get(Calendar.DAY_OF_WEEK)
        val minuteOfDay = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)

        return getRotinas().any { rotina ->
            rotina.ativa &&
                day in rotina.diasSemana &&
                minuteOfDay in rotina.horaInicioMin..rotina.horaFimMin
        }
    }

    companion object {
        private const val KEY_BOOST_UNTIL = "boost_until_ms"
        private const val KEY_ROTINAS = "janelas_rotina"
        const val BOOST_DURATION_MS = 15 * 60 * 1000L
    }
}
