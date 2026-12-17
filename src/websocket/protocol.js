'use strict';

/**
 * protocol.js (WebSocket)
 * ------------------------
 * JEDYNE miejsce w serwerze, ktore zna format komunikatow JSON wymienianych
 * z Horyzontem. Reszta kodu (hub, rejestr) dostaje juz gotowe obiekty.
 *
 * Dlaczego tak: protokol nie jest jeszcze ostatecznie ustalony. Gdy zmieni
 * sie nazwa pola albo caly format, poprawiamy TEN plik plus ewentualnie
 * trzy funkcje budujace odpowiedzi. Nie ruszamy logiki serwera.
 *
 * ============================ STAN PROTOKOLU =============================
 * TODO PROTOKOL (B): ponizszy format jest PROBA ROBOCZA, nie ustaleniem.
 * Ustalone jest tylko to, ze rozmawiamy w JSON i ze sa cztery rodzaje
 * komunikatow w kazda strone:
 *
 *   Klient -> serwer:
 *     { "type": "register", "operation": "transport-123",
 *       "group": "logistyka", "user": "wojtek",
 *       "trackers": [ { "code": "kontener-04", "label": "Kontener 04" } ] }
 *     { "type": "heartbeat", "operation": "transport-123" }   // operation opcjonalne
 *     { "type": "position", ... }                             // DO USTALENIA
 *
 *   Serwer -> klient:
 *     { "type": "registered", "operation": "...", "trackers": [...] }
 *     { "type": "position", "operation": "...", ... }         // model pozycji
 *     { "type": "operation_expired", "operation": "..." }
 *     { "type": "error", "code": "...", "reason": "..." }
 *
 * Do ustalenia pozostaje m.in.:
 *  - czy "type" zostaje, czy skracamy nazwy pol (B1),
 *  - czy rejestracja przyjmuje liste trackerow czy pojedynczy tracker (B2),
 *  - format heartbeatu i odpowiedzi na niego (B3),
 *  - nazwy pol pozycji: "battery" czy "batt" (B4),
 *  - format bledow (B5),
 *  - zachowanie po reconnect (B6),
 *  - czy przy wygasnieciu zamykac polaczenie (B7).
 * =========================================================================
 */

const MESSAGE_TYPES = Object.freeze({
  // klient -> serwer
  REGISTER: 'register',
  HEARTBEAT: 'heartbeat',
  POSITION: 'position',
  // serwer -> klient
  REGISTERED: 'registered',
  PONG: 'pong',
  OPERATION_EXPIRED: 'operation_expired',
  ERROR: 'error',
  CLIENT_POSITION: 'position',
});

const LIMITS = Object.freeze({
  maxOperationLength: 64,
  maxTextLength: 64,
  maxTrackers: 20,
  maxCodeLength: 64,
  maxLabelLength: 32,
});

function fail(code, reason) {
  return { ok: false, code, reason };
}

/** Skraca i czysci tekst opisowy. Pusty tekst = brak wartosci. */
function cleanText(value, maxLength) {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim();
  if (normalized === '') {
    return null;
  }
  return normalized.slice(0, maxLength);
}

/**
 * Rozbiera komunikat przychodzacy od klienta Horyzontu.
 * Nie rzuca wyjatkow - kazdy problem konczy sie obiektem {ok:false}.
 *
 * @param {string} text - surowy tekst z WebSocket
 * @param {object} [options]
 * @param {number} [options.maxBytes=4096]
 * @returns {{ok: true, message: object} | {ok: false, code: string, reason: string}}
 */
function parseClientMessage(text, options = {}) {
  const maxBytes = options.maxBytes ?? 4096;

  if (typeof text !== 'string') {
    return fail('invalid_type', 'komunikat nie jest tekstem');
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return fail('too_large', `komunikat przekracza ${maxBytes} bajtow`);
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return fail('invalid_json', 'komunikat nie jest poprawnym JSON');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail('invalid_message', 'komunikat musi byc obiektem');
  }

  const type = cleanText(parsed.type, LIMITS.maxTextLength);
  if (type === null) {
    return fail('missing_type', 'brak pola "type"');
  }

  switch (type) {
    case MESSAGE_TYPES.REGISTER:
      return parseRegister(parsed);

    case MESSAGE_TYPES.HEARTBEAT:
      return {
        ok: true,
        message: {
          type,
          operation: cleanText(parsed.operation, LIMITS.maxOperationLength),
        },
      };

    case MESSAGE_TYPES.POSITION:
      // TODO PROTOKOL (B): pozycje wysylane przez klienta sa opcjonalne
      // i nie sa jeszcze ustalone. Do tego czasu odrzucamy je jawnie,
      // zamiast zgadywac format.
      return fail('not_implemented', 'wysylanie pozycji przez klienta nie jest jeszcze obslugiwane');

    default:
      return fail('unknown_type', `nieznany typ komunikatu: ${type}`);
  }
}

