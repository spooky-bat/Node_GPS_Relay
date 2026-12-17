'use strict';

/**
 * rateLimiter.js
 * ---------------
 * Chroni serwer przed zalaniem pakietami z jednego trackera.
 *
 * Jak dziala (prosto, bez matematyki):
 *  - kazdy tracker ma swoj licznik;
 *  - licznik liczy pakiety w oknie czasowym (domyslnie 1 minuta);
 *  - po przekroczeniu limitu kolejne pakiety sa odrzucane do konca okna;
 *  - gdy okno sie konczy, licznik startuje od zera.
 *
 * To tak zwane "okno stale". Wada: krotki pakiet na granicy dwoch okien
 * moze przepuscic do dwoch limitow. Zaleta: minimalna pamiec i zero
 * skomplikowanej logiki. Dla naszego zastosowania to w zupelnosci wystarcza.
 *
 * Wygasle liczniki sa usuwane, zeby pamiec nie rosla w nieskonczonosc.
 */

/**
 * @param {object} [options]
 * @param {number} [options.limit=60] - ile pakietow wolno w oknie
 * @param {number} [options.windowMs=60000] - dlugosc okna w milisekundach
 * @param {() => number} [options.now] - zrodlo czasu (do testow)
 * @param {number} [options.maxKeys=10000] - bezpiecznik pamieci
 */
function createRateLimiter(options = {}) {
  const limit = options.limit ?? 60;
  const windowMs = options.windowMs ?? 60000;
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? 10000;

  // klucz (kod trackera) -> { count, windowStart }
  const buckets = new Map();
  let checksSinceSweep = 0;

  /** Usuwa liczniki, ktorych okno juz minelo. */
  function sweep() {
    const current = now();
    for (const [key, bucket] of buckets) {
      if (current - bucket.windowStart >= windowMs) {
        buckets.delete(key);
      }
    }
    checksSinceSweep = 0;
    return buckets.size;
  }

  /**
   * Sprawdza, czy wolno przyjac pakiet od danego trackera.
   * @param {string} key - kod trackera
   * @returns {{allowed: boolean, remaining: number, retryAfterMs: number}}
   */
  function check(key) {
    const current = now();

    // Sprzatanie co 256 sprawdzen - tanie, a wystarczajaco czeste.
    checksSinceSweep += 1;
    if (checksSinceSweep >= 256) {
      sweep();
    }

    let bucket = buckets.get(key);
    if (!bucket || current - bucket.windowStart >= windowMs) {
      // Nowe okno dla tego trackera. Najpierw sprawdzamy bezpiecznik pamieci,
      // zeby liczba kluczy nie rosla ponad ustalony limit.
      if (!bucket && buckets.size >= maxKeys) {
        sweep();
        if (buckets.size >= maxKeys) {
          return { allowed: false, remaining: 0, retryAfterMs: windowMs };
        }
      }
      bucket = { count: 0, windowStart: current };
      buckets.set(key, bucket);
    }

    if (bucket.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: bucket.windowStart + windowMs - current,
      };
    }

    bucket.count += 1;

    return {
      allowed: true,
      remaining: limit - bucket.count,
      retryAfterMs: 0,
    };
  }

  /** Podsumowanie dla logow. */
  function stats() {
    return { trackedKeys: buckets.size, limit, windowMs };
  }

  return { check, sweep, stats };
}

module.exports = { createRateLimiter };
