package com.timebus.df.data

import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPInputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

class MobilibusApiClient {
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun getTimetable(routeId: String): TimetableResponseDto =
        fetchJson("$BASE_URL/timetable?v=2&route_hash=$routeId")

    suspend fun getTripDetails(tripId: String): TripDetailsResponseDto =
        fetchJson("$BASE_URL/trip-details?v=2&trip_hash=$tripId")

    suspend fun getVehicles(tripId: String): List<VehicleDto> =
        fetchJson("$BASE_URL/vehicles?trip_hash=$tripId")

    private suspend inline fun <reified T> fetchJson(urlString: String): T =
        withContext(Dispatchers.IO) {
            val conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8_000
                readTimeout = 10_000
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Accept-Encoding", "gzip")
                setRequestProperty("User-Agent", "TimeBusDF/0.1")
            }
            try {
                val code = conn.responseCode
                if (code !in 200..299) {
                    error("HTTP $code ao consultar $urlString")
                }
                val stream = if ("gzip".equals(conn.contentEncoding, ignoreCase = true)) {
                    GZIPInputStream(conn.inputStream)
                } else {
                    conn.inputStream
                }
                val body = BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use {
                    it.readText()
                }
                json.decodeFromString<T>(body)
            } finally {
                conn.disconnect()
            }
        }

    companion object {
        private const val BASE_URL = "https://mobilibus.com/api"
    }
}
