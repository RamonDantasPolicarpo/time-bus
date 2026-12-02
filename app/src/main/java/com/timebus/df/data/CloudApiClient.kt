package com.timebus.df.data

import com.timebus.df.BuildConfig
import com.timebus.df.domain.ChegadaOnibus
import com.timebus.df.domain.EstadoTrajeto
import com.timebus.df.domain.FonteHorario
import com.timebus.df.domain.NivelConfianca
import com.timebus.df.domain.ParadaTimeline
import com.timebus.df.domain.PassagemRegistrada
import com.timebus.df.domain.ProgressoTrajeto
import com.timebus.df.domain.StatusPassagem
import com.timebus.df.domain.TrajetoMonitorado
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.zip.GZIPInputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable

interface CloudDataSource {
    val isConfigured: Boolean
    suspend fun getEstado(trajeto: TrajetoMonitorado): EstadoTrajeto
}

class CloudApiClient(
    baseUrl: String = BuildConfig.CLOUD_BASE_URL,
    private val appKey: String = BuildConfig.CLOUD_APP_KEY
) : CloudDataSource {

    private val normalizedBaseUrl: String = baseUrl.trim().trimEnd('/')

    override val isConfigured: Boolean
        get() = normalizedBaseUrl.isNotBlank() && appKey.isNotBlank()

    override suspend fun getEstado(trajeto: TrajetoMonitorado): EstadoTrajeto {
        check(isConfigured) { "CloudApiClient não configurado" }
        val encodedId = URLEncoder.encode(trajeto.id, Charsets.UTF_8.name())
        val urlString = "$normalizedBaseUrl/v1/estado?trajetoId=$encodedId"

        val body = withContext(Dispatchers.IO) {
            val conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Accept-Encoding", "gzip")
                setRequestProperty("X-App-Key", appKey)
                setRequestProperty("User-Agent", "TimeBusDF/0.1")
            }
            try {
                val code = conn.responseCode
                if (code !in 200..299) {
                    error("HTTP $code ao consultar nuvem ($urlString)")
                }
                val stream = if ("gzip".equals(conn.contentEncoding, ignoreCase = true)) {
                    GZIPInputStream(conn.inputStream)
                } else {
                    conn.inputStream
                }
                BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
            } finally {
                conn.disconnect()
            }
        }

        return parseEstado(body, trajeto)
    }

    companion object {
        private const val CONNECT_TIMEOUT_MS = 5_000
        private const val READ_TIMEOUT_MS = 6_000

        internal fun parseEstado(body: String, fallbackTrajeto: TrajetoMonitorado): EstadoTrajeto {
            val dto = AppJson.decodeFromString<EstadoTrajetoCloudDto>(body)
            val trajeto = dto.trajeto?.toDomain() ?: fallbackTrajeto
            val proximo = dto.proximo?.toDomain(dto.atualizadoEmMs)
            val seguinte = dto.seguinte?.toDomain(dto.atualizadoEmMs)
            val chegadas = dto.chegadas.map { it.toDomain(dto.atualizadoEmMs) }
            val todasHoje = if (chegadas.isNotEmpty()) chegadas else listOfNotNull(proximo, seguinte)

            return EstadoTrajeto(
                trajeto = trajeto,
                proximo = proximo,
                seguinte = seguinte,
                todasHoje = todasHoje,
                veiculosTempoReal = todasHoje.filter { it.fonte == FonteHorario.TEMPO_REAL && !it.passou },
                gradeProgramada = todasHoje.filter { it.fonte == FonteHorario.PROGRAMADO },
                progresso = dto.progresso?.toDomain(),
                atualizadoEmMs = dto.atualizadoEmMs,
                erro = null,
                passagensHoje = dto.passagensHoje.map { it.toDomain() },
                idadeSnapshotSegundos = dto.idadeSnapshotSegundos
            )
        }
    }
}

@Serializable
internal data class EstadoTrajetoCloudDto(
    val trajeto: TrajetoCloudDto? = null,
    val proximo: ChegadaCloudDto? = null,
    val seguinte: ChegadaCloudDto? = null,
    val chegadas: List<ChegadaCloudDto> = emptyList(),
    val passagensHoje: List<PassagemCloudDto> = emptyList(),
    val progresso: ProgressoCloudDto? = null,
    val atualizadoEmMs: Long = 0L,
    val idadeSnapshotSegundos: Int? = null,
    val refreshSobDemanda: Boolean = false
)

