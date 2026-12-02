import {
  calcularToleranciaSemGpsSegundos,
  jaPossuiPassagemParaPartida,
  obterEstatisticaParaPartida,
  type EstatisticaFaixa,
} from './aprendizado.js';
import { formatTimeHHMM, parseDepartureEpochMs } from './time.js';
import {
  listarPartidasProgramadasDia,
  parearVeiculosComProgramacao,
  type PartidaProgramada,
} from './passagens.js';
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
  PassagemRegistradaDto,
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

export interface OpcoesHorariosProgramados {
  partidasDoDia?: PartidaProgramada[];
  partidasExcluidas?: Set<string>;
  stopOffsetSeconds?: number;
  estatisticasPorFaixa?: Map<string, EstatisticaFaixa>;
  passagensHoje?: PassagemRegistradaDto[];
}

export function calcularHorariosProgramados(
  trajeto: TrajetoMonitorado,
  servicos: MobilibusService[],
  nowMs: number,
  opcoes: OpcoesHorariosProgramados = {},
): ChegadaDto[] {
  const partidas =
    opcoes.partidasDoDia ??
    listarPartidasProgramadasDia(
      servicos,
      nowMs,
      opcoes.stopOffsetSeconds ?? trajeto.stopOffsetSeconds,
    );

  const chegadas: ChegadaDto[] = [];
  for (const partida of partidas) {
    if (opcoes.partidasExcluidas?.has(partida.chave)) continue;

    const bucket = obterEstatisticaParaPartida(
      partida.chegadaPrevistaMs,
      opcoes.estatisticasPorFaixa,
    );
    const realistaMs = bucket
      ? partida.partidaEpochMs + bucket.tempoViagemMedianoSegundos * 1000
      : null;
    const referenciaMs = realistaMs ?? partida.chegadaPrevistaMs;
    const horarioProgramadoFormatado = formatTimeHHMM(partida.chegadaPrevistaMs);
    const horarioRealistaFormatado =
      realistaMs !== null ? formatTimeHHMM(realistaMs) : null;
    const atrasoMinutos =
      realistaMs !== null
        ? Math.round((realistaMs - partida.chegadaPrevistaMs) / 60_000)
        : null;

    if (referenciaMs >= nowMs) {
      chegadas.push({
        horarioEpochMs: referenciaMs,
        horarioFormatado: formatTimeHHMM(referenciaMs),
        confianca: 'HORARIO_PROGRAMADO',
        veiculoId: null,
        idadeSinalSegundos: null,
        horarioProgramadoFormatado,
        horarioRealistaFormatado,
        atrasoMinutos,
      });
      continue;
    }

    if (
      opcoes.passagensHoje &&
      jaPossuiPassagemParaPartida(partida, opcoes.passagensHoje)
    ) {
      continue;
    }

    const toleranciaMs =
      calcularToleranciaSemGpsSegundos(bucket?.margemAtrasoSegundos) * 1000;
    if (nowMs - referenciaMs <= toleranciaMs) {
      chegadas.push({
        horarioEpochMs: Math.max(nowMs, referenciaMs),
        horarioFormatado: formatTimeHHMM(referenciaMs),
        confianca: 'ESTIMADO_SEM_GPS',
        veiculoId: null,
        idadeSinalSegundos: null,
        horarioProgramadoFormatado,
        horarioRealistaFormatado,
        atrasoMinutos,
      });
    }
  }

  return chegadas.sort((a, b) => a.horarioEpochMs - b.horarioEpochMs);
}

