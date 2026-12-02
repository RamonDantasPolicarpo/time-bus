export type NivelConfianca =
  | 'AO_VIVO'
  | 'SINAL_FRACO'
  | 'ESTIMADO_SEM_GPS'
  | 'HORARIO_PROGRAMADO';

export type StatusPassagem =
  | 'CONFIRMADO_GPS'
  | 'GPS_PERDIDO'
  | 'NAO_CONFIRMADO';

export interface TrajetoMonitorado {
  id: string;
  linha: string;
  sentido: string;
  paradaNome: string;
  paradaCurta: string;
  apelidoParada: string | null;
  routeId: string;
  tripId: string;
  directionId: number;
  stopId: string;
  stopOffsetSeconds: number;
  inboundTripId: string | null;
}

export interface CreateTrajetoInput {
  id?: string;
  linha: string;
  sentido: string;
  paradaNome: string;
  paradaCurta: string;
  routeId: string;
  tripId: string;
  directionId: number;
  stopId: string;
  stopOffsetSeconds: number;
  inboundTripId: string | null;
}

export type UpdateTrajetoInput = Partial<Omit<CreateTrajetoInput, 'id'>>;

export interface ApelidoParada {
  stopId: string;
  apelido: string;
  atualizadoEmMs: number;
}

export interface DescobertaLinhaDto {
  routeId: string;
  linha: string;
  descricao: string;
}

export interface DescobertaParadaDto {
  stopId: string;
  nome: string;
  apelidoParada: string | null;
  lat: number;
  lng: number;
  stopOffsetSeconds: number;
}

export interface DescobertaSentidoDto {
  directionId: number;
  sentido: string;
  tripId: string | null;
  paradas: DescobertaParadaDto[];
}

export interface ChegadaDto {
  horarioEpochMs: number;
  horarioFormatado: string;
  confianca: NivelConfianca;
  veiculoId: string | null;
  idadeSinalSegundos: number | null;
  horarioProgramadoFormatado: string | null;
  horarioRealistaFormatado: string | null;
  atrasoMinutos: number | null;
}

export interface PassagemRegistradaDto {
  id: string;
  horarioPrevistoEpochMs: number;
  horarioPrevistoFormatado: string;
  horarioRealEpochMs: number;
  horarioRealFormatado: string;
  atrasoMinutos: number;
  status: StatusPassagem;
  veiculoId: string | null;
}

export interface ParadaTimelineDto {
  stopId: string;
  nome: string;
  passou: boolean;
  atual: boolean;
  alvo: boolean;
}

export interface ProgressoTrajetoDto {
  paradaAtualNome: string;
  paradasRestantes: number;
  distanciaRestanteKm: number;
  progressoFracao: number;
  timeline: ParadaTimelineDto[];
}

export interface EstadoTrajetoDto {
  trajeto: TrajetoMonitorado;
  proximo: ChegadaDto | null;
  seguinte: ChegadaDto | null;
  chegadas: ChegadaDto[];
  passagensHoje: PassagemRegistradaDto[];
  progresso: ProgressoTrajetoDto | null;
  atualizadoEmMs: number;
  idadeSnapshotSegundos: number;
  refreshSobDemanda: boolean;
}

export interface MobilibusDeparture {
  dep: string;
  arr?: string;
}

export interface MobilibusService {
  serviceId?: string;
  desc?: string;
  start?: string;
  end?: string;
  days: boolean[];
  departures: MobilibusDeparture[];
}

export interface MobilibusDirection {
  directionId: number;
  tripId?: string;
  desc?: string;
  services: MobilibusService[];
}

export interface MobilibusRoute {
  routeId: string;
  shortName: string;
  longName?: string;
}

export interface MobilibusTimetableResponse {
  routeId?: string;
  shortName?: string;
  timetable?: {
    directions?: MobilibusDirection[];
  };
}

export interface MobilibusStop {
  stopId: string;
  lat: number;
  lng: number;
  name?: string;
  int?: number;
}

export interface MobilibusTripDetailsResponse {
  tripName?: string;
  stops?: MobilibusStop[];
}

export interface MobilibusVehicle {
  vehicleId?: string | null;
  lat: number;
  lng: number;
  heading?: number;
  seq?: number | null;
  startTime?: string | null;
  positionTime?: string | null;
  delay?: number | null;
}

export interface MobilibusClient {
  getTimetable(routeId: string): Promise<MobilibusTimetableResponse>;
  getTripDetails(tripId: string): Promise<MobilibusTripDetailsResponse>;
  getVehicles(tripId: string): Promise<MobilibusVehicle[]>;
  searchRoutes?(query: string): Promise<MobilibusRoute[]>;
}

export interface Clock {
  nowMs(): number;
}

export interface Env {
  DB: D1Database;
  APP_KEY: string;
}
