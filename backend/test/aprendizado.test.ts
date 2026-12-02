import { describe, expect, it } from 'vitest';
import {
  calcularEstimadorRobusto,
  calcularPascoa,
  classificarTipoDia,
} from '../src/aprendizado.js';
import { calcularFaixa30Min } from '../src/passagens.js';
import { brtToEpochMs } from '../src/time.js';
import type {
  Env,
  EstadoTrajetoDto,
  MobilibusClient,
  MobilibusTimetableResponse,
  MobilibusTripDetailsResponse,
  MobilibusVehicle,
} from '../src/types.js';
import { createWorkerApp } from '../src/worker.js';
import { InMemoryD1Database } from './helpers/d1-sqlite.js';

const APP_KEY = 'chave-secreta-aprendizado';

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
                    { dep: '07:30' },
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
  };
}

function authRequest(path: string): Request {
  return new Request(`https://time-bus.workers.dev${path}`, {
    headers: { 'X-App-Key': APP_KEY },
  });
}

async function seedPassagemHistorica(
  d1: InMemoryD1Database,
  params: {
    id: string;
    trajetoId: string;
    year: number;
    month: number;
    day: number;
    depHour: number;
    depMinute: number;
    stopOffsetSeconds: number;
    travelSeconds: number;
    status?: 'CONFIRMADO_GPS' | 'GPS_PERDIDO' | 'NAO_CONFIRMADO';
  },
) {
  const partidaMs = brtToEpochMs(params.year, params.month, params.day, params.depHour, params.depMinute, 0);
  const previstoMs = partidaMs + params.stopOffsetSeconds * 1000;
  const realMs = partidaMs + params.travelSeconds * 1000;
  const atrasoSegundos = params.travelSeconds - params.stopOffsetSeconds;
  const faixa = calcularFaixa30Min(previstoMs);
  const tipoDia = classificarTipoDia(realMs);
  const dataLocal = `${params.year}-${String(params.month).padStart(2, '0')}-${String(params.day).padStart(2, '0')}`;
  const startTime = `${String(params.depHour).padStart(2, '0')}:${String(params.depMinute).padStart(2, '0')}`;

  await d1
    .asD1()
    .prepare(
      `INSERT INTO passagens_registradas (
        id, trajeto_id, data_local, faixa_30min, tipo_dia,
        veiculo_key, start_time, horario_previsto_ms, horario_real_ms,
        atraso_segundos, status, criado_em_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      params.id,
      params.trajetoId,
      dataLocal,
      faixa,
      tipoDia,
      'v-hist',
      startTime,
      previstoMs,
      realMs,
      atrasoSegundos,
      params.status ?? 'CONFIRMADO_GPS',
      realMs,
    )
    .run();
}

describe('Aprendizado do Horário Realista (30 dias) e Viagens sem GPS (#7)', () => {
  it('classifica feriados nacionais, móveis e do DF (Nov 30 Dia do Evangélico, Abr 21, Carnaval, Sexta-Feira Santa, Corpus Christi) como DOMINGO_FERIADO', () => {
    expect(calcularPascoa(2026)).toEqual({ month: 4, day: 5 });

    // Feriados fixos nacionais e DF
    expect(classificarTipoDia(brtToEpochMs(2026, 1, 1, 8, 0))).toBe('DOMINGO_FERIADO'); // Confraternização (quinta)
    expect(classificarTipoDia(brtToEpochMs(2026, 4, 21, 8, 0))).toBe('DOMINGO_FERIADO'); // Tiradentes / Aniversário de Brasília (terça)
    expect(classificarTipoDia(brtToEpochMs(2026, 11, 20, 8, 0))).toBe('DOMINGO_FERIADO'); // Consciência Negra (sexta)
    expect(classificarTipoDia(brtToEpochMs(2026, 11, 30, 8, 0))).toBe('DOMINGO_FERIADO'); // Dia do Evangélico no DF (segunda)

    // Feriados móveis 2026 (Páscoa = 2026-04-05)
    expect(classificarTipoDia(brtToEpochMs(2026, 2, 16, 8, 0))).toBe('DOMINGO_FERIADO'); // Carnaval segunda
    expect(classificarTipoDia(brtToEpochMs(2026, 2, 17, 8, 0))).toBe('DOMINGO_FERIADO'); // Carnaval terça
    expect(classificarTipoDia(brtToEpochMs(2026, 4, 3, 8, 0))).toBe('DOMINGO_FERIADO'); // Sexta-Feira Santa
    expect(classificarTipoDia(brtToEpochMs(2026, 6, 4, 8, 0))).toBe('DOMINGO_FERIADO'); // Corpus Christi

    // Dias normais
    expect(classificarTipoDia(brtToEpochMs(2026, 12, 1, 8, 0))).toBe('DIA_UTIL'); // Terça-feira
    expect(classificarTipoDia(brtToEpochMs(2026, 12, 5, 8, 0))).toBe('SABADO'); // Sábado
    expect(classificarTipoDia(brtToEpochMs(2026, 12, 6, 8, 0))).toBe('DOMINGO_FERIADO'); // Domingo
  });

  it('rejeita outliers extremos (dia de acidente) no estimador robusto de Horário Realista', () => {
    // 10 dias normais entre 23 e 26 min (1380s..1560s) + 1 acidente de 90 min (5400s)
    const amostras = [1380, 1410, 1440, 1440, 1470, 1500, 1500, 1530, 1560, 1560, 5400];
    const est = calcularEstimadorRobusto(amostras);
    expect(est).not.toBeNull();
    expect(est!.medianoSegundos).toBeGreaterThanOrEqual(1440);
    expect(est!.medianoSegundos).toBeLessThanOrEqual(1520);
    expect(est!.amostrasValidas).toBe(10);
    expect(est!.margemSegundos).toBeLessThanOrEqual(300);
  });

  it('consolida janela móvel de 30 dias em estatisticas_faixa ignorando registros >30d e feriados separados', async () => {
    // Terça-feira 2026-12-01 às 07:05
    const { app, env, d1 } = setupEnv(2026, 12, 1, 7, 5, 0);

    // Registro > 30 dias atrás (2026-10-20, 42 dias atrás) com 3600s -> DEVE ser ignorado
    await seedPassagemHistorica(d1, {
      id: 'old-42d',
      trajetoId: '0053_helio_prates',
      year: 2026,
      month: 10,
      day: 20,
      depHour: 7,
      depMinute: 0,
      stopOffsetSeconds: 600,
      travelSeconds: 3600,
    });

    // Registro no feriado do DF 2026-11-30 (Dia do Evangélico) -> vai para bucket DOMINGO_FERIADO, não DIA_UTIL
    await seedPassagemHistorica(d1, {
      id: 'feriado-nov30',
      trajetoId: '0053_helio_prates',
      year: 2026,
      month: 11,
      day: 30,
      depHour: 7,
      depMinute: 0,
      stopOffsetSeconds: 600,
      travelSeconds: 720,
    });

    // 5 dias úteis dentro dos últimos 30 dias com ~20 min (1200s) + 1 acidente de 80 min (4800s)
    const diasUteis = [24, 25, 26, 27, 23];
    for (let i = 0; i < diasUteis.length; i++) {
      await seedPassagemHistorica(d1, {
        id: `util-${i}`,
        trajetoId: '0053_helio_prates',
        year: 2026,
        month: 11,
        day: diasUteis[i]!,
        depHour: 7,
        depMinute: 0,
        stopOffsetSeconds: 600,
        travelSeconds: 1180 + i * 10,
      });
    }
    await seedPassagemHistorica(d1, {
      id: 'util-acidente',
      trajetoId: '0053_helio_prates',
      year: 2026,
      month: 11,
      day: 19,
      depHour: 7,
      depMinute: 0,
      stopOffsetSeconds: 600,
      travelSeconds: 4800,
    });

    const res = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    expect(res.status).toBe(200);
    const estado = (await res.json()) as EstadoTrajetoDto;

    // Verifica que a partida 07:00 (programado 07:10) ganhou Horário Realista ~07:20 (1200s após 07:00)
    const item0700 = estado.chegadas.find((c) => c.horarioProgramadoFormatado === '07:10');
    expect(item0700).toBeDefined();
    expect(item0700!.horarioRealistaFormatado).toBe('07:20');

    // Verifica persistência em estatisticas_faixa separada por tipo_dia
    const stats = await d1
      .asD1()
      .prepare(
        `SELECT tipo_dia, faixa_30min, tempo_viagem_mediano_segundos, amostras
         FROM estatisticas_faixa
         WHERE trajeto_id = ?
         ORDER BY tipo_dia ASC`,
      )
      .bind('0053_helio_prates')
      .all<{
        tipo_dia: string;
        faixa_30min: number;
        tempo_viagem_mediano_segundos: number;
        amostras: number;
      }>();

    expect(stats.results).toHaveLength(2);
    expect(stats.results[0]).toMatchObject({
      tipo_dia: 'DIA_UTIL',
      faixa_30min: 14,
      amostras: 6,
    });
    expect(stats.results[0]!.tempo_viagem_mediano_segundos).toBeGreaterThanOrEqual(1180);
    expect(stats.results[0]!.tempo_viagem_mediano_segundos).toBeLessThanOrEqual(1230);

    expect(stats.results[1]).toMatchObject({
      tipo_dia: 'DOMINGO_FERIADO',
      faixa_30min: 14,
      tempo_viagem_mediano_segundos: 720,
      amostras: 1,
    });
  });

  it('calcula atrasoMinutos honesto comparando contra partida + Horário Realista em vez do delay sintético da Mobilibus', async () => {
    // Terça-feira 2026-12-01 às 07:18
    const { app, env, d1, mobilibus } = setupEnv(2026, 12, 1, 7, 18, 0);

    // Histórico aprendido para partida 07:00 (faixa 14): leva normalmente 20 min (1200s -> 07:20),
    // enquanto o offset sintético da Mobilibus diz 10 min (600s -> 07:10).
    for (const day of [24, 25, 26, 27]) {
      await seedPassagemHistorica(d1, {
        id: `hist-realista-${day}`,
        trajetoId: '0053_helio_prates',
        year: 2026,
        month: 11,
        day,
        depHour: 7,
        depMinute: 0,
        stopOffsetSeconds: 600,
        travelSeconds: 1200,
      });
    }

    // Ônibus ao vivo em s1 (~1.112m antes da parada, ~3 min -> ETA ~07:21),
    // mas Mobilibus envia delay sintético enorme (+720s = +12 min)
    mobilibus.vehiclesByTrip.set('3gq4a', [
      {
        vehicleId: 'bus-honesto',
        lat: -15.82,
        lng: -48.06,
        heading: 0,
        seq: 2,
        startTime: '07:00',
        positionTime: '07:17:55',
        delay: 720,
      },
    ]);

    const res = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    expect(res.status).toBe(200);
    const estado = (await res.json()) as EstadoTrajetoDto;

    const aoVivo = estado.chegadas.find((c) => c.veiculoId === 'bus-honesto');
    expect(aoVivo).toBeDefined();
    expect(aoVivo!.horarioProgramadoFormatado).toBe('07:10');
    expect(aoVivo!.horarioRealistaFormatado).toBe('07:20');
    // ETA ~07:21 vs Horário Realista 07:20 -> atraso honesto ~1 min (não 11-12 min!)
    expect(aoVivo!.atrasoMinutos).toBeGreaterThanOrEqual(0);
    expect(aoVivo!.atrasoMinutos).toBeLessThanOrEqual(3);
  });

  it('mantém viagem sem GPS como ESTIMADO_SEM_GPS na janela de tolerância dinâmica e arquiva como NAO_CONFIRMADO ao expirar', async () => {
    // Partida 07:00 (programado 07:10).
    // Semeia 6 dias úteis de novembro/2026 com tempos entre 18 e 27 min (mediano ~21 min -> 07:21, margem ~334s -> expira ~07:26:34).
    const { app, env, d1, setNowBrt } = setupEnv(2026, 12, 1, 7, 24, 0);

    const diasUteis = [16, 17, 18, 23, 24, 25];
    const tempos = [1080, 1140, 1200, 1320, 1560, 1620];
    for (let i = 0; i < tempos.length; i++) {
      await seedPassagemHistorica(d1, {
        id: `hist-tol-${i}`,
        trajetoId: '0053_helio_prates',
        year: 2026,
        month: 11,
        day: diasUteis[i]!,
        depHour: 7,
        depMinute: 0,
        stopOffsetSeconds: 600,
        travelSeconds: tempos[i]!,
      });
    }

    // Às 07:24:00 (após Horário Realista 07:21, mas dentro da tolerância dinâmica ~5.5 min -> expira ~07:26:34):
    // Viagem 07:00 sem GPS DEVE permanecer na fila ativa como ESTIMADO_SEM_GPS
    const rDentro = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    expect(rDentro.status).toBe(200);
    const eDentro = (await rDentro.json()) as EstadoTrajetoDto;

    const semGps = eDentro.chegadas.find((c) => c.confianca === 'ESTIMADO_SEM_GPS');
    expect(semGps).toBeDefined();
    expect(semGps!.horarioProgramadoFormatado).toBe('07:10');
    expect(semGps!.veiculoId).toBeNull();
    expect(eDentro.passagensHoje).toHaveLength(0);

    // Avança para 07:31:00 (além da tolerância dinâmica ~7m47s):
    // Viagem 07:00 deve sair da fila ativa e ser arquivada como NAO_CONFIRMADO
    setNowBrt(7, 31, 0);
    const rExpirada = await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    expect(rExpirada.status).toBe(200);
    const eExpirada = (await rExpirada.json()) as EstadoTrajetoDto;

    expect(
      eExpirada.chegadas.some((c) => c.horarioProgramadoFormatado === '07:10'),
    ).toBe(false);
    expect(eExpirada.passagensHoje).toHaveLength(1);
    expect(eExpirada.passagensHoje[0]).toMatchObject({
      horarioPrevistoFormatado: '07:10',
      status: 'NAO_CONFIRMADO',
      veiculoId: null,
    });

    // Novo tick 30s depois: não duplica NAO_CONFIRMADO no D1
    setNowBrt(7, 31, 30);
    await app.fetch(authRequest('/v1/estado?trajetoId=0053_helio_prates'), env);
    const rows = await d1
      .asD1()
      .prepare(
        `SELECT status FROM passagens_registradas
         WHERE trajeto_id = ? AND data_local = '2026-12-01'`,
      )
      .bind('0053_helio_prates')
      .all<{ status: string }>();
    expect(rows.results).toEqual([{ status: 'NAO_CONFIRMADO' }]);
  });
});
