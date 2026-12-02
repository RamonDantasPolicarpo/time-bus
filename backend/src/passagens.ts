import { LIMITE_SINAL_FRACO_SEGUNDOS, type VeiculoFiltrado } from './staleness.js';
import { formatTimeHHMM, pad2, parseDepartureEpochMs, toBrtParts } from './time.js';
import {
  estimarTempoRestanteRota,
  projetarNaRota,
  type EstadoCinematicoVeiculo,
  type EstadoVeiculoPersistido,
  type RotaProjetavel,
} from './tracking.js';
import type {
  MobilibusService,
  PassagemRegistradaDto,
  StatusPassagem,
  TrajetoMonitorado,
} from './types.js';

export type TipoDia = 'DIA_UTIL' | 'SABADO' | 'DOMINGO_FERIADO';

export const TOLERANCIA_MATCH_SEM_START_TIME_MS = 15 * 60_000;
export const TOLERANCIA_MATCH_START_TIME_MS = 2 * 60_000;
export const MAX_DISTANCIA_GPS_PERDIDO_METROS = 1_500;
export const MAX_TEMPO_GPS_PERDIDO_SEGUNDOS = 240;
const JANELA_DEDUP_SEM_START_TIME_MS = 20 * 60_000;

export interface PartidaProgramada {
  /** Identificador único da partida no dia (ex.: "07:00@1733047200000") */
  chave: string;
  dep: string;
  depNormalizado: string;
  partidaEpochMs: number;
  chegadaPrevistaMs: number;
}

export interface ResultadoTripMatching {
  matchesPorVeiculo: Map<string, PartidaProgramada>;
  partidasPareadas: Set<string>;
}

export interface NovaPassagemRegistrada {
  id: string;
  trajetoId: string;
  dataLocal: string;
  faixa30min: number;
  tipoDia: TipoDia;
  veiculoKey: string | null;
  startTime: string | null;
  horarioPrevistoMs: number;
  horarioRealMs: number;
  atrasoSegundos: number;
  status: StatusPassagem;
  criadoEmMs: number;
}

export interface ResultadoDeteccaoPassagens {
  novasPassagens: NovaPassagemRegistrada[];
  progressoAposAlvoPorVeiculo: Map<string, number>;
  chavesRetidasEmGraca: Set<string>;
}

/**
 * Normaliza horários "H:mm", "HH:mm" ou "HH:mm:ss" para "HH:mm".
 */
export function normalizarHorarioHHMM(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const parts = raw.trim().split(':');
  if (parts.length < 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isInteger(h) || h < 0 || !Number.isInteger(m) || m < 0 || m > 59) {
    return null;
  }
  return `${pad2(h)}:${pad2(m)}`;
}

/**
 * Calcula o índice da faixa de 30 minutos em BRT (0..47).
 */
export function calcularFaixa30Min(epochMs: number): number {
  const { hour, minute } = toBrtParts(epochMs);
  return hour * 2 + Math.floor(minute / 30);
}

/**
 * Classifica o tipo de dia em BRT para agrupamento histórico (#7).
 */
export function classificarTipoDia(epochMs: number): TipoDia {
  const { dayOfWeek } = toBrtParts(epochMs);
  if (dayOfWeek === 0) return 'DOMINGO_FERIADO';
  if (dayOfWeek === 6) return 'SABADO';
  return 'DIA_UTIL';
}

/**
 * Lista todas as partidas programadas válidas para o dia atual (inclusive anteriores a `nowMs`),
 * necessárias para parear veículos GPS atrasados e atribuir `horario_previsto_ms`.
 */
