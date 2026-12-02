import type { TimeBusRepository } from '../repository.js';
import type {
  CreateTrajetoInput,
  DescobertaLinhaDto,
  DescobertaSentidoDto,
  MobilibusClient,
  UpdateTrajetoInput,
} from '../types.js';

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_TEXT_LENGTH = 160;
const MAX_APELIDO_LENGTH = 120;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function decodePathSegment(raw: string): string | null {
  if (!raw || raw.includes('/')) return null;
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

function readRequiredString(
  obj: Record<string, unknown>,
  field: string,
  maxLen = MAX_TEXT_LENGTH,
): string | null {
  const value = obj[field];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return null;
  return trimmed;
}

function readOptionalNullableString(
  obj: Record<string, unknown>,
  field: string,
): { ok: true; value: string | null | undefined } | { ok: false } {
  if (!(field in obj)) return { ok: true, value: undefined };
  const value = obj[field];
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (trimmed.length > MAX_TEXT_LENGTH) return { ok: false };
  return { ok: true, value: trimmed.length > 0 ? trimmed : null };
}

function readNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    return null;
  }
  return value;
}

function generateTrajetoId(linha: string, stopId: string): string {
  const linhaSlug = linha.replace(/[^a-zA-Z0-9]+/g, '').toLowerCase() || 'linha';
  const stopSlug = stopId.replace(/[^a-zA-Z0-9]+/g, '').toLowerCase() || 'parada';
  const suffix = crypto.randomUUID().slice(0, 8);
  return `${linhaSlug}_${stopSlug}_${suffix}`.slice(0, 80);
}

function validateCreateTrajeto(
  body: Record<string, unknown>,
): { ok: true; id: string; input: CreateTrajetoInput } | { ok: false; error: string } {
  const linha = readRequiredString(body, 'linha', 40);
  const sentido = readRequiredString(body, 'sentido');
  const paradaNome = readRequiredString(body, 'paradaNome');
  const routeId = readRequiredString(body, 'routeId', 80);
  const tripId = readRequiredString(body, 'tripId', 80);
  const stopId = readRequiredString(body, 'stopId', 80);

  if (!linha || !sentido || !paradaNome || !routeId || !tripId || !stopId) {
    return {
      ok: false,
      error: 'Campos obrigatórios: linha, sentido, paradaNome, routeId, tripId e stopId',
    };
  }

  const directionId = readNonNegativeInt(body.directionId);
  if (directionId === null) {
    return { ok: false, error: 'directionId deve ser um inteiro >= 0' };
  }

  let stopOffsetSeconds = 0;
  if ('stopOffsetSeconds' in body && body.stopOffsetSeconds !== undefined) {
    const parsedOffset = readNonNegativeInt(body.stopOffsetSeconds);
    if (parsedOffset === null) {
      return { ok: false, error: 'stopOffsetSeconds deve ser um inteiro >= 0' };
    }
    stopOffsetSeconds = parsedOffset;
  }

  let paradaCurta = paradaNome;
  if ('paradaCurta' in body && body.paradaCurta !== undefined) {
    const parsedCurta = readRequiredString(body, 'paradaCurta');
    if (!parsedCurta) {
      return { ok: false, error: 'paradaCurta deve ser uma string não vazia' };
    }
    paradaCurta = parsedCurta;
  }

  const inbound = readOptionalNullableString(body, 'inboundTripId');
  if (!inbound.ok) {
    return { ok: false, error: 'inboundTripId deve ser string ou null' };
  }

  let id: string;
  if ('id' in body && body.id !== undefined) {
    if (typeof body.id !== 'string' || !ID_PATTERN.test(body.id.trim())) {
      return { ok: false, error: 'id deve conter apenas letras, números, _ ou - (máx. 80)' };
    }
    id = body.id.trim();
  } else {
    id = generateTrajetoId(linha, stopId);
  }

  return {
    ok: true,
    id,
    input: {
      id,
      linha,
      sentido,
      paradaNome,
      paradaCurta,
      routeId,
      tripId,
      directionId,
      stopId,
      stopOffsetSeconds,
      inboundTripId: inbound.value ?? null,
    },
  };
}

