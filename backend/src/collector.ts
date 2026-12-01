import {
  calcularHorariosProgramados,
  calcularPrevisoesTempoReal,
  combinarFilaChegadas,
} from './eta.js';
import { TimeBusRepository } from './repository.js';
import { filtrarVeiculosAtivos } from './staleness.js';
import { isOvernightPause } from './time.js';
import type {
  EstadoTrajetoDto,
  MobilibusClient,
  TrajetoMonitorado,
} from './types.js';

export const REFRESH_SOB_DEMANDA_MAX_AGE_MS = 20_000;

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
  ): Promise<{ estado: EstadoTrajetoDto; writesD1: number }> {
    const [timetable, tripDetails, rawVehicles, passagensHoje, existingSnapshot] =
      await Promise.all([
        this.mobilibus.getTimetable(trajeto.routeId),
        this.mobilibus.getTripDetails(trajeto.tripId),
        this.mobilibus.getVehicles(trajeto.tripId),
        this.repo.listPassagensHoje(trajeto.id, nowMs),
        this.repo.getSnapshot(trajeto.id),
      ]);

    const direction = timetable.timetable?.directions?.find(
      (d) => d.directionId === trajeto.directionId,
    );
    const servicos = direction?.services ?? [];
    const paradas = tripDetails.stops ?? [];

    const veiculosAtivos = filtrarVeiculosAtivos(rawVehicles, trajeto.tripId, nowMs);
    const { chegadas: tempoReal, progressoPrincipal } = calcularPrevisoesTempoReal(
      trajeto,
      paradas,
      veiculosAtivos,
      nowMs,
    );
    const programadas = calcularHorariosProgramados(trajeto, servicos, nowMs);
    const chegadas = combinarFilaChegadas(tempoReal, programadas);

    const estado: EstadoTrajetoDto = {
      trajeto,
      proximo: chegadas[0] ?? null,
      seguinte: chegadas[1] ?? null,
      chegadas,
      passagensHoje,
      progresso: progressoPrincipal,
      atualizadoEmMs: nowMs,
      idadeSnapshotSegundos: 0,
      refreshSobDemanda,
    };

    const fingerprint = calcularFingerprintEstado(estado);
    const vehicleWrites = await this.repo.syncEstadosVeiculosIfChanged(
      trajeto.id,
      veiculosAtivos,
      nowMs,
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
      writesD1: vehicleWrites + (snapshotWrote ? 1 : 0),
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
   * Pausa automaticamente na madrugada (00:30–04:30 BRT).
   */
  async executarColetaCron(
    nowMs: number,
  ): Promise<{ paused: boolean; collected: number; writesD1: number }> {
    if (isOvernightPause(nowMs)) {
      return { paused: true, collected: 0, writesD1: 0 };
    }

    const trajetos = await this.repo.listTrajetosAtivos();
    let collected = 0;
    let writesD1 = 0;

    for (const trajeto of trajetos) {
      const res = await this.coletarTrajeto(trajeto, nowMs, false);
      collected += 1;
      writesD1 += res.writesD1;
    }

    return { paused: false, collected, writesD1 };
  }
}
