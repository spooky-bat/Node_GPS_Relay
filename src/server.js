'use strict';

/**
 * server.js
 * ----------
 * Punkt startowy serwera i JEDYNE miejsce, w ktorym moduly sa ze soba
 * polaczone. Kazdy modul dziala samodzielnie - tutaj tylko podajemy im
 * siebie nawzajem (tzw. "skladanie z klockow").
 *
 * Kolejnosc skladania:
 *   konfiguracja -> logger -> rejestr -> limiter -> serwer HTTP -> hub WebSocket
 *
 * Serwer HTTP i WebSocket dziela JEDEN port. To upraszcza konfiguracje
 * Caddy (jeden adres do przekierowania) i nie zmienia niczego dla klientow.
 *
 * Plik mozna uruchomic bezposrednio ("node src/server.js"), a funkcje
 * createRelay() mozna wywolac z testow na wybranym porcie.
 */

const http = require('node:http');

const { loadConfig } = require('./config');
const { createLogger } = require('./utils/logger');
const { normalizeTrackerCode, generateTrackerCode } = require('./core/idCodec');
const normalizer = require('./core/normalizer');
const { createRegistry } = require('./core/registry');
const { createRateLimiter } = require('./core/rateLimiter');
const { createOsmandHandler } = require('./http/osmand');
const protocol = require('./websocket/protocol');
const { createHub } = require('./websocket/hub');

/**
 * Sklada kompletny serwer.
 *
 * @param {object} options
 * @param {object} options.config - wynik loadConfig()
 * @param {object} [options.logger] - wlasny logger (np. cichy w testach)
 * @param {() => number} [options.now] - zrodlo czasu (do testow TTL)
 */
function createRelay(options = {}) {
  const config = options.config ?? loadConfig();
  const now = options.now ?? Date.now;
  const logger = options.logger ?? createLogger({ level: config.logLevel });

  // 1. Rejestr operacji - pamiec krotkotrwala serwera.
  const registry = createRegistry({
    ttlMs: config.operationTtlMs,
    sweepIntervalMs: config.registrySweepMs,
    maxOperations: config.maxOperations,
    maxTrackersPerOperation: config.maxTrackersPerOperation,
    maxLabelLength: config.trackerLabelMaxLength,
    now,
    logger,
  });

  // 2. Limiter pakietow od trackerow.
  const rateLimiter = createRateLimiter({
    limit: config.rateLimitMax,
    windowMs: config.rateLimitWindowMs,
    now,
  });

  // 3. Serwer HTTP (na razie bez obslugi zadan - dodamy ja nizej).
  const httpServer = http.createServer();

  // 4. Hub WebSocket podpiety pod ten sam serwer HTTP.
  const hub = createHub({
    httpServer,
    config,
    logger,
    registry,
    protocol,
    idCodec: { normalizeTrackerCode, generateTrackerCode },
  });

  // Gdy operacja wygasnie, klienci dowiaduja sie o tym i moga ja odnowic.
  registry.setExpireHandler((entry) => {
    hub.notifyOperationExpired(entry);
    logger.info('operacja wygasla', { operation: entry.operation });
  });

  // 5. Odbiornik pozycji od trackerow.
  const handleOsmand = createOsmandHandler({
    config,
    logger,
    idCodec: { normalizeTrackerCode, generateTrackerCode },
    normalizer,
    registry,
    rateLimiter,
    hub,
  });

  httpServer.on('request', (request, response) => {
    handleOsmand(request, response);
  });

  registry.start();

  /** Uruchamia nasluchiwanie. Zwraca faktyczny numer portu. */
  function start() {
    return new Promise((resolve, reject) => {
      const onError = (error) => {
        reject(error);
      };
      httpServer.once('error', onError);
      httpServer.listen(config.port, config.host, () => {
        httpServer.removeListener('error', onError);
        const address = httpServer.address();
        const port = address && typeof address === 'object' ? address.port : config.port;
        logger.info('serwer uruchomiony', {
          host: config.host,
          port,
          osmandPath: config.osmandPath,
          ttlMs: config.operationTtlMs,
        });
        resolve(port);
      });
    });
  }

  /** Zatrzymuje serwer: hub, HTTP, sprzatanie rejestru. */
  async function stop() {
    registry.stop();
    await hub.close();
    await new Promise((resolve) => {
      httpServer.close(() => resolve());
      // Zamykamy tez polaczenia, ktore jeszcze czekaja (keep-alive).
      if (typeof httpServer.closeAllConnections === 'function') {
        httpServer.closeAllConnections();
      }
    });
    logger.info('serwer zatrzymany');
  }

  return { config, logger, registry, rateLimiter, hub, httpServer, start, stop };
}

// ----------------------------------------------------------------------------
// Uruchomienie bezposrednie (produkcja: systemd wywoluje "node src/server.js")
// ----------------------------------------------------------------------------

if (require.main === module) {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    // Bledna konfiguracja = czytelny komunikat i wyjscie, bez "cichych" domyslnych.
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }

  const relay = createRelay({ config });

  relay.start().catch((error) => {
    relay.logger.error('nie udalo sie uruchomic serwera', { message: error.message });
    process.exit(1);
  });

  // Eleganckie zatrzymanie: systemd wysyla SIGTERM przy restarcie/zatrzymaniu.
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    relay.logger.info('otrzymano sygnal zatrzymania', { signal });
    try {
      await relay.stop();
      process.exit(0);
    } catch (error) {
      relay.logger.error('blad podczas zatrzymywania', { message: error.message });
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Ostatnia linia obrony: logujemy nieoczekiwany blad, ale nie konczymy
  // procesu bez powodu - pojedyncze zadanie nie moze zabic serwera.
  process.on('uncaughtException', (error) => {
    relay.logger.error('nieoczekiwany blad', { message: error.message });
  });
  process.on('unhandledRejection', (reason) => {
    relay.logger.error('nieobsluzone odrzucenie obietnicy', { message: String(reason) });
  });
}

module.exports = { createRelay };
