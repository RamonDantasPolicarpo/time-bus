import { normalizarHorarioHHMM, calcularFaixa30Min } from './passagens.js';
import { formatTimeHHMM, pad2, parseDepartureEpochMs, toBrtParts } from './time.js';
import type { PassagemRegistradaDto, StatusPassagem } from './types.js';

export type TipoDia = 'DIA_UTIL' | 'SABADO' | 'DOMINGO_FERIADO';

export const JANELA_APRENDIZADO_MS = 30 * 24 * 60 * 60 * 1000;
export const TOLERANCIA_SEM_GPS_MIN_SEGUNDOS = 300;
export const TOLERANCIA_SEM_GPS_MAX_SEGUNDOS = 720;
export const JANELA_ARQUIVAMENTO_NAO_CONFIRMADO_MS = 5 * 60 * 1000;

const MIN_TEMPO_VIAGEM_SEGUNDOS = 1;
const MAX_TEMPO_VIAGEM_SEGUNDOS = 4 * 3600;

const FERIADOS_FIXOS_DF = new Set<string>([
  '01-01', // Confraternização Universal
  '04-21', // Tiradentes / Aniversário de Brasília
  '05-01', // Dia do Trabalhador
  '09-07', // Independência do Brasil
  '10-12', // Nossa Senhora Aparecida
  '11-02', // Finados
  '11-15', // Proclamação da República
  '11-20', // Dia Nacional de Zumbi e da Consciência Negra
  '11-30', // Dia do Evangélico no DF
  '12-25', // Natal
]);

export interface AmostraPassagemAprendizado {
  horarioPrevistoMs: number;
  horarioRealMs: number;
  atrasoSegundos: number;
  startTime: string | null;
  faixa30min: number;
  tipoDia: TipoDia;
  status: StatusPassagem;
}

export interface EstatisticaFaixa {
  trajetoId: string;
  tipoDia: TipoDia;
  faixa30min: number;
  tempoViagemMedianoSegundos: number;
  margemAtrasoSegundos: number;
  amostras: number;
  atualizadoEmMs: number;
}

export interface PartidaSimples {
  chave: string;
  dep: string;
  depNormalizado: string;
  partidaEpochMs: number;
  chegadaPrevistaMs: number;
}

export interface NovaPassagemNaoConfirmada {
  id: string;
  trajetoId: string;
  dataLocal: string;
  faixa30min: number;
  tipoDia: TipoDia;
  veiculoKey: null;
  startTime: string;
  horarioPrevistoMs: number;
  horarioRealMs: number;
  atrasoSegundos: number;
  status: 'NAO_CONFIRMADO';
  criadoEmMs: number;
}

export function chaveEstatisticaFaixa(tipoDia: TipoDia, faixa30min: number): string {
  return `${tipoDia}:${faixa30min}`;
}

/**
 * Calcula a data da Páscoa no calendário gregoriano (algoritmo anônimo de Meeus/Jones/Butcher).
 */
