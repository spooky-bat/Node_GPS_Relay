'use strict';

/**
 * hub.js (WebSocket)
 * -------------------
 * Zarzadza polaczeniami z Horyzontem:
 *  - przyjmuje nowe polaczenia i pilnuje limitu ich liczby,
 *  - obsluguje rejestracje operacji przez klienta,
 *  - podlacza polaczenie do operacji, zeby wiedziec, komu wysylac pozycje,
 *  - rozsyła pozycje TYLKO do klientow wlasciwej operacji,
 *  - pilnuje, czy polaczenia jeszcze zyja (ping/pong),
 *  - sprzata po rozlaczeniu.
 *
 * Jedno polaczenie moze obslugiwac wiele operacji jednoczesnie (np. ktos
 * patrzy na dwie akcje naraz). Dlatego kazde polaczenie pamieta liste
 * swoich operacji, a rejestr pamieta, ktore polaczenia naleza do operacji.
 *
 * Ten modul NIE zna formatu JSON - dostaje go z protocol.js.
 */

const { WebSocketServer, WebSocket } = require('ws');

/**
 * @param {object} deps
 * @param {import('node:http').Server} deps.httpServer
 * @param {object} deps.config
 * @param {object} deps.logger
 * @param {object} deps.registry
 * @param {object} deps.protocol
 * @param {object} deps.idCodec
 */