export function listarPartidasProgramadasDia(
  servicos: MobilibusService[],
  nowMs: number,
  stopOffsetSeconds: number,
): PartidaProgramada[] {
  const { dayOfWeek, dateStr } = toBrtParts(nowMs);
  const partidasUnicas = new Map<string, string>();

  for (const servico of servicos) {
    if (!servico.days[dayOfWeek]) continue;
    if (servico.start && dateStr < servico.start) continue;
    if (servico.end && dateStr > servico.end) continue;
    for (const d of servico.departures) {
      if (!d.dep) continue;
      const norm = normalizarHorarioHHMM(d.dep);
      if (norm && !partidasUnicas.has(norm)) {
        partidasUnicas.set(norm, d.dep.trim());
      }
    }
  }

  const resultado: PartidaProgramada[] = [];
  for (const [depNormalizado, dep] of partidasUnicas.entries()) {
    const partidaEpochMs = parseDepartureEpochMs(dep, nowMs, 0);
    if (partidaEpochMs === null) continue;
    const chegadaPrevistaMs = partidaEpochMs + stopOffsetSeconds * 1000;
    resultado.push({
      chave: `${depNormalizado}@${partidaEpochMs}`,
      dep,
      depNormalizado,
      partidaEpochMs,
      chegadaPrevistaMs,
    });
  }

  return resultado.sort((a, b) => a.chegadaPrevistaMs - b.chegadaPrevistaMs);
}

/**
 * Pareia veículos GPS ativos com suas respectivas partidas da tabela programada:
 * - Passo 1: pareamento exato por `startTime` (ou ±2 min da partida) para veículos na viagem principal.
 *   Um ônibus atrasado substitui exatamente sua partida original, sem duplicar nem ser ocultado.
 * - Passo 2: para veículos sem `startTime` (ou vindos de `inboundTrip`), pareia com a partida
 *   não ocupada mais próxima dentro de `toleranciaSemStartTimeMs`.
 */