export function calcularPascoa(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

function formatMonthDayOffsetFromEaster(
  year: number,
  easter: { month: number; day: number },
  offsetDays: number,
): string {
  const d = new Date(Date.UTC(year, easter.month - 1, easter.day + offsetDays));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/**
 * Verifica se uma data em BRT é feriado nacional ou do Distrito Federal.
 */
export function isFeriadoDF(year: number, month: number, day: number): boolean {
  const mmdd = `${pad2(month)}-${pad2(day)}`;
  if (FERIADOS_FIXOS_DF.has(mmdd)) return true;

  const yyyymmdd = `${year}-${mmdd}`;
  const easter = calcularPascoa(year);
  const carnavalSegunda = formatMonthDayOffsetFromEaster(year, easter, -48);
  const carnavalTerca = formatMonthDayOffsetFromEaster(year, easter, -47);
  const sextaSanta = formatMonthDayOffsetFromEaster(year, easter, -2);
  const corpusChristi = formatMonthDayOffsetFromEaster(year, easter, 60);

  return (
    yyyymmdd === carnavalSegunda ||
    yyyymmdd === carnavalTerca ||
    yyyymmdd === sextaSanta ||
    yyyymmdd === corpusChristi
  );
}

/**
 * Classifica o tipo de dia em BRT para agrupamento histórico (#7),
 * considerando domingos e feriados nacionais/do DF como `DOMINGO_FERIADO`.
 */
export function classificarTipoDia(epochMs: number): TipoDia {
  const { year, month, day, dayOfWeek } = toBrtParts(epochMs);
  if (dayOfWeek === 0 || isFeriadoDF(year, month, day)) {
    return 'DOMINGO_FERIADO';
  }
  if (dayOfWeek === 6) return 'SABADO';
  return 'DIA_UTIL';
}

export function calcularToleranciaSemGpsSegundos(
  margemAtrasoSegundos: number | null | undefined,
): number {
  const base = margemAtrasoSegundos ?? TOLERANCIA_SEM_GPS_MIN_SEGUNDOS;
  return Math.min(
    TOLERANCIA_SEM_GPS_MAX_SEGUNDOS,
    Math.max(TOLERANCIA_SEM_GPS_MIN_SEGUNDOS, Math.round(base)),
  );
}

function mediana(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function quantil(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

/**
 * Estimador robusto resistente a outliers (acidentes/engarrafamentos atípicos):
 * 1. Calcula mediana e MAD (Median Absolute Deviation).
 * 2. Rejeita outliers extremos (> max(180s, 2.5 * 1.4826 * MAD), ou > max(180s, 25% da mediana) se MAD = 0).
 * 3. Aplica média aparada (15% de cada cauda quando >= 5 inliers) para obter o Horário Realista.
 * 4. Calcula margem dinâmica de atraso a partir do spread superior (P85 - mediano / 1.5*sigma_MAD).
 */
export function calcularEstimadorRobusto(
  valores: number[],
): { medianoSegundos: number; margemSegundos: number; amostrasValidas: number } | null {
  if (valores.length === 0) return null;
  const sorted = [...valores].sort((a, b) => a - b);
  const med = mediana(sorted);

  let inliers = sorted;
  if (sorted.length >= 4) {
    const desvios = sorted.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
    const mad = mediana(desvios);
    const limite =
      mad > 0
        ? Math.max(180, 2.5 * 1.4826 * mad)
        : Math.max(180, med * 0.25);
    const filtrados = sorted.filter((v) => Math.abs(v - med) <= limite);
    if (filtrados.length > 0) {
      inliers = filtrados;
    }
  }

  let estimativa: number;
  if (inliers.length >= 5) {
    const trim = Math.floor(inliers.length * 0.15);
    const aparados = inliers.slice(trim, inliers.length - trim);
    const soma = aparados.reduce((acc, v) => acc + v, 0);
    estimativa = soma / aparados.length;
  } else {
    estimativa = mediana(inliers);
  }

  const medianoSegundos = Math.round(estimativa);
  const p85 = quantil(inliers, 0.85);
  const desviosInliers = inliers.map((v) => Math.abs(v - estimativa)).sort((a, b) => a - b);
  const madInliers = mediana(desviosInliers);
  const spread = Math.max(p85 - estimativa, 1.5 * 1.4826 * madInliers);
  const margemSegundos = Math.min(900, Math.max(180, Math.round(spread)));

  return {
    medianoSegundos,
    margemSegundos,
    amostrasValidas: inliers.length,
  };
}

function extrairTempoViagemSegundos(
  p: AmostraPassagemAprendizado,
  stopOffsetSeconds: number,
): number | null {
  let tempoSegundos: number | null = null;
  const startNorm = normalizarHorarioHHMM(p.startTime);
  if (startNorm) {
    let partidaMs = parseDepartureEpochMs(startNorm, p.horarioRealMs, 0);
    if (partidaMs !== null) {
      if (partidaMs > p.horarioRealMs + 6 * 3600_000) {
        partidaMs -= 24 * 3600_000;
      }
      tempoSegundos = Math.round((p.horarioRealMs - partidaMs) / 1000);
    }
  } else if (stopOffsetSeconds > 0) {
    tempoSegundos = stopOffsetSeconds + p.atrasoSegundos;
  }

  if (
    tempoSegundos === null ||
    tempoSegundos < MIN_TEMPO_VIAGEM_SEGUNDOS ||
    tempoSegundos > MAX_TEMPO_VIAGEM_SEGUNDOS
  ) {
    return null;
  }
  return tempoSegundos;
}

/**
 * Consolida passagens observadas na janela móvel de 30 dias em buckets
 * `(tipo_dia, faixa_30min)`, priorizando `CONFIRMADO_GPS` e usando `GPS_PERDIDO`
 * apenas quando não houver amostras confirmadas no bucket.
 */
export function consolidarEstatisticasFaixa(
  trajetoId: string,
  passagens: AmostraPassagemAprendizado[],
  stopOffsetSeconds: number,
  nowMs: number,
): EstatisticaFaixa[] {
  const cutoffMs = nowMs - JANELA_APRENDIZADO_MS;
  const porBucket = new Map<
    string,
    { tipoDia: TipoDia; faixa30min: number; confirmados: number[]; perdidos: number[] }
  >();

  for (const p of passagens) {
    if (p.horarioRealMs < cutoffMs) continue;
    if (p.status !== 'CONFIRMADO_GPS' && p.status !== 'GPS_PERDIDO') continue;

    const tempo = extrairTempoViagemSegundos(p, stopOffsetSeconds);
    if (tempo === null) continue;

    const key = chaveEstatisticaFaixa(p.tipoDia, p.faixa30min);
    let bucket = porBucket.get(key);
    if (!bucket) {
      bucket = {
        tipoDia: p.tipoDia,
        faixa30min: p.faixa30min,
        confirmados: [],
        perdidos: [],
      };
      porBucket.set(key, bucket);
    }

    if (p.status === 'CONFIRMADO_GPS') {
      bucket.confirmados.push(tempo);
    } else {
      bucket.perdidos.push(tempo);
    }
  }

  const resultado: EstatisticaFaixa[] = [];
  for (const bucket of porBucket.values()) {
    const amostras = bucket.confirmados.length > 0 ? bucket.confirmados : bucket.perdidos;
    const est = calcularEstimadorRobusto(amostras);
    if (!est) continue;

    resultado.push({
      trajetoId,
      tipoDia: bucket.tipoDia,
      faixa30min: bucket.faixa30min,
      tempoViagemMedianoSegundos: est.medianoSegundos,
      margemAtrasoSegundos: est.margemSegundos,
      amostras: amostras.length,
      atualizadoEmMs: nowMs,
    });
  }

  return resultado.sort((a, b) =>
    a.tipoDia === b.tipoDia
      ? a.faixa30min - b.faixa30min
      : a.tipoDia.localeCompare(b.tipoDia),
  );
}

export function obterEstatisticaParaPartida(
  chegadaPrevistaMs: number,
  estatisticas?: Map<string, EstatisticaFaixa>,
): EstatisticaFaixa | undefined {
  if (!estatisticas || estatisticas.size === 0) return undefined;
  const tipoDia = classificarTipoDia(chegadaPrevistaMs);
  const faixa = calcularFaixa30Min(chegadaPrevistaMs);
  return estatisticas.get(chaveEstatisticaFaixa(tipoDia, faixa));
}

export function jaPossuiPassagemParaPartida(
  partida: PartidaSimples,
  passagensHoje: PassagemRegistradaDto[],
): boolean {
  const formatado = formatTimeHHMM(partida.chegadaPrevistaMs);
  return passagensHoje.some(
    (p) =>
      Math.abs(p.horarioPrevistoEpochMs - partida.chegadaPrevistaMs) <= 120_000 ||
      p.horarioPrevistoFormatado === formatado,
  );
}

/**
 * Arquiva viagens programadas sem GPS que ultrapassaram a janela de tolerância dinâmica
 * como `NAO_CONFIRMADO`, evitando duplicatas e backfill de partidas muito antigas.
 */
export function detectarPassagensNaoConfirmadas(params: {
  trajetoId: string;
  partidasDoDia: PartidaSimples[];
  partidasPareadas: Set<string>;
  passagensExistentes: PassagemRegistradaDto[];
  estatisticas?: Map<string, EstatisticaFaixa>;
  nowMs: number;
}): NovaPassagemNaoConfirmada[] {
  const novas: NovaPassagemNaoConfirmada[] = [];

  for (const partida of params.partidasDoDia) {
    if (params.partidasPareadas.has(partida.chave)) continue;
    if (jaPossuiPassagemParaPartida(partida, params.passagensExistentes)) continue;

    const bucket = obterEstatisticaParaPartida(partida.chegadaPrevistaMs, params.estatisticas);
    const realistaMs = bucket
      ? partida.partidaEpochMs + bucket.tempoViagemMedianoSegundos * 1000
      : partida.chegadaPrevistaMs;
    const toleranciaMs =
      calcularToleranciaSemGpsSegundos(bucket?.margemAtrasoSegundos) * 1000;
    const expiracaoMs = realistaMs + toleranciaMs;

    if (params.nowMs <= expiracaoMs) continue;
    if (params.nowMs - expiracaoMs > JANELA_ARQUIVAMENTO_NAO_CONFIRMADO_MS) continue;

    const dataLocal = toBrtParts(partida.chegadaPrevistaMs).dateStr;
    const id = `${params.trajetoId}:${dataLocal}:sem_gps:${partida.depNormalizado}`;
    if (params.passagensExistentes.some((p) => p.id === id)) continue;

    novas.push({
      id,
      trajetoId: params.trajetoId,
      dataLocal,
      faixa30min: calcularFaixa30Min(partida.chegadaPrevistaMs),
      tipoDia: classificarTipoDia(partida.chegadaPrevistaMs),
      veiculoKey: null,
      startTime: partida.dep,
      horarioPrevistoMs: partida.chegadaPrevistaMs,
      horarioRealMs: realistaMs,
      atrasoSegundos: Math.round((realistaMs - partida.chegadaPrevistaMs) / 1000),
      status: 'NAO_CONFIRMADO',
      criadoEmMs: params.nowMs,
    });
  }

  return novas;
}
