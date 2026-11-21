package com.timebus.df.domain

import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

data class ParadaRota(
    val stopId: String,
    val lat: Double,
    val lng: Double,
    val offsetSeconds: Int,
    val name: String = ""
)

data class VeiculoGps(
    val vehicleId: String,
    val lat: Double,
    val lng: Double,
    val heading: Int = 0,
    val seq: Int? = null,
    val startTime: String? = null,
    val positionTime: String? = null,
    val delay: Int? = null
)

data class ServicoHorario(
    val days: List<Boolean>,
    val startDate: String,
    val endDate: String,
    val departures: List<String>
)

object EtaCalculator {
    private val zone: ZoneId = ZoneId.of("America/Sao_Paulo")
    private val timeFormatter: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

    /**
     * Calcula as chegadas do dia combinando Previsão em Tempo Real (GPS) com
     * estabilização EMA + trava monotônica, progresso da rota e grade programada.
     */
    fun calcular(
        trajeto: TrajetoMonitorado,
        servicos: List<ServicoHorario>,
        paradasRota: List<ParadaRota>,
        veiculos: List<VeiculoGps>,
        agoraMs: Long = System.currentTimeMillis(),
        estadoAnterior: EstadoTrajeto? = null
    ): EstadoTrajeto {
        val hoje = Instant.ofEpochMilli(agoraMs).atZone(zone).toLocalDate()
        val programados = calcularHorariosProgramados(trajeto, servicos, hoje, agoraMs)
        val brutosTempoReal = calcularPrevisoesTempoReal(trajeto, paradasRota, veiculos, hoje, agoraMs)

        // Aplica filtro EMA + trava monotônica usando a leitura anterior do mesmo veículo
        val anterioresPorVeiculo = estadoAnterior?.veiculosTempoReal
            ?.mapNotNull { c -> c.veiculoId?.let { id -> id to c } }
            ?.toMap()
            ?: emptyMap()
        val tempoDecorridoMs = estadoAnterior?.atualizadoEmMs
            ?.takeIf { it > 0L }
            ?.let { (agoraMs - it).coerceAtLeast(0L) }
            ?: 0L

        val emTempoReal = brutosTempoReal.map { nova ->
            val anterior = nova.veiculoId?.let { anterioresPorVeiculo[it] }
                ?: estadoAnterior?.proximo?.takeIf { it.veiculoId != null && it.veiculoId == nova.veiculoId }
            estabilizarPrevisao(nova, anterior, tempoDecorridoMs, agoraMs)
        }.sortedBy { it.horarioEpochMs }

        val futurasProgramadas = programados.filter { !it.passou }
        val passadas = programados.filter { it.passou }

        val combinadasFuturas = if (emTempoReal.isNotEmpty()) {
            val primeiraReal = emTempoReal.first()
            val restoProgramado = futurasProgramadas.filter {
                it.horarioEpochMs > primeiraReal.horarioEpochMs + 8 * 60_000L
            }
            (emTempoReal + restoProgramado).sortedBy { it.horarioEpochMs }
        } else {
            futurasProgramadas
        }

        val proximo = combinadasFuturas.getOrNull(0)
        val progresso = proximo?.takeIf { it.fonte == FonteHorario.TEMPO_REAL }?.let { prox ->
            val veiculo = veiculos.firstOrNull { it.vehicleId == prox.veiculoId }
            if (veiculo != null) construirProgressoTrajeto(trajeto, paradasRota, veiculo) else null
        }

        return EstadoTrajeto(
            trajeto = trajeto,
            proximo = proximo,
            seguinte = combinadasFuturas.getOrNull(1),
            todasHoje = (passadas + combinadasFuturas).sortedBy { it.horarioEpochMs },
            veiculosTempoReal = emTempoReal,
            gradeProgramada = programados,
            progresso = progresso,
            atualizadoEmMs = agoraMs
        )
    }

