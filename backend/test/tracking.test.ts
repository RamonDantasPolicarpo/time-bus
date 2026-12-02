import { describe, expect, it } from 'vitest';
import { createWorkerApp } from '../src/worker.js';
import { brtToEpochMs } from '../src/time.js';
import { estimarTempoTrechoSegundos } from '../src/tracking.js';
import type {
  Env,
  EstadoTrajetoDto,
  MobilibusClient,
  MobilibusTimetableResponse,
  MobilibusTripDetailsResponse,
  MobilibusVehicle,
} from '../src/types.js';
import { InMemoryD1Database } from './helpers/d1-sqlite.js';

const APP_KEY = 'chave-secreta-tracking';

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
                  departures: [{ dep: '07:00' }, { dep: '08:00' }, { dep: '09:00' }],
                },
              ],
            },
            {
              directionId: 1,
              services: [
                {
                  days: [true, true, true, true, true, true, true],
                  departures: [{ dep: '07:30' }, { dep: '08:30' }],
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
        stops: [],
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
    nowMs: () => currentNowMs,
    setNowBrt: (h: number, m: number, s = 0) => {
      currentNowMs = brtToEpochMs(2026, 12, 1, h, m, s);
    },
    advanceSeconds: (sec: number) => {
      currentNowMs += sec * 1000;
    },
  };
}

function authRequest(path: string): Request {
  return new Request(`https://time-bus.workers.dev${path}`, {
    headers: { 'X-App-Key': APP_KEY },
  });
}

describe('Tracking contínuo, filtro cinemático, trechos > 1.500 m e inboundTrip (#3)', () => {
  it('não descarta veículo em curva aberta nem junto a paradas paralelas de retorno', async () => {
    const { app, env, mobilibus, setNowBrt, advanceSeconds } = setupEnv();
    setNowBrt(7, 10, 0);

    // Traçado ida (Norte) até alvo kpj8k e retorno paralelo (Sul) a ~45m a Leste
    mobilibus.stopsByTrip.set('3gq4a', {
      stops: [
        { stopId: 's0', lat: -15.84, lng: -48.06, name: 'Terminal Sul', int: 0 },
        { stopId: 's1', lat: -15.815, lng: -48.06, name: 'Trecho Curvo', int: 400 },
        { stopId: 'kpj8k', lat: -15.80, lng: -48.06, name: 'Hélio Prates • CFAP', int: 700 },
        // Retorno paralelo ~45m a leste (lng + 0.00042)
        { stopId: 'r1', lat: -15.80, lng: -48.05958, name: 'Retorno 1', int: 900 },
        { stopId: 'r2', lat: -15.815, lng: -48.05958, name: 'Retorno 2', int: 1200 },
        { stopId: 'r3', lat: -15.84, lng: -48.05958, name: 'Retorno 3', int: 1600 },
      ],
    });

    // Tick 1: ônibus no meio do segmento curvo (~1.4km de s0 e ~1.4km de s1, deslocado lateralmente 400m)
    // Código ingênuo de parada mais próxima > 1500m ou retorno paralelo descartaria este ônibus.
    mobilibus.vehiclesByTrip.set('3gq4a', [
      {
        vehicleId: 'bus-curva',
        lat: -15.8275,
        lng: -48.0635,
        heading: 0,
        seq: null,
        positionTime: '07:09:50',
      },
    ]);

    const r1 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const e1 = (await r1.json()) as EstadoTrajetoDto;
    expect(e1.proximo?.veiculoId).toBe('bus-curva');
    expect(e1.proximo?.confianca).toBe('AO_VIVO');

    // Tick 2 (+30s): ônibus próximo à parada de retorno r2 (10m de r2, 35m de s1), mas indo para Norte (heading=0)
    advanceSeconds(30);
    mobilibus.vehiclesByTrip.set('3gq4a', [
      {
        vehicleId: 'bus-curva',
        lat: -15.815,
        lng: -48.05968,
        heading: 0,
        seq: null,
        positionTime: '07:10:20',
      },
    ]);

    const r2 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const e2 = (await r2.json()) as EstadoTrajetoDto;
    expect(e2.proximo?.veiculoId).toBe('bus-curva');
    expect(e2.progresso).not.toBeNull();
    expect(e2.progresso!.distanciaRestanteKm).toBeGreaterThan(1.0);
  });

  it('mantém progresso e ETA suaves sob oscilação de seq (null <-> número) e persiste estado cinemático no D1', async () => {
    const { app, env, mobilibus, d1, setNowBrt, advanceSeconds } = setupEnv();
    setNowBrt(7, 10, 0);

    // 4 paradas em linha reta para Norte, ~1.113m cada segmento
    mobilibus.stopsByTrip.set('3gq4a', {
      stops: [
        { stopId: 's0', lat: -15.83, lng: -48.06, name: 'P0', int: 0 },
        { stopId: 's1', lat: -15.82, lng: -48.06, name: 'P1', int: 200 },
        { stopId: 's2', lat: -15.81, lng: -48.06, name: 'P2', int: 400 },
        { stopId: 'kpj8k', lat: -15.80, lng: -48.06, name: 'Alvo', int: 600 },
      ],
    });

    const ticks: Array<{ lat: number; seq: number | null; posTime: string }> = [
      { lat: -15.826, seq: 1, posTime: '07:09:55' },
      { lat: -15.823, seq: null, posTime: '07:10:25' },
      { lat: -15.820, seq: 1, posTime: '07:10:55' }, // seq defasado tentando puxar para trás
      { lat: -15.817, seq: null, posTime: '07:11:25' },
    ];

    const progressosPersistidos: number[] = [];
    const etas: number[] = [];

    for (let i = 0; i < ticks.length; i++) {
      if (i > 0) advanceSeconds(30);
      const t = ticks[i]!;
      mobilibus.vehiclesByTrip.set('3gq4a', [
        {
          vehicleId: 'bus-seq',
          lat: t.lat,
          lng: -48.06,
          heading: 0,
          seq: t.seq,
          positionTime: t.posTime,
        },
      ]);

      const res = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
      const estado = (await res.json()) as EstadoTrajetoDto;
      expect(estado.proximo?.veiculoId).toBe('bus-seq');
      etas.push(estado.proximo!.horarioEpochMs);

      const row = await d1
        .asD1()
        .prepare(
          'SELECT progresso_metros, velocidade_mps FROM estado_veiculos WHERE trajeto_id = ? AND veiculo_key = ?',
        )
        .bind('0053_helio_prates', 'bus-seq')
        .first<{ progresso_metros: number | null; velocidade_mps: number | null }>();

      expect(row?.progresso_metros).not.toBeNull();
      if (i > 0) {
        expect(row?.velocidade_mps).not.toBeNull();
        expect(row!.velocidade_mps!).toBeGreaterThan(0);
      }
      progressosPersistidos.push(row!.progresso_metros!);
    }

    // Progresso cresce monotonicamente sem saltos para trás mesmo com seq oscilando 1 -> null -> 1 -> null
    for (let i = 1; i < progressosPersistidos.length; i++) {
      expect(progressosPersistidos[i]!).toBeGreaterThan(progressosPersistidos[i - 1]!);
    }

    // ETA não salta bruscamente entre ciclos consecutivos (< 90s de variação por ciclo)
    for (let i = 1; i < etas.length; i++) {
      expect(Math.abs(etas[i]! - etas[i - 1]!)).toBeLessThan(90_000);
    }
  });

  it('mantém ordem estável de 3 ônibus simultâneos sem inversão ou pisca-pisca', async () => {
    const { app, env, mobilibus, setNowBrt, advanceSeconds } = setupEnv();
    setNowBrt(7, 10, 0);

    mobilibus.stopsByTrip.set('3gq4a', {
      stops: [
        { stopId: 's0', lat: -15.84, lng: -48.06, name: 'P0', int: 0 },
        { stopId: 's1', lat: -15.83, lng: -48.06, name: 'P1', int: 200 },
        { stopId: 's2', lat: -15.82, lng: -48.06, name: 'P2', int: 400 },
        { stopId: 's3', lat: -15.81, lng: -48.06, name: 'P3', int: 600 },
        { stopId: 'kpj8k', lat: -15.80, lng: -48.06, name: 'Alvo', int: 800 },
      ],
    });

    const cenarios: Array<{ posTime: string; buses: MobilibusVehicle[] }> = [
      {
        posTime: '07:09:55',
        buses: [
          { vehicleId: 'bus-1', lat: -15.812, lng: -48.06, heading: 0, seq: 3, positionTime: '07:09:55' },
          { vehicleId: 'bus-2', lat: -15.822, lng: -48.06, heading: 0, seq: 2, positionTime: '07:09:55' },
          { vehicleId: 'bus-3', lat: -15.834, lng: -48.06, heading: 0, seq: 1, positionTime: '07:09:55' },
        ],
      },
      {
        // bus-1 perde seq e sofre ruído GPS leve; ordem não deve inverter
        posTime: '07:10:25',
        buses: [
          { vehicleId: 'bus-1', lat: -15.8122, lng: -48.0601, heading: 0, seq: null, positionTime: '07:10:25' },
          { vehicleId: 'bus-2', lat: -15.820, lng: -48.06, heading: 0, seq: null, positionTime: '07:10:25' },
          { vehicleId: 'bus-3', lat: -15.832, lng: -48.06, heading: 0, seq: 2, positionTime: '07:10:25' },
        ],
      },
      {
        posTime: '07:10:55',
        buses: [
          { vehicleId: 'bus-1', lat: -15.809, lng: -48.06, heading: 0, seq: 4, positionTime: '07:10:55' },
          { vehicleId: 'bus-2', lat: -15.818, lng: -48.06, heading: 0, seq: 3, positionTime: '07:10:55' },
          { vehicleId: 'bus-3', lat: -15.829, lng: -48.06, heading: 0, seq: null, positionTime: '07:10:55' },
        ],
      },
    ];

    for (let i = 0; i < cenarios.length; i++) {
      if (i > 0) advanceSeconds(30);
      mobilibus.vehiclesByTrip.set('3gq4a', cenarios[i]!.buses);

      const res = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
      const estado = (await res.json()) as EstadoTrajetoDto;
      const ordemAoVivo = estado.chegadas
        .filter((c) => c.confianca === 'AO_VIVO')
        .map((c) => c.veiculoId);

      expect(ordemAoVivo).toEqual(['bus-1', 'bus-2', 'bus-3']);
    }
  });

  it('estima tempo cinemático proporcional e nunca zerado em trechos expressos > 1.500 m', async () => {
    // Teste direto da função de trecho > 1.500 m
    const tempo3km = estimarTempoTrechoSegundos(3_000, 3_000);
    const tempo1500mDe3km = estimarTempoTrechoSegundos(3_000, 1_500);
    expect(tempo3km).toBeGreaterThan(180);
    expect(tempo3km).toBeLessThan(360);
    expect(tempo1500mDe3km).toBeGreaterThan(90);
    expect(tempo1500mDe3km).toBeLessThan(tempo3km);

    // Teste de ponta a ponta Worker + D1 em trecho expresso de ~4.450m sem `int`
    const { app, env, mobilibus, setNowBrt, advanceSeconds, nowMs } = setupEnv();
    setNowBrt(7, 10, 0);

    mobilibus.stopsByTrip.set('3gq4a', {
      stops: [
        { stopId: 's0', lat: -15.84, lng: -48.06, name: 'EPTG Início' },
        { stopId: 'kpj8k', lat: -15.80, lng: -48.06, name: 'EPTG Alvo (~4.45km)' },
      ],
    });

    // Ônibus no início do trecho expresso (~4.450m do alvo)
    mobilibus.vehiclesByTrip.set('3gq4a', [
      { vehicleId: 'bus-exp', lat: -15.84, lng: -48.06, heading: 0, seq: 1, positionTime: '07:10:00' },
    ]);
    const r1 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const e1 = (await r1.json()) as EstadoTrajetoDto;
    const remSec1 = Math.round((e1.proximo!.horarioEpochMs - nowMs()) / 1000);
    expect(remSec1).toBeGreaterThan(240); // nunca 0s; ~356s para 4.45km em via expressa
    expect(remSec1).toBeLessThan(600);

    // Ônibus na metade do trecho expresso (~2.225m do alvo)
    advanceSeconds(30);
    mobilibus.vehiclesByTrip.set('3gq4a', [
      { vehicleId: 'bus-exp', lat: -15.82, lng: -48.06, heading: 0, seq: 1, positionTime: '07:10:30' },
    ]);
    const r2 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const e2 = (await r2.json()) as EstadoTrajetoDto;
    const remSec2 = Math.round((e2.proximo!.horarioEpochMs - nowMs()) / 1000);
    expect(remSec2).toBeGreaterThan(100);
    expect(remSec2).toBeLessThan(remSec1);
  });

  it('rastreia inboundTrip mesmo com veículos ativos na viagem principal e desduplica transição no terminal', async () => {
    const { app, env, mobilibus, d1, setNowBrt, advanceSeconds } = setupEnv();
    setNowBrt(7, 10, 0);

    // Trajeto 0092_epct_814: tripId = '3gq7a', inboundTripId = '3gq79', stopId = 'kpiqb'
    // Parada final da inbound ('in_end') tem stopId diferente da parada inicial da principal ('main_start')
    mobilibus.stopsByTrip.set('3gq79', {
      stops: [
        { stopId: 'in_0', lat: -15.86, lng: -48.02, name: 'Origem Ida', int: 0 },
        { stopId: 'in_1', lat: -15.85, lng: -48.02, name: 'Meio Ida', int: 200 },
        { stopId: 'in_end', lat: -15.8403, lng: -48.02, name: 'Terminal Chegada', int: 400 },
      ],
    });
    mobilibus.stopsByTrip.set('3gq7a', {
      stops: [
        { stopId: 'main_start', lat: -15.84, lng: -48.02, name: 'Terminal Saída', int: 0 },
        { stopId: 'kpiqb', lat: -15.825, lng: -48.02, name: 'EPCT km 81,4 Sul', int: 300 },
      ],
    });

    // Há um veículo ativo na viagem principal E outro vindo pela inboundTrip
    mobilibus.vehiclesByTrip.set('3gq7a', [
      { vehicleId: 'bus-main', lat: -15.835, lng: -48.02, heading: 0, seq: 1, positionTime: '07:09:50' },
    ]);
    mobilibus.vehiclesByTrip.set('3gq79', [
      { vehicleId: 'bus-inbound', lat: -15.85, lng: -48.02, heading: 0, seq: 2, positionTime: '07:09:50' },
    ]);

    const r1 = await app.fetch(authRequest('/v1/estado?trajetoId=0092_epct_814'), env);
    const e1 = (await r1.json()) as EstadoTrajetoDto;

    const liveIds1 = e1.chegadas
      .filter((c) => c.confianca === 'AO_VIVO')
      .map((c) => c.veiculoId);
    expect(liveIds1).toEqual(['bus-main', 'bus-inbound']);
    expect(e1.proximo!.horarioEpochMs).toBeLessThan(e1.seguinte!.horarioEpochMs);

    // Verifica que ambos foram persistidos em estado_veiculos (inbound com progresso_metros negativo)
    const rows = await d1
      .asD1()
      .prepare('SELECT veiculo_key, progresso_metros FROM estado_veiculos WHERE trajeto_id = ? ORDER BY veiculo_key ASC')
      .bind('0092_epct_814')
      .all<{ veiculo_key: string; progresso_metros: number | null }>();
    expect(rows.results).toHaveLength(2);
    const rowInbound = rows.results.find((r) => r.veiculo_key === 'bus-inbound');
    const rowMain = rows.results.find((r) => r.veiculo_key === 'bus-main');
    expect(rowInbound?.progresso_metros).toBeLessThan(0);
    expect(rowMain?.progresso_metros).toBeGreaterThanOrEqual(0);

    // Transição no terminal: bus-inbound aparece simultaneamente em 3gq7a e 3gq79 -> sem duplicação
    advanceSeconds(30);
    mobilibus.vehiclesByTrip.set('3gq7a', [
      { vehicleId: 'bus-inbound', lat: -15.839, lng: -48.02, heading: 0, seq: 1, positionTime: '07:10:20' },
    ]);
    mobilibus.vehiclesByTrip.set('3gq79', [
      { vehicleId: 'bus-inbound', lat: -15.8403, lng: -48.02, heading: 0, seq: 3, positionTime: '07:10:20' },
    ]);

    const r2 = await app.fetch(authRequest('/v1/estado?trajetoId=0092_epct_814'), env);
    const e2 = (await r2.json()) as EstadoTrajetoDto;
    const liveIds2 = e2.chegadas
      .filter((c) => c.confianca === 'AO_VIVO')
      .map((c) => c.veiculoId);
    expect(liveIds2).toEqual(['bus-inbound']);
  });
});
