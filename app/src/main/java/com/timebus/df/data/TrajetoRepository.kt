package com.timebus.df.data

import android.content.Context
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.EtaCalculator
import com.timebus.df.domain.ParadaRota
import com.timebus.df.domain.ServicoHorario
import com.timebus.df.domain.TrajetoMonitorado
import com.timebus.df.domain.VeiculoGps
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class TrajetoRepository(
    private val cloud: CloudDataSource,
    private val mobilibus: MobilibusDataSource,
    private val cache: TrajetoCacheStore,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val stateMutex: Mutex = Mutex()
) {
    constructor(context: Context) : this(
        cloud = CloudApiClient(),
        mobilibus = MobilibusApiClient(),
        cache = TrajetoCache(context),
        stateMutex = sharedMutex
    )

    fun getCachedSnapshot(trajetoId: String): EstadoTrajeto? = cache.getSnapshot(trajetoId)

    suspend fun getCachedSnapshotSafe(trajetoId: String): EstadoTrajeto? =
        stateMutex.withLock { cache.getSnapshot(trajetoId) }

    suspend fun atualizarTrajeto(
        trajeto: TrajetoMonitorado,
        agoraMs: Long = clock()
    ): EstadoTrajeto = stateMutex.withLock {
        currentCoroutineContext().ensureActive()

        // 1. Caminho principal (cliente fino): 1 chamada única para o backend na nuvem
        if (cloud.isConfigured) {
            try {
                val estadoNuvem = cloud.getEstado(trajeto)
                currentCoroutineContext().ensureActive()
                cache.saveSnapshot(trajeto.id, estadoNuvem)
                return@withLock estadoNuvem
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Fallback automático para Mobilibus direto apenas em erro/timeout da nuvem
            }
        }

        // 2. Fallback direto na Mobilibus + EtaCalculator
        atualizarViaMobilibus(trajeto, agoraMs)
    }

    private suspend fun atualizarViaMobilibus(
        trajeto: TrajetoMonitorado,
        agoraMs: Long
    ): EstadoTrajeto {
        val timetable = carregarTimetable(trajeto.routeId)
        var erroGps: String? = null
        var tripDetails = carregarTripDetails(trajeto.tripId)
        var veiculos = try {
            mobilibus.getVehicles(trajeto.tripId).map { it.toDomain() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            erroGps = "Sem conexão para GPS; exibindo Horário Programado"
            emptyList()
        }

        // Para paradas de início de viagem (ex.: 0.092 no km 81,4 sul), acompanha o ônibus chegando na viagem anterior
        if (veiculos.isEmpty() && trajeto.inboundTripId != null && erroGps == null) {
            val inboundVehicles = try {
                mobilibus.getVehicles(trajeto.inboundTripId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            if (!inboundVehicles.isNullOrEmpty()) {
                val inboundDetails = carregarTripDetails(trajeto.inboundTripId)
                if (inboundDetails != null) {
                    tripDetails = inboundDetails
                    veiculos = inboundVehicles.map { it.toDomain() }
                }
            }
        }

        currentCoroutineContext().ensureActive()

        if (timetable == null) {
            val snapshot = cache.getSnapshot(trajeto.id)
            return snapshot?.copy(erro = "Sem internet e sem Horário Programado em cache")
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

        currentCoroutineContext().ensureActive()
        cache.saveSnapshot(trajeto.id, estado)
        return estado
    }

    private fun VehicleDto.toDomain(): VeiculoGps = VeiculoGps(
        vehicleId = vehicleId ?: "",
        lat = lat,
        lng = lng,
        heading = heading,
        seq = seq,
        startTime = startTime,
        positionTime = positionTime,
        delay = delay
    )

    private suspend fun carregarTimetable(routeId: String): TimetableResponseDto? {
        cache.getTimetable(routeId)?.let { return it }
        return try {
            mobilibus.getTimetable(routeId).also { cache.saveTimetable(routeId, it) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            cache.getTimetable(routeId, allowExpired = true)
        }
    }

    private suspend fun carregarTripDetails(tripId: String): TripDetailsResponseDto? {
        cache.getTripDetails(tripId)?.let { return it }
        return try {
            mobilibus.getTripDetails(tripId).also { cache.saveTripDetails(tripId, it) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            cache.getTripDetails(tripId, allowExpired = true)
        }
    }

    companion object {
        private val sharedMutex = Mutex()
    }
}
