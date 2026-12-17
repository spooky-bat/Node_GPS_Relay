'use strict';

/**
 * Testy integracyjne - uruchamiaja PRAWDZIWY serwer (HTTP + WebSocket)
 * na wolnym porcie i sprawdzaja cala sciezke danych:
 *
 *   tracker (HTTP) -> serwer -> klient (WebSocket)
 *
 * Kazdy test korzysta z wlasnej instancji serwera z wlasna konfiguracja,
 * wiec testy nie przeszkadzaja sobie nawzajem.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');

const { loadConfig } = require('../../src/config');
const { createRelay } = require('../../src/server');
const { createLogger } = require('../../src/utils/logger');

/** Logger, ktory nic nie wypisuje - zeby testy byly czytelne. */
function silentLogger() {
  return createLogger({ level: 'error', stream: { write() {} } });
}

/** Uruchamia serwer na losowym porcie i zwraca adresy do testow. */
async function startRelay(overrides = {}) {
  const config = loadConfig({
    LOG_LEVEL: 'error',
    HOST: '127.0.0.1',
    PORT: '0',
    OSMAND_PATH: '/osmand',
    ...overrides,
  });
  const relay = createRelay({ config, logger: silentLogger() });
  const port = await relay.start();
  return {
    relay,
    config,
    port,
    httpBase: `http://127.0.0.1:${port}`,
    wsBase: `ws://127.0.0.1:${port}`,
  };
}

/** Otwiera polaczenie WebSocket i czeka, az bedzie gotowe. */
async function openSocket(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return socket;
}

/** Czeka na nastepny komunikat z serwera i zwraca go jako obiekt. */
function waitForMessage(socket, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.removeListener('message', onMessage);
      reject(new Error('nie otrzymano komunikatu z serwera'));
    }, timeoutMs);

    function onMessage(data) {
      clearTimeout(timer);
      resolve(JSON.parse(data.toString()));
    }

    socket.once('message', onMessage);
  });
}

/** Rejestruje operacje i zwraca odpowiedz serwera. */
async function register(socket, payload) {
  const reply = waitForMessage(socket);
  socket.send(JSON.stringify({ type: 'register', ...payload }));
  return reply;
}

/** Buduje adres pakietu pozycji. */
function positionUrl(httpBase, params) {
  const query = new URLSearchParams(params).toString();
  return `${httpBase}/osmand?${query}`;
}

test('rejestracja operacji i przekazanie pozycji do wlasciwego klienta', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  t.after(() => socket.close());

  const registered = await register(socket, {
    operation: 'transport-1',
    group: 'logistyka',
    user: 'wojtek',
    trackers: [{ code: 'kontener-04', label: 'Kontener 04' }],
  });

  assert.equal(registered.type, 'registered');
  assert.equal(registered.operation, 'transport-1');
  assert.deepEqual(registered.trackers, [{ code: 'kontener-04', label: 'Kontener 04' }]);

  const positionPromise = waitForMessage(socket);
  const time = Math.floor(Date.now() / 1000);
  const response = await fetch(
    positionUrl(ctx.httpBase, {
      id: 'kontener-04',
      lat: '52.2297',
      lon: '21.0122',
      alt: '110',
      speed: '12.5',
      bearing: '90',
      batt: '80',
      time: String(time),
    }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });

  const position = await positionPromise;
  assert.equal(position.type, 'position');
  assert.equal(position.operation, 'transport-1');
  assert.equal(position.group, 'logistyka');
  assert.equal(position.user, 'wojtek');
  assert.equal(position.tracker, 'kontener-04');
  assert.equal(position.label, 'Kontener 04');
  assert.equal(position.lat, 52.2297);
  assert.equal(position.lon, 21.0122);
  assert.equal(position.battery, 80);
  assert.equal(position.source, 'osmand');
});

test('serwer generuje kod, gdy klient go nie poda (telefon)', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  t.after(() => socket.close());

  const registered = await register(socket, { operation: 'op-telefon' });
  assert.equal(registered.trackers.length, 1);

  const code = registered.trackers[0].code;
  assert.match(code, /^[a-z0-9]{6}$/);
  assert.equal(registered.trackers[0].label, 'To urzadzenie');

  const positionPromise = waitForMessage(socket);
  const response = await fetch(
    positionUrl(ctx.httpBase, {
      id: code,
      lat: '50.06',
      lon: '19.94',
      time: String(Math.floor(Date.now() / 1000)),
    }),
  );
  assert.equal(response.status, 200);

  const position = await positionPromise;
  assert.equal(position.tracker, code);
  assert.equal(position.lat, 50.06);
});

