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
    val offsetSeconds: Int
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
     * Calcula as chegadas do dia (passadas, próxima e seguintes) combinando
     * Previsão em Tempo Real (GPS) com fallback para Horário Programado.
     */
    fun calcular(
        trajeto: TrajetoMonitorado,
        servicos: List<ServicoHorario>,
        paradasRota: List<ParadaRota>,
        veiculos: List<VeiculoGps>,
        agoraMs: Long = System.currentTimeMillis()
    ): EstadoTrajeto {
        val hoje = Instant.ofEpochMilli(agoraMs).atZone(zone).toLocalDate()
        val programados = calcularHorariosProgramados(trajeto, servicos, hoje, agoraMs)
        val emTempoReal = calcularPrevisoesTempoReal(trajeto, paradasRota, veiculos, hoje, agoraMs)

        // Se houver previsão em tempo real, ela vira a próxima principal e mantém a grade do dia
        val futurasProgramadas = programados.filter { !it.passou }
        val passadas = programados.filter { it.passou }

        val combinadasFuturas = if (emTempoReal.isNotEmpty()) {
            val primeiraReal = emTempoReal.first()
            // Mantém apenas horários programados posteriores à previsão GPS (+8 min de margem)
            val restoProgramado = futurasProgramadas.filter {
                it.horarioEpochMs > primeiraReal.horarioEpochMs + 8 * 60_000L
            }
            (emTempoReal + restoProgramado).sortedBy { it.horarioEpochMs }
        } else {
            futurasProgramadas
        }

        val todasHoje = (passadas + combinadasFuturas).sortedBy { it.horarioEpochMs }

        return EstadoTrajeto(
            trajeto = trajeto,
            proximo = combinadasFuturas.getOrNull(0),
            seguinte = combinadasFuturas.getOrNull(1),
            todasHoje = todasHoje,
            atualizadoEmMs = agoraMs
        )
    }

    internal fun calcularHorariosProgramados(
        trajeto: TrajetoMonitorado,
        servicos: List<ServicoHorario>,
        hoje: LocalDate,
        agoraMs: Long
    ): List<ChegadaOnibus> {
        // Mobilibus days[0] = Domingo .. days[6] = Sábado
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
            val seqIdx = veiculo.seq?.let { it - 1 }?.takeIf { it in 0..targetIndex }
            val currentIndex = seqIdx
                ?: encontrarParadaMaisProxima(veiculo, paradasRota, maxIndex = targetIndex)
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

            ChegadaOnibus(
                horarioEpochMs = arrivalMs,
                horarioFormatado = localTime.format(timeFormatter),
                fonte = FonteHorario.TEMPO_REAL,
                veiculoId = veiculo.vehicleId,
                passou = false,
                horarioProgramadoFormatado = programadoFormatado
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

    /**
     * Modelo multicritério estilo Moovit / Google Maps Transit:
     * Combina distância física de cada trecho (com fator de curvatura viária),
     * velocidade de cruzeiro por hierarquia da via, tempo de parada (embarque + frenagem/arrancada),
     * penalidade de semáforos/cruzamentos e fator de trânsito em tempo real extraído do delay do veículo.
     */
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

        // Modulação de trânsito ao vivo baseada no excesso de atraso em relação ao atraso natural da tabela sintética (40 km/h)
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
            fullSpacingMeters < 350.0 -> 7.2  // ~26 km/h (corredor urbano denso)
            fullSpacingMeters < 650.0 -> 8.3  // ~30 km/h (avenida arterial)
            else -> 10.5                      // ~38 km/h (via expressa / EPCT / EPNB)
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
        val h = parts[0].toIntOrNull() ?: return 0
        val m = parts[1].toIntOrNull() ?: return 0
        val s = parts.getOrNull(2)?.toIntOrNull() ?: 0
        val pingMs = hoje.atTime(LocalTime.of(h % 24, m, s)).atZone(zone).toInstant().toEpochMilli()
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

        // Só considera veículos que estão a até 1,5 km do traçado e ainda não passaram da parada alvo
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
