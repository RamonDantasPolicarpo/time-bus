package com.timebus.df.ui

import com.timebus.df.domain.NivelConfianca
import com.timebus.df.domain.PassagemRegistrada
import com.timebus.df.domain.PresetTrajetos
import com.timebus.df.domain.StatusPassagem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PresentationFormattersTest {

    @Test
    fun `confiancaLabel retorna rotulos oficiais do glossario`() {
        assertEquals("Ao Vivo", PresentationFormatters.confiancaLabel(NivelConfianca.AO_VIVO))
        assertEquals("Sinal Fraco", PresentationFormatters.confiancaLabel(NivelConfianca.SINAL_FRACO))
        assertEquals("Estimado sem GPS", PresentationFormatters.confiancaLabel(NivelConfianca.ESTIMADO_SEM_GPS))
        assertEquals("Horário Programado", PresentationFormatters.confiancaLabel(NivelConfianca.HORARIO_PROGRAMADO))
        assertEquals("Offline", PresentationFormatters.confiancaLabel(null))
    }

    @Test
    fun `confiancaWidgetLabel retorna rotulos concisos para widgets`() {
        assertEquals("Ao Vivo", PresentationFormatters.confiancaWidgetLabel(NivelConfianca.AO_VIVO))
        assertEquals("Sinal Fraco", PresentationFormatters.confiancaWidgetLabel(NivelConfianca.SINAL_FRACO))
        assertEquals("Sem GPS", PresentationFormatters.confiancaWidgetLabel(NivelConfianca.ESTIMADO_SEM_GPS))
        assertEquals("Programado", PresentationFormatters.confiancaWidgetLabel(NivelConfianca.HORARIO_PROGRAMADO))
        assertEquals("Offline", PresentationFormatters.confiancaWidgetLabel(null))
    }

    @Test
    fun `statusPassagemLabel retorna rotulos claros de confirmacao`() {
        assertEquals("Confirmado por GPS", PresentationFormatters.statusPassagemLabel(StatusPassagem.CONFIRMADO_GPS))
        assertEquals("GPS perdido", PresentationFormatters.statusPassagemLabel(StatusPassagem.GPS_PERDIDO))
        assertEquals("Não confirmado", PresentationFormatters.statusPassagemLabel(StatusPassagem.NAO_CONFIRMADO))
    }

    @Test
    fun `formatarAtraso formata atraso positivo, no horario e adiantado`() {
        assertNull(PresentationFormatters.formatarAtraso(null))
        assertEquals("No horário", PresentationFormatters.formatarAtraso(0))
        assertEquals("+4 min", PresentationFormatters.formatarAtraso(4))
        assertEquals("-2 min", PresentationFormatters.formatarAtraso(-2))
    }

    @Test
    fun `formatarFrescor e formatarFrescorCurto formatam segundos, minutos e horas`() {
        assertEquals("Aguardando atualização", PresentationFormatters.formatarFrescor(null))
        assertEquals("Atualizado há 0s", PresentationFormatters.formatarFrescor(0L))
        assertEquals("Atualizado há 12s", PresentationFormatters.formatarFrescor(12L))
        assertEquals("Atualizado há 2 min", PresentationFormatters.formatarFrescor(125L))
        assertEquals("Atualizado há 1h", PresentationFormatters.formatarFrescor(3_600L))

        assertEquals("--", PresentationFormatters.formatarFrescorCurto(null))
        assertEquals("há 12s", PresentationFormatters.formatarFrescorCurto(12L))
        assertEquals("há 2 min", PresentationFormatters.formatarFrescorCurto(125L))
        assertEquals("há 2h", PresentationFormatters.formatarFrescorCurto(7_200L))
    }

    @Test
    fun `calcularIdadeAtualizacaoSegundos combina atualizadoEmMs e idadeSnapshotSegundos`() {
        assertNull(PresentationFormatters.calcularIdadeAtualizacaoSegundos(0L, null, 10_000L))
        assertEquals(
            15L,
            PresentationFormatters.calcularIdadeAtualizacaoSegundos(
                atualizadoEmMs = 10_000L,
                idadeSnapshotSegundos = 4,
                nowMs = 25_000L
            )
        )
        assertEquals(
            8L,
            PresentationFormatters.calcularIdadeAtualizacaoSegundos(
                atualizadoEmMs = 25_000L,
                idadeSnapshotSegundos = 8,
                nowMs = 25_000L
            )
        )
        assertEquals(
            6L,
            PresentationFormatters.calcularIdadeAtualizacaoSegundos(
                atualizadoEmMs = 0L,
                idadeSnapshotSegundos = 6,
                nowMs = 25_000L
            )
        )
    }

    @Test
    fun `formatarHorarioPassagem exibe previsto vs real ou sem horario real`() {
        val confirmada = PassagemRegistrada(
            id = "p1",
            horarioPrevistoEpochMs = 1_000L,
            horarioPrevistoFormatado = "07:10",
            horarioRealEpochMs = 1_240L,
            horarioRealFormatado = "07:14",
            atrasoMinutos = 4,
            status = StatusPassagem.CONFIRMADO_GPS
        )
        val semReal = PassagemRegistrada(
            id = "p2",
            horarioPrevistoEpochMs = 2_000L,
            horarioPrevistoFormatado = "07:40",
            status = StatusPassagem.NAO_CONFIRMADO
        )

        assertEquals("Prev. 07:10 → Real 07:14", PresentationFormatters.formatarHorarioPassagem(confirmada))
        assertEquals("Prev. 07:40 • Sem horário real", PresentationFormatters.formatarHorarioPassagem(semReal))
    }

    @Test
    fun `nomeExibicaoParada prioriza apelidoParada quando definido`() {
        val base = PresetTrajetos.todos.first()
        assertEquals(base.paradaCurta, PresentationFormatters.nomeExibicaoParada(base))
        assertEquals("CFAP", PresentationFormatters.nomeExibicaoParada(base.copy(apelidoParada = "CFAP")))
        assertEquals(base.paradaCurta, PresentationFormatters.nomeExibicaoParada(base.copy(apelidoParada = "  ")))
    }
}
