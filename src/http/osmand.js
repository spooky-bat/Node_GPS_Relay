'use strict';

/**
 * osmand.js (odbiornik HTTP)
 * ---------------------------
 * Przyjmuje pozycje GPS wysylane przez trackery protokolem OsmAnd (zwykle
 * zwyklym zapytaniem GET z parametrami w adresie) i przekazuje je dalej.
 *
 * Kolejnosc dzialania (wazna, bo kazdy krok moze przerwac obsluge):
 *
 *   1. czy to GET i czy sciezka sie zgadza?        -> 404 / 405
 *   2. czy adres nie jest absurdalnie dlugi?       -> 414
 *   3. czy kod trackera jest poprawny?             -> 400
 *   4. czy tracker nie przekracza limitu pakietow? -> 429
 *   5. czy kod nalezy do AKTYWNEJ operacji?        -> 200 "zignorowano"
 *   6. czy dane sa sensowne (wspolrzedne, czas)?   -> 400
 *   7. odswiez termin operacji i wyslij do klientow -> 200
 *
 * Punkt 5 jest celowy: tracker nie moze wiedziec, czy ktos teraz patrzy.
 * Gdy nikt nie obserwuje operacji, serwer odpowiada 200 i po prostu nie
 * przekazuje danych dalej. Dzieki temu tracker nie wchodzi w petle bledow.
 *
 * Ten plik jest jednym z trzech "szwow protokolu" - obok idCodec.js
 * i websocket/protocol.js. Tylko tutaj zmieniamy sciezke i nazwy parametrow.
 */

/**
 * @param {object} deps
 * @param {object} deps.config
 * @param {object} deps.logger
 * @param {object} deps.idCodec
 * @param {object} deps.normalizer
 * @param {object} deps.registry
 * @param {object} deps.rateLimiter
 * @param {object} deps.hub
 */
function createOsmandHandler(deps) {
  const { config, logger, idCodec, normalizer, registry, rateLimiter, hub } = deps;

  /** Wysyla odpowiedz JSON. */
  function sendJson(response, statusCode, body, extraHeaders = {}) {
    const payload = JSON.stringify(body);
    response.writeHead(statusCode, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(payload),
      'cache-control': 'no-store',
      ...extraHeaders,
    });
    response.end(payload);
  }

  /**
   * TODO PROTOKOL (A7): tresc odpowiedzi dla trackera nie jest ustalona.
   * Niektore trackery oczekuja samego "OK", inne ignoruja odpowiedz.
   * Gdyby okazalo sie, ze tracker wymaga innego formatu, zmieniamy TYLKO
   * te dwie funkcje ponizej.
   */
  function sendAccepted(response) {
    sendJson(response, 200, { status: 'ok' });
  }

  function sendIgnored(response, reason) {
    sendJson(response, 200, { status: 'ignored', reason });
  }

  /** Glowna funkcja obslugi zadania. */
  return function handleOsmand(request, response) {
    try {
      // 1. Metoda i sciezka.
      if (request.method !== 'GET') {
        sendJson(response, 405, { status: 'error', reason: 'dozwolona jest tylko metoda GET' });
        return;
      }

      if (typeof request.url !== 'string' || request.url.length > config.maxUrlLength) {
        sendJson(response, 414, { status: 'error', reason: 'adres zadania jest zbyt dlugi' });
        return;
      }

      let url;
      try {
        // Adres jest wzgledny ("/osmand?..."), wiec doklejamy fikcyjny host.
        url = new URL(request.url, 'http://localhost');
      } catch (error) {
        sendJson(response, 400, { status: 'error', reason: 'niepoprawny adres zadania' });
        return;
      }

      if (url.pathname !== config.osmandPath) {
        sendJson(response, 404, { status: 'error', reason: 'nieznana sciezka' });
        return;
      }

      // TODO PROTOKOL (A1): parametry odczytywane po nazwach z OsmAnd.
      // Powtorzone parametry: zostaje ostatnia wartosc.
      const params = Object.fromEntries(url.searchParams.entries());

      // 2. Kod trackera.
      const codeResult = idCodec.normalizeTrackerCode(params.id, {
        maxLength: config.trackerCodeMaxLength,
      });
      if (!codeResult.ok) {
        logger.debug('odrzucony pakiet: zly kod trackera', { reason: codeResult.reason });
        sendJson(response, 400, { status: 'error', reason: codeResult.reason });
        return;
      }
      const code = codeResult.code;

      // 3. Limit pakietow od tego trackera.
      const limitResult = rateLimiter.check(code);
      if (!limitResult.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil(limitResult.retryAfterMs / 1000));
        logger.warn('przekroczony limit pakietow', { tracker: code, retryAfterSeconds });
        sendJson(
          response,
          429,
          { status: 'error', reason: 'zbyt wiele pakietow' },
          { 'retry-after': String(retryAfterSeconds) },
        );
        return;
      }

      // 4. Czy kod nalezy do aktywnej operacji?
      const entry = registry.resolveCode(code);
      if (!entry) {
        // To normalna sytuacja, nie blad: nikt nie obserwuje operacji.
        logger.debug('pakiet zignorowany: brak aktywnej operacji', { tracker: code });
        sendIgnored(response, 'brak aktywnej operacji dla tego kodu');
        return;
      }

      // 5. Normalizacja i walidacja danych.
      const normalized = normalizer.normalizePosition(params, {
        now: Date.now,
        meta: {
          operation: entry.operation,
          group: entry.group,
          user: entry.user,
          tracker: code,
          label: entry.trackers.get(code)?.label ?? null,
        },
        timestampParams: config.protocol.timestampParams,
        limits: {
          maxAgeMs: config.maxPositionAgeMs,
          maxFutureSkewMs: config.maxFutureSkewMs,
        },
      });

      if (!normalized.ok) {
        logger.debug('odrzucony pakiet: niepoprawne dane', {
          tracker: code,
          operation: entry.operation,
          reason: normalized.reason,
        });
        sendJson(response, 400, { status: 'error', reason: normalized.reason });
        return;
      }

      // 6. Pakiet jest poprawny - podtrzymujemy zycie operacji i rozsylamy.
      // Decyzja projektowa A: pakiet z trackera rowniez odswieza TTL.
      registry.touchByCode(code);

      const delivered = hub.broadcast(entry.operation, normalized.position);
      logger.debug('pozycja przekazana', {
        tracker: code,
        operation: entry.operation,
        delivered,
      });

      sendAccepted(response);
    } catch (error) {
      // Zabezpieczenie: zaden pojedynczy pakiet nie moze wysadzic procesu.
      logger.error('blad obslugi zadania HTTP', { message: error.message });
      if (!response.headersSent) {
        sendJson(response, 500, { status: 'error', reason: 'blad wewnetrzny serwera' });
      } else {
        response.end();
      }
    }
  };
}

module.exports = { createOsmandHandler };
