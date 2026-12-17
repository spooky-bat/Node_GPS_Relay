'use strict';

/**
 * registry.js
 * ------------
 * Rejestr aktywnych operacji - "pamiec krotkotrwala" serwera.
 *
 * Co trzyma: informacje o tym, ktore operacje sa teraz obserwowane przez
 * Horyzont, jakie trackery (kody) do nich naleza i ktore polaczenia
 * WebSocket maja je dostawac.
 *
 * Czego NIE robi: nie zapisuje niczego na dysk i nie przechowuje historii
 * pozycji. Restart serwera = pusty rejestr. To swiadoma decyzja projektowa.
 *
 * Struktura w pamieci (dwa poziomy, bo jedna operacja moze miec wiele trackerow):
 *
 *   operations:  "transport-123" -> { operation, group, user, expiresAt,
 *                                     trackers: Map<kod, {code, label}>,
 *                                     sockets: Set<WebSocket> }
 *   codeIndex:   "kontener-04"   -> "transport-123"
 *
 * Dzieki codeIndex sprawdzenie "do kogo nalezy ten kod" jest natychmiastowe.
 *
 * Czas zycia (TTL):
 *  - operacja ma termin waznosci (expiresAt);
 *  - termin odswieza heartbeat z przegladarki ALBO pakiet z trackera
 *    (decyzja projektowa: A - "przegladarka lub tracker");
 *  - wygasle operacje sa usuwane przez okresowe sprzatanie;
 *  - limity rozmiaru (MAX_OPERATIONS, MAX_TRACKERS_PER_OPERATION)
 *    chronia pamiec procesu przed zalaniem.
 */

/**
 * @param {object} [options]
 * @param {number} [options.ttlMs=120000] - czas zycia operacji bez sygnalu
 * @param {number} [options.sweepIntervalMs=15000] - czestotliwosc sprzatania (0 = wylaczone)
 * @param {number} [options.maxOperations=1000]
 * @param {number} [options.maxTrackersPerOperation=20]
 * @param {number} [options.maxLabelLength=32]
 * @param {() => number} [options.now] - zrodlo czasu (do testow)
 * @param {object} [options.logger]
 * @param {Function} [options.onExpire] - wywolywane dla kazdej wygaslej operacji
 */