@Serializable
internal data class TrajetoCloudDto(
    val id: String,
    val linha: String,
    val sentido: String,
    val paradaNome: String,
    val paradaCurta: String,
    val apelidoParada: String? = null,
    val routeId: String,
    val tripId: String,
    val directionId: Int,
    val stopId: String,
    val stopOffsetSeconds: Int,
    val inboundTripId: String? = null
) {
    fun toDomain(): TrajetoMonitorado = TrajetoMonitorado(
        id = id,
        linha = linha,
        sentido = sentido,
        paradaNome = paradaNome,
        paradaCurta = paradaCurta,
        routeId = routeId,
        tripId = tripId,
        directionId = directionId,
        stopId = stopId,
        stopOffsetSeconds = stopOffsetSeconds,
        inboundTripId = inboundTripId,
        apelidoParada = apelidoParada
    )
}

@Serializable
internal data class ChegadaCloudDto(
    val horarioEpochMs: Long,
    val horarioFormatado: String,
    val confianca: String = NivelConfianca.HORARIO_PROGRAMADO.name,
    val veiculoId: String? = null,
    val idadeSinalSegundos: Int? = null,
    val horarioProgramadoFormatado: String? = null,
    val horarioRealistaFormatado: String? = null,
    val atrasoMinutos: Int? = null,
    val passou: Boolean? = null
) {
    fun toDomain(refNowMs: Long): ChegadaOnibus {
        val nivel = runCatching { NivelConfianca.valueOf(confianca) }
            .getOrDefault(NivelConfianca.HORARIO_PROGRAMADO)
        val fonte = when (nivel) {
            NivelConfianca.AO_VIVO, NivelConfianca.SINAL_FRACO -> FonteHorario.TEMPO_REAL
            NivelConfianca.ESTIMADO_SEM_GPS, NivelConfianca.HORARIO_PROGRAMADO -> FonteHorario.PROGRAMADO
        }
        return ChegadaOnibus(
            horarioEpochMs = horarioEpochMs,
            horarioFormatado = horarioFormatado,
            fonte = fonte,
            veiculoId = veiculoId,
            passou = passou ?: (refNowMs > 0L && horarioEpochMs < refNowMs),
            horarioProgramadoFormatado = horarioProgramadoFormatado,
            atrasoMinutos = atrasoMinutos,
            confianca = nivel,
            idadeSinalSegundos = idadeSinalSegundos,
            horarioRealistaFormatado = horarioRealistaFormatado
        )
    }
}

@Serializable
internal data class PassagemCloudDto(
    val id: String,
    val horarioPrevistoEpochMs: Long,
    val horarioPrevistoFormatado: String,
    val horarioRealEpochMs: Long? = null,
    val horarioRealFormatado: String? = null,
    val atrasoMinutos: Int? = null,
    val status: String = StatusPassagem.NAO_CONFIRMADO.name,
    val veiculoId: String? = null
) {
    fun toDomain(): PassagemRegistrada = PassagemRegistrada(
        id = id,
        horarioPrevistoEpochMs = horarioPrevistoEpochMs,
        horarioPrevistoFormatado = horarioPrevistoFormatado,
        horarioRealEpochMs = horarioRealEpochMs,
        horarioRealFormatado = horarioRealFormatado,
        atrasoMinutos = atrasoMinutos,
        status = runCatching { StatusPassagem.valueOf(status) }
            .getOrDefault(StatusPassagem.NAO_CONFIRMADO),
        veiculoId = veiculoId
    )
}

@Serializable
internal data class ProgressoCloudDto(
    val paradaAtualNome: String,
    val paradasRestantes: Int,
    val distanciaRestanteKm: Double,
    val progressoFracao: Float,
    val timeline: List<ParadaTimeline> = emptyList()
) {
    fun toDomain(): ProgressoTrajeto = ProgressoTrajeto(
        paradaAtualNome = paradaAtualNome,
        paradasRestantes = paradasRestantes,
        distanciaRestanteKm = distanciaRestanteKm,
        progressoFracao = progressoFracao,
        timeline = timeline
    )
}
