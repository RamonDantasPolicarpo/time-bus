package com.timebus.df.ui

import android.app.AlarmManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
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
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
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
import com.timebus.df.domain.JanelaRotina
import com.timebus.df.domain.NivelConfianca
import com.timebus.df.domain.PassagemRegistrada
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.domain.ProgressoTrajeto
import com.timebus.df.domain.StatusPassagem
import com.timebus.df.domain.TrajetoMonitorado
import com.timebus.df.widget.BusWidgetProvider
import com.timebus.df.worker.BusUpdateWorker
import java.util.UUID
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private const val FOREGROUND_POLLING_MS = 15_000L
private const val COUNTDOWN_TICK_MS = 1_000L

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
    var showTimeline by remember { mutableStateOf(false) }
    var rotinas by remember { mutableStateOf(prefs.getRotinas()) }
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var refreshJob by remember { mutableStateOf<Job?>(null) }

    val powerManager = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    var batteryOptimized by remember {
        mutableStateOf(!powerManager.isIgnoringBatteryOptimizations(context.packageName))
    }
    var exactAlarmMissing by remember {
        mutableStateOf(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms())
    }

    val lifecycleOwner = LocalLifecycleOwner.current
    var isResumed by remember {
        mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    batteryOptimized = !powerManager.isIgnoringBatteryOptimizations(context.packageName)
                    exactAlarmMissing = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()
                    nowMs = System.currentTimeMillis()
                    isResumed = true
                }
                Lifecycle.Event.ON_PAUSE -> {
                    isResumed = false
                    refreshJob?.cancel()
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            refreshJob?.cancel()
        }
    }

    fun recarregar(
        trajeto: TrajetoMonitorado,
        modoRapido: Boolean = false,
        resetToCache: Boolean = false
    ) {
        refreshJob?.cancel()
        val job = scope.launch {
            carregando = true
            try {
                if (resetToCache) {
                    estado = repo.getCachedSnapshotSafe(trajeto.id) ?: EstadoTrajeto(trajeto)
                }
                if (modoRapido) {
                    prefs.ativarModoRapido()
                    BusUpdateWorker.enqueueImmediate(context)
                }
                val atualizado = repo.atualizarTrajeto(trajeto)
                if (selected.id == trajeto.id) {
                    estado = atualizado
                    nowMs = System.currentTimeMillis()
                }
            } finally {
                if (refreshJob == coroutineContext[Job]) {
                    carregando = false
                }
            }
        }
        refreshJob = job
    }

    LaunchedEffect(selected.id) {
        showTimeline = false
    }

    // Refresh imediato no ON_RESUME / troca de trajeto + polling automático a cada 15s em primeiro plano
    LaunchedEffect(selected.id, isResumed) {
        if (!isResumed) return@LaunchedEffect
        recarregar(selected, resetToCache = estado.trajeto.id != selected.id)
        while (isActive) {
            delay(FOREGROUND_POLLING_MS)
            recarregar(selected, resetToCache = false)
        }
    }

    // Ticker de contagem regressiva ao vivo para atualizar minutos restantes sem toque manual
    LaunchedEffect(isResumed) {
        if (!isResumed) return@LaunchedEffect
        while (isActive) {
            nowMs = System.currentTimeMillis()
            delay(COUNTDOWN_TICK_MS)
        }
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
                    TextButton(onClick = { recarregar(selected, modoRapido = true) }) {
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
                            text = "Libere a bateria em 2º plano para o Modo Rápido (30s) funcionar com a tela bloqueada.",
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

            if (exactAlarmMissing && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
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
                            text = "Autorize alarmes exatos para o widget atualizar a cada 30s sem atraso do Android.",
                            color = colors.textPrimary,
                            fontSize = 12.sp,
                            modifier = Modifier.weight(1f)
                        )
                        TextButton(onClick = {
                            val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                                data = Uri.parse("package:${context.packageName}")
                            }
                            context.startActivity(intent)
                        }) {
                            Text("Autorizar", color = colors.amber, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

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
                                text = PresentationFormatters.nomeExibicaoParada(trajeto),
                                color = if (active) colors.bg.copy(alpha = 0.8f) else colors.textSecondary,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }

            val gradeBase = estado.gradeProgramada.ifEmpty { estado.todasHoje }
            val futurosProgramados = remember(gradeBase) { gradeBase.filter { !it.passou } }

            LazyColumn(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 16.dp),
                contentPadding = PaddingValues(bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                item(key = "hero_card") {
                    HeroCard(
                        estado = estado,
                        nowMs = nowMs,
                        colors = colors,
                        showTimeline = showTimeline,
                        onToggleTimeline = { showTimeline = !showTimeline }
                    )
                }

                estado.erro?.let { msg ->
                    item(key = "error_msg") {
                        Text(
                            text = msg,
                            color = colors.red,
                            fontSize = 12.sp
                        )
                    }
                }

                if (estado.veiculosTempoReal.isNotEmpty()) {
                    item(key = "header_gps") {
                        Text(
                            text = "PREVISÕES EM TEMPO REAL (${estado.veiculosTempoReal.size})",
                            color = colors.green,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.8.sp,
                            modifier = Modifier.padding(top = 6.dp, bottom = 2.dp)
                        )
                    }
                    items(
                        items = estado.veiculosTempoReal,
                        key = { "gps_${it.veiculoId}_${it.horarioEpochMs}" }
                    ) { chegada ->
                        ArrivalRow(
                            chegada = chegada,
                            nowMs = nowMs,
                            isProximo = chegada == estado.proximo,
                            colors = colors
                        )
                    }
                }

                item(key = "header_passagens") {
                    Text(
                        text = "PASSAGENS REGISTRADAS HOJE (${estado.passagensHoje.size})",
                        color = colors.textSecondary,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.8.sp,
                        modifier = Modifier.padding(top = 8.dp, bottom = 2.dp)
                    )
                }

                if (estado.passagensHoje.isEmpty()) {
                    item(key = "passagens_empty") {
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(10.dp),
                            colors = CardDefaults.cardColors(containerColor = colors.surface),
                            border = BorderStroke(1.dp, colors.border)
                        ) {
                            Text(
                                text = "Nenhuma passagem registrada hoje para esta parada.",
                                color = colors.textMuted,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)
                            )
                        }
                    }
                } else {
                    items(
                        items = estado.passagensHoje,
                        key = { "passagem_${it.id}_${it.horarioPrevistoEpochMs}" }
                    ) { passagem ->
                        PassagemRow(
                            passagem = passagem,
                            colors = colors
                        )
                    }
                }

                item(key = "header_programados") {
                    Text(
                        text = "HORÁRIOS PROGRAMADOS (${futurosProgramados.size} restantes)",
                        color = colors.textMuted,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.8.sp,
                        modifier = Modifier.padding(top = 8.dp, bottom = 2.dp)
                    )
                }

                items(
                    items = futurosProgramados,
                    key = { "prog_${it.horarioEpochMs}_${it.horarioFormatado}" }
                ) { chegada ->
                    ArrivalRow(
                        chegada = chegada,
                        nowMs = nowMs,
                        isProximo = estado.veiculosTempoReal.isEmpty() && chegada == estado.proximo,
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
private fun HeroCard(
    estado: EstadoTrajeto,
    nowMs: Long,
    colors: TimeBusColors,
    showTimeline: Boolean,
    onToggleTimeline: () -> Unit
) {
    val proximo = estado.proximo
    val idadeAtualizacao = PresentationFormatters.calcularIdadeAtualizacaoSegundos(
        atualizadoEmMs = estado.atualizadoEmMs,
        idadeSnapshotSegundos = estado.idadeSnapshotSegundos,
        nowMs = nowMs
    )
    val frescorText = PresentationFormatters.formatarFrescor(idadeAtualizacao)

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
                    text = "${estado.trajeto.linha} • ${PresentationFormatters.nomeExibicaoParada(estado.trajeto)}",
                    color = colors.textPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Spacer(modifier = Modifier.width(8.dp))
                ConfiancaBadge(confianca = proximo?.confianca, colors = colors)
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = estado.trajeto.paradaNome,
                    color = colors.textSecondary,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = frescorText,
                    color = colors.textMuted,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
            }

            if (proximo != null) {
                val min = proximo.minutosRestantes(nowMs)
                val accent = SemanticColors.proximityColor(min, colors.isDark)

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = when {
                            min < 1L -> "Chegando"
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

                val metaParts = buildList {
                    proximo.horarioProgramadoFormatado?.let { add("Programado: $it") }
                    proximo.horarioRealistaFormatado
                        ?.takeIf { it != proximo.horarioFormatado && it != proximo.horarioProgramadoFormatado }
                        ?.let { add("Realista: $it") }
                    PresentationFormatters.formatarAtraso(proximo.atrasoMinutos)?.let { atrasoTxt ->
                        val atr = proximo.atrasoMinutos ?: 0
                        add(if (atr > 0) "Atraso: $atrasoTxt" else atrasoTxt)
                    }
                    if (proximo.confianca == NivelConfianca.SINAL_FRACO && proximo.idadeSinalSegundos != null) {
                        add("Sinal há ${proximo.idadeSinalSegundos}s")
                    }
                }
                if (metaParts.isNotEmpty()) {
                    Text(
                        text = metaParts.joinToString(" • "),
                        color = if ((proximo.atrasoMinutos ?: 0) > 10 || proximo.confianca == NivelConfianca.SINAL_FRACO) {
                            colors.amber
                        } else {
                            colors.textSecondary
                        },
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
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

            // Barra de progresso do trajeto e timeline expansível das paradas
            estado.progresso?.let { prog ->
                RouteProgressSection(
                    progresso = prog,
                    colors = colors,
                    expanded = showTimeline,
                    onToggle = onToggleTimeline
                )
            }

            estado.seguinte?.let { seg ->
                val segMin = seg.minutosRestantes(nowMs)
                val segConfianca = PresentationFormatters.confiancaLabel(seg.confianca)
                Text(
                    text = "Seguinte: ${seg.horarioFormatado} (em $segMin min • $segConfianca)",
                    color = colors.textSecondary,
                    fontSize = 12.sp,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
            }
        }
    }
}

@Composable
private fun RouteProgressSection(
    progresso: ProgressoTrajeto,
    colors: TimeBusColors,
    expanded: Boolean,
    onToggle: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = colors.surfaceVariant,
        border = BorderStroke(1.dp, colors.border),
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onToggle() }
    ) {
        Column(
            modifier = Modifier.padding(10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            LinearProgressIndicator(
                progress = { progresso.progressoFracao },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp),
                color = colors.green,
                trackColor = colors.border
            )
            Text(
                text = "Agora em: ${progresso.paradaAtualNome}",
                color = colors.textPrimary,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = if (progresso.paradasRestantes == 0) {
                        "Na sua parada"
                    } else {
                        "Faltam ${progresso.paradasRestantes} paradas (${progresso.distanciaRestanteKm} km)"
                    },
                    color = colors.textSecondary,
                    fontSize = 11.sp,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
                Text(
                    text = if (expanded) "Ocultar paradas ▲" else "Ver paradas ▼",
                    color = colors.green,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold
                )
            }

            if (expanded && progresso.timeline.isNotEmpty()) {
                Column(
                    modifier = Modifier.padding(top = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    progresso.timeline.forEach { stop ->
                        val dotColor = when {
                            stop.atual -> colors.green
                            stop.alvo -> colors.amber
                            else -> colors.textMuted
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Surface(
                                modifier = Modifier.size(if (stop.atual || stop.alvo) 8.dp else 5.dp),
                                shape = CircleShape,
                                color = dotColor
                            ) {}
                            Text(
                                text = when {
                                    stop.atual -> "${stop.nome} (Veículo aqui)"
                                    stop.alvo -> "${stop.nome} (Sua parada)"
                                    else -> stop.nome
                                },
                                color = when {
                                    stop.atual -> colors.green
                                    stop.alvo -> colors.textPrimary
                                    stop.passou -> colors.textMuted
                                    else -> colors.textSecondary
                                },
                                fontSize = 11.sp,
                                fontWeight = if (stop.atual || stop.alvo) FontWeight.Bold else FontWeight.Normal,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ConfiancaBadge(confianca: NivelConfianca?, colors: TimeBusColors) {
    val label = PresentationFormatters.confiancaLabel(confianca)
    val dotColor = SemanticColors.confiancaColor(confianca, colors.isDark)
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
    nowMs: Long,
    isProximo: Boolean,
    colors: TimeBusColors
) {
    val min = chegada.minutosRestantes(nowMs)
    val accent = if (isProximo) SemanticColors.proximityColor(min, colors.isDark) else colors.textPrimary
    val confiancaColor = SemanticColors.confiancaColor(chegada.confianca, colors.isDark)
    val confiancaLabel = PresentationFormatters.confiancaLabel(chegada.confianca)
    val detailParts = buildList {
        add(confiancaLabel)
        chegada.veiculoId?.takeIf { it.isNotBlank() }?.let { add("Veíc. $it") }
        chegada.horarioProgramadoFormatado
            ?.takeIf { it != chegada.horarioFormatado }
            ?.let { add("Prog. $it") }
    }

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
                        text = if (min < 1L) "chegando" else "em $min min",
                        color = if (isProximo) accent else colors.textSecondary,
                        fontSize = 12.sp,
                        fontWeight = if (isProximo) FontWeight.Bold else FontWeight.Normal,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                }
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                Surface(modifier = Modifier.size(6.dp), shape = CircleShape, color = confiancaColor) {}
                Text(
                    text = detailParts.joinToString(" • "),
                    color = colors.textSecondary,
                    fontSize = 11.sp,
                    fontWeight = if (isProximo) FontWeight.Bold else FontWeight.Normal,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
            }
        }
    }
}

@Composable
private fun PassagemRow(
    passagem: PassagemRegistrada,
    colors: TimeBusColors
) {
    val statusColor = when (passagem.status) {
        StatusPassagem.CONFIRMADO_GPS -> colors.green
        StatusPassagem.GPS_PERDIDO -> colors.amber
        StatusPassagem.NAO_CONFIRMADO -> colors.textMuted
    }
    val statusLabel = PresentationFormatters.statusPassagemLabel(passagem.status)
    val atrasoLabel = PresentationFormatters.formatarAtraso(passagem.atrasoMinutos)
    val atrasoColor = when {
        passagem.atrasoMinutos == null -> colors.textSecondary
        passagem.atrasoMinutos > 0 -> colors.amber
        else -> colors.green
    }
    val subParts = buildList {
        add(statusLabel)
        passagem.veiculoId?.takeIf { it.isNotBlank() }?.let { add("Veíc. $it") }
    }

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        colors = CardDefaults.cardColors(containerColor = colors.surface),
        border = BorderStroke(1.dp, colors.border)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = PresentationFormatters.formatarHorarioPassagem(passagem),
                    color = colors.textPrimary,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    style = TextStyle(fontFeatureSettings = "tnum"),
                    modifier = Modifier.weight(1f)
                )
                atrasoLabel?.let { txt ->
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = txt,
                        color = atrasoColor,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        style = TextStyle(fontFeatureSettings = "tnum")
                    )
                }
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Surface(modifier = Modifier.size(6.dp), shape = CircleShape, color = statusColor) {}
                Text(
                    text = subParts.joinToString(" • "),
                    color = colors.textSecondary,
                    fontSize = 11.sp,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
            }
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
                    text = "Ativa o Modo Rápido (30s) automaticamente (Seg–Sex):",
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