function createRegistry(options = {}) {
  const ttlMs = options.ttlMs ?? 120000;
  const sweepIntervalMs = options.sweepIntervalMs ?? 15000;
  const maxOperations = options.maxOperations ?? 1000;
  const maxTrackersPerOperation = options.maxTrackersPerOperation ?? 20;
  const maxLabelLength = options.maxLabelLength ?? 32;
  const now = options.now ?? Date.now;
  const logger = options.logger ?? null;
  const setIntervalImpl = options.setInterval ?? setInterval;
  const clearIntervalImpl = options.clearInterval ?? clearInterval;

  const operations = new Map();
  const codeIndex = new Map();

  let expireHandler = options.onExpire ?? null;
  let sweepTimer = null;

  /** Skraca i czysci tekst opisowy (nazwa trackera). */
  function cleanLabel(raw) {
    if (typeof raw !== 'string') {
      return null;
    }
    const normalized = raw.trim().replace(/\s+/g, ' ');
    if (normalized === '') {
      return null;
    }
    return normalized.slice(0, maxLabelLength);
  }

  /** Skraca tekst identyfikujacy (grupa, uzytkownik). */
  function cleanText(raw, maxLength = 64) {
    if (typeof raw !== 'string') {
      return null;
    }
    const normalized = raw.trim();
    if (normalized === '') {
      return null;
    }
    return normalized.slice(0, maxLength);
  }

  /** Usuwa wpis z obu map. Zwraca usunieta operacje. */
  function removeEntry(entry) {
    operations.delete(entry.operation);
    for (const code of entry.trackers.keys()) {
      codeIndex.delete(code);
    }
    entry.sockets.clear();
    return entry;
  }

  /**
   * Sprawdza, czy operacja wlasnie wygasla; jesli tak - usuwa ja.
   *
   * Kolejnosc jest wazna: najpierw powiadamiamy (handler moze jeszcze
   * potrzebowac listy podlaczonych polaczen, zeby wyslac komunikat
   * "operacja wygasla"), a dopiero potem czyscimy wpis.
   */
  function expireIfDue(entry) {
    if (entry.expiresAt > now()) {
      return false;
    }
    if (logger) {
      logger.info('operacja wygasla', { operation: entry.operation });
    }
    if (typeof expireHandler === 'function') {
      try {
        expireHandler(entry);
      } catch (error) {
        if (logger) {
          logger.error('blad obslugi wygasniecia operacji', { message: error.message });
        }
      }
    }
    removeEntry(entry);
    return true;
  }

  /**
   * Rejestruje operacje lub odswieza jej termin waznosci.
   * Wywolywane przez klienta Horyzontu (WebSocket).
   */
  function registerOperation(payload = {}) {
    const operation = cleanText(payload.operation, 64);
    if (operation === null) {
      return { ok: false, reason: 'brak identyfikatora operacji' };
    }

    const existing = operations.get(operation);
    if (existing) {
      existing.expiresAt = now() + ttlMs;
      const group = cleanText(payload.group, 64);
      const user = cleanText(payload.user, 64);
      if (group !== null) {
        existing.group = group;
      }
      if (user !== null) {
        existing.user = user;
      }
      return { ok: true, entry: existing, created: false };
    }

    if (operations.size >= maxOperations) {
      return { ok: false, reason: 'osiagnieto limit aktywnych operacji' };
    }

    const entry = {
      operation,
      group: cleanText(payload.group, 64),
      user: cleanText(payload.user, 64),
      createdAt: now(),
      expiresAt: now() + ttlMs,
      trackers: new Map(),
      sockets: new Set(),
    };
    operations.set(operation, entry);

    if (logger) {
      logger.info('operacja zarejestrowana', { operation, group: entry.group, user: entry.user });
    }
    return { ok: true, entry, created: true };
  }

  /**
   * Dopisuje tracker (kod) do operacji.
   * Jeden kod nalezy zawsze do dokladnie jednej operacji.
   */
  function addTracker(operation, payload = {}) {
    const entry = operations.get(operation);
    if (!entry) {
      return { ok: false, reason: 'operacja nie istnieje' };
    }
    const code = payload.code;
    if (typeof code !== 'string' || code === '') {
      return { ok: false, reason: 'brak kodu trackera' };
    }

    const owner = codeIndex.get(code);
    if (owner !== undefined && owner !== operation) {
      return { ok: false, reason: 'kod trackera nalezy do innej operacji' };
    }

    const isNew = !entry.trackers.has(code);
    if (isNew && entry.trackers.size >= maxTrackersPerOperation) {
      return { ok: false, reason: 'limit trackerow w operacji' };
    }

    const previous = entry.trackers.get(code);
    const label = cleanLabel(payload.label) ?? (previous ? previous.label : null);
    const tracker = { code, label };

    entry.trackers.set(code, tracker);
    codeIndex.set(code, operation);
    entry.expiresAt = now() + ttlMs;

    return { ok: true, tracker, created: isNew };
  }

  /** Zwraca operacje po nazwie (albo null). Uwzglednia wygasniecie. */
  function getOperation(operation) {
    const entry = operations.get(operation);
    if (!entry) {
      return null;
    }
    if (expireIfDue(entry)) {
      return null;
    }
    return entry;
  }

  /** Zwraca operacje po kodzie trackera (albo null). Uwzglednia wygasniecie. */
  function resolveCode(code) {
    const operation = codeIndex.get(code);
    if (operation === undefined) {
      return null;
    }
    return getOperation(operation);
  }

  /** Odswieza termin waznosci operacji po pakiecie z trackera. */
  function touchByCode(code) {
    const entry = resolveCode(code);
    if (!entry) {
      return false;
    }
    entry.expiresAt = now() + ttlMs;
    return true;
  }

  /** Odswieza termin waznosci operacji po heartbeacie przegladarki. */
  function touchOperation(operation) {
    const entry = getOperation(operation);
    if (!entry) {
      return false;
    }
    entry.expiresAt = now() + ttlMs;
    return true;
  }

  /** Podlacza polaczenie WebSocket do operacji. */
  function attachSocket(socket, operation) {
    const entry = getOperation(operation);
    if (!entry) {
      return null;
    }
    entry.sockets.add(socket);
    return entry;
  }

  /** Odpina polaczenie od wszystkich operacji. Zwraca liczbe odpietc. */
  function detachSocket(socket) {
    let removed = 0;
    for (const entry of operations.values()) {
      if (entry.sockets.delete(socket)) {
        removed += 1;
      }
    }
    return removed;
  }

  /** Lista trackerow danej operacji (do odpowiedzi dla klienta). */
  function listTrackers(operation) {
    const entry = getOperation(operation);
    if (!entry) {
      return [];
    }
    return Array.from(entry.trackers.values(), (tracker) => ({ ...tracker }));
  }

  /** Usuwa wszystkie wygasle operacje. Zwraca liczbe usunietych. */
  function sweep() {
    let removed = 0;
    for (const entry of Array.from(operations.values())) {
      if (expireIfDue(entry)) {
        removed += 1;
      }
    }
    return removed;
  }

  /** Krotkie podsumowanie stanu - do logow i testow. */
  function stats() {
    let sockets = 0;
    for (const entry of operations.values()) {
      sockets += entry.sockets.size;
    }
    return {
      operations: operations.size,
      trackers: codeIndex.size,
      sockets,
    };
  }

  /** Podmienia procedure wywolywana przy wygasnieciu (np. powiadomienie klienta). */
  function setExpireHandler(handler) {
    expireHandler = handler;
  }

  /** Uruchamia okresowe sprzatanie. */
  function start() {
    if (sweepIntervalMs > 0 && sweepTimer === null) {
      sweepTimer = setIntervalImpl(() => {
        sweep();
      }, sweepIntervalMs);
      if (typeof sweepTimer.unref === 'function') {
        sweepTimer.unref();
      }
    }
    return api;
  }

  /** Zatrzymuje sprzatanie (bez czyszczenia danych). */
  function stop() {
    if (sweepTimer !== null) {
      clearIntervalImpl(sweepTimer);
      sweepTimer = null;
    }
  }

  const api = {
    registerOperation,
    addTracker,
    getOperation,
    resolveCode,
    touchByCode,
    touchOperation,
    attachSocket,
    detachSocket,
    listTrackers,
    sweep,
    stats,
    setExpireHandler,
    start,
    stop,
  };

  return api;
}

module.exports = { createRegistry };
