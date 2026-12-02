package com.timebus.df.data

import android.content.Context
import com.timebus.df.domain.EstadoTrajeto
import java.io.File
import kotlinx.serialization.encodeToString

interface TrajetoCacheStore {
    fun getTimetable(routeId: String, allowExpired: Boolean = false): TimetableResponseDto?
    fun saveTimetable(routeId: String, dto: TimetableResponseDto)
    fun getTripDetails(tripId: String, allowExpired: Boolean = false): TripDetailsResponseDto?
    fun saveTripDetails(tripId: String, dto: TripDetailsResponseDto)
    fun getSnapshot(trajetoId: String): EstadoTrajeto?
    fun saveSnapshot(trajetoId: String, estado: EstadoTrajeto)
}

class TrajetoCache(context: Context) : TrajetoCacheStore {
    private val dir = File(context.filesDir, "bus_cache").apply { mkdirs() }

    override fun getTimetable(routeId: String, allowExpired: Boolean): TimetableResponseDto? =
        readIfValid("tt_$routeId.json", TTL_TIMETABLE_MS, allowExpired)

    override fun saveTimetable(routeId: String, dto: TimetableResponseDto) =
        writeAtomic("tt_$routeId.json", dto)

    override fun getTripDetails(tripId: String, allowExpired: Boolean): TripDetailsResponseDto? =
        readIfValid("td_$tripId.json", TTL_TRIP_DETAILS_MS, allowExpired)

    override fun saveTripDetails(tripId: String, dto: TripDetailsResponseDto) =
        writeAtomic("td_$tripId.json", dto)

    override fun getSnapshot(trajetoId: String): EstadoTrajeto? =
        readIfValid("snap_$trajetoId.json", TTL_SNAPSHOT_MS, allowExpired = false)

    override fun saveSnapshot(trajetoId: String, estado: EstadoTrajeto) =
        writeAtomic("snap_$trajetoId.json", estado)

    private inline fun <reified T> readIfValid(
        fileName: String,
        ttlMs: Long,
        allowExpired: Boolean
    ): T? {
        val file = File(dir, fileName)
        if (!file.exists()) return null
        val age = System.currentTimeMillis() - file.lastModified()
        if (!allowExpired && age > ttlMs) return null
        return runCatching { AppJson.decodeFromString<T>(file.readText()) }.getOrNull()
    }

    private inline fun <reified T> writeAtomic(fileName: String, value: T) {
        runCatching {
            val target = File(dir, fileName)
            val tmp = File(dir, "$fileName.tmp")
            tmp.writeText(AppJson.encodeToString(value))
            if (!tmp.renameTo(target)) {
                target.writeText(tmp.readText())
                tmp.delete()
            }
        }
    }

    companion object {
        private const val TTL_TIMETABLE_MS = 24 * 60 * 60 * 1000L
        private const val TTL_TRIP_DETAILS_MS = 7 * 24 * 60 * 60 * 1000L
        private const val TTL_SNAPSHOT_MS = 12 * 60 * 60 * 1000L
    }
}
