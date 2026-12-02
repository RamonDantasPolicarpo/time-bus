import {
  calcularHorariosProgramados,
  calcularPrevisoesTempoReal,
  combinarFilaChegadas,
} from './eta.js';
import {
  detectarPassagensRegistradas,
  listarPartidasProgramadasDia,
  mapNovaPassagemToDto,
} from './passagens.js';
import { TimeBusRepository } from './repository.js';
import { filtrarVeiculosAtivos } from './staleness.js';
import { isOvernightPause, toBrtParts } from './time.js';
import { construirRotaProjetavel } from './tracking.js';
import type {
  EstadoTrajetoDto,
  MobilibusClient,
  MobilibusTimetableResponse,
  MobilibusTripDetailsResponse,
  MobilibusVehicle,
  TrajetoMonitorado,
} from './types.js';

export const REFRESH_SOB_DEMANDA_MAX_AGE_MS = 20_000;
/** Limite seguro abaixo do teto de 50 subrequisições do Cloudflare Workers Free. */
export const MAX_CRON_SUBREQUESTS = 45;

class CronTickCache {
  private readonly timetables = new Map<string, Promise<MobilibusTimetableResponse>>();
  private readonly tripDetails = new Map<string, Promise<MobilibusTripDetailsResponse>>();
  private readonly vehicles = new Map<string, Promise<MobilibusVehicle[]>>();
  public subrequestsUsed = 0;

  constructor(private readonly maxSubrequests: number = MAX_CRON_SUBREQUESTS) {}

  canFit(trajeto: TrajetoMonitorado): boolean {
    let needed = 0;
    if (!this.timetables.has(trajeto.routeId)) needed += 1;
    if (!this.tripDetails.has(trajeto.tripId)) needed += 1;
    if (!this.vehicles.has(trajeto.tripId)) needed += 1;
    if (trajeto.inboundTripId && trajeto.inboundTripId !== trajeto.tripId) {
      if (!this.tripDetails.has(trajeto.inboundTripId)) needed += 1;
      if (!this.vehicles.has(trajeto.inboundTripId)) needed += 1;
    }
    return this.subrequestsUsed + needed <= this.maxSubrequests;
  }

  getTimetable(client: MobilibusClient, routeId: string): Promise<MobilibusTimetableResponse> {
    const cached = this.timetables.get(routeId);
    if (cached) return cached;
    this.subrequestsUsed += 1;
    const req = client.getTimetable(routeId);
    this.timetables.set(routeId, req);
    return req;
  }

  getTripDetails(client: MobilibusClient, tripId: string): Promise<MobilibusTripDetailsResponse> {
    const cached = this.tripDetails.get(tripId);
    if (cached) return cached;
    this.subrequestsUsed += 1;
    const req = client.getTripDetails(tripId);
    this.tripDetails.set(tripId, req);
    return req;
  }

  getVehicles(client: MobilibusClient, tripId: string): Promise<MobilibusVehicle[]> {
    const cached = this.vehicles.get(tripId);
    if (cached) return cached;
    this.subrequestsUsed += 1;
    const req = client.getVehicles(tripId);
    this.vehicles.set(tripId, req);
    return req;
  }
}

function calcularFingerprintEstado(estado: EstadoTrajetoDto): string {
  return JSON.stringify({
    proximo: estado.proximo,
    seguinte: estado.seguinte,
    chegadas: estado.chegadas,
    passagensHoje: estado.passagensHoje,
    progresso: estado.progresso,
  });
}

export class TimeBusCollector {
  private readonly lastCheckedMs = new Map<string, number>();

  constructor(
    private readonly repo: TimeBusRepository,
    private readonly mobilibus: MobilibusClient,
  ) {}

