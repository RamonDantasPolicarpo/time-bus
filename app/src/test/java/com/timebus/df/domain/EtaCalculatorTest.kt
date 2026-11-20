package com.timebus.df.domain

import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EtaCalculatorTest {
    private val zone = ZoneId.of("America/Sao_Paulo")
    private val trajeto = PresetTrajetos.todos.first() // 0.053 Hélio Prates, offset = 1981s (~33m01s)

    private fun epochAt(year: Int, month: Int, day: Int, hour: Int, min: Int): Long =
        LocalDate.of(year, month, day)
            .atTime(LocalTime.of(hour, min))
            .atZone(zone)
            .toInstant()
            .toEpochMilli()

    @Test
    fun `fallback para horario programado calcula offset da parada corretamente`() {
        // 2026-11-20 é sexta-feira -> dayIndex = 5
        val agoraMs = epochAt(2026, 11, 20, 6, 0)
        val servicos = listOf(
            ServicoHorario(
                days = listOf(false, true, true, true, true, true, false),
                startDate = "2025-01-01",
                endDate = "2028-12-31",
                departures = listOf("05:10", "05:35", "06:00")
            )
        )

        val estado = EtaCalculator.calcular(
            trajeto = trajeto,
            servicos = servicos,
            paradasRota = emptyList(),
            veiculos = emptyList(),
            agoraMs = agoraMs
        )

        // 05:10 + 33m01s = 05:43 (passou)
        // 05:35 + 33m01s = 06:08 (próximo)
        // 06:00 + 33m01s = 06:33 (seguinte)
        assertNotNull(estado.proximo)
        assertEquals("06:08", estado.proximo!!.horarioFormatado)
        assertEquals(FonteHorario.PROGRAMADO, estado.proximo!!.fonte)
        assertEquals("06:33", estado.seguinte?.horarioFormatado)
        assertEquals(3, estado.todasHoje.size)
        assertTrue(estado.todasHoje.first().passou)
    }

    @Test
    fun `previsao em tempo real por GPS tem prioridade sobre tabela e ignora veiculo que ja passou`() {
        val agoraMs = epochAt(2026, 11, 20, 6, 0)
        val paradas = listOf(
            ParadaRota("p1", -15.90, -48.12, offsetSeconds = 0),
            ParadaRota("p2", -15.85, -48.09, offsetSeconds = 1381), // faltam 600s (10 min) para kpj8k
            ParadaRota(trajeto.stopId, -15.8001, -48.0589, offsetSeconds = 1981),
            ParadaRota("p4", -15.79, -48.05, offsetSeconds = 2200)
        )
        val veiculos = listOf(
            VeiculoGps("v_antes", -15.85, -48.09), // na parada p2 -> 10 min até kpj8k (06:10)
            VeiculoGps("v_passou", -15.79, -48.05) // já passou -> ignorado
        )
        val servicos = listOf(
            ServicoHorario(
                days = listOf(false, true, true, true, true, true, false),
                startDate = "2025-01-01",
                endDate = "2028-12-31",
                departures = listOf("05:35", "06:10") // 06:08 (próximo do GPS 06:10, não duplica), 06:43
            )
        )

        val estado = EtaCalculator.calcular(
            trajeto = trajeto,
            servicos = servicos,
            paradasRota = paradas,
            veiculos = veiculos,
            agoraMs = agoraMs
        )

        assertNotNull(estado.proximo)
        assertEquals(FonteHorario.TEMPO_REAL, estado.proximo!!.fonte)
        assertEquals("06:10", estado.proximo!!.horarioFormatado)
        assertEquals("v_antes", estado.proximo!!.veiculoId)
        assertEquals("06:43", estado.seguinte?.horarioFormatado)
    }

    @Test
    fun `onibus atrasado no GPS nao eh ultrapassado por horario de tabela anterior`() {
        val agoraMs = epochAt(2026, 11, 20, 6, 0)
        val paradas = listOf(
            ParadaRota("p1", -15.90, -48.12, offsetSeconds = 0),
            ParadaRota("p2", -15.85, -48.09, offsetSeconds = 1081), // faltam 900s (15 min -> 06:15)
            ParadaRota(trajeto.stopId, -15.8001, -48.0589, offsetSeconds = 1981)
        )
        val veiculos = listOf(
            VeiculoGps("v_atrasado", -15.85, -48.09, seq = 2, startTime = "05:30")
        )
        val servicos = listOf(
            ServicoHorario(
                days = listOf(false, true, true, true, true, true, false),
                startDate = "2025-01-01",
                endDate = "2028-12-31",
                departures = listOf("05:30", "06:00") // 06:03 (tabela antes do GPS 06:15), 06:33
            )
        )

        val estado = EtaCalculator.calcular(
            trajeto = trajeto,
            servicos = servicos,
            paradasRota = paradas,
            veiculos = veiculos,
            agoraMs = agoraMs
        )

        assertNotNull(estado.proximo)
        assertEquals(FonteHorario.TEMPO_REAL, estado.proximo!!.fonte)
        assertEquals("06:15", estado.proximo!!.horarioFormatado)
        assertEquals("06:03", estado.proximo!!.horarioProgramadoFormatado)
        assertEquals("06:33", estado.seguinte?.horarioFormatado)
    }

    @Test
    fun `interpola posicao entre paradas e desconta idade do ping GPS`() {
        val agoraMs = epochAt(2026, 11, 20, 6, 0)
        // p2 (offset 1381) -> kpj8k (offset 1981): 600s entre elas.
        // Ônibus exatamente no ponto médio entre p2 e kpj8k + ping de 60s atrás -> ~240s (4 min -> 06:04)
        val paradas = listOf(
            ParadaRota("p1", -15.90, -48.12, offsetSeconds = 0),
            ParadaRota("p2", -15.84, -48.08, offsetSeconds = 1381),
            ParadaRota(trajeto.stopId, -15.80, -48.06, offsetSeconds = 1981)
        )
        val veiculos = listOf(
            VeiculoGps(
                vehicleId = "v_meio",
                lat = -15.82,
                lng = -48.07,
                seq = 2,
                startTime = "05:30",
                positionTime = "05:59:00"
            )
        )

        val estado = EtaCalculator.calcular(
            trajeto = trajeto,
            servicos = emptyList(),
            paradasRota = paradas,
            veiculos = veiculos,
            agoraMs = agoraMs
        )

        assertNotNull(estado.proximo)
        assertEquals("06:04", estado.proximo!!.horarioFormatado)
    }

    @Test
    fun `modelo multicriterio considera distancia real, paradas, semaforos e transito em vez de tabela sintetica 40kmh`() {
        // Reproduz o cenário real do veículo 504149 às 11:26 na linha 0.053:
        // 17 paradas urbanas (~6,95 km entre Feibox e Hélio Prates CFAP).
        // A tabela sintética (int: 1269 -> 1981 = 712s) apontava 11 min (40 km/h sem parar),
        // enquanto o tempo real urbano (Moovit / trânsito + 17 paradas + semáforos) é ~22-23 min (chegada ~11:49).
        val agoraMs = epochAt(2026, 11, 20, 11, 26)
        val paradas = (0..17).map { i ->
            // 17 trechos urbanos de ~409m (~6950m total), int sintético subindo apenas ~42s por trecho
            val lat = -15.84374 + (i * 0.00350)
            val lng = -48.04469 - (i * 0.00110)
            val id = if (i == 17) trajeto.stopId else "p_$i"
            ParadaRota(id, lat, lng, offsetSeconds = 1269 + i * 42)
        }
        val veiculos = listOf(
            VeiculoGps(
                vehicleId = "504149",
                lat = paradas.first().lat,
                lng = paradas.first().lng,
                seq = 1,
                startTime = "10:50",
                positionTime = "11:26:00",
                delay = 873
            )
        )

        val estado = EtaCalculator.calcular(
            trajeto = trajeto,
            servicos = emptyList(),
            paradasRota = paradas,
            veiculos = veiculos,
            agoraMs = agoraMs
        )

        assertNotNull(estado.proximo)
        val diffMin = Math.round((estado.proximo!!.horarioEpochMs - agoraMs) / 60_000.0)
        // Deve prever entre 21 e 24 minutos (e nunca os 11-12 min da tabela sintética)
        assertTrue("Esperava 21..24 min, mas calculou $diffMin min", diffMin in 21..24)
        assertNotNull(estado.progresso)
        assertEquals(17, estado.progresso!!.paradasRestantes)
    }

    @Test
    fun `trava monotonica evita que o contador suba em paradas curtas de semaforo`() {
        val t0 = epochAt(2026, 11, 20, 11, 0)
        // Em t0, faltavam 10 min (chegada 11:10)
        val anterior = ChegadaOnibus(
            horarioEpochMs = t0 + 10 * 60_000L,
            horarioFormatado = "11:10",
            fonte = FonteHorario.TEMPO_REAL,
            veiculoId = "v1"
        )
        // 30s depois, o ônibus parou no sinal e a leitura bruta subiu +70s (para 11:11:10)
        val t1 = t0 + 30_000L
        val novaBruta = anterior.copy(
            horarioEpochMs = t0 + 11 * 60_000L + 10_000L,
            horarioFormatado = "11:11"
        )

        val estabilizada = EtaCalculator.estabilizarPrevisao(
            nova = novaBruta,
            anterior = anterior,
            tempoDecorridoMs = 30_000L,
            agoraMs = t1
        )

        val remAnteriorMin = (anterior.horarioEpochMs - t0 + 30_000L) / 60_000L
        val remEstabilizadoMin = (estabilizada.horarioEpochMs - t1 + 30_000L) / 60_000L
        // O contador em minutos não pode subir de 10 min para 11 min por causa de um semáforo
        assertTrue(
            "Esperava <= $remAnteriorMin min, mas subiu para $remEstabilizadoMin min",
            remEstabilizadoMin <= remAnteriorMin
        )
    }
}
