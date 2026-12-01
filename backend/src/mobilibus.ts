import type {
  MobilibusClient,
  MobilibusTimetableResponse,
  MobilibusTripDetailsResponse,
  MobilibusVehicle,
} from './types.js';

const BASE_URL = 'https://mobilibus.com/api';

export class HttpMobilibusClient implements MobilibusClient {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  getTimetable(routeId: string): Promise<MobilibusTimetableResponse> {
    return this.getJson(`${BASE_URL}/timetable?v=2&route_hash=${encodeURIComponent(routeId)}`);
  }

  getTripDetails(tripId: string): Promise<MobilibusTripDetailsResponse> {
    return this.getJson(`${BASE_URL}/trip-details?v=2&trip_hash=${encodeURIComponent(tripId)}`);
  }

  getVehicles(tripId: string): Promise<MobilibusVehicle[]> {
    return this.getJson(`${BASE_URL}/vehicles?trip_hash=${encodeURIComponent(tripId)}`);
  }

  private async getJson<T>(url: string): Promise<T> {
    const response = await this.fetchFn(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TimeBusDF-Worker/0.1',
      },
    });
    if (!response.ok) {
      throw new Error(`Mobilibus HTTP ${response.status} em ${url}`);
    }
    return (await response.json()) as T;
  }
}
