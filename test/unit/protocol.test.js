'use strict';

/**
 * Testy protokolu WebSocket - sprawdzaja, czy serwer rozumie poprawne
 * komunikaty i czy bezpiecznie odrzuca smieci (zly JSON, nieznany typ,
 * za duzy komunikat). Nie sprawdzaja samego polaczenia - od tego sa testy
 * integracyjne.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const protocol = require('../../src/websocket/protocol');

test('poprawna rejestracja operacji z trackerami', () => {
  const parsed = protocol.parseClientMessage(
    JSON.stringify({
      type: 'register',
      operation: ' transport-123 ',
      group: 'logistyka',
      user: 'wojtek',
      trackers: [{ code: 'kontener-04', label: 'Kontener 04' }],
    }),
  );

  assert.equal(parsed.ok, true);
  assert.equal(parsed.message.type, 'register');
  assert.equal(parsed.message.operation, 'transport-123');
  assert.equal(parsed.message.group, 'logistyka');
  assert.deepEqual(parsed.message.trackers, [{ code: 'kontener-04', label: 'Kontener 04' }]);
});

test('rejestracja bez listy trackerow jest poprawna', () => {
  const parsed = protocol.parseClientMessage(JSON.stringify({ type: 'register', operation: 'op-1' }));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.message.trackers, []);
  assert.equal(parsed.message.group, null);
  assert.equal(parsed.message.user, null);
});

test('rejestracja bez operacji jest odrzucana', () => {
  const parsed = protocol.parseClientMessage(JSON.stringify({ type: 'register' }));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'invalid_operation');
});

test('trackery musza byc lista', () => {
  const parsed = protocol.parseClientMessage(
    JSON.stringify({ type: 'register', operation: 'op-1', trackers: 'kontener-04' }),
  );
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'invalid_trackers');
});

test('heartbeat jest przyjmowany, operacja opcjonalna', () => {
  const parsed = protocol.parseClientMessage(JSON.stringify({ type: 'heartbeat' }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.message.operation, null);

  const withOperation = protocol.parseClientMessage(
    JSON.stringify({ type: 'heartbeat', operation: 'op-1' }),
  );
  assert.equal(withOperation.ok, true);
  assert.equal(withOperation.message.operation, 'op-1');
});

test('pozycja od klienta jest jawnie nieobslugiwana (do czasu ustalenia protokolu)', () => {
  const parsed = protocol.parseClientMessage(JSON.stringify({ type: 'position', lat: 52, lon: 21 }));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'not_implemented');
});

test('zly JSON jest odrzucany', () => {
  const parsed = protocol.parseClientMessage('{to nie jest json');
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'invalid_json');
});

test('brak pola type jest odrzucany', () => {
  const parsed = protocol.parseClientMessage(JSON.stringify({ operation: 'op-1' }));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'missing_type');
});

test('nieznany typ jest odrzucany', () => {
  const parsed = protocol.parseClientMessage(JSON.stringify({ type: 'cos_nowego' }));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'unknown_type');
});

test('tablica zamiast obiektu jest odrzucana', () => {
  const parsed = protocol.parseClientMessage(JSON.stringify([{ type: 'register' }]));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'invalid_message');
});

test('komunikat za duzy jest odrzucany bez parsowania', () => {
  const big = JSON.stringify({ type: 'heartbeat', operation: 'x'.repeat(1000) });
  const parsed = protocol.parseClientMessage(big, { maxBytes: 100 });
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, 'too_large');
});

test('potwierdzenie rejestracji ma oczekiwany format', () => {
  const message = protocol.buildRegistered({
    operation: 'op-1',
    group: 'g',
    user: 'u',
    trackers: [{ code: 'a1', label: 'Tracker 1' }],
  });
  assert.equal(message.type, 'registered');
  assert.equal(message.operation, 'op-1');
  assert.deepEqual(message.trackers, [{ code: 'a1', label: 'Tracker 1' }]);
});

test('komunikat pozycji zawiera wszystkie pola modelu', () => {
  const message = protocol.buildPosition({
    operation: 'op-1',
    group: 'g',
    user: 'u',
    tracker: 'a1',
    label: 'Tracker 1',
    lat: 52.1,
    lon: 21.1,
    alt: 100,
    speed: 12,
    bearing: 90,
    battery: 80,
    timestamp: '2026-12-08T12:00:00.000Z',
    receivedAt: '2026-12-08T12:00:01.000Z',
    source: 'osmand',
  });

  assert.equal(message.type, 'position');
  assert.equal(message.tracker, 'a1');
  assert.equal(message.lat, 52.1);
  assert.equal(message.battery, 80);
  assert.equal(message.source, 'osmand');
});

test('komunikat bledu i wygasniecia maja oczekiwany format', () => {
  const error = protocol.buildError({ code: 'invalid_json', reason: 'zly json' });
  assert.equal(error.type, 'error');
  assert.equal(error.code, 'invalid_json');

  const expired = protocol.buildOperationExpired({ operation: 'op-1' });
  assert.equal(expired.type, 'operation_expired');
  assert.equal(expired.operation, 'op-1');
});

test('serializacja zwraca poprawny JSON', () => {
  const text = protocol.serialize({ type: 'pong' });
  assert.equal(typeof text, 'string');
  assert.deepEqual(JSON.parse(text), { type: 'pong' });
});