    /**
     * Filtro EMA + Trava Monotônica (Ratchet) estilo Moovit / Google Maps:
     * - Se o ônibus parou em semáforo/ponto e o ETA bruto subiu até 120s, segura os minutos
     *   restantes anteriores (não deixa o contador subir na tela, apenas espera o tempo passar).
     * - Se o atraso piorar mais de 120s (engarrafamento real) ou quando o ônibus avança,
     *   suaviza com EMA (65% anterior + 35% novo).
     */
    internal fun estabilizarPrevisao(
        nova: ChegadaOnibus,
        anterior: ChegadaOnibus?,
        tempoDecorridoMs: Long,
        agoraMs: Long
    ): ChegadaOnibus {
        if (anterior == null || anterior.fonte != FonteHorario.TEMPO_REAL) return nova
        if (tempoDecorridoMs <= 0L || tempoDecorridoMs > 10 * 60_000L) return nova

        val deltaEpochMs = nova.horarioEpochMs - anterior.horarioEpochMs
        val remAnteriorNoMomentoMs = (anterior.horarioEpochMs - (agoraMs - tempoDecorridoMs)).coerceAtLeast(0L)

        val estabilizadoMs = when {
            // Pequena piora (<= 120s, ex.: semáforo): segura o tempo restante que já era exibido (ou o novo, o que for menor)
            deltaEpochMs in 1L..120_000L -> {
                val tetoMonotonicoMs = agoraMs + remAnteriorNoMomentoMs
                minOf(nova.horarioEpochMs, tetoMonotonicoMs)
            }
            // Piora grande (> 120s, trânsito pesado) ou avanço normal: suaviza com EMA
            else -> {
                (anterior.horarioEpochMs * 0.65 + nova.horarioEpochMs * 0.35).roundToLong()
            }
        }.coerceAtLeast(agoraMs)

        val localTime = Instant.ofEpochMilli(estabilizadoMs).atZone(zone).toLocalTime()
        return nova.copy(
            horarioEpochMs = estabilizadoMs,
            horarioFormatado = localTime.format(timeFormatter)
        )
    }

    private fun Double.roundToLong(): Long = kotlin.math.round(this).toLong()

    private fun construirProgressoTrajeto(
        trajeto: TrajetoMonitorado,
        paradasTrajeto: List<ParadaRota>,
        veiculo: VeiculoGps
    ): ProgressoTrajeto? {
        val targetIndex = paradasTrajeto.indexOfFirst { it.stopId == trajeto.stopId }
        if (targetIndex == -1) return null
        val currentIndex = resolverIndiceParada(veiculo, paradasTrajeto, targetIndex) ?: return null

        var distMeters = 0.0
        if (currentIndex < targetIndex) {
            distMeters += haversineMeters(
                veiculo.lat,
                veiculo.lng,
                paradasTrajeto[currentIndex + 1].lat,
                paradasTrajeto[currentIndex + 1].lng
            )
            for (i in (currentIndex + 1) until targetIndex) {
                distMeters += haversineMeters(
                    paradasTrajeto[i].lat,
                    paradasTrajeto[i].lng,
                    paradasTrajeto[i + 1].lat,
                    paradasTrajeto[i + 1].lng
                )
            }
        }

        val startTimeline = (currentIndex - 1).coerceAtLeast(0)
        val timeline = (startTimeline..targetIndex).map { idx ->
            val p = paradasTrajeto[idx]
            ParadaTimeline(
                stopId = p.stopId,
                nome = p.name.ifBlank { "Parada ${idx + 1}" },
                passou = idx < currentIndex,
                atual = idx == currentIndex,
                alvo = idx == targetIndex
            )
        }

        val fracao = if (targetIndex > 0) {
            (currentIndex.toFloat() / targetIndex.toFloat()).coerceIn(0.05f, 1f)
        } else 1f

        return ProgressoTrajeto(
            paradaAtualNome = paradasTrajeto[currentIndex].name.ifBlank { "Parada ${currentIndex + 1}" },
            paradasRestantes = (targetIndex - currentIndex).coerceAtLeast(0),
            distanciaRestanteKm = ((distMeters * 1.08) / 100.0).roundToInt() / 10.0,
            progressoFracao = fracao,
            timeline = timeline
        )
    }

    private fun resolverIndiceParada(
        veiculo: VeiculoGps,
        paradas: List<ParadaRota>,
        targetIndex: Int
    ): Int? {
        val seqIdx = veiculo.seq?.let { it - 1 }?.takeIf { it in 0..targetIndex }
        return seqIdx ?: encontrarParadaMaisProxima(veiculo, paradas, maxIndex = targetIndex)
    }

    internal fun calcularHorariosProgramados(
        trajeto: TrajetoMonitorado,
        servicos: List<ServicoHorario>,
        hoje: LocalDate,
        agoraMs: Long
    ): List<ChegadaOnibus> {
        val dayIndex = hoje.dayOfWeek.value % 7
        val hojeStr = hoje.toString()

        val partidas = servicos
            .filter { servico ->
                servico.days.getOrNull(dayIndex) == true &&
                    (servico.startDate.isBlank() || hojeStr >= servico.startDate) &&
                    (servico.endDate.isBlank() || hojeStr <= servico.endDate)
            }
            .flatMap { it.departures }
            .distinct()

        return partidas.mapNotNull { dep ->
            parseDepartureMs(dep, hoje, trajeto.stopOffsetSeconds)?.let { chegadaMs ->
                val localTime = Instant.ofEpochMilli(chegadaMs).atZone(zone).toLocalTime()
                ChegadaOnibus(
                    horarioEpochMs = chegadaMs,
                    horarioFormatado = localTime.format(timeFormatter),
                    fonte = FonteHorario.PROGRAMADO,
                    passou = chegadaMs < agoraMs
                )
            }
        }.sortedBy { it.horarioEpochMs }
    }

