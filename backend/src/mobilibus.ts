import type {
  MobilibusClient,
  MobilibusRoute,
  MobilibusTimetableResponse,
  MobilibusTripDetailsResponse,
  MobilibusVehicle,
} from './types.js';

const BASE_URL = 'https://mobilibus.com/api';
const DF_PROJECT_HASH = '3c189';
const MAX_SEARCH_RESULTS = 30;

interface RawMobilibusRoute {
  routeId?: string;
  route_hash?: string;
  hash?: string;
  id?: string;
  shortName?: string;
  short_name?: string;
  longName?: string;
  long_name?: string;
}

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

  async searchRoutes(query: string): Promise<MobilibusRoute[]> {
    const raw = await this.getJson<RawMobilibusRoute[] | { routes?: RawMobilibusRoute[] }>(
      `${BASE_URL}/routes?project_hash=${encodeURIComponent(DF_PROJECT_HASH)}`,
    );
    const list = Array.isArray(raw) ? raw : (raw.routes ?? []);
    const term = query.trim().toLowerCase();

    const normalized: MobilibusRoute[] = [];
    for (const item of list) {
      const routeId = (item.routeId ?? item.route_hash ?? item.hash ?? item.id ?? '').trim();
      const shortName = (item.shortName ?? item.short_name ?? '').trim();
      const longName = (item.longName ?? item.long_name ?? '').trim();
      if (!routeId) continue;

      if (
        !term ||
        shortName.toLowerCase().includes(term) ||
        longName.toLowerCase().includes(term) ||
        routeId.toLowerCase().includes(term)
      ) {
        normalized.push({ routeId, shortName, longName });
        if (normalized.length >= MAX_SEARCH_RESULTS) break;
      }
    }
    return normalized;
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
