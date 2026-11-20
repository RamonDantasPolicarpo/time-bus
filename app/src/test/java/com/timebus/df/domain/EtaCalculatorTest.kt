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
}
