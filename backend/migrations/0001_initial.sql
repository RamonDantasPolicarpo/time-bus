-- Schema inicial do Time Bus (Cloudflare D1 / SQLite)
-- Mantem compatibilidade com os tickets #2 a #7.

CREATE TABLE IF NOT EXISTS trajetos_monitorados (
  id TEXT PRIMARY KEY,
  linha TEXT NOT NULL,
  sentido TEXT NOT NULL,
  parada_nome TEXT NOT NULL,
  parada_curta TEXT NOT NULL,
  route_id TEXT NOT NULL,
  trip_id TEXT NOT NULL,
  direction_id INTEGER NOT NULL,
  stop_id TEXT NOT NULL,
  stop_offset_seconds INTEGER NOT NULL,
  inbound_trip_id TEXT,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em_ms INTEGER NOT NULL,
  atualizado_em_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS apelidos_parada (
  stop_id TEXT PRIMARY KEY,
  apelido TEXT NOT NULL,
  atualizado_em_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS estado_veiculos (
  trajeto_id TEXT NOT NULL,
  veiculo_key TEXT NOT NULL,
  vehicle_id_raw TEXT,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  seq INTEGER,
  start_time TEXT,
  position_time TEXT,
  delay_segundos INTEGER,
  progresso_metros REAL,
  velocidade_mps REAL,
  confianca TEXT NOT NULL,
  idade_sinal_segundos INTEGER NOT NULL,
  ultimo_ping_ms INTEGER NOT NULL,
  atualizado_em_ms INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY (trajeto_id, veiculo_key),
  FOREIGN KEY (trajeto_id) REFERENCES trajetos_monitorados(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS passagens_registradas (
  id TEXT PRIMARY KEY,
  trajeto_id TEXT NOT NULL,
  data_local TEXT NOT NULL,
  faixa_30min INTEGER NOT NULL,
  tipo_dia TEXT NOT NULL,
  veiculo_key TEXT,
  start_time TEXT,
  horario_previsto_ms INTEGER NOT NULL,
  horario_real_ms INTEGER NOT NULL,
  atraso_segundos INTEGER NOT NULL,
  status TEXT NOT NULL,
  criado_em_ms INTEGER NOT NULL,
  FOREIGN KEY (trajeto_id) REFERENCES trajetos_monitorados(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_passagens_trajeto_data
  ON passagens_registradas (trajeto_id, data_local);

CREATE INDEX IF NOT EXISTS idx_passagens_aprendizado
  ON passagens_registradas (trajeto_id, tipo_dia, faixa_30min, horario_real_ms);

CREATE TABLE IF NOT EXISTS estatisticas_faixa (
  trajeto_id TEXT NOT NULL,
  tipo_dia TEXT NOT NULL,
  faixa_30min INTEGER NOT NULL,
  tempo_viagem_mediano_segundos INTEGER NOT NULL,
  margem_atraso_segundos INTEGER NOT NULL,
  amostras INTEGER NOT NULL,
  atualizado_em_ms INTEGER NOT NULL,
  PRIMARY KEY (trajeto_id, tipo_dia, faixa_30min),
  FOREIGN KEY (trajeto_id) REFERENCES trajetos_monitorados(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS snapshots_trajeto (
  trajeto_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  atualizado_em_ms INTEGER NOT NULL,
  coletado_em_ms INTEGER NOT NULL,
  FOREIGN KEY (trajeto_id) REFERENCES trajetos_monitorados(id) ON DELETE CASCADE
);

-- Seed dos 4 Trajetos Monitorados iniciais (equivalente ao PresetTrajetos do Android)
INSERT OR IGNORE INTO trajetos_monitorados (
  id, linha, sentido, parada_nome, parada_curta,
  route_id, trip_id, direction_id, stop_id, stop_offset_seconds, inbound_trip_id,
  ativo, criado_em_ms, atualizado_em_ms
) VALUES
  (
    '0053_helio_prates', '0.053', 'Samambaia Sul (via Hélio Prates)',
    'Av. Hélio Prates - QNG 1 (CFAP/PMDF)', 'Hélio Prates • CFAP',
    'ktsd', '3gq4a', 0, 'kpj8k', 1981, NULL, 1, 1733000000000, 1733000000000
  ),
  (
    '0053_taguatinga_shopping', '0.053', 'Taguacenter (via Taguatinga Shopping)',
    'EPCT, km 75,8 norte - QS 1, Lote 40 (Taguatinga Shopping)', 'Taguatinga Shopping',
    'ktsd', '3gq4a', 0, 'kpkh8', 1288, NULL, 1, 1733000000000, 1733000000000
  ),
  (
    '0092_epct_814', '0.092', 'Volta • Universidade LS / Guará',
    'EPCT, km 81,4 sul', 'EPCT km 81,4 Sul',
    'ktue', '3gq7a', 1, 'kpiqb', 0, '3gq79', 1, 1733000000000, 1733000000000
  ),
  (
    '3552_taguatinga_shopping', '355.2', 'Taguatinga Norte / Vicente Pires',
    'EPCT, km 75,8 norte - QS 1, Lote 40 (Taguatinga Shopping)', 'Taguatinga Shopping',
    'ktj8', '3gpmn', 0, 'kpkh8', 1606, NULL, 1, 1733000000000, 1733000000000
  );