export interface OpcoesPrevisaoTempoReal {
  estadosAnteriores?: Map<string, EstadoVeiculoPersistido>;
  partidasDoDia?: PartidaProgramada[];
  estatisticasPorFaixa?: Map<string, EstatisticaFaixa>;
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
  rotaPrincipal: RotaProjetavel | null;
  targetIndex: number;
  partidasPareadas: Set<string>;
} {
  const temInbound = (opcoes.inbound?.veiculos.length ?? 0) > 0;
  if (paradas.length === 0 || (veiculos.length === 0 && !temInbound)) {
    return {
      chegadas: [],
      progressoPrincipal: null,
      veiculosRastreados: [],
      rotaPrincipal: null,
      targetIndex: -1,
      partidasPareadas: new Set(),
    };
  }

  const { rotaPrincipal, targetIndex, rastreados } = rastrearVeiculosTrajeto({
    trajeto,
    paradas,
    veiculos,
    estadosAnteriores: opcoes.estadosAnteriores ?? new Map(),
    inbound: opcoes.inbound,
  });

  if (targetIndex === -1 || rastreados.length === 0) {
    return {
      chegadas: [],
      progressoPrincipal: null,
      veiculosRastreados: [],
      rotaPrincipal,
      targetIndex,
      partidasPareadas: new Set(),
    };
  }

  const { matchesPorVeiculo, partidasPareadas } = parearVeiculosComProgramacao(
    rastreados,
    opcoes.partidasDoDia ?? [],
    nowMs,
  );

  const targetOffset = paradas[targetIndex]!.int ?? trajeto.stopOffsetSeconds;
  const chegadas: ChegadaDto[] = rastreados.map((r) => {
    const arrivalMs = nowMs + r.tempoRestanteSegundos * 1000;
    const matched = matchesPorVeiculo.get(r.veiculo.veiculoKey);

    let partidaTerminalMs: number | null = null;
    let programadoMs: number | null = null;

    if (matched) {
      partidaTerminalMs = matched.partidaEpochMs;
      programadoMs = matched.chegadaPrevistaMs;
    } else if (r.origem === 'PRINCIPAL' && r.veiculo.raw.startTime) {
      let depMs = parseDepartureEpochMs(r.veiculo.raw.startTime, nowMs, 0);
      if (depMs !== null && depMs > nowMs + 6 * 3600_000) {
        depMs -= 24 * 3600_000;
      }
      partidaTerminalMs = depMs;
      programadoMs = depMs !== null ? depMs + targetOffset * 1000 : null;
    }

    const bucket =
      programadoMs !== null
        ? obterEstatisticaParaPartida(programadoMs, opcoes.estatisticasPorFaixa)
        : undefined;
    const realistaMs =
      bucket && partidaTerminalMs !== null
        ? partidaTerminalMs + bucket.tempoViagemMedianoSegundos * 1000
        : null;
    const referenciaAtrasoMs = realistaMs ?? programadoMs;
    const atrasoMinutos =
      referenciaAtrasoMs !== null
        ? Math.round((arrivalMs - referenciaAtrasoMs) / 60_000)
        : null;

    return {
      horarioEpochMs: arrivalMs,
      horarioFormatado: formatTimeHHMM(arrivalMs),
      confianca: r.veiculo.confianca,
      veiculoId: r.veiculo.veiculoKey,
      idadeSinalSegundos: r.veiculo.idadeSinalSegundos,
      horarioProgramadoFormatado: programadoMs ? formatTimeHHMM(programadoMs) : null,
      horarioRealistaFormatado: realistaMs ? formatTimeHHMM(realistaMs) : null,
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
    rotaPrincipal,
    targetIndex,
    partidasPareadas,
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

/**
 * Combina as previsões ao vivo com os horários programados não pareados,
 * ordenando cronologicamente sem o corte ingênuo de `primeiraReal + 8min`.
 */
export function combinarFilaChegadas(
  tempoReal: ChegadaDto[],
  programadasNaoPareadas: ChegadaDto[],
): ChegadaDto[] {
  if (tempoReal.length === 0) return programadasNaoPareadas;
  return [...tempoReal, ...programadasNaoPareadas].sort(
    (a, b) => a.horarioEpochMs - b.horarioEpochMs,
  );
}