  async coletarTrajeto(
    trajeto: TrajetoMonitorado,
    nowMs: number,
    refreshSobDemanda: boolean,
    tickCache?: CronTickCache,
  ): Promise<{ estado: EstadoTrajetoDto; writesD1: number }> {
    const [
      timetable,
      tripDetails,
      rawVehicles,
      passagensHoje,
      existingSnapshot,
      estadosAnteriores,
      inboundData,
    ] = await Promise.all([
      tickCache
        ? tickCache.getTimetable(this.mobilibus, trajeto.routeId)
        : this.mobilibus.getTimetable(trajeto.routeId),
      tickCache
        ? tickCache.getTripDetails(this.mobilibus, trajeto.tripId)
        : this.mobilibus.getTripDetails(trajeto.tripId),
      tickCache
        ? tickCache.getVehicles(this.mobilibus, trajeto.tripId)
        : this.mobilibus.getVehicles(trajeto.tripId),
      this.repo.listPassagensHoje(trajeto.id, nowMs),
      this.repo.getSnapshot(trajeto.id),
      this.repo.listEstadosVeiculos(trajeto.id),
      trajeto.inboundTripId
        ? Promise.all([
            tickCache
              ? tickCache.getTripDetails(this.mobilibus, trajeto.inboundTripId)
              : this.mobilibus.getTripDetails(trajeto.inboundTripId),
            tickCache
              ? tickCache.getVehicles(this.mobilibus, trajeto.inboundTripId)
              : this.mobilibus.getVehicles(trajeto.inboundTripId),
          ])
        : Promise.resolve(null),
    ]);

    const direction = timetable.timetable?.directions?.find(
      (d) => d.directionId === trajeto.directionId,
    );
    const servicos = direction?.services ?? [];
    const paradas = tripDetails.stops ?? [];

    const veiculosAtivos = filtrarVeiculosAtivos(rawVehicles, trajeto.tripId, nowMs);
    const inbound =
      trajeto.inboundTripId && inboundData
        ? {
            paradas: inboundData[0].stops ?? [],
            veiculos: filtrarVeiculosAtivos(inboundData[1], trajeto.inboundTripId, nowMs),
          }
        : undefined;

    const targetIndex = paradas.findIndex((p) => p.stopId === trajeto.stopId);
    const targetOffset =
      (targetIndex >= 0 ? paradas[targetIndex]?.int : undefined) ?? trajeto.stopOffsetSeconds;
    const partidasDoDia = listarPartidasProgramadasDia(servicos, nowMs, targetOffset);

    const {
      chegadas: tempoReal,
      progressoPrincipal,
      veiculosRastreados,
      rotaPrincipal,
      partidasPareadas,
    } = calcularPrevisoesTempoReal(trajeto, paradas, veiculosAtivos, nowMs, {
      estadosAnteriores,
      partidasDoDia,
      inbound,
    });
    const programadas = calcularHorariosProgramados(trajeto, servicos, nowMs, {
      partidasDoDia,
      partidasExcluidas: partidasPareadas,
    });
    const chegadas = combinarFilaChegadas(tempoReal, programadas);

    const rotaParaPassagens =
      rotaPrincipal ?? (paradas.length > 0 ? construirRotaProjetavel(paradas) : null);
    const { novasPassagens, progressoAposAlvoPorVeiculo, chavesRetidasEmGraca } =
      rotaParaPassagens && targetIndex >= 0
        ? detectarPassagensRegistradas({
            trajeto,
            rotaPrincipal: rotaParaPassagens,
            targetIndex,
            stopOffsetSeconds: targetOffset,
            veiculosAtivos,
            estadosAnteriores,
            partidasDoDia,
            passagensExistentes: passagensHoje,
            nowMs,
          })
        : {
            novasPassagens: [],
            progressoAposAlvoPorVeiculo: new Map<string, number>(),
            chavesRetidasEmGraca: new Set<string>(),
          };

    const passagensWrites = await this.repo.insertPassagensRegistradas(novasPassagens);

    const hojeDataLocal = toBrtParts(nowMs).dateStr;
    const passagensAtualizadas =
      novasPassagens.length > 0
        ? [
            ...passagensHoje,
            ...novasPassagens
              .filter((p) => p.dataLocal === hojeDataLocal)
              .map(mapNovaPassagemToDto),
          ].sort((a, b) => b.horarioRealEpochMs - a.horarioRealEpochMs)
        : passagensHoje;

    const estado: EstadoTrajetoDto = {
      trajeto,
      proximo: chegadas[0] ?? null,
      seguinte: chegadas[1] ?? null,
      chegadas,
      passagensHoje: passagensAtualizadas,
      progresso: progressoPrincipal,
      atualizadoEmMs: nowMs,
      idadeSnapshotSegundos: 0,
      refreshSobDemanda,
    };

    const metricasPorVeiculo = new Map<
      string,
      { progressoMetros: number; velocidadeMps: number | null }
    >();
    const veiculosParaPersistir = [...veiculosAtivos];
    const chavesJaIncluidas = new Set(veiculosAtivos.map((v) => v.veiculoKey));
    for (const r of veiculosRastreados) {
      metricasPorVeiculo.set(r.veiculo.veiculoKey, {
        progressoMetros: r.progressoMetros,
        velocidadeMps: r.velocidadeMps,
      });
      if (!chavesJaIncluidas.has(r.veiculo.veiculoKey)) {
        chavesJaIncluidas.add(r.veiculo.veiculoKey);
        veiculosParaPersistir.push(r.veiculo);
      }
    }
    for (const [veiculoKey, progressoApos] of progressoAposAlvoPorVeiculo.entries()) {
      const atual = metricasPorVeiculo.get(veiculoKey);
      if (atual) {
        atual.progressoMetros = Math.max(atual.progressoMetros, progressoApos);
      } else {
        metricasPorVeiculo.set(veiculoKey, {
          progressoMetros: progressoApos,
          velocidadeMps: estadosAnteriores.get(veiculoKey)?.velocidadeMps ?? null,
        });
      }
    }

    const fingerprint = calcularFingerprintEstado(estado);
    const vehicleWrites = await this.repo.syncEstadosVeiculosIfChanged(
      trajeto.id,
      veiculosParaPersistir,
      nowMs,
      metricasPorVeiculo,
      chavesRetidasEmGraca,
    );
    const snapshotWrote = await this.repo.upsertSnapshotIfChanged(
      trajeto.id,
      estado,
      fingerprint,
      nowMs,
      existingSnapshot?.fingerprint ?? null,
    );

    this.lastCheckedMs.set(trajeto.id, nowMs);

    return {
      estado,
      writesD1: passagensWrites + vehicleWrites + (snapshotWrote ? 1 : 0),
    };
  }

