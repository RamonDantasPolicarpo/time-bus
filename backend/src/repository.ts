import { formatTimeHHMM, toBrtParts } from './time.js';
import type { VeiculoFiltrado } from './staleness.js';
import type {
  EstadoTrajetoDto,
  PassagemRegistradaDto,
  StatusPassagem,
  TrajetoMonitorado,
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

interface PassagemRow {
  id: string;
  horario_previsto_ms: number;
  horario_real_ms: number;
  atraso_segundos: number;
  status: string;
  veiculo_key: string | null;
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

  /**
   * Persiste apenas mudanças reais de estado dos veículos (insert/update/delete),
   * poupando o limite diário de escritas do D1 Free.
   */
  async syncEstadosVeiculosIfChanged(
    trajetoId: string,
    veiculos: VeiculoFiltrado[],
    nowMs: number,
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
      const fingerprint = `${v.raw.lat.toFixed(5)}|${v.raw.lng.toFixed(5)}|${v.raw.seq ?? ''}|${v.raw.positionTime ?? ''}|${v.confianca}`;
      if (existingMap.get(v.veiculoKey) === fingerprint) continue;

      statements.push(
        this.db
          .prepare(
            `INSERT INTO estado_veiculos (
              trajeto_id, veiculo_key, vehicle_id_raw, lat, lng, seq,
              start_time, position_time, delay_segundos, progresso_metros, velocidade_mps,
              confianca, idade_sinal_segundos, ultimo_ping_ms, atualizado_em_ms, fingerprint
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)
            ON CONFLICT(trajeto_id, veiculo_key) DO UPDATE SET
              vehicle_id_raw = excluded.vehicle_id_raw,
              lat = excluded.lat,
              lng = excluded.lng,
              seq = excluded.seq,
              start_time = excluded.start_time,
              position_time = excluded.position_time,
              delay_segundos = excluded.delay_segundos,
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
            v.confianca,
            v.idadeSinalSegundos,
            v.ultimoPingMs,
            nowMs,
            fingerprint,
          ),
      );
    }

    for (const oldKey of existingMap.keys()) {
      if (!currentKeys.has(oldKey)) {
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
}
