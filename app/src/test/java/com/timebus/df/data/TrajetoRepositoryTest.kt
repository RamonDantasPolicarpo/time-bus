package com.timebus.df.data

import com.timebus.df.domain.ChegadaOnibus
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.FonteHorario
import com.timebus.df.domain.NivelConfianca
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.domain.StatusPassagem
import com.timebus.df.domain.TrajetoMonitorado
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TrajetoRepositoryTest {

    private val zone = ZoneId.of("America/Sao_Paulo")
    private val trajetoA = PresetTrajetos.todos[0]
    private val trajetoB = PresetTrajetos.todos[1]

    private fun epochAt(year: Int, month: Int, day: Int, hour: Int, min: Int): Long =
        LocalDate.of(year, month, day)
            .atTime(LocalTime.of(hour, min))
            .atZone(zone)
            .toInstant()
            .toEpochMilli()

    @Test
    fun `caminho cloud-first faz 1 chamada unica e nao aciona Mobilibus quando nuvem responde`() = runTest {
        val nowMs = epochAt(2026, 11, 20, 7, 20)
        val cloudEstado = EstadoTrajeto(
            trajeto = trajetoA,
            proximo = ChegadaOnibus(
                horarioEpochMs = nowMs + 10 * 60_000L,
                horarioFormatado = "07:30",
                fonte = FonteHorario.TEMPO_REAL,
                veiculoId = "v-123",
                confianca = NivelConfianca.AO_VIVO,
                idadeSinalSegundos = 18,
                horarioProgramadoFormatado = "07:25",
                horarioRealistaFormatado = "07:28",
                atrasoMinutos = 2
            ),
            atualizadoEmMs = nowMs,
            idadeSnapshotSegundos = 4
        )
        val cloud = FakeCloudDataSource(configured = true) { cloudEstado }
        val mobilibus = FakeMobilibusDataSource()
        val cache = InMemoryCacheStore()
        val repo = TrajetoRepository(cloud = cloud, mobilibus = mobilibus, cache = cache, clock = { nowMs })

        val resultado = repo.atualizarTrajeto(trajetoA)

        assertEquals(1, cloud.calls.get())
        assertEquals(0, mobilibus.totalCalls())
        assertEquals("07:30", resultado.proximo?.horarioFormatado)
        assertEquals(NivelConfianca.AO_VIVO, resultado.proximo?.confianca)
        assertEquals(4, resultado.idadeSnapshotSegundos)
        assertEquals(resultado, cache.getSnapshot(trajetoA.id))
    }

    @Test
    fun `fallback automatico para Mobilibus ocorre quando nuvem falha ou expira`() = runTest {
        val nowMs = epochAt(2026, 11, 20, 6, 0)
        val cloud = FakeCloudDataSource(configured = true) {
            throw IOException("Timeout ao conectar na nuvem")
        }
        val mobilibus = FakeMobilibusDataSource(
            timetable = TimetableResponseDto(
                routeId = trajetoA.routeId,
                shortName = trajetoA.linha,
                timetable = TimetableBodyDto(
                    directions = listOf(
                        DirectionDto(
                            directionId = trajetoA.directionId,
                            services = listOf(
                                ServiceDto(
                                    days = listOf(false, true, true, true, true, true, false),
                                    start = "2025-01-01",
                                    end = "2028-12-31",
                                    departures = listOf(DepartureDto("05:35"), DepartureDto("06:00"))
                                )
                            )
                        )
                    )
                )
            )
        )
        val cache = InMemoryCacheStore()
        val repo = TrajetoRepository(cloud = cloud, mobilibus = mobilibus, cache = cache, clock = { nowMs })

        val resultado = repo.atualizarTrajeto(trajetoA)

        assertEquals(1, cloud.calls.get())
        assertTrue("Esperava fallback para Mobilibus", mobilibus.totalCalls() > 0)
        assertNotNull(resultado.proximo)
        assertEquals("06:08", resultado.proximo?.horarioFormatado)
        assertEquals(FonteHorario.PROGRAMADO, resultado.proximo?.fonte)
        assertEquals(resultado, cache.getSnapshot(trajetoA.id))
    }

    @Test
    fun `mutex serializa atualizacoes concorrentes de UI e Widget sem corromper estado`() = runTest {
        val activeCount = AtomicInteger(0)
        val maxConcurrent = AtomicInteger(0)
        val sequence = AtomicInteger(0)
        val baseMs = epochAt(2026, 11, 20, 7, 0)

        val cloud = FakeCloudDataSource(configured = true) { trajeto ->
            val current = activeCount.incrementAndGet()
            maxConcurrent.accumulateAndGet(current, ::maxOf)
            try {
                delay(50)
                val step = sequence.incrementAndGet()
                EstadoTrajeto(
                    trajeto = trajeto,
                    atualizadoEmMs = baseMs + step * 1_000L,
                    idadeSnapshotSegundos = step
                )
            } finally {
                activeCount.decrementAndGet()
            }
        }
        val cache = InMemoryCacheStore()
        val repo = TrajetoRepository(
            cloud = cloud,
            mobilibus = FakeMobilibusDataSource(),
            cache = cache,
            clock = { baseMs }
        )

        val resultados = listOf(
            async { repo.atualizarTrajeto(trajetoA) }, // gatilho UI
            async { repo.atualizarTrajeto(trajetoA) }, // gatilho Widget
            async { repo.atualizarTrajeto(trajetoA) }  // gatilho Worker
        ).awaitAll()

        assertEquals("Execuções não devem se sobrepor dentro do Mutex", 1, maxConcurrent.get())
        assertEquals(3, cloud.calls.get())
        assertEquals(baseMs + 3_000L, cache.getSnapshot(trajetoA.id)?.atualizadoEmMs)
        assertEquals(3, resultados.size)
    }

    @Test
    fun `cancelamento estruturado aborta requisicao obsoleta ao trocar de trajeto rapidamente`() = runTest {
        val nowMs = epochAt(2026, 11, 20, 8, 0)
        var cancelledA = false
        val mobilibus = FakeMobilibusDataSource()
        val cloud = FakeCloudDataSource(configured = true) { trajeto ->
            if (trajeto.id == trajetoA.id) {
                try {
                    delay(5_000)
                } catch (e: CancellationException) {
                    cancelledA = true
                    throw e
                }
            } else {
                delay(20)
            }
            EstadoTrajeto(trajeto = trajeto, atualizadoEmMs = nowMs)
        }
        val cache = InMemoryCacheStore()
        val repo = TrajetoRepository(cloud = cloud, mobilibus = mobilibus, cache = cache, clock = { nowMs })

        val jobA = launch { repo.atualizarTrajeto(trajetoA) }
        delay(10) // garante que jobA entrou na chamada lenta da nuvem
        jobA.cancel()

        val estadoB = repo.atualizarTrajeto(trajetoB)

        assertTrue("Requisição obsoleta do trajeto A deveria ter sido cancelada", cancelledA)
        assertEquals("Cancelamento não deve disparar fallback na Mobilibus", 0, mobilibus.totalCalls())
        assertNull("Trajeto A cancelado não pode gravar snapshot no cache", cache.getSnapshot(trajetoA.id))
        assertEquals(trajetoB.id, estadoB.trajeto.id)
        assertEquals(estadoB, cache.getSnapshot(trajetoB.id))
    }

    @Test
    fun `parseEstado mapeia contrato JSON v1 completo para modelos de dominio`() {
        val json = """
            {
              "trajeto": {
                "id": "0053_helio_prates",
                "linha": "0.053",
                "sentido": "Samambaia Sul (via Hélio Prates)",
                "paradaNome": "Av. Hélio Prates - QNG 1 (CFAP/PMDF)",
                "paradaCurta": "Hélio Prates • CFAP",
                "apelidoParada": "CFAP",
                "routeId": "ktsd",
                "tripId": "3gq4a",
                "directionId": 0,
                "stopId": "kpj8k",
                "stopOffsetSeconds": 1981,
                "inboundTripId": null
              },
              "proximo": {
                "horarioEpochMs": 1733090600000,
                "horarioFormatado": "07:30",
                "confianca": "AO_VIVO",
                "veiculoId": "v-123",
                "idadeSinalSegundos": 25,
                "horarioProgramadoFormatado": "07:25",
                "horarioRealistaFormatado": "07:28",
                "atrasoMinutos": 2
              },
              "seguinte": {
                "horarioEpochMs": 1733092400000,
                "horarioFormatado": "08:00",
                "confianca": "ESTIMADO_SEM_GPS",
                "horarioProgramadoFormatado": "07:55",
                "horarioRealistaFormatado": "08:00"
              },
              "chegadas": [],
              "passagensHoje": [
                {
                  "id": "passagem-1",
                  "horarioPrevistoEpochMs": 1733088000000,
                  "horarioPrevistoFormatado": "06:40",
                  "horarioRealEpochMs": 1733088300000,
                  "horarioRealFormatado": "06:45",
                  "atrasoMinutos": 5,
                  "status": "CONFIRMADO_GPS",
                  "veiculoId": "v-123"
                }
              ],
              "progresso": {
                "paradaAtualNome": "Parada X",
                "paradasRestantes": 4,
                "distanciaRestanteKm": 2.3,
                "progressoFracao": 0.65,
                "timeline": [
                  { "stopId": "s1", "nome": "Parada X", "passou": false, "atual": true, "alvo": false }
                ]
              },
              "atualizadoEmMs": 1733090000000,
              "idadeSnapshotSegundos": 4,
              "refreshSobDemanda": false
            }
        """.trimIndent()

        val estado = CloudApiClient.parseEstado(json, trajetoA)

        assertEquals("CFAP", estado.trajeto.apelidoParada)
        assertEquals(NivelConfianca.AO_VIVO, estado.proximo?.confianca)
        assertEquals(FonteHorario.TEMPO_REAL, estado.proximo?.fonte)
        assertEquals(25, estado.proximo?.idadeSinalSegundos)
        assertEquals("07:28", estado.proximo?.horarioRealistaFormatado)
        assertEquals(NivelConfianca.ESTIMADO_SEM_GPS, estado.seguinte?.confianca)
        assertEquals(FonteHorario.PROGRAMADO, estado.seguinte?.fonte)
        assertEquals(1, estado.passagensHoje.size)
        assertEquals(StatusPassagem.CONFIRMADO_GPS, estado.passagensHoje.first().status)
        assertEquals(4, estado.idadeSnapshotSegundos)
        assertEquals(4, estado.progresso?.paradasRestantes)
    }

    @Test
    fun `janela da madrugada agenda despertar exato as 04h30 e retoma operacao normal as 04h30`() {
        val madrugadaMs = epochAt(2026, 11, 20, 1, 15)
        val despertarEsperadoMs = epochAt(2026, 11, 20, 4, 30)

        assertTrue(RotinaPreferences.isMadrugadaAt(madrugadaMs))
        assertEquals(despertarEsperadoMs, RotinaPreferences.nextMorningWakeupMs(madrugadaMs))

        // Exatamente às 04:30 já não é madrugada, garantindo retomada do standby sem travar
        assertFalse(RotinaPreferences.isMadrugadaAt(despertarEsperadoMs))
        val wakeupLocal = Instant.ofEpochMilli(RotinaPreferences.nextMorningWakeupMs(madrugadaMs))
            .atZone(zone)
            .toLocalTime()
        assertEquals(LocalTime.of(4, 30), wakeupLocal)
    }

    private class FakeCloudDataSource(
        private val configured: Boolean,
        private val handler: suspend (TrajetoMonitorado) -> EstadoTrajeto
    ) : CloudDataSource {
        val calls = AtomicInteger(0)
        override val isConfigured: Boolean get() = configured
        override suspend fun getEstado(trajeto: TrajetoMonitorado): EstadoTrajeto {
            calls.incrementAndGet()
            return handler(trajeto)
        }
    }

    private class FakeMobilibusDataSource(
        private val timetable: TimetableResponseDto = TimetableResponseDto(),
        private val tripDetails: TripDetailsResponseDto = TripDetailsResponseDto(),
        private val vehicles: List<VehicleDto> = emptyList()
    ) : MobilibusDataSource {
        val timetableCalls = AtomicInteger(0)
        val tripDetailsCalls = AtomicInteger(0)
        val vehiclesCalls = AtomicInteger(0)

        fun totalCalls(): Int = timetableCalls.get() + tripDetailsCalls.get() + vehiclesCalls.get()

        override suspend fun getTimetable(routeId: String): TimetableResponseDto {
            timetableCalls.incrementAndGet()
            return timetable
        }

        override suspend fun getTripDetails(tripId: String): TripDetailsResponseDto {
            tripDetailsCalls.incrementAndGet()
            return tripDetails
        }

        override suspend fun getVehicles(tripId: String): List<VehicleDto> {
            vehiclesCalls.incrementAndGet()
            return vehicles
        }
    }

    private class InMemoryCacheStore : TrajetoCacheStore {
        private val timetables = mutableMapOf<String, TimetableResponseDto>()
        private val tripDetails = mutableMapOf<String, TripDetailsResponseDto>()
        private val snapshots = mutableMapOf<String, EstadoTrajeto>()

        override fun getTimetable(routeId: String, allowExpired: Boolean): TimetableResponseDto? = timetables[routeId]
        override fun saveTimetable(routeId: String, dto: TimetableResponseDto) {
            timetables[routeId] = dto
        }

        override fun getTripDetails(tripId: String, allowExpired: Boolean): TripDetailsResponseDto? = tripDetails[tripId]
        override fun saveTripDetails(tripId: String, dto: TripDetailsResponseDto) {
            tripDetails[tripId] = dto
        }

        override fun getSnapshot(trajetoId: String): EstadoTrajeto? = snapshots[trajetoId]
        override fun saveSnapshot(trajetoId: String, estado: EstadoTrajeto) {
            snapshots[trajetoId] = estado
        }
    }
}