    internal fun calcularPrevisoesTempoReal(
        trajeto: TrajetoMonitorado,
        paradasRota: List<ParadaRota>,
        veiculos: List<VeiculoGps>,
        hoje: LocalDate,
        agoraMs: Long
    ): List<ChegadaOnibus> {
        if (veiculos.isEmpty() || paradasRota.isEmpty()) return emptyList()

        val targetIndex = paradasRota.indexOfFirst { it.stopId == trajeto.stopId }
        if (targetIndex == -1) return emptyList()
        val targetOffset = paradasRota[targetIndex].offsetSeconds

        return veiculos.mapNotNull { veiculo ->
            val currentIndex = resolverIndiceParada(veiculo, paradasRota, targetIndex)
                ?: return@mapNotNull null

            val interpolatedOffset = interpolarOffsetParada(veiculo, paradasRota, currentIndex, targetIndex)
            val tableRemaining = (targetOffset - interpolatedOffset).coerceAtLeast(0)
            val kinematicRemaining = calcularTempoUrbanoMulticriterio(
                veiculo = veiculo,
                paradas = paradasRota,
                currentIndex = currentIndex,
                targetIndex = targetIndex
            )
            val ageSeconds = calcularIdadePingSegundos(veiculo.positionTime, hoje, agoraMs)
            val remainingSeconds = (maxOf(tableRemaining, kinematicRemaining) - ageSeconds).coerceAtLeast(0)
            val arrivalMs = agoraMs + remainingSeconds * 1000L
            val localTime = Instant.ofEpochMilli(arrivalMs).atZone(zone).toLocalTime()

            val programadoFormatado = veiculo.startTime
                ?.let { parseDepartureMs(it, hoje, targetOffset) }
                ?.let { Instant.ofEpochMilli(it).atZone(zone).toLocalTime().format(timeFormatter) }

            val atrasoMin = veiculo.delay?.takeIf { kotlin.math.abs(it) >= 120 }?.let { it / 60 }

            ChegadaOnibus(
                horarioEpochMs = arrivalMs,
                horarioFormatado = localTime.format(timeFormatter),
                fonte = FonteHorario.TEMPO_REAL,
                veiculoId = veiculo.vehicleId,
                passou = false,
                horarioProgramadoFormatado = programadoFormatado,
                atrasoMinutos = atrasoMin
            )
        }.sortedBy { it.horarioEpochMs }
    }

    private fun interpolarOffsetParada(
        veiculo: VeiculoGps,
        paradas: List<ParadaRota>,
        currentIndex: Int,
        targetIndex: Int
    ): Int {
        val curr = paradas[currentIndex]
        if (currentIndex >= targetIndex) {
            val distToTarget = haversineMeters(veiculo.lat, veiculo.lng, curr.lat, curr.lng)
            return if (distToTarget < 120.0) curr.offsetSeconds else (curr.offsetSeconds - 30).coerceAtLeast(0)
        }
        val next = paradas[currentIndex + 1]
        val segDist = haversineMeters(curr.lat, curr.lng, next.lat, next.lng)
        if (segDist < 10.0) return curr.offsetSeconds

        val distFromCurr = haversineMeters(curr.lat, curr.lng, veiculo.lat, veiculo.lng)
        val distToNext = haversineMeters(veiculo.lat, veiculo.lng, next.lat, next.lng)
        val fraction = (distFromCurr / (distFromCurr + distToNext)).coerceIn(0.0, 1.0)
        val deltaOffset = (next.offsetSeconds - curr.offsetSeconds).coerceAtLeast(0)
        return curr.offsetSeconds + (deltaOffset * fraction).roundToInt()
    }

