'use strict';

/**
 * logger.js
 * ----------
 * Bardzo prosty logger: wypisuje jedna linie tekstu na standardowe wyjscie,
 * ktore w systemd trafia do dziennika (journalctl).
 *
 * Swiadomie nie uzywamy zadnej biblioteki - logowanie ma byc przewidywalne
 * i czytelne dla czlowieka, a nie maszynowo parsowane.
 *
 * Poziomy (od najbardziej szczegolowego):
 *   debug - informacje techniczne, wlaczane tylko podczas diagnozy,
 *   info  - zdarzenia normalne (start serwera, nowe polaczenie),
 *   warn  - cos poszlo nie tak, ale serwer dziala dalej,
 *   error - blad, ktory moze wymagac reakcji.
 *
 * Wazne: logujemy ZDARZENIA, a nie kazda pozycje GPS. Pozycje pojawiaja sie
 * w logach tylko wtedy, gdy zostana odrzucone (i wtedy widac powod).
 */

const LEVELS = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
});

/** Zamienia dodatkowe pola na czytelny fragment tekstu. */
function formatFields(fields) {
  try {
    return ' ' + JSON.stringify(fields);
  } catch (error) {
    return ' [pola nieczytelne]';
  }
}

/**
 * Tworzy logger.
 * @param {object} options
 * @param {string} [options.level='info'] - minimalny poziom logowania
 * @param {object} [options.stream=process.stdout] - miejsce zapisu
 * @param {() => Date} [options.now] - zrodlo czasu (do testow)
 */
function createLogger(options = {}) {
  const level = options.level ?? 'info';
  const stream = options.stream ?? process.stdout;
  const now = options.now ?? (() => new Date());
  const threshold = LEVELS[level] ?? LEVELS.info;

  function write(levelName, message, fields) {
    if (LEVELS[levelName] < threshold) {
      return;
    }
    const time = now().toISOString();
    let line = `${time} ${levelName.toUpperCase().padEnd(5)} ${message}`;
    if (fields && Object.keys(fields).length > 0) {
      line += formatFields(fields);
    }
    stream.write(line + '\n');
  }

  return {
    level,
    debug: (message, fields) => write('debug', message, fields),
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
  };
}

module.exports = { createLogger, LEVELS };
