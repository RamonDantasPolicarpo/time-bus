package com.timebus.df.widget

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.timebus.df.data.RotinaPreferences
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.domain.TrajetoMonitorado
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
    Scaffold { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = "Escolha o Trajeto Monitorado",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold
            )
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(trajetos, key = { it.id }) { trajeto ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelect(trajeto) }
                    ) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            Text(
                                text = "${trajeto.linha} • ${trajeto.paradaCurta}",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                text = trajeto.sentido,
                                style = MaterialTheme.typography.bodyMedium
                            )
                            Text(
                                text = trajeto.paradaNome,
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                    }
                }
            }
        }
    }
}
