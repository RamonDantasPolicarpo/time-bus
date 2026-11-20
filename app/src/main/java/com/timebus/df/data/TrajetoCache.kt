package com.timebus.df.data

import android.content.Context
import com.timebus.df.domain.EstadoTrajeto
import java.io.File
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

class TrajetoCache(context: Context) {
    private val dir = File(context.filesDir, "bus_cache").apply { mkdirs() }
    private val json = Json { ignoreUnknownKeys = true }

    fun getTimetable(routeId: String, allowExpired: Boolean = false): TimetableResponseDto? =
        readIfValid("tt_$routeId.json", TTL_TIMETABLE_MS, allowExpired)

    fun saveTimetable(routeId: String, dto: TimetableResponseDto) =
        write("tt_$routeId.json", dto)

    fun getTripDetails(tripId: String, allowExpired: Boolean = false): TripDetailsResponseDto? =
        readIfValid("td_$tripId.json", TTL_TRIP_DETAILS_MS, allowExpired)

    fun saveTripDetails(tripId: String, dto: TripDetailsResponseDto) =
        write("td_$tripId.json", dto)

    fun getSnapshot(trajetoId: String): EstadoTrajeto? =
        readIfValid("snap_$trajetoId.json", Long.MAX_VALUE, allowExpired = true)

    fun saveSnapshot(trajetoId: String, estado: EstadoTrajeto) =
        write("snap_$trajetoId.json", estado)

    private inline fun <reified T> readIfValid(
        fileName: String,
        ttlMs: Long,
        allowExpired: Boolean
    ): T? {
        val file = File(dir, fileName)
        if (!file.exists()) return null
        val age = System.currentTimeMillis() - file.lastModified()
        if (!allowExpired && age > ttlMs) return null
        return runCatching { json.decodeFromString<T>(file.readText()) }.getOrNull()
    }

    private inline fun <reified T> write(fileName: String, value: T) {
        runCatching {
            File(dir, fileName).writeText(json.encodeToString(value))
        }
    }

    companion object {
        private const val TTL_TIMETABLE_MS = 24 * 60 * 60 * 1000L
        private const val TTL_TRIP_DETAILS_MS = 7 * 24 * 60 * 60 * 1000L
    }
}
