'use strict';

/**
 * idCodec.js
 * -----------
 * Odpowiada za JEDNA rzecz: zamiane surowego identyfikatora przeslanego przez
 * tracker na czysty, bezpieczny "kod trackera".
 *
 * Dlaczego osobny modul: kod trackera jest jedynym elementem, ktory laczy
 * tracker z operacja w Horyzoncie. Gdyby walidacja byla rozrzucona po
 * kilku plikach, kazda zmiana protokolu wymagalaby poprawiania w kilku
 * miejscach. Tutaj jest wszystko: format, dlugosc, znaki.
 *
 * Ustalenia projektowe:
 *  - tracker wysyla taki kod, jaki ma (np. wlasne ID urzadzenia Teltonika),
 *    serwer niczego nie wymysla na sile;
 *  - Horyzont moze poprosic o wygenerowanie kodu (wygodny przycisk
 *    "dodaj tracker"), ale to tylko udogodnienie, nie regula;
 *  - kod jest porownywany bez wzgledu na wielkosc liter, wiec "ABC" i "abc"
 *    to ten sam tracker.
 */

const { randomInt } = require('node:crypto');

// Dozwolone znaki: male litery, cyfry oraz . _ : -
// Nie dopuszczamy spacji, ukosnikow ani znakow specjalnych, bo kod trafia
// do adresu URL i do pamieci serwera.
const CODE_PATTERN = /^[a-z0-9][a-z0-9._:-]*$/;

// Alfabet bez znakow, ktore latwo pomylic przy przepisywaniu recznym
// (brak 0/o, 1/l/i oraz brak wielkich liter).
const GENERATED_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/**
 * Sprawdza i normalizuje kod trackera.
 * @param {unknown} raw - to, co przyszlo z trackera (parametr "id")
 * @param {object} [options]
 * @param {number} [options.maxLength=64]
 * @returns {{ok: true, code: string} | {ok: false, reason: string}}
 */
function normalizeTrackerCode(raw, options = {}) {
  const maxLength = options.maxLength ?? 64;

  if (typeof raw !== 'string') {
    return { ok: false, reason: 'brak kodu trackera' };
  }

  const trimmed = raw.trim();
  if (trimmed === '') {
    return { ok: false, reason: 'pusty kod trackera' };
  }

  if (trimmed.length > maxLength) {
    return { ok: false, reason: `kod trackera dluzszy niz ${maxLength} znakow` };
  }

  const code = trimmed.toLowerCase();
  if (!CODE_PATTERN.test(code)) {
    return { ok: false, reason: 'kod trackera zawiera niedozwolone znaki' };
  }

  return { ok: true, code };
}

/**
 * Generuje losowy kod trackera. Uzywane tylko wtedy, gdy klient Horyzontu
 * nie podal wlasnego kodu (np. telefon konfiguruje sie automatycznie).
 *
 * @param {object} [options]
 * @param {number} [options.length=6]
 * @returns {string}
 */
function generateTrackerCode(options = {}) {
  const length = options.length ?? 6;
  let code = '';
  for (let index = 0; index < length; index += 1) {
    code += GENERATED_ALPHABET[randomInt(GENERATED_ALPHABET.length)];
  }
  return code;
}

module.exports = {
  normalizeTrackerCode,
  generateTrackerCode,
  CODE_PATTERN,
  GENERATED_ALPHABET,
};
