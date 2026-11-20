package com.timebus.df.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimeBusScreen(initialTrajetoId: String?) {
    val context = LocalContext.current
    val colors = rememberTimeBusColors()
    val repo = remember { TrajetoRepository(context) }
    val prefs = remember { RotinaPreferences(context) }
    val scope = rememberCoroutineScope()

    var selected by remember { mutableStateOf(PresetTrajetos.porId(initialTrajetoId)) }
    var estado by remember { mutableStateOf(repo.getCachedSnapshot(selected.id) ?: EstadoTrajeto(selected)) }
    var carregando by remember { mutableStateOf(false) }
    var showRotinaDialog by remember { mutableStateOf(false) }
    var showPast by remember { mutableStateOf(false) }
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
        showPast = false
        recarregar(selected)
    }

    Scaffold(
        containerColor = colors.bg,
        topBar = {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(start = 16.dp, end = 8.dp, top = 6.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "Time Bus",
                    color = colors.textPrimary,
                    fontFamily = FontFamily.SansSerif,
                    fontWeight = FontWeight.Black,
                    fontSize = 20.sp
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { showRotinaDialog = true }) {
                        Text("Rotinas", color = colors.textSecondary, fontWeight = FontWeight.SemiBold)
                    }
                    TextButton(onClick = { recarregar(selected, boost = true) }) {
                        Text("Atualizar", color = colors.green, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            if (carregando) {
                LinearProgressIndicator(
                    modifier = Modifier.fillMaxWidth(),
                    color = colors.green,
                    trackColor = colors.surfaceVariant
                )
            }

            if (batteryOptimized) {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    colors = CardDefaults.cardColors(containerColor = colors.surface),
                    border = BorderStroke(1.dp, colors.amber.copy(alpha = 0.5f))
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "Libere a bateria em 2º plano para a rotina de 60s.",
                            color = colors.textPrimary,
                            fontSize = 12.sp,
                            modifier = Modifier.weight(1f)
                        )
                        TextButton(onClick = {
                            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                                data = Uri.parse("package:${context.packageName}")
                            }
                            context.startActivity(intent)
                            batteryOptimized = !powerManager.isIgnoringBatteryOptimizations(context.packageName)
                        }) {
                            Text("Liberar", color = colors.amber, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            // Seletor horizontal compacto: 1 linha sem esmagar a tela
            LazyRow(
                contentPadding = PaddingValues(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(PresetTrajetos.todos, key = { it.id }) { trajeto ->
                    val active = trajeto.id == selected.id
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = if (active) colors.textPrimary else colors.surface,
                        border = BorderStroke(1.dp, if (active) colors.textPrimary else colors.border),
                        modifier = Modifier.clickable { selected = trajeto }
                    ) {
                        Column(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                        ) {
                            Text(
                                text = trajeto.linha,
                                color = if (active) colors.bg else colors.textPrimary,
                                fontWeight = FontWeight.Black,
                                fontSize = 14.sp,
                                style = TextStyle(fontFeatureSettings = "tnum")
                            )
                            Text(
                                text = trajeto.paradaCurta,
                                color = if (active) colors.bg.copy(alpha = 0.8f) else colors.textSecondary,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }

            Box(modifier = Modifier.padding(horizontal = 16.dp)) {
                HeroCard(estado = estado, colors = colors)
            }

            estado.erro?.let { msg ->
                Text(
                    text = msg,
                    color = colors.red,
                    fontSize = 12.sp,
                    modifier = Modifier.padding(horizontal = 16.dp)
                )
            }

            val passadas = remember(estado.todasHoje) { estado.todasHoje.filter { it.passou } }
            val futuras = remember(estado.todasHoje) { estado.todasHoje.filter { !it.passou } }

            LazyColumn(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 16.dp),
                contentPadding = PaddingValues(bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                if (passadas.isNotEmpty()) {
                    item(key = "toggle_past") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { showPast = !showPast }
                                .padding(vertical = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = if (showPast) "Ocultar ${passadas.size} anteriores" else "Ver ${passadas.size} anteriores",
                                color = colors.textSecondary,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                            Text(
                                text = if (showPast) "▲" else "▼",
                                color = colors.textMuted,
                                fontSize = 11.sp
                            )
                        }
                    }

                    if (showPast) {
                        items(passadas) { chegada ->
                            ArrivalRow(
                                chegada = chegada,
                                isProximo = false,
                                colors = colors
                            )
                        }
                    }
                }

                item(key = "header_upcoming") {
                    Text(
                        text = "PRÓXIMOS HORÁRIOS (${futuras.size})",
                        color = colors.textMuted,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.8.sp,
                        modifier = Modifier.padding(top = 4.dp, bottom = 2.dp)
                    )
                }

                items(futuras) { chegada ->
                    ArrivalRow(
                        chegada = chegada,
                        isProximo = chegada == estado.proximo,
                        colors = colors
                    )
                }
            }
        }
    }

    if (showRotinaDialog) {
        RotinaDialog(
            trajeto = selected,
            rotinas = rotinas.filter { it.trajetoId == selected.id },
            colors = colors,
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
private fun HeroCard(estado: EstadoTrajeto, colors: TimeBusColors) {
    val nowMs = System.currentTimeMillis()
    val proximo = estado.proximo

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = colors.surface),
        border = BorderStroke(1.dp, colors.border)
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "${estado.trajeto.linha} • ${estado.trajeto.paradaCurta}",
                    color = colors.textPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Spacer(modifier = Modifier.width(8.dp))
                SourceBadge(fonte = proximo?.fonte, colors = colors)
            }

            Text(
                text = "${estado.trajeto.sentido} — ${estado.trajeto.paradaNome}",
                color = colors.textSecondary,
                fontSize = 12.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )

            if (proximo != null) {
                val remMs = (proximo.horarioEpochMs - nowMs).coerceAtLeast(0L)
                val min = if (remMs < 30_000L) 0L else (remMs + 30_000L) / 60_000L
                val accent = SemanticColors.proximityColor(min, colors.isDark)

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = when {
                            min < 1L -> "Agora"
                            min <= 90L -> "$min min"
                            else -> proximo.horarioFormatado
                        },
                        color = accent,
                        fontWeight = FontWeight.Black,
                        fontSize = 36.sp,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                    Text(
                        text = "às ${proximo.horarioFormatado}",
                        color = colors.textPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 18.sp,
                        style = TextStyle(fontFeatureSettings = "tnum"),
                        modifier = Modifier.padding(bottom = 5.dp)
                    )
                }
                proximo.horarioProgramadoFormatado?.let { prog ->
                    Text(
                        text = "Deveria passar às $prog",
                        color = colors.textSecondary,
                        fontSize = 12.sp,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                }
            } else {
                Text(
                    text = "Sem mais viagens hoje",
                    color = colors.textSecondary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 18.sp
                )
            }

            estado.seguinte?.let { seg ->
                val segMin = ((seg.horarioEpochMs - nowMs) / 60_000L).coerceAtLeast(0L)
                Text(
                    text = "Seguinte: ${seg.horarioFormatado} (em $segMin min)",
                    color = colors.textSecondary,
                    fontSize = 13.sp,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
            }
        }
    }
}

@Composable
private fun SourceBadge(fonte: FonteHorario?, colors: TimeBusColors) {
    val (label, dotColor) = when (fonte) {
        FonteHorario.TEMPO_REAL -> "GPS" to colors.green
        FonteHorario.PROGRAMADO -> "Tabela" to colors.amber
        null -> "Offline" to colors.red
    }
    Surface(
        shape = RoundedCornerShape(6.dp),
        color = colors.surfaceVariant,
        border = BorderStroke(1.dp, colors.border)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Surface(modifier = Modifier.size(7.dp), shape = CircleShape, color = dotColor) {}
            Text(
                text = label,
                color = colors.textPrimary,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold
            )
        }
    }
}

@Composable
private fun ArrivalRow(
    chegada: ChegadaOnibus,
    isProximo: Boolean,
    colors: TimeBusColors
) {
    val nowMs = System.currentTimeMillis()
    val min = ((chegada.horarioEpochMs - nowMs) / 60_000L).coerceAtLeast(0L)
    val accent = if (isProximo) SemanticColors.proximityColor(min, colors.isDark) else colors.textPrimary

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (chegada.passou) 0.45f else 1f),
        shape = RoundedCornerShape(10.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (isProximo) colors.surfaceVariant else colors.surface
        ),
        border = BorderStroke(
            width = if (isProximo) 1.5.dp else 1.dp,
            color = if (isProximo) accent else colors.border
        )
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.weight(1f)
            ) {
                Text(
                    text = chegada.horarioFormatado,
                    color = accent,
                    fontSize = 17.sp,
                    fontWeight = if (isProximo) FontWeight.Black else FontWeight.Bold,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
                if (!chegada.passou && min <= 120) {
                    Text(
                        text = if (min < 1L) "agora" else "em $min min",
                        color = if (isProximo) accent else colors.textSecondary,
                        fontSize = 12.sp,
                        fontWeight = if (isProximo) FontWeight.Bold else FontWeight.Normal,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                }
            }
            Text(
                text = when {
                    isProximo && chegada.fonte == FonteHorario.TEMPO_REAL && chegada.horarioProgramadoFormatado != null ->
                        "GPS • prev. ${chegada.horarioProgramadoFormatado}"
                    isProximo && chegada.fonte == FonteHorario.TEMPO_REAL -> "Próximo • GPS"
                    isProximo -> "Próximo • Tabela"
                    chegada.passou -> "Passou"
                    else -> "Tabela"
                },
                color = colors.textSecondary,
                fontSize = 11.sp,
                fontWeight = if (isProximo) FontWeight.Bold else FontWeight.Normal
            )
        }
    }
}

@Composable
private fun RotinaDialog(
    trajeto: TrajetoMonitorado,
    rotinas: List<JanelaRotina>,
    colors: TimeBusColors,
    onDismiss: () -> Unit,
    onAdd: (Int, Int) -> Unit,
    onToggle: (String, Boolean) -> Unit,
    onDelete: (String) -> Unit
) {
    var inicioMin by remember { mutableIntStateOf(7 * 60) }
    var fimMin by remember { mutableIntStateOf(8 * 60) }

    AlertDialog(
        containerColor = colors.surface,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        onDismissRequest = onDismiss,
        title = { Text("Janelas de Rotina (${trajeto.linha})", fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = "Atualiza a cada 60s automaticamente (Seg–Sex):",
                    fontSize = 12.sp
                )
                rotinas.forEach { r ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "${formatMin(r.horaInicioMin)} – ${formatMin(r.horaFimMin)}",
                            color = colors.textPrimary,
                            fontWeight = FontWeight.Bold,
                            style = TextStyle(fontFeatureSettings = "tnum")
                        )
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Switch(checked = r.ativa, onCheckedChange = { onToggle(r.id, it) })
                            TextButton(onClick = { onDelete(r.id) }) {
                                Text("✕", color = colors.red)
                            }
                        }
                    }
                }
                Spacer(modifier = Modifier.height(2.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedButton(onClick = { inicioMin = (inicioMin - 15).coerceAtLeast(0) }) {
                        Text("-15m", fontSize = 11.sp)
                    }
                    Text(
                        text = "${formatMin(inicioMin)} – ${formatMin(fimMin)}",
                        color = colors.textPrimary,
                        fontWeight = FontWeight.Bold,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                    OutlinedButton(onClick = { fimMin = (fimMin + 15).coerceAtMost(23 * 60 + 45) }) {
                        Text("+15m", fontSize = 11.sp)
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedButton(
                        onClick = {
                            inicioMin = (inicioMin + 15).coerceAtMost(fimMin - 15)
                        },
                        modifier = Modifier.weight(1f)
                    ) {
                        Text("Início +15m", fontSize = 11.sp)
                    }
                    Button(
                        onClick = { onAdd(inicioMin, fimMin) },
                        colors = ButtonDefaults.buttonColors(containerColor = colors.green),
                        modifier = Modifier.weight(1f)
                    ) {
                        Text("Adicionar", color = Color.White, fontSize = 12.sp)
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text("Fechar", color = colors.textPrimary)
            }
        }
    )
}

private fun formatMin(totalMin: Int): String =
    "%02d:%02d".format(totalMin / 60, totalMin % 60)
