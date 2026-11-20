package com.timebus.df.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.timebus.df.data.RotinaPreferences
import com.timebus.df.data.TrajetoRepository
import com.timebus.df.domain.ChegadaOnibus
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.FonteHorario
import com.timebus.df.domain.JanelaRotina
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.domain.TrajetoMonitorado
import com.timebus.df.widget.BusWidgetProvider
import com.timebus.df.worker.BusUpdateWorker
import java.util.UUID
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val initialId = intent.getStringExtra(BusWidgetProvider.EXTRA_TRAJETO_ID)
        BusUpdateWorker.ensurePeriodicScheduled(this)

        setContent {
            MaterialTheme {
                TimeBusScreen(initialTrajetoId = initialId)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun TimeBusScreen(initialTrajetoId: String?) {
    val context = LocalContext.current
    val repo = remember { TrajetoRepository(context) }
    val prefs = remember { RotinaPreferences(context) }
    val scope = rememberCoroutineScope()

    var selected by remember { mutableStateOf(PresetTrajetos.porId(initialTrajetoId)) }
    var estado by remember { mutableStateOf(repo.getCachedSnapshot(selected.id) ?: EstadoTrajeto(selected)) }
    var carregando by remember { mutableStateOf(false) }
    var showRotinaDialog by remember { mutableStateOf(false) }
    var rotinas by remember { mutableStateOf(prefs.getRotinas()) }

    val powerManager = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    var batteryOptimized by remember {
        mutableStateOf(!powerManager.isIgnoringBatteryOptimizations(context.packageName))
    }

    fun recarregar(trajeto: TrajetoMonitorado, boost: Boolean = false) {
        scope.launch {
            carregando = true
            estado = repo.getCachedSnapshot(trajeto.id) ?: EstadoTrajeto(trajeto)
            if (boost) {
                prefs.activateBoost()
                BusUpdateWorker.enqueueImmediate(context)
            }
            estado = repo.atualizarTrajeto(trajeto)
            carregando = false
        }
    }

    LaunchedEffect(selected.id) {
        recarregar(selected)
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Time Bus DF", fontWeight = FontWeight.Bold) },
                actions = {
                    TextButton(onClick = { showRotinaDialog = true }) {
                        Text("Rotinas")
                    }
                    TextButton(onClick = { recarregar(selected, boost = true) }) {
                        Text("Atualizar")
                    }
                }
            )
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            if (carregando) {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            }

            if (batteryOptimized) {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color(0xFFFEF3C7))
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = "Libere a otimização de bateria para o widget atualizar em rotina.",
                            style = MaterialTheme.typography.bodySmall,
                            color = Color(0xFF78350F),
                            modifier = Modifier.weight(1f)
                        )
                        TextButton(onClick = {
                            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                                data = Uri.parse("package:${context.packageName}")
                            }
                            context.startActivity(intent)
                            batteryOptimized = !powerManager.isIgnoringBatteryOptimizations(context.packageName)
                        }) {
                            Text("Liberar")
                        }
                    }
                }
            }

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                PresetTrajetos.todos.forEach { trajeto ->
                    FilterChip(
                        selected = trajeto.id == selected.id,
                        onClick = { selected = trajeto },
                        label = { Text("${trajeto.linha} • ${trajeto.paradaCurta}") }
                    )
                }
            }

            HeroCard(estado = estado)

            estado.erro?.let { msg ->
                Text(
                    text = msg,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error
                )
            }

            Text(
                text = "Horários de hoje (${estado.todasHoje.size})",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold
            )

            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                items(estado.todasHoje) { chegada ->
                    ArrivalRow(
                        chegada = chegada,
                        isProximo = chegada == estado.proximo
                    )
                }
            }
        }
    }

    if (showRotinaDialog) {
        RotinaDialog(
            trajeto = selected,
            rotinas = rotinas.filter { it.trajetoId == selected.id },
            onDismiss = { showRotinaDialog = false },
            onAdd = { inicioMin, fimMin ->
                val nova = JanelaRotina(
                    id = UUID.randomUUID().toString(),
                    trajetoId = selected.id,
                    horaInicioMin = inicioMin,
                    horaFimMin = fimMin
                )
                rotinas = rotinas + nova
                prefs.saveRotinas(rotinas)
            },
            onToggle = { id, ativa ->
                rotinas = rotinas.map { if (it.id == id) it.copy(ativa = ativa) else it }
                prefs.saveRotinas(rotinas)
            },
            onDelete = { id ->
                rotinas = rotinas.filterNot { it.id == id }
                prefs.saveRotinas(rotinas)
            }
        )
    }
}