function createHub(deps) {
  const { httpServer, config, logger, registry, protocol, idCodec } = deps;

  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: config.maxWsMessageBytes,
    // Kompresja wylaczona: mniej pracy dla procesora i przewidywalne limity.
    perMessageDeflate: false,
  });

  const setIntervalImpl = deps.setInterval ?? setInterval;
  const clearIntervalImpl = deps.clearInterval ?? clearInterval;

  /** Wysyla komunikat do jednego klienta, jesli polaczenie jest otwarte. */
  function safeSend(socket, message) {
    if (socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      socket.send(protocol.serialize(message));
      return true;
    } catch (error) {
      logger.warn('nie udalo sie wyslac komunikatu', { message: error.message });
      return false;
    }
  }

  function sendError(socket, code, reason) {
    safeSend(socket, protocol.buildError({ code, reason }));
  }

  // --------------------------------------------------------------------------
  // Rejestracja operacji przez klienta
  // --------------------------------------------------------------------------

  /** Wybiera kod trackera: podany przez klienta albo wygenerowany. */
  function pickCode(requestedCode) {
    const normalized = idCodec.normalizeTrackerCode(requestedCode, {
      maxLength: config.trackerCodeMaxLength,
    });
    if (!normalized.ok) {
      return normalized;
    }
    return normalized;
  }

  function handleRegister(socket, message) {
    const result = registry.registerOperation({
      operation: message.operation,
      group: message.group,
      user: message.user,
    });

    if (!result.ok) {
      logger.warn('odrzucona rejestracja operacji', { reason: result.reason });
      sendError(socket, 'operation_rejected', result.reason);
      return;
    }

    const entry = result.entry;
    const problems = [];
    const requested = Array.isArray(message.trackers) ? message.trackers : [];

    // Gdy klient nie podal zadnego trackera, tworzymy jeden domyslny.
    // Dzieki temu telefon moze wysylac pozycje bez zadnej konfiguracji.
    const source = requested.length > 0 ? requested : [{ code: null, label: null }];

    for (const item of source) {
      let code = item.code;

      // Brak kodu = Horyzont prosi o wygenerowanie kodu.
      // Probujemy kilka razy, bo losowy kod moze sie zderzyc z istniejacym.
      if (code === null || code === undefined || code === '') {
        let generated = null;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const candidate = idCodec.generateTrackerCode();
          if (registry.resolveCode(candidate) === null) {
            generated = candidate;
            break;
          }
        }
        if (generated === null) {
          problems.push('nie udalo sie wygenerowac wolnego kodu');
          continue;
        }
        code = generated;
      } else {
        const normalized = pickCode(code);
        if (!normalized.ok) {
          problems.push(`${code}: ${normalized.reason}`);
          continue;
        }
        code = normalized.code;
      }

      const added = registry.addTracker(entry.operation, {
        code,
        label: item.label ?? (requested.length === 0 ? 'To urzadzenie' : null),
      });

      if (!added.ok) {
        problems.push(`${code}: ${added.reason}`);
      }
    }

    registry.attachSocket(socket, entry.operation);
    if (socket.operations) {
      socket.operations.add(entry.operation);
    }

    safeSend(
      socket,
      protocol.buildRegistered({
        operation: entry.operation,
        group: entry.group,
        user: entry.user,
        trackers: registry.listTrackers(entry.operation),
      }),
    );

    logger.info('klient zarejestrowal operacje', {
      operation: entry.operation,
      trackers: entry.trackers.size,
      problems: problems.length,
    });

    for (const problem of problems) {
      sendError(socket, 'tracker_rejected', problem);
    }
  }

  // --------------------------------------------------------------------------
  // Heartbeat z przegladarki
  // --------------------------------------------------------------------------

  function handleHeartbeat(socket, message) {
    const targets = message.operation
      ? [message.operation]
      : Array.from(socket.operations ?? []);

    let refreshed = 0;
    for (const operation of targets) {
      if (registry.touchOperation(operation)) {
        refreshed += 1;
      }
    }

    safeSend(socket, protocol.buildPong({ operation: message.operation ?? null, refreshed }));
  }

  // --------------------------------------------------------------------------
  // Obsluga komunikatow
  // --------------------------------------------------------------------------

  function handleMessage(socket, data, isBinary) {
    if (isBinary) {
      sendError(socket, 'binary_not_supported', 'komunikaty musza byc tekstem w formacie JSON');
      return;
    }

    const text = typeof data === 'string' ? data : data.toString('utf8');
    const parsed = protocol.parseClientMessage(text, { maxBytes: config.maxWsMessageBytes });

    if (!parsed.ok) {
      logger.warn('odrzucony komunikat WebSocket', { code: parsed.code, reason: parsed.reason });
      sendError(socket, parsed.code, parsed.reason);
      if (parsed.code === 'too_large') {
        socket.close(1009, 'komunikat zbyt duzy');
      }
      return;
    }

    switch (parsed.message.type) {
      case protocol.MESSAGE_TYPES.REGISTER:
        handleRegister(socket, parsed.message);
        return;
      case protocol.MESSAGE_TYPES.HEARTBEAT:
        handleHeartbeat(socket, parsed.message);
        return;
      default:
        sendError(socket, 'unknown_type', 'nieobslugiwany typ komunikatu');
    }
  }

  // --------------------------------------------------------------------------
  // Nowe polaczenia
  // --------------------------------------------------------------------------

  wss.on('connection', (socket, request) => {
    // Limit polaczen: chronimy pamiec i procesor.
    if (wss.clients.size > config.maxSockets) {
      logger.warn('odrzucone polaczenie: limit polaczen', { total: wss.clients.size });
      socket.close(1013, 'serwer zajety');
      return;
    }

    // Kontrola zrodla (origin) - opcjonalna. Pusta lista = brak kontroli.
    if (config.allowedOrigins.length > 0) {
      const origin = request.headers.origin;
      if (!origin || !config.allowedOrigins.includes(origin)) {
        logger.warn('odrzucone polaczenie: niedozwolone zrodlo', { origin: origin ?? '(brak)' });
        socket.close(1008, 'niedozwolone zrodlo polaczenia');
        return;
      }
    }

    socket.isAlive = true;
    socket.operations = new Set();

    logger.info('nowe polaczenie WebSocket', { total: wss.clients.size });

    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.on('message', (data, isBinary) => {
      try {
        handleMessage(socket, data, isBinary);
      } catch (error) {
        // Zaden bledny komunikat nie moze zatrzymac serwera.
        logger.error('blad obslugi komunikatu WebSocket', { message: error.message });
        sendError(socket, 'internal_error', 'blad wewnetrzny serwera');
      }
    });

    socket.on('close', () => {
      const removed = registry.detachSocket(socket);
      if (socket.operations) {
        socket.operations.clear();
      }
      logger.info('rozlaczenie klienta', {
        operations: removed,
        total: Math.max(0, wss.clients.size - 1),
      });
    });

    socket.on('error', (error) => {
      logger.warn('blad polaczenia WebSocket', { message: error.message });
    });
  });

  // --------------------------------------------------------------------------
  // Rozsylanie pozycji
  // --------------------------------------------------------------------------

  /**
   * Wysyla pozycje do wszystkich klientow danej operacji.
   * @returns {number} ile polaczen faktycznie dostalo dane
   */
  function broadcast(operation, position) {
    const entry = registry.getOperation(operation);
    if (!entry) {
      return 0;
    }

    const payload = protocol.buildPosition(position);
    let delivered = 0;
    for (const socket of entry.sockets) {
      if (safeSend(socket, payload)) {
        delivered += 1;
      }
    }
    return delivered;
  }

  /** Informuje klientow, ze operacja wygasla (trzeba ja zarejestrowac ponownie). */
  function notifyOperationExpired(entry) {
    const payload = protocol.buildOperationExpired({ operation: entry.operation });
    for (const socket of entry.sockets) {
      safeSend(socket, payload);
      if (socket.operations) {
        socket.operations.delete(entry.operation);
      }
    }
  }

  // --------------------------------------------------------------------------
  // Pilnowanie zywotnosci polaczen
  // --------------------------------------------------------------------------

  const heartbeatTimer = setIntervalImpl(() => {
    for (const socket of wss.clients) {
      if (socket.isAlive === false) {
        // Klient nie odpowiedzial na poprzedni ping - uznajemy go za martwego.
        logger.debug('zamykanie martwego polaczenia');
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      try {
        socket.ping();
      } catch (error) {
        // Ignorujemy - i tak zamkniemy takie polaczenie w kolejnym cyklu.
      }
    }
  }, config.wsHeartbeatIntervalMs);
  if (typeof heartbeatTimer.unref === 'function') {
    heartbeatTimer.unref();
  }

  /** Zamyka hub i wszystkie polaczenia (uzywane przy wylaczaniu serwera). */
  async function close() {
    clearIntervalImpl(heartbeatTimer);
    for (const socket of wss.clients) {
      try {
        socket.close(1001, 'serwer zatrzymany');
      } catch (error) {
        // Polaczenie moglo juz byc zamkniete.
      }
    }
    await new Promise((resolve) => {
      wss.close(() => resolve());
    });
  }

  function stats() {
    return { sockets: wss.clients.size };
  }

  return { broadcast, notifyOperationExpired, close, stats, wss };
}

module.exports = { createHub };