    private fun calcularTempoUrbanoMulticriterio(
        veiculo: VeiculoGps,
        paradas: List<ParadaRota>,
        currentIndex: Int,
        targetIndex: Int
    ): Int {
        if (currentIndex >= targetIndex) {
            val dist = haversineMeters(veiculo.lat, veiculo.lng, paradas[targetIndex].lat, paradas[targetIndex].lng)
            return if (dist < 120.0) 0 else (dist / 6.5).roundToInt()
        }

        val currStop = paradas[currentIndex]
        val nextStop = paradas[currentIndex + 1]
        val firstSegTotal = haversineMeters(currStop.lat, currStop.lng, nextStop.lat, nextStop.lng)
        val distToNext = haversineMeters(veiculo.lat, veiculo.lng, nextStop.lat, nextStop.lng)
        val firstFraction = if (firstSegTotal > 10.0) (distToNext / firstSegTotal).coerceIn(0.0, 1.0) else 0.5

        var totalSeconds = estimarTrechoSegundos(
            straightDistMeters = distToNext,
            fullSpacingMeters = if (firstSegTotal > 10.0) firstSegTotal else distToNext
        ) * firstFraction.coerceAtLeast(0.35)

        for (i in (currentIndex + 1) until targetIndex) {
            val segDist = haversineMeters(paradas[i].lat, paradas[i].lng, paradas[i + 1].lat, paradas[i + 1].lng)
            totalSeconds += estimarTrechoSegundos(
                straightDistMeters = segDist,
                fullSpacingMeters = segDist
            )
        }

        val currInt = currStop.offsetSeconds
        val delay = veiculo.delay ?: 0
        if (currInt > 300 && delay != 0) {
            val naturalLag = 0.45 * currInt
            val excessDelay = delay - naturalLag
            val trafficFactor = (1.0 + (excessDelay / (currInt + 900.0)) * 0.35).coerceIn(0.88, 1.30)
            totalSeconds *= trafficFactor
        }

        return totalSeconds.roundToInt()
    }

    private fun estimarTrechoSegundos(
        straightDistMeters: Double,
        fullSpacingMeters: Double
    ): Double {
        if (straightDistMeters <= 1.0 || fullSpacingMeters > 1500.0) return 0.0
        val curvature = if (fullSpacingMeters < 500.0) 1.12 else 1.05
        val roadDist = straightDistMeters * curvature
        val cruiseSpeedMps = when {
            fullSpacingMeters < 350.0 -> 7.2
            fullSpacingMeters < 650.0 -> 8.3
            else -> 10.5
        }
        val driveSeconds = roadDist / cruiseSpeedMps
        val dwellSeconds = 14.0
        val signalSeconds = if (fullSpacingMeters < 500.0) 7.0 else 3.0
        return driveSeconds + dwellSeconds + signalSeconds
    }

    private fun calcularIdadePingSegundos(
        positionTime: String?,
        hoje: LocalDate,
        agoraMs: Long
    ): Int {
        if (positionTime.isNullOrBlank()) return 0
        val parts = positionTime.split(":")
        if (parts.size < 2) return 0
        val h = parts[0].toIntOrNull()?.takeIf { it in 0..23 } ?: return 0
        val m = parts[1].toIntOrNull()?.takeIf { it in 0..59 } ?: return 0
        val s = (parts.getOrNull(2)?.toIntOrNull() ?: 0).coerceIn(0, 59)
        var pingMs = hoje.atTime(LocalTime.of(h, m, s)).atZone(zone).toInstant().toEpochMilli()
        // Se ping foi às 23:59 e agora é 00:01, ajusta para o dia anterior
        if (pingMs > agoraMs + 12 * 3600_000L) {
            pingMs -= 24 * 3600_000L
        }
        return ((agoraMs - pingMs) / 1000L).toInt().coerceIn(0, 120)
    }

    private fun encontrarParadaMaisProxima(
        veiculo: VeiculoGps,
        paradas: List<ParadaRota>,
        maxIndex: Int
    ): Int? {
        var bestIdx = -1
        var bestDist = Double.MAX_VALUE

        for (i in paradas.indices) {
            val dist = haversineMeters(veiculo.lat, veiculo.lng, paradas[i].lat, paradas[i].lng)
            if (dist < bestDist) {
                bestDist = dist
                bestIdx = i
            }
        }

        if (bestIdx == -1 || bestDist > 1500.0 || bestIdx > maxIndex) return null
        return bestIdx
    }

    private fun parseDepartureMs(dep: String, hoje: LocalDate, offsetSeconds: Int): Long? {
        val parts = dep.split(":")
        if (parts.size < 2) return null
        val hour = parts[0].toIntOrNull() ?: return null
        val minute = parts[1].toIntOrNull() ?: return null

        val extraDays = (hour / 24).toLong()
        val normalizedHour = hour % 24
        val baseDateTime = hoje.plusDays(extraDays).atTime(LocalTime.of(normalizedHour, minute))
        return baseDateTime.plusSeconds(offsetSeconds.toLong())
            .atZone(zone)
            .toInstant()
            .toEpochMilli()
    }

    private fun haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val r = 6371000.0
        val dLat = Math.toRadians(lat2 - lat1)
        val dLon = Math.toRadians(lon2 - lon1)
        val a = sin(dLat / 2) * sin(dLat / 2) +
            cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) *
            sin(dLon / 2) * sin(dLon / 2)
        val c = 2 * atan2(sqrt(a), sqrt(1 - a))
        return (r * c).roundToInt().toDouble()
    }
}