test('pozycja trafia tylko do klienta wlasciwej operacji', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const socketA = await openSocket(ctx.wsBase);
  const socketB = await openSocket(ctx.wsBase);
  t.after(() => {
    socketA.close();
    socketB.close();
  });

  await register(socketA, { operation: 'op-A', trackers: [{ code: 'tracker-a' }] });
  await register(socketB, { operation: 'op-B', trackers: [{ code: 'tracker-b' }] });

  const receivedByB = [];
  socketB.on('message', (data) => receivedByB.push(JSON.parse(data.toString())));

  const positionPromise = waitForMessage(socketA);
  await fetch(
    positionUrl(ctx.httpBase, {
      id: 'tracker-a',
      lat: '51.1',
      lon: '17.03',
      time: String(Math.floor(Date.now() / 1000)),
    }),
  );

  const position = await positionPromise;
  assert.equal(position.operation, 'op-A');

  // Dajemy serwerowi chwile na ewentualne (bledne) rozeslanie.
  await delay(100);
  assert.equal(receivedByB.length, 0);
});

test('pakiet dla niezarejestrowanej operacji jest ignorowany z odpowiedzia 200', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const response = await fetch(
    positionUrl(ctx.httpBase, {
      id: 'nieznany-tracker',
      lat: '52.1',
      lon: '21.1',
      time: String(Math.floor(Date.now() / 1000)),
    }),
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'ignored');
});

test('niepoprawne wspolrzedne sa odrzucane z odpowiedzia 400', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  t.after(() => socket.close());
  await register(socket, { operation: 'op-1', trackers: [{ code: 'a1' }] });

  const response = await fetch(
    positionUrl(ctx.httpBase, {
      id: 'a1',
      lat: '999',
      lon: '21',
      time: String(Math.floor(Date.now() / 1000)),
    }),
  );

  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.status, 'error');
});

test('przekroczenie limitu pakietow daje odpowiedz 429', async (t) => {
  const ctx = await startRelay({ RATE_LIMIT_MAX: '2' });
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  t.after(() => socket.close());
  await register(socket, { operation: 'op-1', trackers: [{ code: 'a1' }] });

  const time = String(Math.floor(Date.now() / 1000));
  const url = positionUrl(ctx.httpBase, { id: 'a1', lat: '52.1', lon: '21.1', time });

  assert.equal((await fetch(url)).status, 200);
  assert.equal((await fetch(url)).status, 200);

  const blocked = await fetch(url);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
});

test('nieznana sciezka daje odpowiedz 404', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const response = await fetch(`${ctx.httpBase}/inna-sciezka?id=a1`);
  assert.equal(response.status, 404);
});

test('wygasniecie operacji jest zglaszane klientowi, a pakiety przestaja byc przyjmowane', async (t) => {
  const ctx = await startRelay({ OPERATION_TTL_MS: '1000', REGISTRY_SWEEP_MS: '20' });
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  t.after(() => socket.close());

  await register(socket, { operation: 'op-krotka', trackers: [{ code: 'a1' }] });

  const expiredMessage = await waitForMessage(socket, 5000);
  assert.equal(expiredMessage.type, 'operation_expired');
  assert.equal(expiredMessage.operation, 'op-krotka');

  const response = await fetch(
    positionUrl(ctx.httpBase, {
      id: 'a1',
      lat: '52.1',
      lon: '21.1',
      time: String(Math.floor(Date.now() / 1000)),
    }),
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'ignored');
});

test('rozłączenie klienta jest sprzatane w rejestrze', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  await register(socket, { operation: 'op-1', trackers: [{ code: 'a1' }] });
  assert.equal(ctx.relay.registry.stats().sockets, 1);

  socket.close();
  await delay(200);
  assert.equal(ctx.relay.registry.stats().sockets, 0);
});

