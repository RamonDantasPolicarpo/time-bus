import { describe, expect, it } from 'vitest';
import { createWorkerApp } from '../src/worker.js';
import { brtToEpochMs } from '../src/time.js';
import type {
  Env,
  EstadoTrajetoDto,
  MobilibusClient,
  MobilibusTimetableResponse,
  MobilibusTripDetailsResponse,
  MobilibusVehicle,
} from '../src/types.js';
import { InMemoryD1Database } from './helpers/d1-sqlite.js';

const APP_KEY = 'chave-secreta-time-bus';

class FakeMobilibusClient implements MobilibusClient {
  public vehicleCalls: string[] = [];
  public vehiclesByTrip = new Map<string, MobilibusVehicle[]>();
  public stopsByTrip = new Map<string, MobilibusTripDetailsResponse>();
  public timetablesByRoute = new Map<string, MobilibusTimetableResponse>();

  async getTimetable(routeId: string): Promise<MobilibusTimetableResponse> {
    return (
      this.timetablesByRoute.get(routeId) ?? {
        routeId,
        timetable: {
          directions: [
            {
              directionId: 0,
              services: [
                {
                  days: [true, true, true, true, true, true, true],
                  departures: [{ dep: '07:00' }, { dep: '07:30' }, { dep: '08:00' }],
                },
              ],
            },
            {
              directionId: 1,
              services: [
                {
                  days: [true, true, true, true, true, true, true],
                  departures: [{ dep: '07:15' }, { dep: '07:45' }],
                },
              ],
            },
          ],
        },
      }
    );
  }

  async getTripDetails(tripId: string): Promise<MobilibusTripDetailsResponse> {
    return (
      this.stopsByTrip.get(tripId) ?? {
        tripName: `Trip ${tripId}`,
        stops: [
          { stopId: 's0', lat: -15.83, lng: -48.06, name: 'Terminal', int: 0 },
          { stopId: 's1', lat: -15.82, lng: -48.05, name: 'Av. Comercial', int: 600 },
          { stopId: 'kpkh8', lat: -15.81, lng: -48.04, name: 'Taguatinga Shopping', int: 1288 },
          { stopId: 'kpj8k', lat: -15.8, lng: -48.03, name: 'Hélio Prates • CFAP', int: 1981 },
          { stopId: 'kpiqb', lat: -15.84, lng: -48.02, name: 'EPCT km 81,4 Sul', int: 0 },
        ],
      }
    );
  }

  async getVehicles(tripId: string): Promise<MobilibusVehicle[]> {
    this.vehicleCalls.push(tripId);
    return this.vehiclesByTrip.get(tripId) ?? [];
  }
}

function setupEnv() {
  const d1 = new InMemoryD1Database();
  d1.applyMigrationFile('migrations/0001_initial.sql');
  d1.resetWriteCount();

  const mobilibus = new FakeMobilibusClient();
  let currentNowMs = brtToEpochMs(2026, 12, 1, 7, 10, 0);
  const app = createWorkerApp({
    mobilibus,
    clock: { nowMs: () => currentNowMs },
  });
  const env: Env = { DB: d1.asD1(), APP_KEY };

  return {
    d1,
    mobilibus,
    app,
    env,
    setNowBrt: (h: number, m: number, s = 0) => {
      currentNowMs = brtToEpochMs(2026, 12, 1, h, m, s);
    },
    advanceSeconds: (sec: number) => {
      currentNowMs += sec * 1000;
    },
  };
}

function authRequest(path: string, key: string | null = APP_KEY): Request {
  const headers: Record<string, string> = {};
  if (key !== null) headers['X-App-Key'] = key;
  return new Request(`https://time-bus.workers.dev${path}`, { headers });
}

