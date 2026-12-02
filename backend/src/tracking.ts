import type { VeiculoFiltrado } from './staleness.js';
import type { MobilibusStop, TrajetoMonitorado } from './types.js';

const EARTH_RADIUS_METERS = 6_371_000;
const METERS_PER_DEG_LAT = 111_320;

export const VELOCIDADE_INICIAL_MPS = 6.5;
export const VELOCIDADE_MIN_ETA_MPS = 2.5;
export const VELOCIDADE_MAX_MPS = 25.0;
export const MAX_DISTANCIA_LATERAL_METROS = 1_800;
export const MARGEM_PASSAGEM_ALVO_METROS = 120;
const MAX_DT_CONTINUIDADE_SEGUNDOS = 300;
const MAX_REGRESSAO_METROS = 60;
const HISTERESE_ORDEM_SEGUNDOS = 25;
const HISTERESE_ORDEM_METROS = 60;
const TEMPO_MANOBRA_TERMINAL_SEGUNDOS = 60;

export interface EstadoVeiculoPersistido {
  veiculoKey: string;
  lat: number;
  lng: number;
  seq: number | null;
  startTime?: string | null;
  progressoMetros: number | null;
  velocidadeMps: number | null;
  ultimoPingMs: number;
  atualizadoEmMs: number;
}

export interface RotaProjetavel {
  paradas: MobilibusStop[];
  segmentLengthsMeters: number[];
  segmentBearingsDeg: number[];
  cumulativeMeters: number[];
  totalMeters: number;
}

export interface ProjecaoContinua {
  progressoMetros: number;
  distanciaLateralMetros: number;
  segmentIndex: number;
  t: number;
  bearingSegmentoDeg: number;
  indiceParadaAtual: number;
  passouAlvo: boolean;
}

export interface EstadoCinematicoVeiculo {
  veiculo: VeiculoFiltrado;
  origem: 'PRINCIPAL' | 'INBOUND';
  progressoMetros: number;
  progressoRotaLocalMetros: number;
  velocidadeMps: number | null;
  distanciaLateralMetros: number;
  indiceParadaAtual: number;
  tempoRestanteSegundos: number;
  distanciaRestanteMetros: number;
  paradasRestantes: number;
  paradaAtualNome: string;
}

