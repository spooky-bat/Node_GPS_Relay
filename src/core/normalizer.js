'use strict';

/**
 * normalizer.js
 * -------------
 * Zamienia surowe parametry z trackera na WSPOLNY MODEL POZYCJI, ktory
 * rozumie reszta serwera i klient Horyzontu.
 *
 * To czysta funkcja: nie zna HTTP, nie zna WebSocket, nie czyta zegara
 * systemowego "z ukrycia" (czas podajemy jej jawnie). Dzieki temu latwo ja
 * przetestowac i latwo wymienic zrodlo danych (OsmAnd, Teltonika, cokolwiek).
 *
 * Model pozycji (wspolny dla calego serwera):
 *   {
 *     operation, group, user,   // do kogo nalezy pozycja (z rejestru)
 *     tracker, label,           // ktory tracker ja wyslal (zatwierdzone rozszerzenie)
 *     lat, lon, alt, speed, bearing, battery,
 *     timestamp,                // czas z trackera (ISO 8601)
 *     receivedAt,               // czas przyjecia przez serwer (ISO 8601)
 *     source                    // 'osmand'
 *   }
 *
 * Zasada: brakujaca wartosc opcjonalna to null, nie 0. Zero sugerowaloby
 * realny pomiar (np. predkosc 0 m/s), a "brak danych" to inna informacja.
 */

// TODO PROTOKOL (A5): jednostka predkosci nie jest jeszcze ustalona.
// Zmiana jednostki wymaga zmiany tej stalej i zakresu kontrolnego obok.
const RAW_SPEED_UNIT = 'm/s';

// TODO PROTOKOL (A5): szeroki zakres "sensownosci", niezalezny od jednostki.
// Chroni przed smieciami typu 1e9, a nie przed realnym pomiarem.
const SPEED_MIN = 0;
const SPEED_MAX = 1000;

// TODO PROTOKOL (A4): znacznik czasu moze przyjsc w sekundach albo
// milisekundach. Wartosci ponizej progu uznajemy za sekundy.
const MILLISECONDS_THRESHOLD = 1e11;

const NORMALIZER_DEFAULTS = Object.freeze({
  maxAgeMs: 86400000, // 24 godziny
  maxFutureSkewMs: 300000, // 5 minut tolerancji dla zegara trackera
  rejectNullIsland: true, // odrzucaj lat=0 lon=0 (typowy objaw braku fixu)
});

/** Bezpiecznie zamienia dowolna wartosc na liczbe. Zwraca null, gdy sie nie da. */
function toNumber(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    return null;
  }
  // Niektore trackery wysylaja przecinek dziesietny zamiast kropki.
  const normalized = trimmed.replace(',', '.');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Zaokragla bez bledow typu 0.30000000000000004. */
function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Sprawdza i przelicza znacznik czasu.
 * @returns {{ok: true, value: number} | {ok: false, reason: string}}
 */
function parseTimestamp(value, now, limits) {
  const raw = toNumber(value);
  if (raw === null) {
    return { ok: false, reason: 'brak lub niepoprawny znacznik czasu' };
  }

  // TODO PROTOKOL (A4): heurystyka sekundy/milisekundy.
  const milliseconds = raw < MILLISECONDS_THRESHOLD ? raw * 1000 : raw;

  if (milliseconds > now + limits.maxFutureSkewMs) {
    return { ok: false, reason: 'znacznik czasu z przyszlosci' };
  }
  if (milliseconds < now - limits.maxAgeMs) {
    return { ok: false, reason: 'znacznik czasu zbyt stary' };
  }
  return { ok: true, value: milliseconds };
}

function reject(reason) {
  return { ok: false, reason };
}

/**
 * Normalizuje jedna pozycje.
 *
 * @param {object} rawParams - parametry z trackera (stringi), np. { lat: '52.2', lon: '21.0' }
 * @param {object} [options]
 * @param {() => number} [options.now] - zrodlo czasu w milisekundach
 * @param {object} [options.meta] - dane z rejestru: { operation, group, user, tracker, label }
 * @param {object} [options.limits] - nadpisanie NORMALIZER_DEFAULTS
 * @returns {{ok: true, position: object} | {ok: false, reason: string}}
 */
