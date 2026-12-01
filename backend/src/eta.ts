import { formatTimeHHMM, parseDepartureEpochMs, toBrtParts } from './time.js';
import type { VeiculoFiltrado } from './staleness.js';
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
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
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

function resolverIndiceParada(
  lat: number,
  lng: number,
  seq: number | null | undefined,
  paradas: MobilibusStop[],
  targetIndex: number,
): number | null {
  if (typeof seq === 'number') {
    const idx = seq - 1;
    if (idx >= 0 && idx <= targetIndex) return idx;
  }
  let bestIdx = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < paradas.length; i++) {
    const p = paradas[i]!;
    const d = haversineMeters(lat, lng, p.lat, p.lng);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  if (bestIdx === -1 || bestDist > 1500 || bestIdx > targetIndex) return null;
  return bestIdx;
}

export function calcularPrevisoesTempoReal(
  trajeto: TrajetoMonitorado,
  paradas: MobilibusStop[],
  veiculos: VeiculoFiltrado[],
  nowMs: number,
): { chegadas: ChegadaDto[]; progressoPrincipal: ProgressoTrajetoDto | null } {
  const targetIndex = paradas.findIndex((p) => p.stopId === trajeto.stopId);
  if (targetIndex === -1 || veiculos.length === 0) {
    return { chegadas: [], progressoPrincipal: null };
  }

  const targetOffset = paradas[targetIndex]!.int ?? trajeto.stopOffsetSeconds;
  const itens: Array<{ chegada: ChegadaDto; veiculo: VeiculoFiltrado; currentIndex: number }> = [];

  for (const v of veiculos) {
    const currentIndex = resolverIndiceParada(
      v.raw.lat,
      v.raw.lng,
      v.raw.seq,
      paradas,
      targetIndex,
    );
    if (currentIndex === null) continue;

    const currStop = paradas[currentIndex]!;
    const currOffset = currStop.int ?? 0;
    const tableRemaining = Math.max(0, targetOffset - currOffset);
    const remainingSeconds = Math.max(0, tableRemaining - v.idadeSinalSegundos);
    const arrivalMs = nowMs + remainingSeconds * 1000;

    const programadoMs = v.raw.startTime
      ? parseDepartureEpochMs(v.raw.startTime, nowMs, targetOffset)
      : null;

    const atrasoMinutos =
      typeof v.raw.delay === 'number' && Math.abs(v.raw.delay) >= 120
        ? Math.trunc(v.raw.delay / 60)
        : null;

    itens.push({
      veiculo: v,
      currentIndex,
      chegada: {
        horarioEpochMs: arrivalMs,
        horarioFormatado: formatTimeHHMM(arrivalMs),
        confianca: v.confianca,
        veiculoId: v.veiculoKey,
        idadeSinalSegundos: v.idadeSinalSegundos,
        horarioProgramadoFormatado: programadoMs ? formatTimeHHMM(programadoMs) : null,
        horarioRealistaFormatado: null,
        atrasoMinutos,
      },
    });
  }

  itens.sort((a, b) => a.chegada.horarioEpochMs - b.chegada.horarioEpochMs);
  const primeiro = itens[0];
  const progressoPrincipal = primeiro
    ? construirProgresso(paradas, primeiro.veiculo.raw.lat, primeiro.veiculo.raw.lng, primeiro.currentIndex, targetIndex)
    : null;

  return {
    chegadas: itens.map((i) => i.chegada),
    progressoPrincipal,
  };
}

function construirProgresso(
  paradas: MobilibusStop[],
  lat: number,
  lng: number,
  currentIndex: number,
  targetIndex: number,
): ProgressoTrajetoDto {
  let distMeters = 0;
  if (currentIndex < targetIndex) {
    const nextStop = paradas[currentIndex + 1]!;
    distMeters += haversineMeters(lat, lng, nextStop.lat, nextStop.lng);
    for (let i = currentIndex + 1; i < targetIndex; i++) {
      const a = paradas[i]!;
      const b = paradas[i + 1]!;
      distMeters += haversineMeters(a.lat, a.lng, b.lat, b.lng);
    }
  }

  const startTimeline = Math.max(0, currentIndex - 1);
  const timeline: ParadaTimelineDto[] = [];
  for (let i = startTimeline; i <= targetIndex; i++) {
    const p = paradas[i]!;
    timeline.push({
      stopId: p.stopId,
      nome: p.name?.trim() || `Parada ${i + 1}`,
      passou: i < currentIndex,
      atual: i === currentIndex,
      alvo: i === targetIndex,
    });
  }

  const fracao = targetIndex > 0 ? Math.min(1, Math.max(0.05, currentIndex / targetIndex)) : 1;
  return {
    paradaAtualNome: paradas[currentIndex]?.name?.trim() || `Parada ${currentIndex + 1}`,
    paradasRestantes: Math.max(0, targetIndex - currentIndex),
    distanciaRestanteKm: Math.round((distMeters * 1.08) / 100) / 10,
    progressoFracao: fracao,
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
