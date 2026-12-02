import { formatTimeHHMM, parseDepartureEpochMs, toBrtParts } from './time.js';
import type { VeiculoFiltrado } from './staleness.js';
import {
  haversineMetersExact,
  rastrearVeiculosTrajeto,
  type EstadoCinematicoVeiculo,
  type EstadoVeiculoPersistido,
  type RotaProjetavel,
} from './tracking.js';
import type {
  ChegadaDto,
  MobilibusService,
  MobilibusStop,
  ParadaTimelineDto,
  ProgressoTrajetoDto,
  TrajetoMonitorado,
} from './types.js';

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  return Math.round(haversineMetersExact(lat1, lon1, lat2, lon2));
}

export function calcularHorariosProgramados(
  trajeto: TrajetoMonitorado,
  servicos: MobilibusService[],
  nowMs: number,
): ChegadaDto[] {
  const { dayOfWeek, dateStr } = toBrtParts(nowMs);
  const partidas = new Set<string>();

  for (const servico of servicos) {
    if (!servico.days[dayOfWeek]) continue;
    if (servico.start && dateStr < servico.start) continue;
    if (servico.end && dateStr > servico.end) continue;
    for (const d of servico.departures) {
      if (d.dep) partidas.add(d.dep);
    }
  }

  const chegadas: ChegadaDto[] = [];
  for (const dep of partidas) {
    const chegadaMs = parseDepartureEpochMs(dep, nowMs, trajeto.stopOffsetSeconds);
    if (chegadaMs === null || chegadaMs < nowMs) continue;
    chegadas.push({
      horarioEpochMs: chegadaMs,
      horarioFormatado: formatTimeHHMM(chegadaMs),
      confianca: 'HORARIO_PROGRAMADO',
      veiculoId: null,
      idadeSinalSegundos: null,
      horarioProgramadoFormatado: formatTimeHHMM(chegadaMs),
      horarioRealistaFormatado: null,
      atrasoMinutos: null,
    });
  }

  return chegadas.sort((a, b) => a.horarioEpochMs - b.horarioEpochMs);
}

export interface OpcoesPrevisaoTempoReal {
  estadosAnteriores?: Map<string, EstadoVeiculoPersistido>;
  inbound?: {
    paradas: MobilibusStop[];
    veiculos: VeiculoFiltrado[];
  };
}

export function calcularPrevisoesTempoReal(
  trajeto: TrajetoMonitorado,
  paradas: MobilibusStop[],
  veiculos: VeiculoFiltrado[],
  nowMs: number,
  opcoes: OpcoesPrevisaoTempoReal = {},
): {
  chegadas: ChegadaDto[];
  progressoPrincipal: ProgressoTrajetoDto | null;
  veiculosRastreados: EstadoCinematicoVeiculo[];
} {
  const temInbound = (opcoes.inbound?.veiculos.length ?? 0) > 0;
  if (paradas.length === 0 || (veiculos.length === 0 && !temInbound)) {
    return { chegadas: [], progressoPrincipal: null, veiculosRastreados: [] };
  }

  const { rotaPrincipal, targetIndex, rastreados } = rastrearVeiculosTrajeto({
    trajeto,
    paradas,
    veiculos,
    estadosAnteriores: opcoes.estadosAnteriores ?? new Map(),
    inbound: opcoes.inbound,
  });

  if (targetIndex === -1 || rastreados.length === 0) {
    return { chegadas: [], progressoPrincipal: null, veiculosRastreados: [] };
  }

  const targetOffset = paradas[targetIndex]!.int ?? trajeto.stopOffsetSeconds;
  const chegadas: ChegadaDto[] = rastreados.map((r) => {
    const arrivalMs = nowMs + r.tempoRestanteSegundos * 1000;
    const programadoMs =
      r.origem === 'PRINCIPAL' && r.veiculo.raw.startTime
        ? parseDepartureEpochMs(r.veiculo.raw.startTime, nowMs, targetOffset)
        : null;
    const atrasoMinutos =
      r.origem === 'PRINCIPAL' &&
      typeof r.veiculo.raw.delay === 'number' &&
      Math.abs(r.veiculo.raw.delay) >= 120
        ? Math.trunc(r.veiculo.raw.delay / 60)
        : null;

    return {
      horarioEpochMs: arrivalMs,
      horarioFormatado: formatTimeHHMM(arrivalMs),
      confianca: r.veiculo.confianca,
      veiculoId: r.veiculo.veiculoKey,
      idadeSinalSegundos: r.veiculo.idadeSinalSegundos,
      horarioProgramadoFormatado: programadoMs ? formatTimeHHMM(programadoMs) : null,
      horarioRealistaFormatado: null,
      atrasoMinutos,
    };
  });

  const primeiro = rastreados[0]!;
  const progressoPrincipal = construirProgresso(
    paradas,
    rotaPrincipal,
    primeiro,
    targetIndex,
  );

  return {
    chegadas,
    progressoPrincipal,
    veiculosRastreados: rastreados,
  };
}

function construirProgresso(
  paradas: MobilibusStop[],
  rotaPrincipal: RotaProjetavel,
  primeiro: EstadoCinematicoVeiculo,
  targetIndex: number,
): ProgressoTrajetoDto {
  const isInbound = primeiro.origem === 'INBOUND';
  const currentIndex = isInbound ? 0 : Math.min(primeiro.indiceParadaAtual, targetIndex);
  const startTimeline = isInbound ? 0 : Math.max(0, currentIndex - 1);

  const timeline: ParadaTimelineDto[] = [];
  for (let i = startTimeline; i <= targetIndex; i++) {
    const p = paradas[i]!;
    timeline.push({
      stopId: p.stopId,
      nome: p.name?.trim() || `Parada ${i + 1}`,
      passou: !isInbound && i < currentIndex,
      atual: !isInbound && i === currentIndex,
      alvo: i === targetIndex,
    });
  }

  const targetMeters = rotaPrincipal.cumulativeMeters[targetIndex] ?? 0;
  const fracao = isInbound
    ? 0.05
    : targetMeters > 0
      ? Math.min(1, Math.max(0.05, primeiro.progressoMetros / targetMeters))
      : 1;

  return {
    paradaAtualNome: primeiro.paradaAtualNome,
    paradasRestantes: primeiro.paradasRestantes,
    distanciaRestanteKm: Math.round((primeiro.distanciaRestanteMetros * 1.08) / 100) / 10,
    progressoFracao: Math.round(fracao * 1000) / 1000,
    timeline,
  };
}

export function combinarFilaChegadas(
  tempoReal: ChegadaDto[],
  programadas: ChegadaDto[],
): ChegadaDto[] {
  if (tempoReal.length === 0) return programadas;
  const primeiraReal = tempoReal[0]!;
  const restoProgramado = programadas.filter(
    (p) => p.horarioEpochMs > primeiraReal.horarioEpochMs + 8 * 60_000,
  );
  return [...tempoReal, ...restoProgramado].sort(
    (a, b) => a.horarioEpochMs - b.horarioEpochMs,
  );
}
