import {
  chaveEstatisticaFaixa,
  type AmostraPassagemAprendizado,
  type EstatisticaFaixa,
  type NovaPassagemNaoConfirmada,
  type TipoDia,
} from './aprendizado.js';
import { formatTimeHHMM, toBrtParts } from './time.js';
import type { NovaPassagemRegistrada } from './passagens.js';
import type { VeiculoFiltrado } from './staleness.js';
import type { EstadoVeiculoPersistido } from './tracking.js';
import type {
  ApelidoParada,
  CreateTrajetoInput,
  EstadoTrajetoDto,
  PassagemRegistradaDto,
  StatusPassagem,
  TrajetoMonitorado,
  UpdateTrajetoInput,
} from './types.js';

interface TrajetoRow {
  id: string;
  linha: string;
  sentido: string;
  parada_nome: string;
  parada_curta: string;
  apelido_parada: string | null;
  route_id: string;
  trip_id: string;
  direction_id: number;
  stop_id: string;
  stop_offset_seconds: number;
  inbound_trip_id: string | null;
}

interface SnapshotRow {
  trajeto_id: string;
  payload_json: string;
  fingerprint: string;
  atualizado_em_ms: number;
  coletado_em_ms: number;
}

interface EstadoVeiculoFingerprintRow {
  veiculo_key: string;
  fingerprint: string;
}

interface EstadoVeiculoRow {
  veiculo_key: string;
  lat: number;
  lng: number;
  seq: number | null;
  start_time: string | null;
  progresso_metros: number | null;
  velocidade_mps: number | null;
  ultimo_ping_ms: number;
  atualizado_em_ms: number;
}

interface PassagemRow {
  id: string;
  horario_previsto_ms: number;
  horario_real_ms: number;
  atraso_segundos: number;
  status: string;
  veiculo_key: string | null;
}

interface ApelidoRow {
  stop_id: string;
  apelido: string;
  atualizado_em_ms: number;
}

interface EstatisticaFaixaRow {
  trajeto_id: string;
  tipo_dia: string;
  faixa_30min: number;
  tempo_viagem_mediano_segundos: number;
  margem_atraso_segundos: number;
  amostras: number;
  atualizado_em_ms: number;
}

interface PassagemAprendizadoRow {
  horario_previsto_ms: number;
  horario_real_ms: number;
  atraso_segundos: number;
  start_time: string | null;
  faixa_30min: number;
  tipo_dia: string;
  status: string;
}

function mapTrajeto(row: TrajetoRow): TrajetoMonitorado {
  return {
    id: row.id,
    linha: row.linha,
    sentido: row.sentido,
    paradaNome: row.parada_nome,
    paradaCurta: row.parada_curta,
    apelidoParada: row.apelido_parada ?? null,
    routeId: row.route_id,
    tripId: row.trip_id,
    directionId: row.direction_id,
    stopId: row.stop_id,
    stopOffsetSeconds: row.stop_offset_seconds,
    inboundTripId: row.inbound_trip_id ?? null,
  };
}

export interface StoredSnapshot {
  payload: EstadoTrajetoDto;
  fingerprint: string;
  atualizadoEmMs: number;
  coletadoEmMs: number;
}

export class TimeBusRepository {
  constructor(private readonly db: D1Database) {}

  async listTrajetosAtivos(): Promise<TrajetoMonitorado[]> {
    const result = await this.db
      .prepare(
        `SELECT t.id, t.linha, t.sentido, t.parada_nome, t.parada_curta,
                a.apelido AS apelido_parada,
                t.route_id, t.trip_id, t.direction_id, t.stop_id,
                t.stop_offset_seconds, t.inbound_trip_id
         FROM trajetos_monitorados t
         LEFT JOIN apelidos_parada a ON a.stop_id = t.stop_id
         WHERE t.ativo = 1
         ORDER BY t.id ASC`,
      )
      .all<TrajetoRow>();
    return (result.results ?? []).map(mapTrajeto);
  }

  async getTrajetoAtivoById(id: string): Promise<TrajetoMonitorado | null> {
    const row = await this.db
      .prepare(
        `SELECT t.id, t.linha, t.sentido, t.parada_nome, t.parada_curta,
                a.apelido AS apelido_parada,
                t.route_id, t.trip_id, t.direction_id, t.stop_id,
                t.stop_offset_seconds, t.inbound_trip_id
         FROM trajetos_monitorados t
         LEFT JOIN apelidos_parada a ON a.stop_id = t.stop_id
         WHERE t.id = ? AND t.ativo = 1`,
      )
      .bind(id)
      .first<TrajetoRow>();
    return row ? mapTrajeto(row) : null;
  }

