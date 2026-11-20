package com.timebus.df.data

import android.content.Context
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.EtaCalculator
import com.timebus.df.domain.ParadaRota
import com.timebus.df.domain.ServicoHorario
import com.timebus.df.domain.TrajetoMonitorado
import com.timebus.df.domain.VeiculoGps

class TrajetoRepository(
    context: Context,
    private val api: MobilibusApiClient = MobilibusApiClient(),
    private val cache: TrajetoCache = TrajetoCache(context)
) {
    fun getCachedSnapshot(trajetoId: String): EstadoTrajeto? = cache.getSnapshot(trajetoId)

    suspend fun atualizarTrajeto(
        trajeto: TrajetoMonitorado,
        agoraMs: Long = System.currentTimeMillis()
    ): EstadoTrajeto {
        val timetable = carregarTimetable(trajeto.routeId)
        var erroGps: String? = null
        var tripDetails = carregarTripDetails(trajeto.tripId)
        var veiculos = try {
            api.getVehicles(trajeto.tripId).map {
                VeiculoGps(
                    vehicleId = it.vehicleId ?: "",
                    lat = it.lat,
                    lng = it.lng,
                    heading = it.heading,
                    seq = it.seq,
                    startTime = it.startTime,
                    positionTime = it.positionTime,
                    delay = it.delay
                )
            }
        } catch (_: Exception) {
            erroGps = "Sem conexão para GPS; exibindo tabela"
            emptyList()
        }

        // Para paradas de início de viagem (ex.: 0.092 no km 81,4 sul), acompanha o ônibus chegando na viagem anterior
        if (veiculos.isEmpty() && trajeto.inboundTripId != null && erroGps == null) {
            val inboundVehicles = runCatching { api.getVehicles(trajeto.inboundTripId) }.getOrNull()
            if (!inboundVehicles.isNullOrEmpty()) {
                val inboundDetails = carregarTripDetails(trajeto.inboundTripId)
                if (inboundDetails != null) {
                    tripDetails = inboundDetails
                    veiculos = inboundVehicles.map {
                        VeiculoGps(
                            vehicleId = it.vehicleId ?: "",
                            lat = it.lat,
                            lng = it.lng,
                            heading = it.heading,
                            seq = it.seq,
                            startTime = it.startTime,
                            positionTime = it.positionTime,
                            delay = it.delay
                        )
                    }
                }
            }
        }

        if (timetable == null) {
            val snapshot = cache.getSnapshot(trajeto.id)
            return snapshot?.copy(erro = "Sem internet e sem tabela em cache")
                ?: EstadoTrajeto(
                    trajeto = trajeto,
                    atualizadoEmMs = agoraMs,
                    erro = "Sem internet para carregar horários"
                )
        }

        val servicos = timetable.timetable.directions
            .firstOrNull { it.directionId == trajeto.directionId }
            ?.services
            ?.map {
                ServicoHorario(
                    days = it.days,
                    startDate = it.start,
                    endDate = it.end,
                    departures = it.departures.map { d -> d.dep }
                )
            }
            ?: emptyList()

        val paradas = tripDetails?.stops?.map {
            ParadaRota(
                stopId = it.stopId,
                lat = it.lat,
                lng = it.lng,
                offsetSeconds = it.offsetSeconds,
                name = it.name
            )
        } ?: emptyList()

        val estadoAnterior = cache.getSnapshot(trajeto.id)

        val estado = EtaCalculator.calcular(
            trajeto = trajeto,
            servicos = servicos,
            paradasRota = paradas,
            veiculos = veiculos,
            agoraMs = agoraMs,
            estadoAnterior = estadoAnterior
        ).copy(erro = erroGps)

        cache.saveSnapshot(trajeto.id, estado)
        return estado
    }

    private suspend fun carregarTimetable(routeId: String): TimetableResponseDto? {
        cache.getTimetable(routeId)?.let { return it }
        return try {
            api.getTimetable(routeId).also { cache.saveTimetable(routeId, it) }
        } catch (_: Exception) {
            cache.getTimetable(routeId, allowExpired = true)
        }
    }

    private suspend fun carregarTripDetails(tripId: String): TripDetailsResponseDto? {
        cache.getTripDetails(tripId)?.let { return it }
        return try {
            api.getTripDetails(tripId).also { cache.saveTripDetails(tripId, it) }
        } catch (_: Exception) {
            cache.getTripDetails(tripId, allowExpired = true)
        }
    }
}