test('heartbeat podtrzymuje operacje przy zyciu', async (t) => {
  const ctx = await startRelay({ OPERATION_TTL_MS: '1000', REGISTRY_SWEEP_MS: '20' });
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  t.after(() => socket.close());
  await register(socket, { operation: 'op-dluga', trackers: [{ code: 'a1' }] });

  // Trzy heartbeaty co ~400 ms - operacja powinna przezyc 1,2 s.
  for (let index = 0; index < 3; index += 1) {
    await delay(400);
    const reply = waitForMessage(socket);
    socket.send(JSON.stringify({ type: 'heartbeat', operation: 'op-dluga' }));
    const pong = await reply;
    assert.equal(pong.type, 'pong');
    assert.equal(pong.refreshed, 1);
  }

  const response = await fetch(
    positionUrl(ctx.httpBase, {
      id: 'a1',
      lat: '52.1',
      lon: '21.1',
      time: String(Math.floor(Date.now() / 1000)),
    }),
  );
  assert.equal((await response.json()).status, 'ok');
});

test('zbyt duzy komunikat WebSocket zamyka polaczenie, ale serwer dziala dalej', async (t) => {
  const ctx = await startRelay({ MAX_WS_MESSAGE_BYTES: '512' });
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  const closed = new Promise((resolve) => {
    socket.once('close', (code) => resolve(code));
  });

  socket.send(JSON.stringify({ type: 'heartbeat', operation: 'x'.repeat(2000) }));
  const code = await closed;
  assert.equal(code, 1009);

  // Serwer nadal odpowiada na zwykle zadania HTTP.
  const response = await fetch(`${ctx.httpBase}/osmand?id=a1&lat=52&lon=21&time=1`);
  assert.equal(response.status, 200);
});

test('zly komunikat JSON nie zamyka polaczenia', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  t.after(() => socket.close());

  const errorPromise = waitForMessage(socket);
  socket.send('{ to nie jest json');
  const error = await errorPromise;
  assert.equal(error.type, 'error');
  assert.equal(error.code, 'invalid_json');

  // Polaczenie nadal dziala - mozna sie zarejestrowac.
  const registered = await register(socket, { operation: 'op-po-bledzie' });
  assert.equal(registered.type, 'registered');
});

test('kilka trackerow w jednej operacji - kazdy z wlasna nazwa', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  t.after(() => socket.close());

  const registered = await register(socket, {
    operation: 'transport-123',
    trackers: [
      { code: 'kontener-04', label: 'Kontener 04' },
      { code: 'pojazd-07', label: 'Pojazd 07' },
    ],
  });
  assert.equal(registered.trackers.length, 2);

  const firstPromise = waitForMessage(socket);
  await fetch(
    positionUrl(ctx.httpBase, {
      id: 'kontener-04',
      lat: '52.1',
      lon: '21.1',
      time: String(Math.floor(Date.now() / 1000)),
    }),
  );
  const first = await firstPromise;
  assert.equal(first.tracker, 'kontener-04');
  assert.equal(first.label, 'Kontener 04');

  const secondPromise = waitForMessage(socket);
  await fetch(
    positionUrl(ctx.httpBase, {
      id: 'pojazd-07',
      lat: '52.2',
      lon: '21.2',
      time: String(Math.floor(Date.now() / 1000)),
    }),
  );
  const second = await secondPromise;
  assert.equal(second.tracker, 'pojazd-07');
  assert.equal(second.label, 'Pojazd 07');
});

test('jawnie pusty kod trackera (tak wysyla strona testowa) tez jest generowany', async (t) => {
  const ctx = await startRelay();
  t.after(() => ctx.relay.stop());

  const socket = await openSocket(ctx.wsBase);
  t.after(() => socket.close());

  // Dokladnie taki komunikat wysyla test-client/index.html: kod = null.
  const registered = await register(socket, {
    operation: 'op-strona-testowa',
    group: 'test',
    user: 'ja',
    trackers: [{ code: null, label: 'Moj telefon' }],
  });

  assert.equal(registered.type, 'registered');
  assert.equal(registered.trackers.length, 1);
  assert.match(registered.trackers[0].code, /^[a-z0-9]{6}$/);
  assert.equal(registered.trackers[0].label, 'Moj telefon');
});
