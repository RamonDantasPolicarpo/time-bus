const BRT_OFFSET_MS = -3 * 60 * 60 * 1000;

export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Domingo .. 6 = Sábado (mesmo padrão da Mobilibus) */
  dayOfWeek: number;
  dateStr: string;
}

/**
 * Converte epochMs para data/hora local do DF (America/Sao_Paulo, UTC-3 fixo desde 2019).
 */
export function toBrtParts(epochMs: number): LocalDateTimeParts {
  const shifted = new Date(epochMs + BRT_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const second = shifted.getUTCSeconds();
  const dayOfWeek = shifted.getUTCDay();
  const dateStr = `${year}-${pad2(month)}-${pad2(day)}`;
  return { year, month, day, hour, minute, second, dayOfWeek, dateStr };
}

export function pad2(n: number): string {
  return String(Math.trunc(n)).padStart(2, '0');
}

export function formatTimeHHMM(epochMs: number): string {
  const { hour, minute } = toBrtParts(epochMs);
  return `${pad2(hour)}:${pad2(minute)}`;
}

/**
 * Pausa na madrugada: 00:30 (inclusive) até 04:30 (exclusive) no horário do DF.
 */
export function isOvernightPause(epochMs: number): boolean {
  const { hour, minute } = toBrtParts(epochMs);
  const totalMinutes = hour * 60 + minute;
  return totalMinutes >= 30 && totalMinutes < 4 * 60 + 30;
}

/**
 * Converte uma data/hora BRT para epochMs.
 */
export function brtToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
): number {
  return Date.UTC(year, month - 1, day, hour, minute, second) - BRT_OFFSET_MS;
}

/**
 * Calcula a idade em segundos de um `positionTime` ("HH:mm:ss" ou "HH:mm") em BRT.
 * Trata virada de meia-noite (ex.: ping 23:59 com relógio em 00:01).
 */
export function calcularIdadePingSegundos(
  positionTime: string | null | undefined,
  nowMs: number,
): number | null {
  if (!positionTime || !positionTime.trim()) return null;
  const parts = positionTime.trim().split(':');
  if (parts.length < 2) return null;

  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = parts.length >= 3 ? Number(parts[2]) : 0;

  if (
    !Number.isInteger(h) || h < 0 || h > 23 ||
    !Number.isInteger(m) || m < 0 || m > 59 ||
    !Number.isInteger(s) || s < 0 || s > 59
  ) {
    return null;
  }

  const nowParts = toBrtParts(nowMs);
  let pingMs = brtToEpochMs(nowParts.year, nowParts.month, nowParts.day, h, m, s);

  // Virada de dia: ping registrado antes da meia-noite e relógio já no dia seguinte
  if (pingMs > nowMs + 12 * 3600_000) {
    pingMs -= 24 * 3600_000;
  } else if (pingMs < nowMs - 12 * 3600_000) {
    pingMs += 24 * 3600_000;
  }

  return Math.max(0, Math.floor((nowMs - pingMs) / 1000));
}

/**
 * Converte partida da Mobilibus ("HH:mm", podendo passar de 24h) + offsetSeconds em epochMs.
 */
export function parseDepartureEpochMs(
  dep: string,
  nowMs: number,
  offsetSeconds: number,
): number | null {
  const parts = dep.trim().split(':');
  if (parts.length < 2) return null;

  const rawHour = Number(parts[0]);
  const minute = Number(parts[1]);
  if (!Number.isInteger(rawHour) || rawHour < 0 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return null;
  }

  const nowParts = toBrtParts(nowMs);
  const extraDays = Math.floor(rawHour / 24);
  const hour = rawHour % 24;
  const baseMs = brtToEpochMs(nowParts.year, nowParts.month, nowParts.day, hour, minute, 0);
  return baseMs + extraDays * 24 * 3600_000 + offsetSeconds * 1000;
}
