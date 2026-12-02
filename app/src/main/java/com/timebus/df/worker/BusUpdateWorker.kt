package com.timebus.df.worker

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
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
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

class BusUpdateWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        refreshAllWidgetsNow(applicationContext)
        return Result.success()
    }

    companion object {
        private const val PERIODIC_WORK_NAME = "timebus_periodic_refresh"
        private const val IMMEDIATE_WORK_NAME = "timebus_immediate_refresh"
        private const val FAST_MODE_INTERVAL_MS = 30 * 1000L
        private const val STANDBY_INTERVAL_MS = 4 * 60 * 1000L

        suspend fun refreshAllWidgetsNow(context: Context) {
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

            if (widgetIds.isEmpty()) return

            val trajetoIds = widgetIds.map { prefs.getWidgetTrajetoId(it) }.distinct()
            val estados = coroutineScope {
                trajetoIds.map { id ->
                    async { id to repo.atualizarTrajeto(PresetTrajetos.porId(id)) }
                }.awaitAll().toMap()
            }

            for (widgetId in widgetIds) {
                val trajetoId = prefs.getWidgetTrajetoId(widgetId)
                val estado = estados[trajetoId] ?: continue
                BusWidgetProvider.renderWidget(context, manager, widgetId, estado)
            }

            // Se Modo Rápido ativo: 30s; na madrugada (00:30–04:30) pausa mas garante despertar às 04:30; senão Standby: 4 min
            val nowMs = System.currentTimeMillis()
            if (prefs.isInHighFrequencyMode(nowMs)) {
                scheduleNextAlarm(context, FAST_MODE_INTERVAL_MS)
            } else if (prefs.isMadrugada(nowMs)) {
                scheduleAlarmAt(context, RotinaPreferences.nextMorningWakeupMs(nowMs))
            } else {
                scheduleNextAlarm(context, STANDBY_INTERVAL_MS)
            }
        }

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
            val request = OneTimeWorkRequestBuilder<BusUpdateWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                IMMEDIATE_WORK_NAME,
                ExistingWorkPolicy.REPLACE,
                request
            )
        }

        fun scheduleNextAlarm(context: Context, delayMs: Long) {
            scheduleAlarmAt(context, System.currentTimeMillis() + delayMs)
        }

        fun scheduleAlarmAt(context: Context, triggerAtMs: Long) {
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
            val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
                alarmManager.canScheduleExactAlarms()
            if (canExact) {
                alarmManager.setExactAndAllowWhileIdle(
                    AlarmManager.RTC_WAKEUP,
                    triggerAtMs,
                    pendingIntent
                )
            } else {
                alarmManager.setAndAllowWhileIdle(
                    AlarmManager.RTC_WAKEUP,
                    triggerAtMs,
                    pendingIntent
                )
            }
        }
    }
}
