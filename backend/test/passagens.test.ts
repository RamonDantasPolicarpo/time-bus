import { describe, expect, it } from 'vitest';
import { createWorkerApp } from '../src/worker.js';
import { calcularFaixa30Min, classificarTipoDia, interpolarCruzamentoMs } from '../src/passagens.js';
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

const APP_KEY = 'chave-secreta-passagens';

class FakeMobilibusClient implements MobilibusClient {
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
                  departures: [
                    { dep: '07:00' },
                    { dep: '07:15' },
                    { dep: '07:30' },
                    { dep: '07:45' },
                    { dep: '08:00' },
                  ],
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
          { stopId: 's1', lat: -15.82, lng: -48.06, name: 'Parada 1', int: 300 },
          { stopId: 'kpj8k', lat: -15.81, lng: -48.06, name: 'Hélio Prates • CFAP', int: 600 },
          { stopId: 's3', lat: -15.8, lng: -48.06, name: 'Parada Posterior', int: 900 },
        ],
      }
    );
  }

  async getVehicles(tripId: string): Promise<MobilibusVehicle[]> {
    return this.vehiclesByTrip.get(tripId) ?? [];
  }
}

function setupEnv(year = 2026, month = 12, day = 1, hour = 7, minute = 5, second = 0) {
  const d1 = new InMemoryD1Database();
  d1.applyMigrationFile('migrations/0001_initial.sql');
  d1.resetWriteCount();

  const mobilibus = new FakeMobilibusClient();
  let currentNowMs = brtToEpochMs(year, month, day, hour, minute, second);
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
    setNowBrt: (h: number, m: number, s = 0, y = year, mo = month, d = day) => {
      currentNowMs = brtToEpochMs(y, mo, d, h, m, s);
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

describe('Trip Matching (GPS x Horário Programado) e Passagens Registradas (#6)', () => {
  it('substitui o horário programado pareado por ônibus GPS atrasado sem duplicar nem ocultar', async () => {
    const { app, env, mobilibus, setNowBrt } = setupEnv(2026, 12, 1, 7, 8, 0);

    // Parada alvo kpj8k tem int = 600s (10 min):
    // Partidas 07:00 -> chegada 07:10; 07:15 -> 07:25; 07:30 -> 07:40; 07:45 -> 07:55; 08:00 -> 08:10
    // Às 07:08, o ônibus da partida 07:00 ainda está longe (em s0, ~2.2km -> ETA ~07:13, atrasado)
    mobilibus.vehiclesByTrip.set('3gq4a', [
      {
        vehicleId: 'bus-atrasado',
        lat: -15.83,
        lng: -48.06,
        heading: 0,
        seq: 1,
        startTime: '07:00',
        positionTime: '07:07:55',
      },
    ]);

    const r1 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    expect(r1.status).toBe(200);
    const e1 = (await r1.json()) as EstadoTrajetoDto;

    // A partida 07:00 (chegada teórica 07:10) foi substituída pelo GPS ao vivo: não existe duplicata HORARIO_PROGRAMADO às 07:10
    const programados1 = e1.chegadas
      .filter((c) => c.confianca === 'HORARIO_PROGRAMADO')
      .map((c) => c.horarioFormatado);
    expect(programados1).not.toContain('07:10');
    expect(programados1).toEqual(['07:25', '07:40', '07:55', '08:10']);

    const aoVivo1 = e1.chegadas.find((c) => c.veiculoId === 'bus-atrasado');
    expect(aoVivo1).toBeDefined();
    expect(aoVivo1!.horarioProgramadoFormatado).toBe('07:10');
    expect(aoVivo1!.atrasoMinutos).toBeGreaterThan(0);

    // Agora às 07:22 (12 min DEPOIS da chegada teórica das 07:10!), o mesmo ônibus atrasado ainda se aproxima:
    // NÃO deve ser ocultado nem duplicado, e deve aparecer antes do programado 07:25/07:40 conforme seu ETA real
    setNowBrt(7, 22, 0);
    mobilibus.vehiclesByTrip.set('3gq4a', [
      {
        vehicleId: 'bus-atrasado',
        lat: -15.825,
        lng: -48.06,
        heading: 0,
        seq: 1,
        startTime: '07:00',
        positionTime: '07:21:55',
      },
    ]);

    const r2 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const e2 = (await r2.json()) as EstadoTrajetoDto;
    const aoVivo2 = e2.chegadas.find((c) => c.veiculoId === 'bus-atrasado');
    expect(aoVivo2).toBeDefined();
    expect(aoVivo2!.horarioProgramadoFormatado).toBe('07:10');
    expect(aoVivo2!.atrasoMinutos).toBeGreaterThanOrEqual(14);
    expect(e2.chegadas.filter((c) => c.confianca === 'HORARIO_PROGRAMADO').map((c) => c.horarioFormatado)).toEqual([
      '07:25',
      '07:40',
      '07:55',
      '08:10',
    ]);
  });

  it('filtra TODAS as partidas programadas pareadas por múltiplos ônibus GPS simultâneos (com e sem startTime)', async () => {
    const { app, env, mobilibus } = setupEnv(2026, 12, 1, 7, 5, 0);

    // Partidas: 07:00 (->07:10), 07:15 (->07:25), 07:30 (->07:40), 07:45 (->07:55), 08:00 (->08:10)
    // 3 ônibus ativos:
    // - bus-1 com startTime '07:00' (pareia 07:10)
    // - bus-2 com startTime '07:15' (pareia 07:25)
    // - bus-3 sem startTime, ETA ~07:10 -> como 07:10 e 07:25 já foram pareados, pareia 07:40? Não, >15min de 07:40;
    //   vamos colocar bus-3 com startTime '07:30' e bus-4 sem startTime perto de 07:10 para testar ambos!
    mobilibus.timetablesByRoute.set('ktsd', {
      routeId: 'ktsd',
      timetable: {
        directions: [
          {
            directionId: 0,
            services: [
              {
                days: [true, true, true, true, true, true, true],
                departures: [
                  { dep: '06:58' }, // chegada 07:08
                  { dep: '07:02' }, // chegada 07:12
                  { dep: '07:10' }, // chegada 07:20
                  { dep: '07:40' }, // chegada 07:50 (não pareada!)
                ],
              },
            ],
          },
        ],
      },
    });

    mobilibus.vehiclesByTrip.set('3gq4a', [
      // bus-1 perto da parada -> pareia 06:58 (07:08) via startTime
      { vehicleId: 'bus-1', lat: -15.815, lng: -48.06, heading: 0, seq: 2, startTime: '06:58', positionTime: '07:04:55' },
      // bus-2 no meio -> pareia 07:02 (07:12) sem startTime (por proximidade <= 15min)
      { vehicleId: 'bus-2', lat: -15.822, lng: -48.06, heading: 0, seq: 1, startTime: null, positionTime: '07:04:55' },
      // bus-3 no terminal -> pareia 07:10 (07:20) via startTime
      { vehicleId: 'bus-3', lat: -15.83, lng: -48.06, heading: 0, seq: 1, startTime: '07:10', positionTime: '07:04:55' },
    ]);

    const res = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    expect(res.status).toBe(200);
    const estado = (await res.json()) as EstadoTrajetoDto;

    const aoVivo = estado.chegadas.filter((c) => c.confianca === 'AO_VIVO');
    const programados = estado.chegadas.filter((c) => c.confianca === 'HORARIO_PROGRAMADO');

    expect(aoVivo.map((c) => c.veiculoId)).toEqual(['bus-1', 'bus-2', 'bus-3']);
    expect(aoVivo.map((c) => c.horarioProgramadoFormatado)).toEqual(['07:08', '07:12', '07:20']);

    // Todas as 3 partidas pareadas (07:08, 07:12, 07:20) foram removidas; resta apenas 07:50!
    expect(programados.map((c) => c.horarioFormatado)).toEqual(['07:50']);
  });

  it('detecta cruzamento da Parada (s_prev < s_parada <= s_curr), interpola horario_real_ms linearmente e registra CONFIRMADO_GPS sem duplicatas', async () => {
    // Teste unitário direto da interpolação linear e metadados de faixa/tipo_dia
    const t0 = brtToEpochMs(2026, 12, 1, 7, 10, 0);
    const t1 = brtToEpochMs(2026, 12, 1, 7, 11, 0);
    expect(interpolarCruzamentoMs(800, t0, 1200, t1, 1000)).toBe(brtToEpochMs(2026, 12, 1, 7, 10, 30));
    expect(calcularFaixa30Min(brtToEpochMs(2026, 12, 1, 7, 10, 0))).toBe(14);
    expect(calcularFaixa30Min(brtToEpochMs(2026, 12, 1, 7, 35, 0))).toBe(15);
    expect(classificarTipoDia(brtToEpochMs(2026, 12, 1, 7, 10, 0))).toBe('DIA_UTIL'); // Terça-feira
    expect(classificarTipoDia(brtToEpochMs(2026, 12, 5, 7, 10, 0))).toBe('SABADO');
    expect(classificarTipoDia(brtToEpochMs(2026, 12, 6, 7, 10, 0))).toBe('DOMINGO_FERIADO');

    // Teste de ponta a ponta Worker + D1:
    // Paradas em linha reta para Norte:
    // s0=-15.83 (0m), s1=-15.82 (~1112m), kpj8k=-15.81 (~2224m, alvo, int=600s), s3=-15.80 (~3336m)
    const { app, env, mobilibus, d1, setNowBrt } = setupEnv(2026, 12, 1, 7, 12, 0);

    // Tick 1 (07:12:00): ônibus 200m ANTES da parada kpj8k (-15.8118)
    mobilibus.vehiclesByTrip.set('3gq4a', [
      {
        vehicleId: 'bus-cross',
        lat: -15.8118,
        lng: -48.06,
        heading: 0,
        seq: 2,
        startTime: '07:00',
        positionTime: '07:12:00',
      },
    ]);
    await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);

    // Tick 2 (07:13:00): ônibus 200m DEPOIS da parada kpj8k (-15.8082 -> já passou > 120m do alvo!)
    // Ponto médio exato entre -15.8118 e -15.8082 é -15.81 (kpj8k), portanto cruzamento interpolado = 07:12:30!
    setNowBrt(7, 13, 0);
    mobilibus.vehiclesByTrip.set('3gq4a', [
      {
        vehicleId: 'bus-cross',
        lat: -15.8082,
        lng: -48.06,
        heading: 0,
        seq: 4,
        startTime: '07:00',
        positionTime: '07:13:00',
      },
    ]);

    const r2 = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const e2 = (await r2.json()) as EstadoTrajetoDto;

    // Ônibus já passou do alvo: não aparece mais em chegadas ao vivo
    expect(e2.chegadas.some((c) => c.veiculoId === 'bus-cross')).toBe(false);

    // Aparece imediatamente em passagensHoje na resposta de GET /v1/estado
    expect(e2.passagensHoje).toHaveLength(1);
    const passagemDto = e2.passagensHoje[0]!;
    expect(passagemDto.status).toBe('CONFIRMADO_GPS');
    expect(passagemDto.veiculoId).toBe('bus-cross');
    expect(passagemDto.horarioPrevistoFormatado).toBe('07:10');
    expect(passagemDto.horarioRealFormatado).toBe('07:12');
    expect(passagemDto.atrasoMinutos).toBe(3); // +150s -> Math.round(2.5) = 3 min

    // Valida registro completo no D1 (pronto para consumo pelo #7)
    const esperadoRealMs = brtToEpochMs(2026, 12, 1, 7, 12, 30);
    const esperadoPrevistoMs = brtToEpochMs(2026, 12, 1, 7, 10, 0);
    const rows = await d1
      .asD1()
      .prepare(
        `SELECT data_local, faixa_30min, tipo_dia, veiculo_key, start_time,
                horario_previsto_ms, horario_real_ms, atraso_segundos, status
         FROM passagens_registradas
         WHERE trajeto_id = ?`,
      )
      .bind('0053_helio_prates')
      .all<{
        data_local: string;
        faixa_30min: number;
        tipo_dia: string;
        veiculo_key: string;
        start_time: string;
        horario_previsto_ms: number;
        horario_real_ms: number;
        atraso_segundos: number;
        status: string;
      }>();

    expect(rows.results).toHaveLength(1);
    const row = rows.results[0]!;
    expect(row.data_local).toBe('2026-12-01');
    expect(row.faixa_30min).toBe(14);
    expect(row.tipo_dia).toBe('DIA_UTIL');
    expect(row.veiculo_key).toBe('bus-cross');
    expect(row.start_time).toBe('07:00');
    expect(row.horario_previsto_ms).toBe(esperadoPrevistoMs);
    expect(Math.abs(row.horario_real_ms - esperadoRealMs)).toBeLessThanOrEqual(1_500);
    expect(Math.abs(row.atraso_segundos - 150)).toBeLessThanOrEqual(2);
    expect(row.status).toBe('CONFIRMADO_GPS');

    // Tick 3 (07:14:00): ônibus continua avançando após a parada -> NÃO cria duplicata no D1
    setNowBrt(7, 14, 0);
    mobilibus.vehiclesByTrip.set('3gq4a', [
      {
        vehicleId: 'bus-cross',
        lat: -15.803,
        lng: -48.06,
        heading: 0,
        seq: 4,
        startTime: '07:00',
        positionTime: '07:14:00',
      },
    ]);
    await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);

    const countAfter = await d1
      .asD1()
      .prepare('SELECT COUNT(*) AS total FROM passagens_registradas WHERE trajeto_id = ?')
      .bind('0053_helio_prates')
      .first<{ total: number }>();
    expect(countAfter?.total).toBe(1);
  });

  it('registra GPS_PERDIDO distintamente após staleness timeout (> 3 min) quando ônibus some logo antes da Parada', async () => {
    const { app, env, mobilibus, d1, setNowBrt } = setupEnv(2026, 12, 1, 7, 24, 0);

    // Tick 1 (07:24:00):
    // - bus-drop a ~220m antes de kpj8k (próximo da Parada)
    // - bus-longe em s0 (~2.224m antes de kpj8k, longe demais para virar GPS_PERDIDO)
    mobilibus.vehiclesByTrip.set('3gq4a', [
      {
        vehicleId: 'bus-drop',
        lat: -15.812,
        lng: -48.06,
        heading: 0,
        seq: 2,
        startTime: '07:15',
        positionTime: '07:24:00',
      },
      {
        vehicleId: 'bus-longe',
        lat: -15.83,
        lng: -48.06,
        heading: 0,
        seq: 1,
        startTime: '07:30',
        positionTime: '07:24:00',
      },
    ]);
    await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);

    // Tick 2 (07:25:30 -> 90s sem sinal, ainda dentro do período de graça <= 180s):
    // Ambos somem da API, mas ainda NÃO registra GPS_PERDIDO
    setNowBrt(7, 25, 30);
    mobilibus.vehiclesByTrip.set('3gq4a', []);
    const rGrace = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const eGrace = (await rGrace.json()) as EstadoTrajetoDto;
    expect(eGrace.passagensHoje).toHaveLength(0);

    // Tick 3 (07:27:20 -> 200s > 180s staleness timeout):
    // bus-drop deve gerar GPS_PERDIDO; bus-longe NÃO deve gerar passagem falsa
    setNowBrt(7, 27, 20);
    mobilibus.vehiclesByTrip.set('3gq4a', []);
    const rTimeout = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const eTimeout = (await rTimeout.json()) as EstadoTrajetoDto;

    expect(eTimeout.passagensHoje).toHaveLength(1);
    const p = eTimeout.passagensHoje[0]!;
    expect(p.status).toBe('GPS_PERDIDO');
    expect(p.veiculoId).toBe('bus-drop');
    expect(p.horarioPrevistoFormatado).toBe('07:25');
    expect(p.horarioRealFormatado).toBe('07:24');
    expect(typeof p.atrasoMinutos).toBe('number');

    // Tick 4 (07:28:30): não duplica GPS_PERDIDO
    setNowBrt(7, 28, 30);
    await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);

    const rows = await d1
      .asD1()
      .prepare('SELECT veiculo_key, status FROM passagens_registradas WHERE trajeto_id = ?')
      .bind('0053_helio_prates')
      .all<{ veiculo_key: string; status: string }>();
    expect(rows.results).toEqual([{ veiculo_key: 'bus-drop', status: 'GPS_PERDIDO' }]);
  });

  it('expõe passagensHoje em GET /v1/estado ordenadas da mais recente para a mais antiga com todos os campos do contrato', async () => {
    const { app, env, mobilibus, setNowBrt } = setupEnv(2026, 12, 1, 7, 10, 0);

    // 1ª passagem: CONFIRMADO_GPS (bus-a, partida 07:00 -> previsto 07:10, cruza às 07:12)
    mobilibus.vehiclesByTrip.set('3gq4a', [
      { vehicleId: 'bus-a', lat: -15.8115, lng: -48.06, heading: 0, seq: 2, startTime: '07:00', positionTime: '07:10:00' },
    ]);
    await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);

    setNowBrt(7, 14, 0);
    mobilibus.vehiclesByTrip.set('3gq4a', [
      { vehicleId: 'bus-a', lat: -15.8085, lng: -48.06, heading: 0, seq: 4, startTime: '07:00', positionTime: '07:14:00' },
    ]);
    await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);

    // 2ª passagem: GPS_PERDIDO (bus-b, partida 07:15 -> previsto 07:25, some perto da parada às 07:26)
    setNowBrt(7, 26, 0);
    mobilibus.vehiclesByTrip.set('3gq4a', [
      { vehicleId: 'bus-b', lat: -15.812, lng: -48.06, heading: 0, seq: 2, startTime: '07:15', positionTime: '07:26:00' },
    ]);
    await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);

    setNowBrt(7, 29, 30);
    mobilibus.vehiclesByTrip.set('3gq4a', []);
    const res = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    expect(res.status).toBe(200);
    const estado = (await res.json()) as EstadoTrajetoDto;

    expect(estado.passagensHoje).toHaveLength(2);
    // Ordenação decrescente por horarioRealEpochMs (mais recente primeiro)
    expect(estado.passagensHoje[0]!.horarioRealEpochMs).toBeGreaterThan(
      estado.passagensHoje[1]!.horarioRealEpochMs,
    );

    expect(estado.passagensHoje[0]).toMatchObject({
      veiculoId: 'bus-b',
      horarioPrevistoFormatado: '07:25',
      horarioRealFormatado: '07:26',
      status: 'GPS_PERDIDO',
    });
    expect(estado.passagensHoje[0]!.atrasoMinutos).toBeGreaterThanOrEqual(1);

    expect(estado.passagensHoje[1]).toMatchObject({
      veiculoId: 'bus-a',
      horarioPrevistoFormatado: '07:10',
      horarioRealFormatado: '07:12',
      atrasoMinutos: 2,
      status: 'CONFIRMADO_GPS',
    });
  });
});
