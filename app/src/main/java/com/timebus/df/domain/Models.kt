package com.timebus.df.domain

import kotlinx.serialization.Serializable

/**
 * Combinação fixa de Linha + Sentido + Parada acompanhada pelo widget ou pelo app.
 */
@Serializable
data class TrajetoMonitorado(
    val id: String,
    val linha: String,
    val sentido: String,
    val paradaNome: String,
    val paradaCurta: String,
    val routeId: String,
    val tripId: String,
    val directionId: Int,
    val stopId: String,
    val stopOffsetSeconds: Int,
    val inboundTripId: String? = null,
    val apelidoParada: String? = null
)

enum class FonteHorario {
    TEMPO_REAL,
    PROGRAMADO
}

@Serializable
enum class NivelConfianca {
    AO_VIVO,
    SINAL_FRACO,
    ESTIMADO_SEM_GPS,
    HORARIO_PROGRAMADO
}

@Serializable
enum class StatusPassagem {
    CONFIRMADO_GPS,
    GPS_PERDIDO,
    NAO_CONFIRMADO
}

@Serializable
data class PassagemRegistrada(
    val id: String,
    val horarioPrevistoEpochMs: Long,
    val horarioPrevistoFormatado: String,
    val horarioRealEpochMs: Long? = null,
    val horarioRealFormatado: String? = null,
    val atrasoMinutos: Int? = null,
    val status: StatusPassagem = StatusPassagem.NAO_CONFIRMADO,
    val veiculoId: String? = null
)

@Serializable
data class ChegadaOnibus(
    val horarioEpochMs: Long,
    val horarioFormatado: String,
    val fonte: FonteHorario,
    val veiculoId: String? = null,
    val passou: Boolean = false,
    val horarioProgramadoFormatado: String? = null,
    val atrasoMinutos: Int? = null,
    val confianca: NivelConfianca = if (fonte == FonteHorario.TEMPO_REAL) {
        NivelConfianca.AO_VIVO
    } else {
        NivelConfianca.HORARIO_PROGRAMADO
    },
    val idadeSinalSegundos: Int? = null,
    val horarioRealistaFormatado: String? = null
) {
    fun minutosRestantes(nowMs: Long = System.currentTimeMillis()): Long {
        val remMs = (horarioEpochMs - nowMs).coerceAtLeast(0L)
        return if (remMs < 30_000L) 0L else (remMs + 30_000L) / 60_000L
    }
}

@Serializable
data class ParadaTimeline(
    val stopId: String,
    val nome: String,
    val passou: Boolean,
    val atual: Boolean,
    val alvo: Boolean
)

@Serializable
data class ProgressoTrajeto(
    val paradaAtualNome: String,
    val paradasRestantes: Int,
    val distanciaRestanteKm: Double,
    val progressoFracao: Float,
    val timeline: List<ParadaTimeline> = emptyList()
)

@Serializable
data class EstadoTrajeto(
    val trajeto: TrajetoMonitorado,
    val proximo: ChegadaOnibus? = null,
    val seguinte: ChegadaOnibus? = null,
    val todasHoje: List<ChegadaOnibus> = emptyList(),
    val veiculosTempoReal: List<ChegadaOnibus> = emptyList(),
    val gradeProgramada: List<ChegadaOnibus> = emptyList(),
    val progresso: ProgressoTrajeto? = null,
    val atualizadoEmMs: Long = 0L,
    val erro: String? = null,
    val passagensHoje: List<PassagemRegistrada> = emptyList(),
    val idadeSnapshotSegundos: Int? = null
)

/**
 * Faixa de horário configurável para atualização frequente automática de um Trajeto Monitorado.
 */
@Serializable
data class JanelaRotina(
    val id: String,
    val trajetoId: String,
    val horaInicioMin: Int,
    val horaFimMin: Int,
    /** Dias da semana no padrão Calendar: 1 = Domingo .. 7 = Sábado */
    val diasSemana: Set<Int> = setOf(2, 3, 4, 5, 6),
    val ativa: Boolean = true
)

object PresetTrajetos {
    val todos: List<TrajetoMonitorado> = listOf(
        TrajetoMonitorado(
            id = "0053_helio_prates",
            linha = "0.053",
            sentido = "Samambaia Sul (via Hélio Prates)",
            paradaNome = "Av. Hélio Prates - QNG 1 (CFAP/PMDF)",
            paradaCurta = "Hélio Prates • CFAP",
            routeId = "ktsd",
            tripId = "3gq4a",
            directionId = 0,
            stopId = "kpj8k",
            stopOffsetSeconds = 1981
        ),
        TrajetoMonitorado(
            id = "0053_taguatinga_shopping",
            linha = "0.053",
            sentido = "Taguacenter (via Taguatinga Shopping)",
            paradaNome = "EPCT, km 75,8 norte - QS 1, Lote 40 (Taguatinga Shopping)",
            paradaCurta = "Taguatinga Shopping",
            routeId = "ktsd",
            tripId = "3gq4a",
            directionId = 0,
            stopId = "kpkh8",
            stopOffsetSeconds = 1288
        ),
        TrajetoMonitorado(
            id = "0092_epct_814",
            linha = "0.092",
            sentido = "Volta • Universidade LS / Guará",
            paradaNome = "EPCT, km 81,4 sul",
            paradaCurta = "EPCT km 81,4 Sul",
            routeId = "ktue",
            tripId = "3gq7a",
            directionId = 1,
            stopId = "kpiqb",
            stopOffsetSeconds = 0,
            inboundTripId = "3gq79"
        ),
        TrajetoMonitorado(
            id = "3552_taguatinga_shopping",
            linha = "355.2",
            sentido = "Taguatinga Norte / Vicente Pires",
            paradaNome = "EPCT, km 75,8 norte - QS 1, Lote 40 (Taguatinga Shopping)",
            paradaCurta = "Taguatinga Shopping",
            routeId = "ktj8",
            tripId = "3gpmn",
            directionId = 0,
            stopId = "kpkh8",
            stopOffsetSeconds = 1606
        )
    )

    fun porId(id: String?): TrajetoMonitorado =
        todos.firstOrNull { it.id == id } ?: todos.first()
}