  async getSnapshot(trajetoId: string): Promise<StoredSnapshot | null> {
    const row = await this.db
      .prepare(
        `SELECT trajeto_id, payload_json, fingerprint, atualizado_em_ms, coletado_em_ms
         FROM snapshots_trajeto
         WHERE trajeto_id = ?`,
      )
      .bind(trajetoId)
      .first<SnapshotRow>();
    if (!row) return null;
    return {
      payload: JSON.parse(row.payload_json) as EstadoTrajetoDto,
      fingerprint: row.fingerprint,
      atualizadoEmMs: row.atualizado_em_ms,
      coletadoEmMs: row.coletado_em_ms,
    };
  }

  async listPassagensHoje(trajetoId: string, nowMs: number): Promise<PassagemRegistradaDto[]> {
    const { dateStr } = toBrtParts(nowMs);
    const result = await this.db
      .prepare(
        `SELECT id, horario_previsto_ms, horario_real_ms, atraso_segundos, status, veiculo_key
         FROM passagens_registradas
         WHERE trajeto_id = ? AND data_local = ?
         ORDER BY horario_real_ms DESC`,
      )
      .bind(trajetoId, dateStr)
      .all<PassagemRow>();

    return (result.results ?? []).map((row) => ({
      id: row.id,
      horarioPrevistoEpochMs: row.horario_previsto_ms,
      horarioPrevistoFormatado: formatTimeHHMM(row.horario_previsto_ms),
      horarioRealEpochMs: row.horario_real_ms,
      horarioRealFormatado: formatTimeHHMM(row.horario_real_ms),
      atrasoMinutos: Math.round(row.atraso_segundos / 60),
      status: row.status as StatusPassagem,
      veiculoId: row.veiculo_key,
    }));
  }