function validateUpdateTrajeto(
  body: Record<string, unknown>,
): { ok: true; patch: UpdateTrajetoInput } | { ok: false; error: string } {
  const patch: UpdateTrajetoInput = {};
  let hasAnyField = false;

  const stringFields = [
    ['linha', 40],
    ['sentido', MAX_TEXT_LENGTH],
    ['paradaNome', MAX_TEXT_LENGTH],
    ['paradaCurta', MAX_TEXT_LENGTH],
    ['routeId', 80],
    ['tripId', 80],
    ['stopId', 80],
  ] as const;

  for (const [field, maxLen] of stringFields) {
    if (field in body) {
      const value = readRequiredString(body, field, maxLen);
      if (!value) {
        return { ok: false, error: `${field} deve ser uma string não vazia` };
      }
      patch[field] = value;
      hasAnyField = true;
    }
  }

  if ('directionId' in body) {
    const directionId = readNonNegativeInt(body.directionId);
    if (directionId === null) {
      return { ok: false, error: 'directionId deve ser um inteiro >= 0' };
    }
    patch.directionId = directionId;
    hasAnyField = true;
  }

  if ('stopOffsetSeconds' in body) {
    const stopOffsetSeconds = readNonNegativeInt(body.stopOffsetSeconds);
    if (stopOffsetSeconds === null) {
      return { ok: false, error: 'stopOffsetSeconds deve ser um inteiro >= 0' };
    }
    patch.stopOffsetSeconds = stopOffsetSeconds;
    hasAnyField = true;
  }

  const inbound = readOptionalNullableString(body, 'inboundTripId');
  if (!inbound.ok) {
    return { ok: false, error: 'inboundTripId deve ser string ou null' };
  }
  if (inbound.value !== undefined) {
    patch.inboundTripId = inbound.value;
    hasAnyField = true;
  }

  if (!hasAnyField) {
    return { ok: false, error: 'Nenhum campo válido informado para atualização' };
  }

  return { ok: true, patch };
}