@Composable
private fun HeroCard(estado: EstadoTrajeto) {
    val nowMs = System.currentTimeMillis()
    val proximo = estado.proximo

    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF0F172A))
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "${estado.trajeto.linha} • ${estado.trajeto.paradaCurta}",
                    color = Color.White,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
                val isGps = proximo?.fonte == FonteHorario.TEMPO_REAL
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = if (isGps) Color(0xFF14532D) else Color(0xFF78350F)
                ) {
                    Text(
                        text = when {
                            proximo == null -> "Sem dados"
                            isGps -> "GPS"
                            else -> "Tabela"
                        },
                        color = if (isGps) Color(0xFF4ADE80) else Color(0xFFFBBF24),
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }
            }

            Text(
                text = estado.trajeto.paradaNome,
                color = Color(0xFF94A3B8),
                style = MaterialTheme.typography.bodySmall
            )

            if (proximo != null) {
                val min = ((proximo.horarioEpochMs - nowMs) / 60_000L).coerceAtLeast(0L)
                Row(
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Text(
                        text = if (min <= 90) "em $min min" else proximo.horarioFormatado,
                        color = Color.White,
                        style = MaterialTheme.typography.displaySmall,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = "às ${proximo.horarioFormatado}",
                        color = Color(0xFFCBD5E1),
                        style = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.padding(bottom = 4.dp)
                    )
                }
            } else {
                Text(
                    text = "Sem mais viagens previstas hoje",
                    color = Color(0xFFCBD5E1),
                    style = MaterialTheme.typography.titleMedium
                )
            }

            estado.seguinte?.let { seg ->
                val segMin = ((seg.horarioEpochMs - nowMs) / 60_000L).coerceAtLeast(0L)
                Text(
                    text = "Seguinte: ${seg.horarioFormatado} (em $segMin min)",
                    color = Color(0xFF94A3B8),
                    style = MaterialTheme.typography.bodyMedium
                )
            }
        }
    }
}

@Composable
private fun ArrivalRow(chegada: ChegadaOnibus, isProximo: Boolean) {
    val bgColor = when {
        isProximo -> Color(0xFFDCFCE7)
        chegada.passou -> Color(0xFFF1F5F9)
        else -> Color.White
    }
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (chegada.passou) 0.5f else 1f),
        colors = CardDefaults.cardColors(containerColor = bgColor)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = chegada.horarioFormatado,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = if (isProximo) FontWeight.Bold else FontWeight.Medium
            )
            Text(
                text = when {
                    isProximo && chegada.fonte == FonteHorario.TEMPO_REAL -> "Próximo • GPS"
                    isProximo -> "Próximo • Tabela"
                    chegada.passou -> "Passou"
                    else -> "Programado"
                },
                style = MaterialTheme.typography.bodySmall,
                color = Color(0xFF475569)
            )
        }
    }
}

@Composable
private fun RotinaDialog(
    trajeto: TrajetoMonitorado,
    rotinas: List<JanelaRotina>,
    onDismiss: () -> Unit,
    onAdd: (Int, Int) -> Unit,
    onToggle: (String, Boolean) -> Unit,
    onDelete: (String) -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Janelas de Rotina (${trajeto.linha})") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = "Atualiza a cada 2 min automaticamente nos horários abaixo (Seg–Sex):",
                    style = MaterialTheme.typography.bodySmall
                )
                rotinas.forEach { r ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("${formatMin(r.horaInicioMin)} – ${formatMin(r.horaFimMin)}")
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Switch(checked = r.ativa, onCheckedChange = { onToggle(r.id, it) })
                            TextButton(onClick = { onDelete(r.id) }) { Text("X") }
                        }
                    }
                }
                Spacer(modifier = Modifier.height(4.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { onAdd(6 * 60 + 30, 8 * 60) }) {
                        Text("+ 06:30–08:00")
                    }
                    OutlinedButton(onClick = { onAdd(17 * 60 + 30, 19 * 60) }) {
                        Text("+ 17:30–19:00")
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = onDismiss) { Text("Fechar") }
        }
    )
}

private fun formatMin(totalMin: Int): String =
    "%02d:%02d".format(totalMin / 60, totalMin % 60)