describe('Time Bus Worker + D1 boundary (#2)', () => {
  it('exige X-App-Key válida em /v1/estado e libera /health', async () => {
    const { app, env } = setupEnv();

    const health = await app.fetch(new Request('https://time-bus.workers.dev/health'), env);
    expect(health.status).toBe(200);

    const semChave = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates', null), env);
    expect(semChave.status).toBe(401);

    const chaveErrada = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates', 'errada'), env);
    expect(chaveErrada.status).toBe(401);
  });

  it('semeia os 4 Trajetos Monitorados iniciais no D1', async () => {
    const { app, env } = setupEnv();

    const res = await app.fetch(authRequest('/v1/estado'), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { trajetos: EstadoTrajetoDto[] };
    expect(body.trajetos.map((t) => t.trajeto.id)).toEqual([
      '0053_helio_prates',
      '0053_taguatinga_shopping',
      '0092_epct_814',
      '3552_taguatinga_shopping',
    ]);
  });

  it('classifica AO_VIVO (<=90s), SINAL_FRACO (91-180s) e descarta Sinal Obsoleto (>180s)', async () => {
    const { app, env, mobilibus, setNowBrt } = setupEnv();
    setNowBrt(7, 10, 0);

    mobilibus.vehiclesByTrip.set('3gq4a', [
      // 30s atrás -> AO_VIVO
      { vehicleId: 'bus-vivo', lat: -15.82, lng: -48.05, seq: 2, startTime: '07:00', positionTime: '07:09:30' },
      // 135s atrás -> SINAL_FRACO
      { vehicleId: 'bus-fraco', lat: -15.83, lng: -48.06, seq: 1, startTime: '07:00', positionTime: '07:07:45' },
      // 240s atrás (4 min) -> fantasma descartado
      { vehicleId: 'bus-fantasma', lat: -15.81, lng: -48.04, seq: 3, startTime: '06:50', positionTime: '07:06:00' },
    ]);

    const res = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    expect(res.status).toBe(200);
    const estado = (await res.json()) as EstadoTrajetoDto;

    const liveIds = estado.chegadas
      .filter((c) => c.confianca === 'AO_VIVO' || c.confianca === 'SINAL_FRACO')
      .map((c) => ({ id: c.veiculoId, confianca: c.confianca, idade: c.idadeSinalSegundos }));

    expect(liveIds).toEqual([
      { id: 'bus-vivo', confianca: 'AO_VIVO', idade: 30 },
      { id: 'bus-fraco', confianca: 'SINAL_FRACO', idade: 135 },
    ]);
  });

  it('desambigua múltiplos veículos sem vehicleId sem colisão no D1 nem na resposta', async () => {
    const { app, env, mobilibus, d1, setNowBrt } = setupEnv();
    setNowBrt(7, 10, 0);

    mobilibus.vehiclesByTrip.set('3gq4a', [
      { vehicleId: null, lat: -15.82, lng: -48.05, seq: 2, startTime: '07:00', positionTime: '07:09:40' },
      { vehicleId: '', lat: -15.82, lng: -48.05, seq: 2, startTime: '07:00', positionTime: '07:09:40' },
    ]);

    const res = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const estado = (await res.json()) as EstadoTrajetoDto;

    const aoVivo = estado.chegadas.filter((c) => c.confianca === 'AO_VIVO');
    expect(aoVivo).toHaveLength(2);
    expect(aoVivo[0]!.veiculoId).not.toBe(aoVivo[1]!.veiculoId);

    const rows = await d1.asD1().prepare('SELECT veiculo_key FROM estado_veiculos WHERE trajeto_id = ?').bind('0053_helio_prates').all();
    expect(rows.results).toHaveLength(2);
  });

  it('dispara refresh sob demanda somente quando snapshot tem mais de 20 segundos', async () => {
    const { app, env, mobilibus, advanceSeconds, setNowBrt } = setupEnv();
    setNowBrt(7, 10, 0);

    mobilibus.vehiclesByTrip.set('3gq4a', [
      { vehicleId: 'v1', lat: -15.82, lng: -48.05, seq: 2, positionTime: '07:09:50' },
    ]);

    const r1 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const e1 = (await r1.json()) as EstadoTrajetoDto;
    expect(e1.refreshSobDemanda).toBe(true);
    expect(mobilibus.vehicleCalls).toHaveLength(1);

    // 10 segundos depois: usa snapshot em cache sem chamar Mobilibus
    advanceSeconds(10);
    const r2 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const e2 = (await r2.json()) as EstadoTrajetoDto;
    expect(e2.refreshSobDemanda).toBe(false);
    expect(e2.idadeSnapshotSegundos).toBe(10);
    expect(mobilibus.vehicleCalls).toHaveLength(1);

    // +15 segundos (25s total > 20s): dispara refresh sob demanda
    advanceSeconds(15);
    const r3 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const e3 = (await r3.json()) as EstadoTrajetoDto;
    expect(e3.refreshSobDemanda).toBe(true);
    expect(mobilibus.vehicleCalls).toHaveLength(2);
  });

  it('Cron respeita pausa na madrugada (00:30-04:30) e evita escritas redundantes no D1', async () => {
    const { app, env, mobilibus, d1, setNowBrt } = setupEnv();

    // 02:15 -> pausa da madrugada: 0 chamadas na Mobilibus e 0 escritas no D1
    setNowBrt(2, 15, 0);
    await app.scheduled(null, env);
    expect(mobilibus.vehicleCalls).toHaveLength(0);
    expect(d1.writeCount).toBe(0);

    // 07:10 -> coleta os 4 trajetos e persiste snapshots iniciais
    setNowBrt(7, 10, 0);
    mobilibus.vehiclesByTrip.set('3gq4a', [
      { vehicleId: 'v1', lat: -15.82, lng: -48.05, seq: 2, positionTime: '07:09:45' },
    ]);
    await app.scheduled(null, env);
    // 4 trajetos iniciais: 3gq4a (compartilhado), 3gq7a, 3gq79 (inbound) e 3gpmn
    expect(mobilibus.vehicleCalls).toHaveLength(4);
    expect(mobilibus.vehicleCalls).toContain('3gq79');
    expect(d1.writeCount).toBeGreaterThan(0);

    // Nova execução no mesmo instante com dados idênticos: 0 escritas no D1
    d1.resetWriteCount();
    await app.scheduled(null, env);
    expect(d1.writeCount).toBe(0);
  });
});