function normalizePosition(rawParams, options = {}) {
  const now = typeof options.now === 'function' ? options.now() : (options.now ?? Date.now());
  const limits = { ...NORMALIZER_DEFAULTS, ...(options.limits ?? {}) };
  const meta = options.meta ?? {};

  // 1. Dane wejsciowe musza byc obiektem.
  if (rawParams === null || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    return reject('nieprawidlowe dane wejsciowe');
  }

  // 2. Musimy wiedziec, ktory tracker przyslal dane.
  if (typeof meta.tracker !== 'string' || meta.tracker.trim() === '') {
    return reject('brak kodu trackera');
  }

  // 3. Wspolrzedne sa obowiazkowe i musza byc w zakresie.
  const lat = toNumber(rawParams.lat);
  const lon = toNumber(rawParams.lon);
  if (lat === null || lon === null) {
    return reject('brak lub niepoprawne wspolrzedne lat/lon');
  }
  if (lat < -90 || lat > 90) {
    return reject('szerokosc geograficzna poza zakresem -90..90');
  }
  if (lon < -180 || lon > 180) {
    return reject('dlugosc geograficzna poza zakresem -180..180');
  }
  if (limits.rejectNullIsland && lat === 0 && lon === 0) {
    // TODO PROTOKOL: niektore trackery wysylaja 0,0 jako "brak pozycji".
    return reject('wspolrzedne 0,0 - brak poprawnego ustalenia pozycji');
  }

  // 4. Wysokosc - opcjonalna.
  const rawAlt = toNumber(rawParams.alt);
  let alt = null;
  if (rawAlt !== null) {
    if (rawAlt < -500 || rawAlt > 10000) {
      return reject('wysokosc poza zakresem -500..10000 m');
    }
    alt = round(rawAlt, 1);
  }

  // 5. Predkosc - opcjonalna. Jednostka: zobacz RAW_SPEED_UNIT.
  const rawSpeed = toNumber(rawParams.speed);
  let speed = null;
  if (rawSpeed !== null) {
    if (rawSpeed < SPEED_MIN || rawSpeed > SPEED_MAX) {
      return reject(`predkosc poza zakresem ${SPEED_MIN}..${SPEED_MAX} (${RAW_SPEED_UNIT})`);
    }
    speed = round(rawSpeed, 3);
  }

  // 6. Kierunek ruchu - opcjonalny, 0..360 stopni (360 traktujemy jak 0).
  const rawBearing = toNumber(rawParams.bearing);
  let bearing = null;
  if (rawBearing !== null) {
    if (rawBearing < 0 || rawBearing > 360) {
      return reject('kierunek ruchu poza zakresem 0..360 stopni');
    }
    bearing = round(rawBearing === 360 ? 0 : rawBearing, 1);
  }

  // 7. Bateria - opcjonalna, procenty.
  // TODO PROTOKOL (A5): niektore urzadzenia podaja 0..1 zamiast 0..100.
  const rawBattery = toNumber(rawParams.batt);
  let battery = null;
  if (rawBattery !== null) {
    if (rawBattery < 0 || rawBattery > 100) {
      return reject('poziom baterii poza zakresem 0..100');
    }
    battery = round(rawBattery, 1);
  }

  // 8. Znacznik czasu - probujemy kolejnych nazw parametrow.
  // TODO PROTOKOL (A4): liste nazw mozna podac z konfiguracji.
  const timestampParams = options.timestampParams ?? ['time', 'timestamp'];
  let timestampResult = null;
  for (const parameterName of timestampParams) {
    if (rawParams[parameterName] !== undefined && rawParams[parameterName] !== '') {
      timestampResult = parseTimestamp(rawParams[parameterName], now, limits);
      break;
    }
  }
  if (timestampResult === null) {
    return reject('brak znacznika czasu');
  }
  if (!timestampResult.ok) {
    return reject(timestampResult.reason);
  }

  // 9. Budujemy wynik. operation/group/user pochodza z rejestru, nie z URL-a.
  return {
    ok: true,
    position: {
      operation: meta.operation ?? null,
      group: meta.group ?? null,
      user: meta.user ?? null,
      tracker: meta.tracker,
      label: meta.label ?? null,
      lat: round(lat, 6),
      lon: round(lon, 6),
      alt,
      speed,
      bearing,
      battery,
      timestamp: new Date(timestampResult.value).toISOString(),
      receivedAt: new Date(now).toISOString(),
      source: 'osmand',
    },
  };
}

module.exports = {
  normalizePosition,
  parseTimestamp,
  toNumber,
  NORMALIZER_DEFAULTS,
  RAW_SPEED_UNIT,
};
