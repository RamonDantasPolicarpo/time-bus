import { describe, expect, it } from 'vitest';
import { MAX_CRON_SUBREQUESTS, TimeBusCollector } from '../src/collector.js';
import { HttpMobilibusClient } from '../src/mobilibus.js';
import { TimeBusRepository } from '../src/repository.js';
import { brtToEpochMs } from '../src/time.js';
import type {
  ApelidoParada,
  DescobertaLinhaDto,
  DescobertaSentidoDto,
  Env,
  EstadoTrajetoDto,
  MobilibusClient,
  MobilibusRoute,
  MobilibusTimetableResponse,
  MobilibusTripDetailsResponse,
  MobilibusVehicle,
  TrajetoMonitorado,
} from '../src/types.js';
import { createWorkerApp } from '../src/worker.js';
import { InMemoryD1Database } from './helpers/d1-sqlite.js';

const APP_KEY = 'chave-secreta-time-bus';

class FakeDiscoveryMobilibusClient implements MobilibusClient {
  public timetableCalls: string[] = [];
  public tripDetailsCalls: string[] = [];
  public vehicleCalls: string[] = [];
  public searchCalls: string[] = [];

  public routes: MobilibusRoute[] = [
    { routeId: 'ktsd', shortName: '0.053', longName: 'Taguatinga / Samambaia Sul' },
    { routeId: 'r110', shortName: '0.110', longName: 'Rodoviária do Plano Piloto / Taguatinga' },
    { routeId: 'ktj8', shortName: '355.2', longName: 'Taguatinga Norte / Vicente Pires' },
  ];
  public timetablesByRoute = new Map<string, MobilibusTimetableResponse>();
  public stopsByTrip = new Map<string, MobilibusTripDetailsResponse>();
  public vehiclesByTrip = new Map<string, MobilibusVehicle[]>();
  public failSearch = false;
  public failTimetable = false;

  get totalSubrequests(): number {
    return this.timetableCalls.length + this.tripDetailsCalls.length + this.vehicleCalls.length;
  }

  resetCallCounters(): void {
    this.timetableCalls = [];
    this.tripDetailsCalls = [];
    this.vehicleCalls = [];
    this.searchCalls = [];
  }

  async searchRoutes(query: string): Promise<MobilibusRoute[]> {
    this.searchCalls.push(query);
    if (this.failSearch) throw new Error('Mobilibus indisponível');
    const term = query.trim().toLowerCase();
    return this.routes.filter(
      (r) =>
        r.shortName.toLowerCase().includes(term) ||
        (r.longName ?? '').toLowerCase().includes(term),
    );
  }

