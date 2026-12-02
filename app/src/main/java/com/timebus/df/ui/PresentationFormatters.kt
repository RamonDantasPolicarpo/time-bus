package com.timebus.df.ui

import com.timebus.df.domain.NivelConfianca
import com.timebus.df.domain.PassagemRegistrada
import com.timebus.df.domain.StatusPassagem
import com.timebus.df.domain.TrajetoMonitorado

object PresentationFormatters {

    fun confiancaLabel(confianca: NivelConfianca?): String = when (confianca) {
        NivelConfianca.AO_VIVO -> "Ao Vivo"
        NivelConfianca.SINAL_FRACO -> "Sinal Fraco"
        NivelConfianca.ESTIMADO_SEM_GPS -> "Estimado sem GPS"
        NivelConfianca.HORARIO_PROGRAMADO -> "Horário Programado"
        null -> "Offline"
    }

    fun confiancaWidgetLabel(confianca: NivelConfianca?): String = when (confianca) {
        NivelConfianca.AO_VIVO -> "Ao Vivo"
        NivelConfianca.SINAL_FRACO -> "Sinal Fraco"
        NivelConfianca.ESTIMADO_SEM_GPS -> "Sem GPS"
        NivelConfianca.HORARIO_PROGRAMADO -> "Programado"
        null -> "Offline"
    }

    fun statusPassagemLabel(status: StatusPassagem): String = when (status) {
        StatusPassagem.CONFIRMADO_GPS -> "Confirmado por GPS"
        StatusPassagem.GPS_PERDIDO -> "GPS perdido"
        StatusPassagem.NAO_CONFIRMADO -> "Não confirmado"
    }

    fun formatarAtraso(atrasoMinutos: Int?): String? = when {
        atrasoMinutos == null -> null
        atrasoMinutos == 0 -> "No horário"
        atrasoMinutos > 0 -> "+${atrasoMinutos} min"
        else -> "${atrasoMinutos} min"
    }

    fun calcularIdadeAtualizacaoSegundos(
        atualizadoEmMs: Long,
        idadeSnapshotSegundos: Int?,
        nowMs: Long
    ): Long? {
        val elapsedSec = if (atualizadoEmMs > 0L) {
            ((nowMs - atualizadoEmMs) / 1_000L).coerceAtLeast(0L)
        } else {
            null
        }
        val snapshotSec = idadeSnapshotSegundos?.toLong()?.coerceAtLeast(0L)
        return when {
            elapsedSec != null && snapshotSec != null -> maxOf(elapsedSec, snapshotSec)
            elapsedSec != null -> elapsedSec
            else -> snapshotSec
        }
    }

    fun formatarFrescor(idadeSegundos: Long?): String {
        if (idadeSegundos == null) return "Aguardando atualização"
        val sec = idadeSegundos.coerceAtLeast(0L)
        return when {
            sec < 60L -> "Atualizado há ${sec}s"
            sec < 3_600L -> "Atualizado há ${sec / 60L} min"
            else -> "Atualizado há ${sec / 3_600L}h"
        }
    }

    fun formatarFrescorCurto(idadeSegundos: Long?): String {
        if (idadeSegundos == null) return "--"
        val sec = idadeSegundos.coerceAtLeast(0L)
        return when {
            sec < 60L -> "há ${sec}s"
            sec < 3_600L -> "há ${sec / 60L} min"
            else -> "há ${sec / 3_600L}h"
        }
    }

    fun formatarHorarioPassagem(passagem: PassagemRegistrada): String =
        if (passagem.horarioRealFormatado != null) {
            "Prev. ${passagem.horarioPrevistoFormatado} → Real ${passagem.horarioRealFormatado}"
        } else {
            "Prev. ${passagem.horarioPrevistoFormatado} • Sem horário real"
        }

    fun nomeExibicaoParada(trajeto: TrajetoMonitorado): String =
        trajeto.apelidoParada?.takeIf { it.isNotBlank() } ?: trajeto.paradaCurta
}
