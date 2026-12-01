import { calcularIdadePingSegundos } from './time.js';
import type { MobilibusVehicle, NivelConfianca } from './types.js';

export const LIMITE_AO_VIVO_SEGUNDOS = 90;
export const LIMITE_SINAL_FRACO_SEGUNDOS = 180;

export interface VeiculoFiltrado {
  veiculoKey: string;
  vehicleIdRaw: string | null;
  confianca: Extract<NivelConfianca, 'AO_VIVO' | 'SINAL_FRACO'>;
  idadeSinalSegundos: number;
  ultimoPingMs: number;
  raw: MobilibusVehicle;
}

/**
 * Classifica o frescor do sinal GPS:
 * - <= 90s: AO_VIVO
 * - 91s..180s (3 min): SINAL_FRACO
 * - > 180s: null (Sinal Obsoleto descartado da camada ao vivo)
 */
export function classificarSinal(
  idadeSegundos: number,
): Extract<NivelConfianca, 'AO_VIVO' | 'SINAL_FRACO'> | null {
  if (idadeSegundos <= LIMITE_AO_VIVO_SEGUNDOS) return 'AO_VIVO';
  if (idadeSegundos <= LIMITE_SINAL_FRACO_SEGUNDOS) return 'SINAL_FRACO';
  return null;
}

/**
 * Garante chave única determinística por veículo, evitando colisões quando
 * a Mobilibus omite `vehicleId` para múltiplos ônibus simultâneos.
 */
export function gerarChaveVeiculo(
  veiculo: MobilibusVehicle,
  tripId: string,
  contagemChaves: Map<string, number>,
): string {
  const idLimpo = veiculo.vehicleId?.trim();
  const base = idLimpo
    ? idLimpo
    : `anon:${tripId}:${veiculo.startTime?.trim() || 'sem-partida'}:${veiculo.seq ?? 'sem-seq'}:${veiculo.lat.toFixed(4)},${veiculo.lng.toFixed(4)}`;

  const ocorrencia = contagemChaves.get(base) ?? 0;
  contagemChaves.set(base, ocorrencia + 1);
  return ocorrencia === 0 ? base : `${base}#${ocorrencia}`;
}

export function filtrarVeiculosAtivos(
  veiculos: MobilibusVehicle[],
  tripId: string,
  nowMs: number,
): VeiculoFiltrado[] {
  const contagemChaves = new Map<string, number>();
  const resultado: VeiculoFiltrado[] = [];

  for (const veiculo of veiculos) {
    const idade = calcularIdadePingSegundos(veiculo.positionTime, nowMs) ?? 0;
    const confianca = classificarSinal(idade);
    if (!confianca) continue;

    const veiculoKey = gerarChaveVeiculo(veiculo, tripId, contagemChaves);
    resultado.push({
      veiculoKey,
      vehicleIdRaw: veiculo.vehicleId?.trim() || null,
      confianca,
      idadeSinalSegundos: idade,
      ultimoPingMs: nowMs - idade * 1000,
      raw: veiculo,
    });
  }

  return resultado;
}