  /**
   * Obtém o estado do trajeto; dispara refresh sob demanda se o snapshot não existir
   * ou tiver mais de 20 segundos.
   */
  async obterEstadoTrajeto(
    trajeto: TrajetoMonitorado,
    nowMs: number,
  ): Promise<EstadoTrajetoDto> {
    const cached = await this.repo.getSnapshot(trajeto.id);
    const ultimoCheckMs = Math.max(
      cached?.coletadoEmMs ?? 0,
      this.lastCheckedMs.get(trajeto.id) ?? 0,
    );
    if (cached && nowMs - ultimoCheckMs <= REFRESH_SOB_DEMANDA_MAX_AGE_MS) {
      return {
        ...cached.payload,
        trajeto,
        idadeSnapshotSegundos: Math.max(0, Math.floor((nowMs - ultimoCheckMs) / 1000)),
        refreshSobDemanda: false,
      };
    }

    try {
      const { estado } = await this.coletarTrajeto(trajeto, nowMs, true);
      return estado;
    } catch (err) {
      if (cached) {
        return {
          ...cached.payload,
          trajeto,
          idadeSnapshotSegundos: Math.max(0, Math.floor((nowMs - cached.coletadoEmMs) / 1000)),
          refreshSobDemanda: false,
        };
      }
      throw err;
    }
  }

  /**
   * Execução periódica do Cron Trigger (1 min).
   * Pausa automaticamente na madrugada (00:30–04:30 BRT), deduplica chamadas
   * compartilhadas por routeId/tripId e respeita o orçamento de subrequisições.
   */
  async executarColetaCron(
    nowMs: number,
    maxSubrequests: number = MAX_CRON_SUBREQUESTS,
  ): Promise<{
    paused: boolean;
    collected: number;
    skippedByBudget: number;
    subrequests: number;
    writesD1: number;
  }> {
    if (isOvernightPause(nowMs)) {
      return { paused: true, collected: 0, skippedByBudget: 0, subrequests: 0, writesD1: 0 };
    }

    const trajetos = await this.repo.listTrajetosAtivos();
    const tickCache = new CronTickCache(maxSubrequests);
    let collected = 0;
    let skippedByBudget = 0;
    let writesD1 = 0;

    for (const trajeto of trajetos) {
      if (!tickCache.canFit(trajeto)) {
        skippedByBudget += 1;
        continue;
      }
      try {
        const res = await this.coletarTrajeto(trajeto, nowMs, false, tickCache);
        collected += 1;
        writesD1 += res.writesD1;
      } catch {
        // Isola falha de um trajeto para não bloquear a coleta dos demais no mesmo tick
      }
    }

    return {
      paused: false,
      collected,
      skippedByBudget,
      subrequests: tickCache.subrequestsUsed,
      writesD1,
    };
  }
}
