package com.timebus.df.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

internal val AppJson = Json { ignoreUnknownKeys = true }

@Serializable
data class TimetableResponseDto(
    val routeId: String = "",
    val shortName: String = "",
    val timetable: TimetableBodyDto = TimetableBodyDto()
)

@Serializable
data class TimetableBodyDto(
    val directions: List<DirectionDto> = emptyList()
)

@Serializable
data class DirectionDto(
    val directionId: Int = 0,
    val desc: String = "",
    val services: List<ServiceDto> = emptyList()
)

@Serializable
data class ServiceDto(
    val serviceId: String = "",
    val desc: String = "",
    val start: String = "",
    val end: String = "",
    val days: List<Boolean> = emptyList(),
    val departures: List<DepartureDto> = emptyList()
)

@Serializable
data class DepartureDto(
    val dep: String = "",
    val arr: String = ""
)

@Serializable
data class TripDetailsResponseDto(
    val tripName: String = "",
    val stops: List<StopDto> = emptyList()
)

@Serializable
data class StopDto(
    val stopId: String = "",
    val lat: Double = 0.0,
    val lng: Double = 0.0,
    val name: String = "",
    @SerialName("int") val offsetSeconds: Int = 0
)

@Serializable
data class VehicleDto(
    val vehicleId: String? = null,
    val lat: Double = 0.0,
    val lng: Double = 0.0,
    val heading: Int = 0,
    val seq: Int? = null,
    val startTime: String? = null,
    val positionTime: String? = null,
    val delay: Int? = null
)