export async function handleTrajetosRoutes(
  request: Request,
  url: URL,
  repo: TimeBusRepository,
  mobilibus: MobilibusClient,
  nowMs: number,
): Promise<Response | null> {
  const { pathname } = url;
  const { method } = request;

  // --- Trajetos Monitorados ---
  if (pathname === '/v1/trajetos') {
    if (method === 'GET') {
      const trajetos = await repo.listTrajetosAtivos();
      return jsonResponse({ trajetos }, 200);
    }

    if (method === 'POST') {
      const body = await parseJsonObject(request);
      if (!body) {
        return jsonResponse({ error: 'Payload JSON inválido' }, 400);
      }
      const validated = validateCreateTrajeto(body);
      if (!validated.ok) {
        return jsonResponse({ error: validated.error }, 400);
      }

      const created = await repo.createTrajeto(validated.id, validated.input, nowMs);
      if (created === 'CONFLICT') {
        return jsonResponse({ error: `Trajeto '${validated.id}' já existe` }, 409);
      }
      return jsonResponse(created, 201);
    }

    return jsonResponse({ error: 'Método não permitido' }, 405);
  }

  if (pathname.startsWith('/v1/trajetos/')) {
    const id = decodePathSegment(pathname.slice('/v1/trajetos/'.length));
    if (!id) {
      return jsonResponse({ error: 'Identificador de trajeto inválido' }, 400);
    }

    if (method === 'PUT') {
      const body = await parseJsonObject(request);
      if (!body) {
        return jsonResponse({ error: 'Payload JSON inválido' }, 400);
      }
      const validated = validateUpdateTrajeto(body);
      if (!validated.ok) {
        return jsonResponse({ error: validated.error }, 400);
      }

      const updated = await repo.updateTrajeto(id, validated.patch, nowMs);
      if (!updated) {
        return jsonResponse({ error: `Trajeto '${id}' não encontrado` }, 404);
      }
      return jsonResponse(updated, 200);
    }

    if (method === 'DELETE') {
      const deleted = await repo.softDeleteTrajeto(id, nowMs);
      if (!deleted) {
        return jsonResponse({ error: `Trajeto '${id}' não encontrado` }, 404);
      }
      return jsonResponse({ id, deleted: true }, 200);
    }

    return jsonResponse({ error: 'Método não permitido' }, 405);
  }

  // --- Apelidos de Parada ---
  if (pathname === '/v1/apelidos') {
    if (method === 'GET') {
      const apelidos = await repo.listApelidos();
      return jsonResponse({ apelidos }, 200);
    }
    return jsonResponse({ error: 'Método não permitido' }, 405);
  }

  if (pathname.startsWith('/v1/apelidos/')) {
    const stopId = decodePathSegment(pathname.slice('/v1/apelidos/'.length));
    if (!stopId) {
      return jsonResponse({ error: 'Identificador de parada inválido' }, 400);
    }

    if (method === 'PUT') {
      const body = await parseJsonObject(request);
      if (!body) {
        return jsonResponse({ error: 'Payload JSON inválido' }, 400);
      }
      const apelido = readRequiredString(body, 'apelido', MAX_APELIDO_LENGTH);
      if (!apelido) {
        return jsonResponse({ error: 'Campo apelido deve ser uma string não vazia' }, 400);
      }

      const saved = await repo.upsertApelido(stopId, apelido, nowMs);
      return jsonResponse(saved, 200);
    }

    if (method === 'DELETE') {
      const deleted = await repo.deleteApelido(stopId);
      if (!deleted) {
        return jsonResponse({ error: `Apelido para parada '${stopId}' não encontrado` }, 404);
      }
      return jsonResponse({ stopId, deleted: true }, 200);
    }

    return jsonResponse({ error: 'Método não permitido' }, 405);
  }

  // --- Descoberta (Proxy Mobilibus) ---
  if (method === 'GET' && pathname === '/v1/descoberta/linhas') {
    const q = url.searchParams.get('q')?.trim() ?? '';
    if (!q) {
      return jsonResponse({ error: 'Parâmetro q é obrigatório' }, 400);
    }
    if (!mobilibus.searchRoutes) {
      return jsonResponse({ error: 'Busca de linhas indisponível neste cliente' }, 501);
    }

    try {
      const routes = await mobilibus.searchRoutes(q);
      const linhas: DescobertaLinhaDto[] = routes.map((r) => ({
        routeId: r.routeId,
        linha: r.shortName,
        descricao: r.longName ?? '',
      }));
      return jsonResponse({ linhas }, 200);
    } catch {
      return jsonResponse({ error: 'Falha ao consultar linhas na Mobilibus' }, 502);
    }
  }

  if (method === 'GET' && pathname === '/v1/descoberta/sentidos') {
    const routeId = url.searchParams.get('routeId')?.trim() ?? '';
    if (!routeId) {
      return jsonResponse({ error: 'Parâmetro routeId é obrigatório' }, 400);
    }

    try {
      const [timetable, apelidos] = await Promise.all([
        mobilibus.getTimetable(routeId),
        repo.listApelidos(),
      ]);
      const apelidoByStop = new Map(apelidos.map((a) => [a.stopId, a.apelido]));
      const directions = timetable.timetable?.directions ?? [];

      const sentidos: DescobertaSentidoDto[] = await Promise.all(
        directions.map(async (dir) => {
          const tripId = dir.tripId?.trim() || null;
          const tripDetails = tripId ? await mobilibus.getTripDetails(tripId) : null;
          const paradas = (tripDetails?.stops ?? []).map((stop) => ({
            stopId: stop.stopId,
            nome: stop.name?.trim() || stop.stopId,
            apelidoParada: apelidoByStop.get(stop.stopId) ?? null,
            lat: stop.lat,
            lng: stop.lng,
            stopOffsetSeconds: Math.max(0, Math.round(stop.int ?? 0)),
          }));
          return {
            directionId: dir.directionId,
            sentido: dir.desc?.trim() || tripDetails?.tripName?.trim() || `Sentido ${dir.directionId}`,
            tripId,
            paradas,
          };
        }),
      );

      return jsonResponse(
        {
          routeId: timetable.routeId ?? routeId,
          linha: timetable.shortName ?? '',
          sentidos,
        },
        200,
      );
    } catch {
      return jsonResponse({ error: 'Falha ao consultar sentidos na Mobilibus' }, 502);
    }
  }

  return null;
}
