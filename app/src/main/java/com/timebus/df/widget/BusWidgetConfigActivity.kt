package com.timebus.df.widget

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.timebus.df.data.RotinaPreferences
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.domain.TrajetoMonitorado
import com.timebus.df.ui.rememberTimeBusColors
import com.timebus.df.worker.BusUpdateWorker

class BusWidgetConfigActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setResult(RESULT_CANCELED)

        val widgetId = intent?.extras?.getInt(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID
        ) ?: AppWidgetManager.INVALID_APPWIDGET_ID

        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }

        setContent {
            MaterialTheme {
                WidgetConfigScreen(
                    trajetos = PresetTrajetos.todos,
                    onSelect = { trajeto ->
                        RotinaPreferences(this).setWidgetTrajetoId(widgetId, trajeto.id)
                        val manager = AppWidgetManager.getInstance(this)
                        BusWidgetProvider.renderWidget(
                            this,
                            manager,
                            widgetId,
                            EstadoTrajeto(trajeto = trajeto)
                        )
                        BusUpdateWorker.ensurePeriodicScheduled(this)
                        BusUpdateWorker.enqueueImmediate(this)

                        val result = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
                        setResult(RESULT_OK, result)
                        finish()
                    }
                )
            }
        }
    }
}

@Composable
private fun WidgetConfigScreen(
    trajetos: List<TrajetoMonitorado>,
    onSelect: (TrajetoMonitorado) -> Unit
) {
    val colors = rememberTimeBusColors()

    Scaffold(containerColor = colors.bg) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = "Escolha o Trajeto",
                color = colors.textPrimary,
                fontFamily = FontFamily.SansSerif,
                fontWeight = FontWeight.Black,
                fontSize = 20.sp
            )
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(trajetos, key = { it.id }) { trajeto ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelect(trajeto) },
                        shape = RoundedCornerShape(12.dp),
                        colors = CardDefaults.cardColors(containerColor = colors.surface),
                        border = BorderStroke(1.dp, colors.border)
                    ) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            Text(
                                text = "${trajeto.linha} • ${trajeto.paradaCurta}",
                                color = colors.textPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 15.sp
                            )
                            Text(
                                text = trajeto.sentido,
                                color = colors.textSecondary,
                                fontSize = 13.sp
                            )
                            Text(
                                text = trajeto.paradaNome,
                                color = colors.textMuted,
                                fontSize = 11.sp
                            )
                        }
                    }
                }
            }
        }
    }
}
