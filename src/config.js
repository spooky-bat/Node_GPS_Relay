'use strict';

/**
 * config.js
 * ----------
 * Czyta konfiguracje serwera ze zmiennych srodowiskowych (plik .env lub
 * EnvironmentFile w systemd) i sprawdza, czy wartosci maja sens.
 *
 * Zasada: wszystkie "pokretla" serwera sa w JEDNYM miejscu. Reszta kodu
 * nie czyta process.env samodzielnie - dostaje gotowy, zamrozony obiekt.
 *
 * Jesli ktoras wartosc jest bledna, serwer NIE startuje po cichu z domyslna
 * wartoscia - zglasza czytelny blad z lista problemow. Dzieki temu literowka
 * w konfiguracji jest widoczna od razu, a nie po tygodniu dziwnego zachowania.
 */

// Wartosci domyslne. Uzywane, gdy w konfiguracji nic nie podano.
const DEFAULTS = Object.freeze({
  host: '127.0.0.1',
  port: 3000,
  logLevel: 'info',
  osmandPath: '/osmand',
  operationTtlMs: 120000,
  registrySweepMs: 15000,
  wsHeartbeatIntervalMs: 30000,
  rateLimitMax: 60,
  rateLimitWindowMs: 60000,
  maxUrlLength: 2048,
  maxWsMessageBytes: 4096,
  maxOperations: 1000,
  maxTrackersPerOperation: 20,
  maxSockets: 500,
  trackerCodeMaxLength: 64,
  trackerLabelMaxLength: 32,
  maxPositionAgeMs: 86400000,
  maxFutureSkewMs: 300000,
});

/**
 * Odczytuje liczbe calkowita z zakresu. Bledna wartosc trafia do listy
 * problemow, a serwer dostaje wartosc domyslna (i tak nie wystartuje).
 */
function readInteger(env, name, fallback, min, max, problems) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const value = Number(String(raw).trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    problems.push(`${name}: oczekiwano liczby calkowitej ${min}-${max}, otrzymano "${raw}"`);
    return fallback;
  }
  return value;
}

/** Odczytuje tekst. Pusty tekst oznacza wartosc domyslna. */
function readString(env, name, fallback, problems) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  return String(raw).trim();
}

/** Odczytuje liste rozdzielona przecinkami (np. dozwolone origin). */
function readList(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  return String(raw)
    .split(',')
    .map((element) => element.trim())
    .filter((element) => element.length > 0);
}

/**
 * Buduje obiekt konfiguracji.
 * @param {object} env - zrodlo zmiennych (domyslnie process.env)
 * @returns {object} zamrozony obiekt konfiguracji
 */
function loadConfig(env = process.env) {
  const problems = [];

  const logLevel = readString(env, 'LOG_LEVEL', DEFAULTS.logLevel, problems);
  const knownLevels = ['debug', 'info', 'warn', 'error'];
  if (!knownLevels.includes(logLevel)) {
    problems.push(`LOG_LEVEL: dozwolone wartosci to ${knownLevels.join(', ')}, otrzymano "${logLevel}"`);
  }

  // Sciezka musi zaczynac sie od ukosnika, inaczej adres trackera bylby bledny.
  let osmandPath = readString(env, 'OSMAND_PATH', DEFAULTS.osmandPath, problems);
  if (!osmandPath.startsWith('/')) {
    problems.push(`OSMAND_PATH: musi zaczynac sie od "/", otrzymano "${osmandPath}"`);
    osmandPath = DEFAULTS.osmandPath;
  }

  const config = Object.freeze({
    host: readString(env, 'HOST', DEFAULTS.host, problems),
    // Port 0 jest dozwolony i oznacza "wybierz wolny port" - przydatne w testach.
    port: readInteger(env, 'PORT', DEFAULTS.port, 0, 65535, problems),
    logLevel,
    osmandPath,
    operationTtlMs: readInteger(env, 'OPERATION_TTL_MS', DEFAULTS.operationTtlMs, 1000, 86400000, problems),
    registrySweepMs: readInteger(env, 'REGISTRY_SWEEP_MS', DEFAULTS.registrySweepMs, 0, 3600000, problems),
    wsHeartbeatIntervalMs: readInteger(env, 'WS_HEARTBEAT_INTERVAL_MS', DEFAULTS.wsHeartbeatIntervalMs, 1000, 3600000, problems),
    rateLimitMax: readInteger(env, 'RATE_LIMIT_MAX', DEFAULTS.rateLimitMax, 1, 100000, problems),
    rateLimitWindowMs: readInteger(env, 'RATE_LIMIT_WINDOW_MS', DEFAULTS.rateLimitWindowMs, 1000, 3600000, problems),
    maxUrlLength: readInteger(env, 'MAX_URL_LENGTH', DEFAULTS.maxUrlLength, 128, 65536, problems),
    maxWsMessageBytes: readInteger(env, 'MAX_WS_MESSAGE_BYTES', DEFAULTS.maxWsMessageBytes, 256, 1048576, problems),
    maxOperations: readInteger(env, 'MAX_OPERATIONS', DEFAULTS.maxOperations, 1, 100000, problems),
    maxTrackersPerOperation: readInteger(env, 'MAX_TRACKERS_PER_OPERATION', DEFAULTS.maxTrackersPerOperation, 1, 1000, problems),
    maxSockets: readInteger(env, 'MAX_SOCKETS', DEFAULTS.maxSockets, 1, 100000, problems),
    trackerCodeMaxLength: readInteger(env, 'TRACKER_CODE_MAX_LENGTH', DEFAULTS.trackerCodeMaxLength, 4, 128, problems),
    trackerLabelMaxLength: readInteger(env, 'TRACKER_LABEL_MAX_LENGTH', DEFAULTS.trackerLabelMaxLength, 1, 128, problems),
    maxPositionAgeMs: readInteger(env, 'MAX_POSITION_AGE_MS', DEFAULTS.maxPositionAgeMs, 60000, 31536000000, problems),
    maxFutureSkewMs: readInteger(env, 'MAX_FUTURE_SKEW_MS', DEFAULTS.maxFutureSkewMs, 0, 86400000, problems),
    allowedOrigins: Object.freeze(readList(env, 'ALLOWED_ORIGINS', [])),
    // Parametry protokolu, ktore jeszcze nie sa ustalone, ale musza miec
    // jedno miejsce. Patrz PROTOCOL_TODO.md.
    protocol: Object.freeze({
      // TODO PROTOKOL (A5): jednostka predkosci wysylanej przez tracker.
      rawSpeedUnit: 'm/s',
      // TODO PROTOKOL (A4): parametr znacznika czasu. Serwer sprawdza oba.
      timestampParams: Object.freeze(['time', 'timestamp']),
    }),
  });

  if (problems.length > 0) {
    const error = new Error(`Nieprawidlowa konfiguracja:\n- ${problems.join('\n- ')}`);
    error.name = 'ConfigError';
    error.problems = Object.freeze(problems.slice());
    throw error;
  }

  return config;
}

module.exports = { loadConfig, DEFAULTS };