  async insertPassagensRegistradas(
    passagens: Array<NovaPassagemRegistrada | NovaPassagemNaoConfirmada>,
  ): Promise<number> {
    if (passagens.length === 0) return 0;

    const statements = passagens.map((p) =>
      this.db
        .prepare(
          `INSERT OR IGNORE INTO passagens_registradas (
            id, trajeto_id, data_local, faixa_30min, tipo_dia,
            veiculo_key, start_time, horario_previsto_ms, horario_real_ms,
            atraso_segundos, status, criado_em_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          p.id,
          p.trajetoId,
          p.dataLocal,
          p.faixa30min,
          p.tipoDia,
          p.veiculoKey,
          p.startTime,
          p.horarioPrevistoMs,
          p.horarioRealMs,
          p.atrasoSegundos,
          p.status,
          p.criadoEmMs,
        ),
    );

    await this.db.batch(statements);
    return statements.length;
  }

  async listPassagensParaAprendizado(
    trajetoId: string,
    sinceMs: number,
  ): Promise<AmostraPassagemAprendizado[]> {
    const result = await this.db
      .prepare(
        `SELECT horario_previsto_ms, horario_real_ms, atraso_segundos, start_time,
                faixa_30min, tipo_dia, status
         FROM passagens_registradas
         WHERE trajeto_id = ?
           AND horario_real_ms >= ?
           AND status IN ('CONFIRMADO_GPS', 'GPS_PERDIDO')`,
      )
      .bind(trajetoId, sinceMs)
      .all<PassagemAprendizadoRow>();

    return (result.results ?? []).map((row) => ({
      horarioPrevistoMs: row.horario_previsto_ms,
      horarioRealMs: row.horario_real_ms,
      atrasoSegundos: row.atraso_segundos,
      startTime: row.start_time ?? null,
      faixa30min: row.faixa_30min,
      tipoDia: row.tipo_dia as TipoDia,
      status: row.status as StatusPassagem,
    }));
  }

  async listEstatisticasFaixa(trajetoId: string): Promise<Map<string, EstatisticaFaixa>> {
    const result = await this.db
      .prepare(
        `SELECT trajeto_id, tipo_dia, faixa_30min, tempo_viagem_mediano_segundos,
                margem_atraso_segundos, amostras, atualizado_em_ms
         FROM estatisticas_faixa
         WHERE trajeto_id = ?`,
      )
      .bind(trajetoId)
      .all<EstatisticaFaixaRow>();

    const map = new Map<string, EstatisticaFaixa>();
    for (const row of result.results ?? []) {
      const tipoDia = row.tipo_dia as TipoDia;
      map.set(chaveEstatisticaFaixa(tipoDia, row.faixa_30min), {
        trajetoId: row.trajeto_id,
        tipoDia,
        faixa30min: row.faixa_30min,
        tempoViagemMedianoSegundos: row.tempo_viagem_mediano_segundos,
        margemAtrasoSegundos: row.margem_atraso_segundos,
        amostras: row.amostras,
        atualizadoEmMs: row.atualizado_em_ms,
      });
    }
    return map;
  }

  async syncEstatisticasFaixaIfChanged(
    trajetoId: string,
    stats: EstatisticaFaixa[],
    nowMs: number,
  ): Promise<number> {
    const existing = await this.listEstatisticasFaixa(trajetoId);
    const statements: D1PreparedStatement[] = [];
    const currentKeys = new Set<string>();

    for (const s of stats) {
      const key = chaveEstatisticaFaixa(s.tipoDia, s.faixa30min);
      currentKeys.add(key);
      const prev = existing.get(key);
      if (
        prev &&
        prev.tempoViagemMedianoSegundos === s.tempoViagemMedianoSegundos &&
        prev.margemAtrasoSegundos === s.margemAtrasoSegundos &&
        prev.amostras === s.amostras
      ) {
        continue;
      }

      statements.push(
        this.db
          .prepare(
            `INSERT INTO estatisticas_faixa (
              trajeto_id, tipo_dia, faixa_30min, tempo_viagem_mediano_segundos,
              margem_atraso_segundos, amostras, atualizado_em_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(trajeto_id, tipo_dia, faixa_30min) DO UPDATE SET
              tempo_viagem_mediano_segundos = excluded.tempo_viagem_mediano_segundos,
              margem_atraso_segundos = excluded.margem_atraso_segundos,
              amostras = excluded.amostras,
              atualizado_em_ms = excluded.atualizado_em_ms`,
          )
          .bind(
            trajetoId,
            s.tipoDia,
            s.faixa30min,
            s.tempoViagemMedianoSegundos,
            s.margemAtrasoSegundos,
            s.amostras,
            nowMs,
          ),
      );
    }

    for (const [key, prev] of existing.entries()) {
      if (!currentKeys.has(key)) {
        statements.push(
          this.db
            .prepare(
              `DELETE FROM estatisticas_faixa
               WHERE trajeto_id = ? AND tipo_dia = ? AND faixa_30min = ?`,
            )
            .bind(trajetoId, prev.tipoDia, prev.faixa30min),
        );
      }
    }

    if (statements.length > 0) {
      await this.db.batch(statements);
    }
    return statements.length;
  }

  async listEstadosVeiculos(
    trajetoId: string,
  ): Promise<Map<string, EstadoVeiculoPersistido>> {
    const result = await this.db
      .prepare(
        `SELECT veiculo_key, lat, lng, seq, start_time, progresso_metros, velocidade_mps,
                ultimo_ping_ms, atualizado_em_ms
         FROM estado_veiculos
         WHERE trajeto_id = ?`,
      )
      .bind(trajetoId)
      .all<EstadoVeiculoRow>();

    const map = new Map<string, EstadoVeiculoPersistido>();
    for (const row of result.results ?? []) {
      map.set(row.veiculo_key, {
        veiculoKey: row.veiculo_key,
        lat: row.lat,
        lng: row.lng,
        seq: row.seq ?? null,
        startTime: row.start_time ?? null,
        progressoMetros: row.progresso_metros ?? null,
        velocidadeMps: row.velocidade_mps ?? null,
        ultimoPingMs: row.ultimo_ping_ms,
        atualizadoEmMs: row.atualizado_em_ms,
      });
    }
    return map;
  }

  /**
   * Persiste apenas mudanças reais de estado dos veículos (insert/update/delete),
   * poupando o limite diário de escritas do D1 Free.
   */
  async syncEstadosVeiculosIfChanged(
    trajetoId: string,
    veiculos: VeiculoFiltrado[],
    nowMs: number,
    metricasPorVeiculo?: Map<string, { progressoMetros: number; velocidadeMps: number | null }>,
    chavesRetidas?: Set<string>,
  ): Promise<number> {
    const existing = await this.db
      .prepare(
        `SELECT veiculo_key, fingerprint
         FROM estado_veiculos
         WHERE trajeto_id = ?`,
      )
      .bind(trajetoId)
      .all<EstadoVeiculoFingerprintRow>();

    const existingMap = new Map<string, string>();
    for (const row of existing.results ?? []) {
      existingMap.set(row.veiculo_key, row.fingerprint);
    }

    const statements: D1PreparedStatement[] = [];
    const currentKeys = new Set<string>();

    for (const v of veiculos) {
      currentKeys.add(v.veiculoKey);
      const metricas = metricasPorVeiculo?.get(v.veiculoKey);
      const progressoMetros =
        metricas !== undefined ? Math.round(metricas.progressoMetros * 10) / 10 : null;
      const velocidadeMps =
        metricas !== undefined && metricas.velocidadeMps !== null
          ? Math.round(metricas.velocidadeMps * 100) / 100
          : null;
      const fingerprint = `${v.raw.lat.toFixed(5)}|${v.raw.lng.toFixed(5)}|${v.raw.seq ?? ''}|${v.raw.positionTime ?? ''}|${v.confianca}|${progressoMetros !== null ? Math.round(progressoMetros) : ''}|${velocidadeMps !== null ? velocidadeMps.toFixed(1) : ''}`;
      if (existingMap.get(v.veiculoKey) === fingerprint) continue;

      statements.push(
        this.db
          .prepare(
            `INSERT INTO estado_veiculos (
              trajeto_id, veiculo_key, vehicle_id_raw, lat, lng, seq,
              start_time, position_time, delay_segundos, progresso_metros, velocidade_mps,
              confianca, idade_sinal_segundos, ultimo_ping_ms, atualizado_em_ms, fingerprint
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(trajeto_id, veiculo_key) DO UPDATE SET
              vehicle_id_raw = excluded.vehicle_id_raw,
              lat = excluded.lat,
              lng = excluded.lng,
              seq = excluded.seq,
              start_time = excluded.start_time,
              position_time = excluded.position_time,
              delay_segundos = excluded.delay_segundos,
              progresso_metros = excluded.progresso_metros,
              velocidade_mps = excluded.velocidade_mps,
              confianca = excluded.confianca,
              idade_sinal_segundos = excluded.idade_sinal_segundos,
              ultimo_ping_ms = excluded.ultimo_ping_ms,
              atualizado_em_ms = excluded.atualizado_em_ms,
              fingerprint = excluded.fingerprint`,
          )
          .bind(
            trajetoId,
            v.veiculoKey,
            v.vehicleIdRaw,
            v.raw.lat,
            v.raw.lng,
            v.raw.seq ?? null,
            v.raw.startTime ?? null,
            v.raw.positionTime ?? null,
            v.raw.delay ?? null,
            progressoMetros,
            velocidadeMps,
            v.confianca,
            v.idadeSinalSegundos,
            v.ultimoPingMs,
            nowMs,
            fingerprint,
          ),
      );
    }

    for (const oldKey of existingMap.keys()) {
      if (!currentKeys.has(oldKey) && !chavesRetidas?.has(oldKey)) {
        statements.push(
          this.db
            .prepare(`DELETE FROM estado_veiculos WHERE trajeto_id = ? AND veiculo_key = ?`)
            .bind(trajetoId, oldKey),
        );
      }
    }

    if (statements.length > 0) {
      await this.db.batch(statements);
    }
    return statements.length;
  }

  /**
   * Atualiza o snapshot no D1 somente quando o conteúdo efetivo mudou (fingerprint),
   * ou na primeira gravação. Retorna true se houve escrita no D1.
   */
  async upsertSnapshotIfChanged(
    trajetoId: string,
    payload: EstadoTrajetoDto,
    fingerprint: string,
    nowMs: number,
    existingFingerprint: string | null,
  ): Promise<boolean> {
    if (existingFingerprint === fingerprint) {
      return false;
    }

    await this.db
      .prepare(
        `INSERT INTO snapshots_trajeto (
          trajeto_id, payload_json, fingerprint, atualizado_em_ms, coletado_em_ms
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(trajeto_id) DO UPDATE SET
          payload_json = excluded.payload_json,
          fingerprint = excluded.fingerprint,
          atualizado_em_ms = excluded.atualizado_em_ms,
          coletado_em_ms = excluded.coletado_em_ms`,
      )
      .bind(trajetoId, JSON.stringify(payload), fingerprint, nowMs, nowMs)
      .run();
    return true;
  }

  async createTrajeto(
    id: string,
    input: CreateTrajetoInput,
    nowMs: number,
  ): Promise<TrajetoMonitorado | 'CONFLICT'> {
    const existing = await this.db
      .prepare(`SELECT ativo FROM trajetos_monitorados WHERE id = ?`)
      .bind(id)
      .first<{ ativo: number }>();

    if (existing && existing.ativo === 1) {
      return 'CONFLICT';
    }

    if (existing) {
      await this.db.batch([
        this.db
          .prepare(
            `UPDATE trajetos_monitorados
             SET linha = ?, sentido = ?, parada_nome = ?, parada_curta = ?,
                 route_id = ?, trip_id = ?, direction_id = ?, stop_id = ?,
                 stop_offset_seconds = ?, inbound_trip_id = ?,
                 ativo = 1, atualizado_em_ms = ?
             WHERE id = ?`,
          )
          .bind(
            input.linha,
            input.sentido,
            input.paradaNome,
            input.paradaCurta,
            input.routeId,
            input.tripId,
            input.directionId,
            input.stopId,
            input.stopOffsetSeconds,
            input.inboundTripId,
            nowMs,
            id,
          ),
        this.db.prepare(`DELETE FROM snapshots_trajeto WHERE trajeto_id = ?`).bind(id),
      ]);
    } else {
      await this.db
        .prepare(
          `INSERT INTO trajetos_monitorados (
            id, linha, sentido, parada_nome, parada_curta,
            route_id, trip_id, direction_id, stop_id, stop_offset_seconds,
            inbound_trip_id, ativo, criado_em_ms, atualizado_em_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .bind(
          id,
          input.linha,
          input.sentido,
          input.paradaNome,
          input.paradaCurta,
          input.routeId,
          input.tripId,
          input.directionId,
          input.stopId,
          input.stopOffsetSeconds,
          input.inboundTripId,
          nowMs,
          nowMs,
        )
        .run();
    }

    const created = await this.getTrajetoAtivoById(id);
    if (!created) {
      throw new Error(`Falha ao recarregar trajeto '${id}' após criação`);
    }
    return created;
  }

  async updateTrajeto(
    id: string,
    patch: UpdateTrajetoInput,
    nowMs: number,
  ): Promise<TrajetoMonitorado | null> {
    const existing = await this.getTrajetoAtivoById(id);
    if (!existing) return null;

    await this.db.batch([
      this.db
        .prepare(
          `UPDATE trajetos_monitorados
           SET linha = ?, sentido = ?, parada_nome = ?, parada_curta = ?,
               route_id = ?, trip_id = ?, direction_id = ?, stop_id = ?,
               stop_offset_seconds = ?, inbound_trip_id = ?, atualizado_em_ms = ?
           WHERE id = ? AND ativo = 1`,
        )
        .bind(
          patch.linha ?? existing.linha,
          patch.sentido ?? existing.sentido,
          patch.paradaNome ?? existing.paradaNome,
          patch.paradaCurta ?? existing.paradaCurta,
          patch.routeId ?? existing.routeId,
          patch.tripId ?? existing.tripId,
          patch.directionId ?? existing.directionId,
          patch.stopId ?? existing.stopId,
          patch.stopOffsetSeconds ?? existing.stopOffsetSeconds,
          patch.inboundTripId !== undefined ? patch.inboundTripId : existing.inboundTripId,
          nowMs,
          id,
        ),
      this.db.prepare(`DELETE FROM snapshots_trajeto WHERE trajeto_id = ?`).bind(id),
    ]);

    return this.getTrajetoAtivoById(id);
  }

  async softDeleteTrajeto(id: string, nowMs: number): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE trajetos_monitorados
         SET ativo = 0, atualizado_em_ms = ?
         WHERE id = ? AND ativo = 1`,
      )
      .bind(nowMs, id)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  async listApelidos(): Promise<ApelidoParada[]> {
    const result = await this.db
      .prepare(
        `SELECT stop_id, apelido, atualizado_em_ms
         FROM apelidos_parada
         ORDER BY stop_id ASC`,
      )
      .all<ApelidoRow>();
    return (result.results ?? []).map((row) => ({
      stopId: row.stop_id,
      apelido: row.apelido,
      atualizadoEmMs: row.atualizado_em_ms,
    }));
  }

  async upsertApelido(stopId: string, apelido: string, nowMs: number): Promise<ApelidoParada> {
    await this.db
      .prepare(
        `INSERT INTO apelidos_parada (stop_id, apelido, atualizado_em_ms)
         VALUES (?, ?, ?)
         ON CONFLICT(stop_id) DO UPDATE SET
           apelido = excluded.apelido,
           atualizado_em_ms = excluded.atualizado_em_ms`,
      )
      .bind(stopId, apelido, nowMs)
      .run();
    return { stopId, apelido, atualizadoEmMs: nowMs };
  }

  async deleteApelido(stopId: string): Promise<boolean> {
    const res = await this.db
      .prepare(`DELETE FROM apelidos_parada WHERE stop_id = ?`)
      .bind(stopId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
}