export function haversineMetersExact(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function calcularBearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const meanLatRad = (((lat1 + lat2) / 2) * Math.PI) / 180;
  const dx = (lng2 - lng1) * METERS_PER_DEG_LAT * Math.cos(meanLatRad);
  const dy = (lat2 - lat1) * METERS_PER_DEG_LAT;
  if (dx * dx + dy * dy < 1e-6) return 0;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

function diferencaAngularDeg(a: number, b: number): number {
  const diff = Math.abs(((a - b) % 360 + 540) % 360 - 180);
  return diff;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function construirRotaProjetavel(paradas: MobilibusStop[]): RotaProjetavel {
  const segmentLengthsMeters: number[] = [];
  const segmentBearingsDeg: number[] = [];
  const cumulativeMeters: number[] = [];

  let acc = 0;
  for (let i = 0; i < paradas.length; i++) {
    cumulativeMeters.push(acc);
    if (i < paradas.length - 1) {
      const a = paradas[i]!;
      const b = paradas[i + 1]!;
      const len = haversineMetersExact(a.lat, a.lng, b.lat, b.lng);
      segmentLengthsMeters.push(len);
      segmentBearingsDeg.push(calcularBearingDeg(a.lat, a.lng, b.lat, b.lng));
      acc += len;
    }
  }

  return {
    paradas,
    segmentLengthsMeters,
    segmentBearingsDeg,
    cumulativeMeters,
    totalMeters: acc,
  };
}

function projetarNoSegmento(
  lat: number,
  lng: number,
  a: MobilibusStop,
  b: MobilibusStop,
  segLen: number,
): { t: number; lateralMeters: number } {
  const meanLatRad = (((a.lat + b.lat) / 2) * Math.PI) / 180;
  const mLng = METERS_PER_DEG_LAT * Math.cos(meanLatRad);
  const abX = (b.lng - a.lng) * mLng;
  const abY = (b.lat - a.lat) * METERS_PER_DEG_LAT;
  const apX = (lng - a.lng) * mLng;
  const apY = (lat - a.lat) * METERS_PER_DEG_LAT;

  const lenSq = abX * abX + abY * abY;
  if (lenSq < 1e-6 || segLen < 1e-3) {
    return { t: 0, lateralMeters: Math.hypot(apX, apY) };
  }

  const t = clamp((apX * abX + apY * abY) / lenSq, 0, 1);
  const projX = t * abX;
  const projY = t * abY;
  return { t, lateralMeters: Math.hypot(apX - projX, apY - projY) };
}

function resolverIndiceParadaPorProgresso(
  rota: RotaProjetavel,
  progressoMetros: number,
  maxIndex: number,
): number {
  let idx = 0;
  const limit = Math.min(maxIndex, rota.paradas.length - 1);
  for (let i = 0; i <= limit; i++) {
    if ((rota.cumulativeMeters[i] ?? 0) <= progressoMetros + 30) {
      idx = i;
    } else {
      break;
    }
  }
  return idx;
}

export interface OpcoesProjecao {
  heading?: number;
  seq?: number | null;
  progressoAnteriorMetros?: number | null;
  velocidadeAnteriorMps?: number | null;
  dtSegundos?: number | null;
}

/**
 * Projeta continuamente (lat, lng) sobre a polilinha ordenada de paradas da Linha.
 * Combina distância lateral, alinhamento de direção (heading), continuidade cinemática
 * e dica suave de `seq` para evitar descartes em curvas ou ruas paralelas/de retorno.
 */
export function projetarNaRota(
  lat: number,
  lng: number,
  rota: RotaProjetavel,
  targetIndex: number,
  opcoes: OpcoesProjecao = {},
): ProjecaoContinua | null {
  const n = rota.paradas.length;
  if (n === 0 || targetIndex < 0 || targetIndex >= n) return null;

  if (n === 1) {
    const p0 = rota.paradas[0]!;
    const dist = haversineMetersExact(lat, lng, p0.lat, p0.lng);
    if (dist > MAX_DISTANCIA_LATERAL_METROS) return null;
    return {
      progressoMetros: 0,
      distanciaLateralMetros: dist,
      segmentIndex: 0,
      t: 0,
      bearingSegmentoDeg: 0,
      indiceParadaAtual: 0,
      passouAlvo: false,
    };
  }

  const targetMeters = rota.cumulativeMeters[targetIndex] ?? 0;
  const hasPrev =
    typeof opcoes.progressoAnteriorMetros === 'number' &&
    Number.isFinite(opcoes.progressoAnteriorMetros) &&
    typeof opcoes.dtSegundos === 'number' &&
    opcoes.dtSegundos >= 0 &&
    opcoes.dtSegundos <= MAX_DT_CONTINUIDADE_SEGUNDOS;

  const sPrev = hasPrev ? opcoes.progressoAnteriorMetros! : null;
  const vPrev =
    hasPrev && typeof opcoes.velocidadeAnteriorMps === 'number'
      ? opcoes.velocidadeAnteriorMps
      : VELOCIDADE_INICIAL_MPS;
  const dt = hasPrev ? opcoes.dtSegundos! : 0;
  const sPred = sPrev !== null ? sPrev + vPrev * dt : null;

  const hasHeading =
    typeof opcoes.heading === 'number' && Number.isFinite(opcoes.heading);
  const seqIdx =
    typeof opcoes.seq === 'number' &&
    Number.isInteger(opcoes.seq) &&
    opcoes.seq >= 1 &&
    opcoes.seq <= n
      ? opcoes.seq - 1
      : null;

  interface Candidato {
    segIdx: number;
    t: number;
    s: number;
    lateral: number;
    bearing: number;
    score: number;
    preTarget: boolean;
  }

  let best: Candidato | null = null;
  let bestPreTarget: Candidato | null = null;

  for (let i = 0; i < n - 1; i++) {
    const a = rota.paradas[i]!;
    const b = rota.paradas[i + 1]!;
    const segLen = rota.segmentLengthsMeters[i] ?? 0;
    const bearing = rota.segmentBearingsDeg[i] ?? 0;
    const { t, lateralMeters } = projetarNoSegmento(lat, lng, a, b, segLen);
    if (lateralMeters > MAX_DISTANCIA_LATERAL_METROS) continue;

    const s = (rota.cumulativeMeters[i] ?? 0) + t * segLen;
    let score = lateralMeters;

    if (hasHeading && segLen >= 5) {
      const angDiff = diferencaAngularDeg(opcoes.heading!, bearing);
      if (angDiff > 90) {
        score += 350 + ((angDiff - 90) / 90) * 250;
      } else if (angDiff > 45) {
        score += ((angDiff - 45) / 45) * 120;
      }
    }

    if (sPrev !== null && sPred !== null) {
      const deltaFromPrev = s - sPrev;
      const distFromPred = Math.abs(s - sPred);
      const maxPlausibleForward = Math.max(250, VELOCIDADE_MAX_MPS * dt * 1.4);

      if (deltaFromPrev < -MAX_REGRESSAO_METROS) {
        score += 300 + Math.min(600, Math.abs(deltaFromPrev) * 0.4);
      } else if (deltaFromPrev > maxPlausibleForward) {
        score += 250 + Math.min(600, (deltaFromPrev - maxPlausibleForward) * 0.35);
      } else {
        score += Math.min(180, distFromPred * 0.15);
      }
    }

    if (seqIdx !== null) {
      const seqMeters = rota.cumulativeMeters[seqIdx] ?? 0;
      const distFromSeq = Math.abs(s - seqMeters);
      if (distFromSeq <= 600) {
        score -= 35 * (1 - distFromSeq / 600);
      }
    }

    const preTarget = s <= targetMeters + MARGEM_PASSAGEM_ALVO_METROS;
    const cand: Candidato = {
      segIdx: i,
      t,
      s,
      lateral: lateralMeters,
      bearing,
      score,
      preTarget,
    };

    if (!best || cand.score < best.score) {
      best = cand;
    }
    if (preTarget && (!bestPreTarget || cand.score < bestPreTarget.score)) {
      bestPreTarget = cand;
    }
  }

  if (!best) return null;

  // Em ruas paralelas / vias de mão dupla sem heading/histórico, se houver um trecho
  // pré-alvo na mesma faixa lateral (<= 80m) com sentido oposto ao candidato pós-alvo,
  // evita descartar prematuramente o veículo.
  let chosen = best;
  if (!best.preTarget && bestPreTarget) {
    const angBetween = diferencaAngularDeg(best.bearing, bestPreTarget.bearing);
    const sameCorridor =
      bestPreTarget.lateral <= 100 && bestPreTarget.score - best.score <= 80;
    const prevWasPreTarget =
      sPrev !== null && sPrev <= targetMeters + MARGEM_PASSAGEM_ALVO_METROS;
    if ((angBetween > 120 && sameCorridor) || (prevWasPreTarget && bestPreTarget.score - best.score <= 120)) {
      chosen = bestPreTarget;
    }
  }

  const passouAlvo = chosen.s > targetMeters + MARGEM_PASSAGEM_ALVO_METROS;
  const indiceParadaAtual = resolverIndiceParadaPorProgresso(
    rota,
    Math.min(chosen.s, targetMeters),
    targetIndex,
  );

  return {
    progressoMetros: chosen.s,
    distanciaLateralMetros: chosen.lateral,
    segmentIndex: chosen.segIdx,
    t: chosen.t,
    bearingSegmentoDeg: chosen.bearing,
    indiceParadaAtual,
    passouAlvo,
  };
}

/**
 * Filtro cinemático 1D (alpha-beta) por veículo sobre o progresso acumulado `s` (m)
 * e velocidade estimada `v` (m/s). Idempotente quando `dt === 0` (ping repetido).
 */
export function aplicarFiltroCinematico(
  sMedido: number,
  rotaTotalMetros: number,
  sPrev: number | null,
  vPrev: number | null,
  dtSegundos: number | null,
): { progressoMetros: number; velocidadeMps: number | null; temHistoricoVelocidade: boolean } {
  const sClamped = clamp(sMedido, 0, Math.max(0, rotaTotalMetros));

  if (
    sPrev === null ||
    dtSegundos === null ||
    dtSegundos < 0 ||
    dtSegundos > MAX_DT_CONTINUIDADE_SEGUNDOS
  ) {
    return {
      progressoMetros: sClamped,
      velocidadeMps: null,
      temHistoricoVelocidade: false,
    };
  }

  // Ping repetido (mesmo positionTime): preserva estado exato sem drift nem escrita extra no D1
  if (dtSegundos === 0) {
    return {
      progressoMetros: sPrev,
      velocidadeMps:
        vPrev !== null && Number.isFinite(vPrev)
          ? clamp(vPrev, 0, VELOCIDADE_MAX_MPS)
          : null,
      temHistoricoVelocidade: vPrev !== null && Number.isFinite(vPrev),
    };
  }

  const velAnterior =
    vPrev !== null && Number.isFinite(vPrev)
      ? clamp(vPrev, 0, VELOCIDADE_MAX_MPS)
      : VELOCIDADE_INICIAL_MPS;

  const rawDelta = sClamped - sPrev;
  const maxForward = Math.max(150, VELOCIDADE_MAX_MPS * dtSegundos * 1.25);

  if (rawDelta < -MAX_REGRESSAO_METROS) {
    // Salto reverso implausível (ruído GPS ou oscilação de seq): mantém progresso e amortece velocidade
    return {
      progressoMetros: sPrev,
      velocidadeMps: clamp(velAnterior * 0.85, 0, VELOCIDADE_MAX_MPS),
      temHistoricoVelocidade: true,
    };
  }

  if (rawDelta > maxForward) {
    // Teleporte à frente implausível: amortecimento forte
    const sPred = sPrev + velAnterior * dtSegundos;
    const sDamped = clamp(
      sPred + 0.2 * (sClamped - sPred),
      sPrev,
      Math.min(rotaTotalMetros, sPrev + maxForward),
    );
    const vInst = clamp((sDamped - sPrev) / dtSegundos, 0, VELOCIDADE_MAX_MPS);
    return {
      progressoMetros: sDamped,
      velocidadeMps: clamp(velAnterior + 0.2 * (vInst - velAnterior), 0, VELOCIDADE_MAX_MPS),
      temHistoricoVelocidade: true,
    };
  }

  // Ping fisicamente plausível: filtro alpha-beta com guarda monotônica contra jitter negativo
  const sPred = sPrev + velAnterior * dtSegundos;
  const innovation = sClamped - sPred;
  const alpha = 0.65;
  const beta = 0.3;

  const sCandidate = sPred + alpha * innovation;
  const sFiltered = clamp(sCandidate, sPrev, Math.max(sPrev, rotaTotalMetros));
  const vInst = clamp((sFiltered - sPrev) / dtSegundos, 0, VELOCIDADE_MAX_MPS);
  const vFiltered = clamp(velAnterior + beta * (vInst - velAnterior), 0, VELOCIDADE_MAX_MPS);

  return {
    progressoMetros: sFiltered,
    velocidadeMps: vFiltered,
    temHistoricoVelocidade: true,
  };
}

/**
 * Estima tempo de percurso em segundos para um trecho (ou fração restante dele).
 * Nunca retorna 0s para trechos > 1.500 m (vias expressas / EPTG / EPCT):
 * calcula tempo proporcional realista à distância restante.
 */
export function estimarTempoTrechoSegundos(
  fullSpacingMeters: number,
  remainingMeters: number,
  velocidadeMps?: number | null,
  distFromVehicleMeters = 0,
): number {
  if (remainingMeters <= 0.5) return 0;

  let nominalSpeedMps: number;
  let roadFactor: number;
  let dwellSeconds: number;

  if (fullSpacingMeters > 1_500) {
    // Trecho longo / via expressa (EPTG, EPCT, rodovias do DF)
    nominalSpeedMps = 13.5; // ~48,6 km/h
    roadFactor = 1.05;
    dwellSeconds = 10;
  } else if (fullSpacingMeters > 500) {
    // Avenida arterial
    nominalSpeedMps = 8.5; // ~30,6 km/h
    roadFactor = 1.08;
    dwellSeconds = 10;
  } else {
    // Trecho urbano denso
    nominalSpeedMps = 6.5; // ~23,4 km/h
    roadFactor = 1.08;
    dwellSeconds = 12;
  }

  let effectiveSpeed = nominalSpeedMps;
  if (typeof velocidadeMps === 'number' && Number.isFinite(velocidadeMps)) {
    const decay = Math.exp(-Math.max(0, distFromVehicleMeters) / 2_500);
    if (velocidadeMps >= VELOCIDADE_MIN_ETA_MPS) {
      const liveWeight = 0.6 * decay;
      effectiveSpeed = clamp(
        liveWeight * velocidadeMps + (1 - liveWeight) * nominalSpeedMps,
        VELOCIDADE_MIN_ETA_MPS,
        22.0,
      );
    } else {
      // Veículo parado momentaneamente (semáforo/embarque): leve penalidade local sem explodir ETA
      const slowWeight = 0.2 * decay;
      effectiveSpeed = nominalSpeedMps * (1 - slowWeight);
    }
  }

  const ratio =
    fullSpacingMeters > 1 ? clamp(remainingMeters / fullSpacingMeters, 0, 1) : 1;
  const travelSeconds = (remainingMeters * roadFactor) / effectiveSpeed;
  return travelSeconds + dwellSeconds * ratio;
}

/**
 * Soma o tempo cinemático restante de `sAtual` até `targetIndex` ao longo da polilinha.
 */
export function estimarTempoRestanteRota(
  rota: RotaProjetavel,
  sAtual: number,
  targetIndex: number,
  velocidadeMps: number | null,
  temHistoricoVelocidade: boolean,
): number {
  const targetMeters = rota.cumulativeMeters[targetIndex] ?? 0;
  const sClamped = clamp(sAtual, 0, targetMeters);
  if (sClamped >= targetMeters - 0.5) return 0;

  let totalSeconds = 0;
  const liveSpeed = temHistoricoVelocidade ? velocidadeMps : null;

  for (let i = 0; i < targetIndex; i++) {
    const segStart = rota.cumulativeMeters[i] ?? 0;
    const segEnd = rota.cumulativeMeters[i + 1] ?? segStart;
    if (segEnd <= sClamped) continue;

    const fullLen = rota.segmentLengthsMeters[i] ?? Math.max(0, segEnd - segStart);
    const startOnSeg = Math.max(segStart, sClamped);
    const remLen = Math.max(0, segEnd - startOnSeg);
    if (remLen <= 0.5) continue;

    const distFromVehicle = Math.max(0, (startOnSeg + segEnd) / 2 - sClamped);
    totalSeconds += estimarTempoTrechoSegundos(fullLen, remLen, liveSpeed, distFromVehicle);
  }

  return totalSeconds;
}

function encontrarIndiceFimInbound(
  inboundParadas: MobilibusStop[],
  primeiraParadaPrincipal: MobilibusStop | undefined,
): number {
  if (inboundParadas.length === 0) return -1;
  if (!primeiraParadaPrincipal) return inboundParadas.length - 1;

  const sameStopIdx = inboundParadas.findIndex(
    (p) => p.stopId === primeiraParadaPrincipal.stopId,
  );
  if (sameStopIdx !== -1) return sameStopIdx;

  // Caso os stopIds dos sentidos opostos sejam diferentes, usa a última parada se próxima,
  // ou a parada da segunda metade mais próxima do início do trajeto principal.
  const lastIdx = inboundParadas.length - 1;
  const lastStop = inboundParadas[lastIdx]!;
  const lastDist = haversineMetersExact(
    lastStop.lat,
    lastStop.lng,
    primeiraParadaPrincipal.lat,
    primeiraParadaPrincipal.lng,
  );
  if (lastDist <= 500) return lastIdx;

  let bestIdx = lastIdx;
  let bestDist = lastDist;
  const halfStart = Math.floor(inboundParadas.length / 2);
  for (let i = halfStart; i < inboundParadas.length; i++) {
    const p = inboundParadas[i]!;
    const d = haversineMetersExact(
      p.lat,
      p.lng,
      primeiraParadaPrincipal.lat,
      primeiraParadaPrincipal.lng,
    );
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function aplicarHistereseOrdem(
  itens: EstadoCinematicoVeiculo[],
  estadosAnteriores: Map<string, EstadoVeiculoPersistido>,
): EstadoCinematicoVeiculo[] {
  const ordenados = [...itens].sort(
    (a, b) => a.tempoRestanteSegundos - b.tempoRestanteSegundos,
  );

  // Evita troca de posição por micro-oscilação quando um veículo estava claramente atrás no ciclo anterior
  let changed = true;
  let passes = 0;
  while (changed && passes < ordenados.length) {
    changed = false;
    passes += 1;
    for (let i = 0; i < ordenados.length - 1; i++) {
      const a = ordenados[i]!;
      const b = ordenados[i + 1]!;
      const prevA = estadosAnteriores.get(a.veiculo.veiculoKey);
      const prevB = estadosAnteriores.get(b.veiculo.veiculoKey);
      if (
        prevA &&
        prevB &&
        prevA.progressoMetros !== null &&
        prevB.progressoMetros !== null &&
        prevB.progressoMetros > prevA.progressoMetros + 5
      ) {
        const etaLead = b.tempoRestanteSegundos - a.tempoRestanteSegundos;
        const progressLead = a.progressoMetros - b.progressoMetros;
        if (etaLead < HISTERESE_ORDEM_SEGUNDOS && progressLead < HISTERESE_ORDEM_METROS) {
          ordenados[i] = b;
          ordenados[i + 1] = a;
          changed = true;
        }
      }
    }
  }

  return ordenados;
}

export interface RastrearVeiculosParams {
  trajeto: TrajetoMonitorado;
  paradas: MobilibusStop[];
  veiculos: VeiculoFiltrado[];
  estadosAnteriores: Map<string, EstadoVeiculoPersistido>;
  inbound?: {
    paradas: MobilibusStop[];
    veiculos: VeiculoFiltrado[];
  };
}

/**
 * Rastreia todos os veículos (viagem principal + inboundTrip quando presente),
 * aplicando projeção contínua, filtro cinemático persistido e histerese de ordem.
 */
export function rastrearVeiculosTrajeto(
  params: RastrearVeiculosParams,
): {
  rotaPrincipal: RotaProjetavel;
  targetIndex: number;
  rastreados: EstadoCinematicoVeiculo[];
} {
  const rotaPrincipal = construirRotaProjetavel(params.paradas);
  const targetIndex = params.paradas.findIndex((p) => p.stopId === params.trajeto.stopId);
  if (targetIndex === -1) {
    return { rotaPrincipal, targetIndex: -1, rastreados: [] };
  }

  const targetMeters = rotaPrincipal.cumulativeMeters[targetIndex] ?? 0;
  const resultados: EstadoCinematicoVeiculo[] = [];
  const mainRawIds = new Set<string>();

  for (const v of params.veiculos) {
    if (v.vehicleIdRaw) mainRawIds.add(v.vehicleIdRaw);

    const prev = params.estadosAnteriores.get(v.veiculoKey);
    const dt =
      prev !== undefined ? Math.round((v.ultimoPingMs - prev.ultimoPingMs) / 1000) : null;
    const prevLocalProgress =
      prev && prev.progressoMetros !== null && prev.progressoMetros >= 0
        ? prev.progressoMetros
        : null;

    const proj = projetarNaRota(v.raw.lat, v.raw.lng, rotaPrincipal, targetIndex, {
      heading: v.raw.heading,
      seq: v.raw.seq,
      progressoAnteriorMetros: prevLocalProgress,
      velocidadeAnteriorMps: prev?.velocidadeMps ?? null,
      dtSegundos: dt,
    });
    if (!proj || proj.passouAlvo) continue;

    const filtrado = aplicarFiltroCinematico(
      proj.progressoMetros,
      rotaPrincipal.totalMeters,
      prevLocalProgress,
      prev?.velocidadeMps ?? null,
      dt,
    );

    if (filtrado.progressoMetros > targetMeters + MARGEM_PASSAGEM_ALVO_METROS) {
      continue;
    }

    const tempoBruto = estimarTempoRestanteRota(
      rotaPrincipal,
      filtrado.progressoMetros,
      targetIndex,
      filtrado.velocidadeMps,
      filtrado.temHistoricoVelocidade,
    );
    const tempoRestanteSegundos = Math.max(0, Math.round(tempoBruto - v.idadeSinalSegundos));
    const distanciaRestanteMetros = Math.max(0, targetMeters - filtrado.progressoMetros);
    const indiceAtual = resolverIndiceParadaPorProgresso(
      rotaPrincipal,
      Math.min(filtrado.progressoMetros, targetMeters),
      targetIndex,
    );

    resultados.push({
      veiculo: v,
      origem: 'PRINCIPAL',
      progressoMetros: filtrado.progressoMetros,
      progressoRotaLocalMetros: filtrado.progressoMetros,
      velocidadeMps: filtrado.velocidadeMps,
      distanciaLateralMetros: proj.distanciaLateralMetros,
      indiceParadaAtual: indiceAtual,
      tempoRestanteSegundos,
      distanciaRestanteMetros,
      paradasRestantes: Math.max(0, targetIndex - indiceAtual),
      paradaAtualNome:
        params.paradas[indiceAtual]?.name?.trim() || `Parada ${indiceAtual + 1}`,
    });
  }

  // Rastreio de inboundTrip mesmo quando já há veículos ativos na viagem principal
  if (
    params.inbound &&
    params.inbound.paradas.length > 0 &&
    params.inbound.veiculos.length > 0
  ) {
    const rotaInbound = construirRotaProjetavel(params.inbound.paradas);
    const inboundEndIndex = encontrarIndiceFimInbound(
      params.inbound.paradas,
      params.paradas[0],
    );

    if (inboundEndIndex >= 0) {
      const inboundEndMeters = rotaInbound.cumulativeMeters[inboundEndIndex] ?? 0;
      const inboundEndStop = params.inbound.paradas[inboundEndIndex]!;
      const mainFirstStop = params.paradas[0]!;
      const turnaroundMeters = haversineMetersExact(
        inboundEndStop.lat,
        inboundEndStop.lng,
        mainFirstStop.lat,
        mainFirstStop.lng,
      );
      const turnaroundSeconds =
        TEMPO_MANOBRA_TERMINAL_SEGUNDOS +
        (turnaroundMeters > 50 ? estimarTempoTrechoSegundos(turnaroundMeters, turnaroundMeters) : 0);

      const mainFromStartSeconds = estimarTempoRestanteRota(
        rotaPrincipal,
        0,
        targetIndex,
        null,
        false,
      );

      for (const v of params.inbound.veiculos) {
        // Evita duplicar veículo que já iniciou a viagem principal
        if (v.vehicleIdRaw && mainRawIds.has(v.vehicleIdRaw)) continue;

        const prev = params.estadosAnteriores.get(v.veiculoKey);
        const dt =
          prev !== undefined ? Math.round((v.ultimoPingMs - prev.ultimoPingMs) / 1000) : null;
        const prevLocalInbound =
          prev && prev.progressoMetros !== null && prev.progressoMetros <= 0
            ? clamp(
                inboundEndMeters + turnaroundMeters + prev.progressoMetros,
                0,
                inboundEndMeters,
              )
            : null;

        const proj = projetarNaRota(v.raw.lat, v.raw.lng, rotaInbound, inboundEndIndex, {
          heading: v.raw.heading,
          seq: v.raw.seq,
          progressoAnteriorMetros: prevLocalInbound,
          velocidadeAnteriorMps: prev?.velocidadeMps ?? null,
          dtSegundos: dt,
        });
        if (!proj) continue;

        const sInboundClamped = Math.min(proj.progressoMetros, inboundEndMeters);
        const filtrado = aplicarFiltroCinematico(
          sInboundClamped,
          inboundEndMeters,
          prevLocalInbound,
          prev?.velocidadeMps ?? null,
          dt,
        );

        const inboundRemMeters = Math.max(0, inboundEndMeters - filtrado.progressoMetros);
        const inboundRemSeconds = estimarTempoRestanteRota(
          rotaInbound,
          filtrado.progressoMetros,
          inboundEndIndex,
          filtrado.velocidadeMps,
          filtrado.temHistoricoVelocidade,
        );

        const totalRemSeconds = Math.max(
          0,
          Math.round(
            inboundRemSeconds +
              turnaroundSeconds +
              mainFromStartSeconds -
              v.idadeSinalSegundos,
          ),
        );
        const distanciaRestanteMetros = inboundRemMeters + turnaroundMeters + targetMeters;
        const progressoUnificado = -(inboundRemMeters + turnaroundMeters);
        const indiceInbound = resolverIndiceParadaPorProgresso(
          rotaInbound,
          filtrado.progressoMetros,
          inboundEndIndex,
        );
        const paradaInboundNome =
          params.inbound.paradas[indiceInbound]?.name?.trim() ||
          `Parada ${indiceInbound + 1}`;

        resultados.push({
          veiculo: v,
          origem: 'INBOUND',
          progressoMetros: progressoUnificado,
          progressoRotaLocalMetros: filtrado.progressoMetros,
          velocidadeMps: filtrado.velocidadeMps,
          distanciaLateralMetros: proj.distanciaLateralMetros,
          indiceParadaAtual: indiceInbound,
          tempoRestanteSegundos: totalRemSeconds,
          distanciaRestanteMetros,
          paradasRestantes: Math.max(0, inboundEndIndex - indiceInbound) + targetIndex,
          paradaAtualNome: paradaInboundNome,
        });
      }
    }
  }

  return {
    rotaPrincipal,
    targetIndex,
    rastreados: aplicarHistereseOrdem(resultados, params.estadosAnteriores),
  };
}