/** Waliduje komunikat rejestracji operacji. */
function parseRegister(parsed) {
  const operation = cleanText(parsed.operation, LIMITS.maxOperationLength);
  if (operation === null) {
    return fail('invalid_operation', 'brak identyfikatora operacji');
  }

  const group = cleanText(parsed.group, LIMITS.maxTextLength);
  const user = cleanText(parsed.user, LIMITS.maxTextLength);

  let trackers = [];
  if (parsed.trackers !== undefined && parsed.trackers !== null) {
    if (!Array.isArray(parsed.trackers)) {
      return fail('invalid_trackers', 'pole "trackers" musi byc lista');
    }
    if (parsed.trackers.length > LIMITS.maxTrackers) {
      return fail('invalid_trackers', `maksymalnie ${LIMITS.maxTrackers} trackerow w jednym zgloszeniu`);
    }
    for (const item of parsed.trackers) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        return fail('invalid_trackers', 'kazdy tracker musi byc obiektem');
      }
      const code = cleanText(item.code, LIMITS.maxCodeLength);
      const label = cleanText(item.label, LIMITS.maxLabelLength);
      trackers.push({ code, label });
    }
  }

  return {
    ok: true,
    message: { type: MESSAGE_TYPES.REGISTER, operation, group, user, trackers },
  };
}

// ----------------------------------------------------------------------------
// Budowanie odpowiedzi dla klienta
// ----------------------------------------------------------------------------

/** Potwierdzenie rejestracji wraz z aktualna lista trackerow. */
function buildRegistered(payload = {}) {
  return {
    type: MESSAGE_TYPES.REGISTERED,
    operation: payload.operation,
    group: payload.group ?? null,
    user: payload.user ?? null,
    trackers: Array.isArray(payload.trackers) ? payload.trackers : [],
  };
}

/** Odpowiedz na heartbeat - dowod, ze serwer zyje i operacja jest aktywna. */
function buildPong(payload = {}) {
  return {
    type: MESSAGE_TYPES.PONG,
    operation: payload.operation ?? null,
    refreshed: payload.refreshed ?? 0,
  };
}

/** Pozycja GPS przekazywana do klienta. */
function buildPosition(position) {
  return {
    type: MESSAGE_TYPES.POSITION,
    operation: position.operation,
    group: position.group,
    user: position.user,
    tracker: position.tracker,
    label: position.label,
    lat: position.lat,
    lon: position.lon,
    alt: position.alt,
    speed: position.speed,
    bearing: position.bearing,
    battery: position.battery,
    timestamp: position.timestamp,
    receivedAt: position.receivedAt,
    source: position.source,
  };
}

/** Informacja, ze operacja wygasla i trzeba ja zarejestrowac ponownie. */
function buildOperationExpired(payload = {}) {
  return {
    type: MESSAGE_TYPES.OPERATION_EXPIRED,
    operation: payload.operation,
  };
}

/** Ujednolicony komunikat bledu. */
function buildError(payload = {}) {
  return {
    type: MESSAGE_TYPES.ERROR,
    code: payload.code ?? 'error',
    reason: payload.reason ?? 'nieznany blad',
    ...(payload.operation ? { operation: payload.operation } : {}),
  };
}

/** Zamienia obiekt na tekst gotowy do wyslania. */
function serialize(message) {
  return JSON.stringify(message);
}

module.exports = {
  MESSAGE_TYPES,
  LIMITS,
  parseClientMessage,
  buildRegistered,
  buildPong,
  buildPosition,
  buildOperationExpired,
  buildError,
  serialize,
};