export function parearVeiculosComProgramacao(
  veiculosRastreados: EstadoCinematicoVeiculo[],
  partidasDoDia: PartidaProgramada[],
  nowMs: number,
  toleranciaSemStartTimeMs: number = TOLERANCIA_MATCH_SEM_START_TIME_MS,
): ResultadoTripMatching {
  const matchesPorVeiculo = new Map<string, PartidaProgramada>();
  const partidasPareadas = new Set<string>();
  const usadas = new Set<number>();

  if (veiculosRastreados.length === 0 || partidasDoDia.length === 0) {
    return { matchesPorVeiculo, partidasPareadas };
  }

  // Passo 1: match exato por startTime (viagem principal)
  for (const r of veiculosRastreados) {
    if (r.origem !== 'PRINCIPAL') continue;
    const startNorm = normalizarHorarioHHMM(r.veiculo.raw.startTime);
    if (!startNorm) continue;

    let matchedIdx = partidasDoDia.findIndex(
      (p, idx) => !usadas.has(idx) && p.depNormalizado === startNorm,
    );

    if (matchedIdx === -1) {
      const startEpochMs = parseDepartureEpochMs(startNorm, nowMs, 0);
      if (startEpochMs !== null) {
        let bestDiff = TOLERANCIA_MATCH_START_TIME_MS + 1;
        for (let i = 0; i < partidasDoDia.length; i++) {
          if (usadas.has(i)) continue;
          const diff = Math.abs(partidasDoDia[i]!.partidaEpochMs - startEpochMs);
          if (diff <= TOLERANCIA_MATCH_START_TIME_MS && diff < bestDiff) {
            bestDiff = diff;
            matchedIdx = i;
          }
        }
      }
    }

    if (matchedIdx !== -1) {
      const partida = partidasDoDia[matchedIdx]!;
      usadas.add(matchedIdx);
      matchesPorVeiculo.set(r.veiculo.veiculoKey, partida);
      partidasPareadas.add(partida.chave);
    }
  }

  // Passo 2: fallback por proximidade de chegada para veículos sem startTime ou inbound
  for (const r of veiculosRastreados) {
    if (matchesPorVeiculo.has(r.veiculo.veiculoKey)) continue;
    const temStartTimePrincipal =
      r.origem === 'PRINCIPAL' && normalizarHorarioHHMM(r.veiculo.raw.startTime) !== null;
    if (temStartTimePrincipal) continue;

    const arrivalMs = nowMs + r.tempoRestanteSegundos * 1000;
    let bestIdx = -1;
    let bestDiff = toleranciaSemStartTimeMs + 1;

    for (let i = 0; i < partidasDoDia.length; i++) {
      if (usadas.has(i)) continue;
      const diff = Math.abs(arrivalMs - partidasDoDia[i]!.chegadaPrevistaMs);
      if (diff <= toleranciaSemStartTimeMs && diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }

    if (bestIdx !== -1) {
      const partida = partidasDoDia[bestIdx]!;
      usadas.add(bestIdx);
      matchesPorVeiculo.set(r.veiculo.veiculoKey, partida);
      partidasPareadas.add(partida.chave);
    }
  }

  return { matchesPorVeiculo, partidasPareadas };
}

/**
 * Interpola linearmente o instante exato em que o veículo cruzou `sParada`
 * entre os pings `(sPrev, pingPrevMs)` e `(sCurr, pingCurrMs)`.
 */
export function interpolarCruzamentoMs(
  sPrev: number,
  pingPrevMs: number,
  sCurr: number,
  pingCurrMs: number,
  sParada: number,
): number {
  if (sCurr <= sPrev || pingCurrMs <= pingPrevMs) {
    return Math.round(pingCurrMs);
  }
  const frac = Math.min(1, Math.max(0, (sParada - sPrev) / (sCurr - sPrev)));
  return Math.round(pingPrevMs + frac * (pingCurrMs - pingPrevMs));
}

function resolverHorarioPrevistoParaPassagem(
  startTimeRaw: string | null | undefined,
  horarioRealMs: number,
  partidasDoDia: PartidaProgramada[],
  stopOffsetSeconds: number,
): { horarioPrevistoMs: number; startTime: string | null } {
  const startNorm = normalizarHorarioHHMM(startTimeRaw);
  if (startNorm) {
    const exata = partidasDoDia.find((p) => p.depNormalizado === startNorm);
    if (exata) {
      return { horarioPrevistoMs: exata.chegadaPrevistaMs, startTime: exata.dep };
    }
    const calculado = parseDepartureEpochMs(startNorm, horarioRealMs, stopOffsetSeconds);
    if (calculado !== null) {
      return { horarioPrevistoMs: calculado, startTime: startNorm };
    }
  }

  let bestPartida: PartidaProgramada | null = null;
  let bestDiff = TOLERANCIA_MATCH_SEM_START_TIME_MS + 1;
  for (const p of partidasDoDia) {
    const diff = Math.abs(horarioRealMs - p.chegadaPrevistaMs);
    if (diff <= TOLERANCIA_MATCH_SEM_START_TIME_MS && diff < bestDiff) {
      bestDiff = diff;
      bestPartida = p;
    }
  }
  if (bestPartida) {
    return { horarioPrevistoMs: bestPartida.chegadaPrevistaMs, startTime: bestPartida.dep };
  }

  return { horarioPrevistoMs: horarioRealMs, startTime: startNorm };
}

function gerarIdPassagem(
  trajetoId: string,
  dataLocal: string,
  veiculoKey: string,
  startTime: string | null,
  horarioRealMs: number,
): string {
  if (startTime) {
    return `${trajetoId}:${dataLocal}:${veiculoKey}:${startTime}`;
  }
  const bucket = Math.floor(horarioRealMs / JANELA_DEDUP_SEM_START_TIME_MS);
  return `${trajetoId}:${dataLocal}:${veiculoKey}:b${bucket}`;
}

function jaRegistrada(
  id: string,
  veiculoKey: string,
  horarioRealMs: number,
  existentes: PassagemRegistradaDto[],
  novas: NovaPassagemRegistrada[],
): boolean {
  for (const p of existentes) {
    if (p.id === id) return true;
    if (
      p.veiculoId === veiculoKey &&
      Math.abs(p.horarioRealEpochMs - horarioRealMs) <= JANELA_DEDUP_SEM_START_TIME_MS
    ) {
      return true;
    }
  }
  for (const p of novas) {
    if (p.id === id) return true;
    if (
      p.veiculoKey === veiculoKey &&
      Math.abs(p.horarioRealMs - horarioRealMs) <= JANELA_DEDUP_SEM_START_TIME_MS
    ) {
      return true;
    }
  }
  return false;
}

export interface DetectarPassagensParams {
  trajeto: TrajetoMonitorado;
  rotaPrincipal: RotaProjetavel;
  targetIndex: number;
  stopOffsetSeconds: number;
  veiculosAtivos: VeiculoFiltrado[];
  estadosAnteriores: Map<string, EstadoVeiculoPersistido>;
  partidasDoDia: PartidaProgramada[];
  passagensExistentes: PassagemRegistradaDto[];
  nowMs: number;
}

/**
 * Detecta passagens pela Parada alvo:
 * 1. `CONFIRMADO_GPS`: veículo ativo cruzou `s_parada` entre dois pings (`s_prev < s_parada <= s_curr`),
 *    com interpolação linear exata de `horario_real_ms` (inclusive quando `s_curr` já passou além da Parada).
 * 2. `GPS_PERDIDO`: veículo que se aproximava da Parada desapareceu após o timeout de obsolescência (> 3 min).
 */
export function detectarPassagensRegistradas(
  params: DetectarPassagensParams,
): ResultadoDeteccaoPassagens {
  const novasPassagens: NovaPassagemRegistrada[] = [];
  const progressoAposAlvoPorVeiculo = new Map<string, number>();
  const chavesRetidasEmGraca = new Set<string>();

  const { rotaPrincipal, targetIndex } = params;
  if (targetIndex < 0 || targetIndex >= rotaPrincipal.paradas.length) {
    return { novasPassagens, progressoAposAlvoPorVeiculo, chavesRetidasEmGraca };
  }

  const sParada = rotaPrincipal.cumulativeMeters[targetIndex] ?? 0;
  const activeKeys = new Set<string>();

  // 1. Detecção de cruzamento CONFIRMADO_GPS
  for (const v of params.veiculosAtivos) {
    activeKeys.add(v.veiculoKey);
    const prev = params.estadosAnteriores.get(v.veiculoKey);
    const prevLocalProgress =
      prev && prev.progressoMetros !== null && prev.progressoMetros >= 0
        ? prev.progressoMetros
        : null;
    const dt =
      prev !== undefined ? Math.round((v.ultimoPingMs - prev.ultimoPingMs) / 1000) : null;

    const proj = projetarNaRota(v.raw.lat, v.raw.lng, rotaPrincipal, targetIndex, {
      heading: v.raw.heading,
      seq: v.raw.seq,
      progressoAnteriorMetros: prevLocalProgress,
      velocidadeAnteriorMps: prev?.velocidadeMps ?? null,
      dtSegundos: dt,
    });
    if (!proj) continue;

    if (proj.progressoMetros >= sParada) {
      progressoAposAlvoPorVeiculo.set(v.veiculoKey, proj.progressoMetros);
    }

    if (
      prev !== undefined &&
      prevLocalProgress !== null &&
      prevLocalProgress < sParada &&
      proj.progressoMetros >= sParada &&
      v.ultimoPingMs > prev.ultimoPingMs
    ) {
      const horarioRealMs = interpolarCruzamentoMs(
        prevLocalProgress,
        prev.ultimoPingMs,
        proj.progressoMetros,
        v.ultimoPingMs,
        sParada,
      );
      const { horarioPrevistoMs, startTime } = resolverHorarioPrevistoParaPassagem(
        v.raw.startTime ?? prev.startTime,
        horarioRealMs,
        params.partidasDoDia,
        params.stopOffsetSeconds,
      );
      const dataLocal = toBrtParts(horarioRealMs).dateStr;
      const id = gerarIdPassagem(
        params.trajeto.id,
        dataLocal,
        v.veiculoKey,
        startTime,
        horarioRealMs,
      );

      if (!jaRegistrada(id, v.veiculoKey, horarioRealMs, params.passagensExistentes, novasPassagens)) {
        novasPassagens.push({
          id,
          trajetoId: params.trajeto.id,
          dataLocal,
          faixa30min: calcularFaixa30Min(horarioPrevistoMs),
          tipoDia: classificarTipoDia(horarioRealMs),
          veiculoKey: v.veiculoKey,
          startTime,
          horarioPrevistoMs,
          horarioRealMs,
          atrasoSegundos: Math.round((horarioRealMs - horarioPrevistoMs) / 1000),
          status: 'CONFIRMADO_GPS',
          criadoEmMs: params.nowMs,
        });
      }
    }
  }

  // 2. Detecção de GPS_PERDIDO após staleness timeout (> 3 min)
  const stalenessTimeoutMs = LIMITE_SINAL_FRACO_SEGUNDOS * 1000;
  for (const prev of params.estadosAnteriores.values()) {
    if (activeKeys.has(prev.veiculoKey)) continue;
    if (prev.progressoMetros === null || prev.progressoMetros < 0 || prev.progressoMetros >= sParada) {
      continue;
    }

    const distRestante = sParada - prev.progressoMetros;
    if (distRestante > MAX_DISTANCIA_GPS_PERDIDO_METROS) continue;

    const tempoEstimadoSeg = estimarTempoRestanteRota(
      rotaPrincipal,
      prev.progressoMetros,
      targetIndex,
      prev.velocidadeMps,
      prev.velocidadeMps !== null,
    );
    if (tempoEstimadoSeg > MAX_TEMPO_GPS_PERDIDO_SEGUNDOS) continue;

    const tempoSemSinalMs = params.nowMs - prev.ultimoPingMs;
    if (tempoSemSinalMs <= stalenessTimeoutMs) {
      // Ainda no período de graça: mantém o estado em D1 até confirmar retorno ou expiração
      chavesRetidasEmGraca.add(prev.veiculoKey);
      continue;
    }

    const horarioRealMs = Math.round(prev.ultimoPingMs + tempoEstimadoSeg * 1000);
    const { horarioPrevistoMs, startTime } = resolverHorarioPrevistoParaPassagem(
      prev.startTime,
      horarioRealMs,
      params.partidasDoDia,
      params.stopOffsetSeconds,
    );
    const dataLocal = toBrtParts(horarioRealMs).dateStr;
    const id = gerarIdPassagem(
      params.trajeto.id,
      dataLocal,
      prev.veiculoKey,
      startTime,
      horarioRealMs,
    );

    if (!jaRegistrada(id, prev.veiculoKey, horarioRealMs, params.passagensExistentes, novasPassagens)) {
      novasPassagens.push({
        id,
        trajetoId: params.trajeto.id,
        dataLocal,
        faixa30min: calcularFaixa30Min(horarioPrevistoMs),
        tipoDia: classificarTipoDia(horarioRealMs),
        veiculoKey: prev.veiculoKey,
        startTime,
        horarioPrevistoMs,
        horarioRealMs,
        atrasoSegundos: Math.round((horarioRealMs - horarioPrevistoMs) / 1000),
        status: 'GPS_PERDIDO',
        criadoEmMs: params.nowMs,
      });
    }
  }

  return { novasPassagens, progressoAposAlvoPorVeiculo, chavesRetidasEmGraca };
}

export function mapNovaPassagemToDto(p: NovaPassagemRegistrada): PassagemRegistradaDto {
  return {
    id: p.id,
    horarioPrevistoEpochMs: p.horarioPrevistoMs,
    horarioPrevistoFormatado: formatTimeHHMM(p.horarioPrevistoMs),
    horarioRealEpochMs: p.horarioRealMs,
    horarioRealFormatado: formatTimeHHMM(p.horarioRealMs),
    atrasoMinutos: Math.round(p.atrasoSegundos / 60),
    status: p.status,
    veiculoId: p.veiculoKey,
  };
}
