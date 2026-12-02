import { TimeBusCollector } from './collector.js';
import { HttpMobilibusClient } from './mobilibus.js';
import { TimeBusRepository } from './repository.js';
import { handleTrajetosRoutes } from './routes/trajetos.js';
import type { Clock, Env, MobilibusClient } from './types.js';

export interface WorkerDeps {
  mobilibus?: MobilibusClient;
  clock?: Clock;
}

const defaultClock: Clock = {
  nowMs: () => Date.now(),
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function isAuthorized(request: Request, env: Env): boolean {
  const expected = env.APP_KEY?.trim();
  if (!expected) return false;
  const provided = request.headers.get('X-App-Key')?.trim();
  return provided === expected;
}

export function createWorkerApp(deps: WorkerDeps = {}) {
  const mobilibus = deps.mobilibus ?? new HttpMobilibusClient();
  const clock = deps.clock ?? defaultClock;

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);

      if (request.method === 'GET' && url.pathname === '/health') {
        return jsonResponse({ status: 'ok' });
      }

      if (url.pathname.startsWith('/v1/')) {
        if (!isAuthorized(request, env)) {
          return jsonResponse({ error: 'X-App-Key inválida ou ausente' }, 401);
        }
      }

      if (request.method === 'GET' && url.pathname === '/v1/estado') {
        const repo = new TimeBusRepository(env.DB);
        const collector = new TimeBusCollector(repo, mobilibus);
        const nowMs = clock.nowMs();
        const trajetoId = url.searchParams.get('trajetoId')?.trim();

        if (trajetoId) {
          const trajeto = await repo.getTrajetoAtivoById(trajetoId);
          if (!trajeto) {
            return jsonResponse({ error: `Trajeto '${trajetoId}' não encontrado` }, 404);
          }
          const estado = await collector.obterEstadoTrajeto(trajeto, nowMs);
          return jsonResponse(estado, 200);
        }

        const trajetos = await repo.listTrajetosAtivos();
        const estados = await Promise.all(
          trajetos.map((t) => collector.obterEstadoTrajeto(t, nowMs)),
        );
        return jsonResponse({ trajetos: estados, atualizadoEmMs: nowMs }, 200);
      }

      const trajetosResponse = await handleTrajetosRoutes(
        request,
        url,
        new TimeBusRepository(env.DB),
        mobilibus,
        clock.nowMs(),
      );
      if (trajetosResponse) {
        return trajetosResponse;
      }

      return jsonResponse({ error: 'Rota não encontrada' }, 404);
    },

    async scheduled(_controller: ScheduledController | null, env: Env): Promise<void> {
      const repo = new TimeBusRepository(env.DB);
      const collector = new TimeBusCollector(repo, mobilibus);
      await collector.executarColetaCron(clock.nowMs());
    },
  };
}