  async getTimetable(routeId: string): Promise<MobilibusTimetableResponse> {
    this.timetableCalls.push(routeId);
    if (this.failTimetable) throw new Error('Mobilibus indisponível');
    return (
      this.timetablesByRoute.get(routeId) ?? {
        routeId,
        shortName: routeId === 'r110' ? '0.110' : '0.053',
        timetable: {
          directions: [
            {
              directionId: 0,
              tripId: routeId === 'r110' ? 't110a' : '3gq4a',
              desc: routeId === 'r110' ? 'Rodoviária do Plano Piloto' : 'Samambaia Sul',
              services: [
                {
                  days: [true, true, true, true, true, true, true],
                  departures: [{ dep: '07:00' }, { dep: '07:30' }, { dep: '08:00' }],
                },
              ],
            },
            {
              directionId: 1,
              tripId: routeId === 'r110' ? 't110b' : '3gq4b',
              desc: 'Volta Terminal',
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
    this.tripDetailsCalls.push(tripId);
    return (
      this.stopsByTrip.get(tripId) ?? {
        tripName: `Trip ${tripId}`,
        stops: [
          { stopId: 's0', lat: -15.83, lng: -48.06, name: 'Terminal', int: 0 },
          { stopId: 's110', lat: -15.81, lng: -48.04, name: 'EPNB - Taguatinga Centro', int: 900 },
          { stopId: 'kpkh8', lat: -15.81, lng: -48.04, name: 'Taguatinga Shopping', int: 1288 },
          { stopId: 'kpj8k', lat: -15.8, lng: -48.03, name: 'Hélio Prates • CFAP', int: 1981 },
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

  const mobilibus = new FakeDiscoveryMobilibusClient();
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
    advanceSeconds: (sec: number) => {
      currentNowMs += sec * 1000;
    },
  };
}

function apiRequest(
  method: string,
  path: string,
  options: { body?: unknown; key?: string | null } = {},
): Request {
  const headers: Record<string, string> = {};
  const key = options.key === undefined ? APP_KEY : options.key;
  if (key !== null) headers['X-App-Key'] = key;

  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  return new Request(`https://time-bus.workers.dev${path}`, init);
}

describe('Trajetos Monitorados, Apelidos de Parada e Descoberta (#4)', () => {
  it('exige X-App-Key válida em todos os endpoints de trajetos, apelidos e descoberta', async () => {
    const { app, env } = setupEnv();
    const cases: Array<[string, string]> = [
      ['GET', '/v1/trajetos'],
      ['POST', '/v1/trajetos'],
      ['PUT', '/v1/trajetos/0053_helio_prates'],
      ['DELETE', '/v1/trajetos/0053_helio_prates'],
      ['GET', '/v1/apelidos'],
      ['PUT', '/v1/apelidos/kpkh8'],
      ['DELETE', '/v1/apelidos/kpkh8'],
      ['GET', '/v1/descoberta/linhas?q=0.053'],
      ['GET', '/v1/descoberta/sentidos?routeId=ktsd'],
    ];

    for (const [method, path] of cases) {
      const noKey = await app.fetch(apiRequest(method, path, { key: null }), env);
      expect(noKey.status).toBe(401);

      const badKey = await app.fetch(apiRequest(method, path, { key: 'invalida' }), env);
      expect(badKey.status).toBe(401);
    }
  });

  it('executa CRUD completo de Trajeto Monitorado com validação e soft-delete', async () => {
    const { app, env } = setupEnv();

    // GET inicial retorna os 4 trajetos semeados
    const list1 = await app.fetch(apiRequest('GET', '/v1/trajetos'), env);
    expect(list1.status).toBe(200);
    const body1 = (await list1.json()) as { trajetos: TrajetoMonitorado[] };
    expect(body1.trajetos).toHaveLength(4);

    // POST inválido -> 400
    const badPost = await app.fetch(
      apiRequest('POST', '/v1/trajetos', { body: { linha: '0.110' } }),
      env,
    );
    expect(badPost.status).toBe(400);

    // POST válido -> 201
    const createRes = await app.fetch(
      apiRequest('POST', '/v1/trajetos', {
        body: {
          id: '0110_taguatinga_centro',
          linha: '0.110',
          sentido: 'Rodoviária do Plano Piloto',
          paradaNome: 'EPNB - Taguatinga Centro',
          paradaCurta: 'Taguatinga Centro',
          routeId: 'r110',
          tripId: 't110a',
          directionId: 0,
          stopId: 's110',
          stopOffsetSeconds: 900,
        },
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as TrajetoMonitorado;
    expect(created.id).toBe('0110_taguatinga_centro');
    expect(created.linha).toBe('0.110');
    expect(created.apelidoParada).toBeNull();

    // POST duplicado ativo -> 409
    const dupRes = await app.fetch(
      apiRequest('POST', '/v1/trajetos', {
        body: {
          id: '0110_taguatinga_centro',
          linha: '0.110',
          sentido: 'Rodoviária',
          paradaNome: 'EPNB',
          routeId: 'r110',
          tripId: 't110a',
          directionId: 0,
          stopId: 's110',
        },
      }),
      env,
    );
    expect(dupRes.status).toBe(409);

    // PUT inválido -> 400
    const badPut = await app.fetch(
      apiRequest('PUT', '/v1/trajetos/0110_taguatinga_centro', { body: {} }),
      env,
    );
    expect(badPut.status).toBe(400);

    // PUT inexistente -> 404
    const notFoundPut = await app.fetch(
      apiRequest('PUT', '/v1/trajetos/inexistente', { body: { sentido: 'Outro' } }),
      env,
    );
    expect(notFoundPut.status).toBe(404);

    // PUT válido -> 200
    const putRes = await app.fetch(
      apiRequest('PUT', '/v1/trajetos/0110_taguatinga_centro', {
        body: { sentido: 'Plano Piloto (Expresso)', stopOffsetSeconds: 1050 },
      }),
      env,
    );
    expect(putRes.status).toBe(200);
    const updated = (await putRes.json()) as TrajetoMonitorado;
    expect(updated.sentido).toBe('Plano Piloto (Expresso)');
    expect(updated.stopOffsetSeconds).toBe(1050);

    // DELETE (soft-delete) -> 200 e some das listagens ativas e de /v1/estado
    const delRes = await app.fetch(
      apiRequest('DELETE', '/v1/trajetos/0110_taguatinga_centro'),
      env,
    );
    expect(delRes.status).toBe(200);

    const delAgain = await app.fetch(
      apiRequest('DELETE', '/v1/trajetos/0110_taguatinga_centro'),
      env,
    );
    expect(delAgain.status).toBe(404);

    const estadoAfterDelete = await app.fetch(
      apiRequest('GET', '/v1/estado?trajetoId=0110_taguatinga_centro'),
      env,
    );
    expect(estadoAfterDelete.status).toBe(404);

    // Re-POST do mesmo id reativa o trajeto com 201
    const reactivateRes = await app.fetch(
      apiRequest('POST', '/v1/trajetos', {
        body: {
          id: '0110_taguatinga_centro',
          linha: '0.110',
          sentido: 'Rodoviária Reativado',
          paradaNome: 'EPNB - Taguatinga Centro',
          routeId: 'r110',
          tripId: 't110a',
          directionId: 0,
          stopId: 's110',
        },
      }),
      env,
    );
    expect(reactivateRes.status).toBe(201);
    const reactivated = (await reactivateRes.json()) as TrajetoMonitorado;
    expect(reactivated.sentido).toBe('Rodoviária Reativado');
  });

  it('gerencia Apelidos de Parada e reflete o join em GET /v1/trajetos e GET /v1/estado', async () => {
    const { app, env } = setupEnv();

    // PUT inválido -> 400
    const badApelido = await app.fetch(
      apiRequest('PUT', '/v1/apelidos/kpkh8', { body: { apelido: '   ' } }),
      env,
    );
    expect(badApelido.status).toBe(400);

    // PUT válido -> 200
    const put1 = await app.fetch(
      apiRequest('PUT', '/v1/apelidos/kpkh8', { body: { apelido: 'Shopping Taguatinga' } }),
      env,
    );
    expect(put1.status).toBe(200);
    const saved = (await put1.json()) as ApelidoParada;
    expect(saved.stopId).toBe('kpkh8');
    expect(saved.apelido).toBe('Shopping Taguatinga');

    // GET /v1/apelidos lista o apelido salvo
    const listApelidos = await app.fetch(apiRequest('GET', '/v1/apelidos'), env);
    expect(listApelidos.status).toBe(200);
    const apelidosBody = (await listApelidos.json()) as { apelidos: ApelidoParada[] };
    expect(apelidosBody.apelidos).toHaveLength(1);
    expect(apelidosBody.apelidos[0]!.apelido).toBe('Shopping Taguatinga');

    // GET /v1/trajetos reflete apelidoParada nos trajetos com stopId = kpkh8
    const trajetosRes = await app.fetch(apiRequest('GET', '/v1/trajetos'), env);
    const trajetosBody = (await trajetosRes.json()) as { trajetos: TrajetoMonitorado[] };
    const comShopping = trajetosBody.trajetos.filter((t) => t.stopId === 'kpkh8');
    expect(comShopping).toHaveLength(2);
    expect(comShopping.every((t) => t.apelidoParada === 'Shopping Taguatinga')).toBe(true);

    // DELETE /v1/apelidos/:stopId remove e retorna 404 na segunda chamada
    const delRes = await app.fetch(apiRequest('DELETE', '/v1/apelidos/kpkh8'), env);
    expect(delRes.status).toBe(200);
    const delAgain = await app.fetch(apiRequest('DELETE', '/v1/apelidos/kpkh8'), env);
    expect(delAgain.status).toBe(404);

    const trajetosAfter = await app.fetch(apiRequest('GET', '/v1/trajetos'), env);
    const afterBody = (await trajetosAfter.json()) as { trajetos: TrajetoMonitorado[] };
    expect(afterBody.trajetos.every((t) => t.apelidoParada === null)).toBe(true);
  });

  it('expõe proxy de descoberta de linhas e sentidos com paradas e apelidos', async () => {
    const { app, env, mobilibus } = setupEnv();

    // Salva apelido para aparecer enriquecido em /v1/descoberta/sentidos
    await app.fetch(
      apiRequest('PUT', '/v1/apelidos/s110', { body: { apelido: 'Centro Taguatinga' } }),
      env,
    );

    // Valida query obrigatória
    expect((await app.fetch(apiRequest('GET', '/v1/descoberta/linhas'), env)).status).toBe(400);
    expect((await app.fetch(apiRequest('GET', '/v1/descoberta/sentidos'), env)).status).toBe(400);

    // Busca linhas
    const linhasRes = await app.fetch(apiRequest('GET', '/v1/descoberta/linhas?q=0.110'), env);
    expect(linhasRes.status).toBe(200);
    const linhasBody = (await linhasRes.json()) as { linhas: DescobertaLinhaDto[] };
    expect(linhasBody.linhas).toEqual([
      {
        routeId: 'r110',
        linha: '0.110',
        descricao: 'Rodoviária do Plano Piloto / Taguatinga',
      },
    ]);

    // Busca sentidos + paradas
    const sentidosRes = await app.fetch(
      apiRequest('GET', '/v1/descoberta/sentidos?routeId=r110'),
      env,
    );
    expect(sentidosRes.status).toBe(200);
    const sentidosBody = (await sentidosRes.json()) as {
      routeId: string;
      linha: string;
      sentidos: DescobertaSentidoDto[];
    };
    expect(sentidosBody.routeId).toBe('r110');
    expect(sentidosBody.linha).toBe('0.110');
    expect(sentidosBody.sentidos).toHaveLength(2);
    const paradaAlvo = sentidosBody.sentidos[0]!.paradas.find((p) => p.stopId === 's110');
    expect(paradaAlvo?.apelidoParada).toBe('Centro Taguatinga');
    expect(paradaAlvo?.stopOffsetSeconds).toBe(900);

    // Erro na Mobilibus -> 502
    mobilibus.failSearch = true;
    expect((await app.fetch(apiRequest('GET', '/v1/descoberta/linhas?q=0.110'), env)).status).toBe(
      502,
    );
    mobilibus.failTimetable = true;
    expect(
      (await app.fetch(apiRequest('GET', '/v1/descoberta/sentidos?routeId=r110'), env)).status,
    ).toBe(502);
  });

  it('HttpMobilibusClient.searchRoutes consulta project_hash=3c189 e filtra por termo', async () => {
    let requestedUrl = '';
    const client = new HttpMobilibusClient(async (input) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify([
          { route_hash: 'ktsd', short_name: '0.053', long_name: 'Taguatinga / Samambaia' },
          { route_hash: 'r110', short_name: '0.110', long_name: 'Plano Piloto' },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const matches = await client.searchRoutes('0.110');
    expect(requestedUrl).toContain('project_hash=3c189');
    expect(matches).toEqual([
      { routeId: 'r110', shortName: '0.110', longName: 'Plano Piloto' },
    ]);
  });

  it('ciclo completo: novo Trajeto Monitorado é coletado automaticamente pelo Cron e servido em GET /v1/estado', async () => {
    const { app, env, mobilibus, advanceSeconds } = setupEnv();

    // 1. Cria novo trajeto via API
    const createRes = await app.fetch(
      apiRequest('POST', '/v1/trajetos', {
        body: {
          id: '0110_novo',
          linha: '0.110',
          sentido: 'Rodoviária do Plano Piloto',
          paradaNome: 'EPNB - Taguatinga Centro',
          paradaCurta: 'Taguatinga Centro',
          routeId: 'r110',
          tripId: 't110a',
          directionId: 0,
          stopId: 's110',
          stopOffsetSeconds: 900,
        },
      }),
      env,
    );
    expect(createRes.status).toBe(201);

    // 2. Configura veículo ao vivo para a nova trip
    mobilibus.vehiclesByTrip.set('t110a', [
      {
        vehicleId: 'bus-110',
        lat: -15.825,
        lng: -48.055,
        seq: 1,
        startTime: '07:00',
        positionTime: '07:09:40',
      },
    ]);

    // 3. Executa Cron -> coleta os 4 semeados + 1 novo (deduplicando 0.053 compartilhada)
    await app.scheduled(null, env);
    expect(mobilibus.vehicleCalls).toContain('t110a');
    // 5 trajetos ativos (2 compartilham 3gq4a, e 0092_epct_814 inclui inbound 3gq79) -> 5 vehicleCalls (14 subrequests)
    expect(mobilibus.vehicleCalls).toHaveLength(5);
    expect(mobilibus.totalSubrequests).toBe(14);

    // 4. Consulta GET /v1/estado?trajetoId=0110_novo logo após (5s depois) -> usa snapshot do Cron sem novo refresh
    advanceSeconds(5);
    mobilibus.resetCallCounters();
    const estadoRes = await app.fetch(apiRequest('GET', '/v1/estado?trajetoId=0110_novo'), env);
    expect(estadoRes.status).toBe(200);
    const estado = (await estadoRes.json()) as EstadoTrajetoDto;

    expect(estado.trajeto.id).toBe('0110_novo');
    expect(estado.refreshSobDemanda).toBe(false);
    expect(estado.idadeSnapshotSegundos).toBe(5);
    expect(estado.proximo?.veiculoId).toBe('bus-110');
    expect(estado.proximo?.confianca).toBe('AO_VIVO');
    expect(mobilibus.totalSubrequests).toBe(0);
  });

  it('Cron respeita o teto de subrequisições do Cloudflare Free (< 50) mesmo com muitos trajetos', async () => {
    const { app, env, mobilibus, nowMs } = setupEnv();

    // Cadastra 18 trajetos adicionais com routeId/tripId distintos (22 trajetos totais -> 63 subrequests sem limite)
    for (let i = 1; i <= 18; i += 1) {
      const res = await app.fetch(
        apiRequest('POST', '/v1/trajetos', {
          body: {
            id: `trajeto_extra_${String(i).padStart(2, '0')}`,
            linha: `9.${String(i).padStart(3, '0')}`,
            sentido: `Sentido ${i}`,
            paradaNome: `Parada ${i}`,
            routeId: `route_extra_${i}`,
            tripId: `trip_extra_${i}`,
            directionId: 0,
            stopId: 's110',
            stopOffsetSeconds: 600,
          },
        }),
        env,
      );
      expect(res.status).toBe(201);
    }

    const repo = new TimeBusRepository(env.DB);
    const collector = new TimeBusCollector(repo, mobilibus);
    const summary = await collector.executarColetaCron(nowMs());

    expect(summary.paused).toBe(false);
    expect(summary.subrequests).toBeLessThanOrEqual(MAX_CRON_SUBREQUESTS);
    expect(summary.subrequests).toBeLessThan(50);
    expect(mobilibus.totalSubrequests).toBe(summary.subrequests);
    expect(summary.skippedByBudget).toBeGreaterThan(0);
    // 4 semeados usam 11 subrequests (0.053 compartilhada + 0.092 com inbound + 355.2), sobram 34 -> 11 extras = 15 coletados (44 subrequests < 50)
    expect(summary.collected).toBe(15);
  });
});
