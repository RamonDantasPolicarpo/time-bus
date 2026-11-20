package com.timebus.df.worker

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.timebus.df.data.RotinaPreferences
import com.timebus.df.data.TrajetoRepository
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.widget.BusWidget1x2Provider
import com.timebus.df.widget.BusWidget2x2Provider
import com.timebus.df.widget.BusWidgetProvider
import java.util.concurrent.TimeUnit

class BusUpdateWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val context = applicationContext
        val prefs = RotinaPreferences(context)
        val repo = TrajetoRepository(context)
        val manager = AppWidgetManager.getInstance(context)
        val widgetIds = listOf(
            BusWidgetProvider::class.java,
            BusWidget2x2Provider::class.java,
            BusWidget1x2Provider::class.java
        ).flatMap { clazz ->
            manager.getAppWidgetIds(ComponentName(context, clazz)).toList()
        }

        val trajetoIds = widgetIds.map { prefs.getWidgetTrajetoId(it) }.distinct()
        val estados = trajetoIds.associateWith { id ->
            repo.atualizarTrajeto(PresetTrajetos.porId(id))
        }

        for (widgetId in widgetIds) {
            val trajetoId = prefs.getWidgetTrajetoId(widgetId)
            val estado = estados[trajetoId] ?: continue
            BusWidgetProvider.renderWidget(context, manager, widgetId, estado)
        }

        val nowMs = System.currentTimeMillis()
        val hasApproachingBus = estados.values.any { estado ->
            val prox = estado.proximo ?: return@any false
            (prox.horarioEpochMs - nowMs) in 0L..(15 * 60_000L)
        }

        if (widgetIds.isNotEmpty() && (prefs.isInHighFrequencyMode() || hasApproachingBus)) {
            scheduleHighFrequencyAlarm(context)
        }

        return Result.success()
    }

    companion object {
        private const val PERIODIC_WORK_NAME = "timebus_periodic_refresh"
        private const val IMMEDIATE_WORK_NAME = "timebus_immediate_refresh"
        private const val HIGH_FREQ_INTERVAL_MS = 60 * 1000L

        fun ensurePeriodicScheduled(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()

            val request = PeriodicWorkRequestBuilder<BusUpdateWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()

            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                PERIODIC_WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                request
            )
        }

        fun enqueueImmediate(context: Context) {
            val request = OneTimeWorkRequestBuilder<BusUpdateWorker>().build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                IMMEDIATE_WORK_NAME,
                ExistingWorkPolicy.REPLACE,
                request
            )
        }

        fun scheduleHighFrequencyAlarm(context: Context) {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val intent = Intent(context, BusWidgetProvider::class.java).apply {
                action = BusWidgetProvider.ACTION_ALARM_REFRESH
            }
            val pendingIntent = PendingIntent.getBroadcast(
                context,
                9001,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            alarmManager.setAndAllowWhileIdle(
                AlarmManager.RTC_WAKEUP,
                System.currentTimeMillis() + HIGH_FREQ_INTERVAL_MS,
                pendingIntent
            )
        }
    }
}
