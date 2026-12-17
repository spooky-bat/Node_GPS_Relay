'use strict';

/**
 * Testy normalizatora - najwazniejszy zestaw testow w projekcie.
 * Sprawdzaja, czy dobre dane sa poprawnie przeksztalcane, a zle odrzucane
 * z czytelnym powodem.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { normalizePosition, parseTimestamp, toNumber } = require('../../src/core/normalizer');

// Staly "czas teraz" - dzieki temu testy sa powtarzalne.
const NOW = new Date('2026-12-08T12:00:00.000Z').getTime();
const NOW_SECONDS = Math.floor(NOW / 1000);
const now = () => NOW;

function normalize(params, meta = { tracker: 'kontener-04' }) {
  return normalizePosition(params, {
    now,
    meta: { operation: 'transport-1', group: 'logistyka', user: 'wojtek', ...meta },
  });
}

test('poprawne dane tworza pelny model pozycji', () => {
  const result = normalize({
    id: 'kontener-04',
    lat: '52.2297',
    lon: '21.0122',
    alt: '110',
    speed: '12.5',
    bearing: '90',
    batt: '80',
    time: String(NOW_SECONDS),
  });

  assert.equal(result.ok, true);
  const position = result.position;
  assert.equal(position.operation, 'transport-1');
  assert.equal(position.group, 'logistyka');
  assert.equal(position.user, 'wojtek');
  assert.equal(position.tracker, 'kontener-04');
  assert.equal(position.lat, 52.2297);
  assert.equal(position.lon, 21.0122);
  assert.equal(position.alt, 110);
  assert.equal(position.speed, 12.5);
  assert.equal(position.bearing, 90);
  assert.equal(position.battery, 80);
  assert.equal(position.timestamp, '2026-12-08T12:00:00.000Z');
  assert.equal(position.receivedAt, '2026-12-08T12:00:00.000Z');
  assert.equal(position.source, 'osmand');
});

test('znacznik czasu w sekundach jest przeliczany na milisekundy', () => {
  const result = parseTimestamp(NOW_SECONDS, NOW, { maxAgeMs: 86400000, maxFutureSkewMs: 300000 });
  assert.equal(result.ok, true);
  assert.equal(result.value, NOW);
});

test('znacznik czasu w milisekundach jest przyjmowany bez zmian', () => {
  const result = parseTimestamp(NOW, NOW, { maxAgeMs: 86400000, maxFutureSkewMs: 300000 });
  assert.equal(result.ok, true);
  assert.equal(result.value, NOW);
});

test('znacznik czasu z przyszlosci jest odrzucany', () => {
  const result = parseTimestamp(NOW + 600000, NOW, { maxAgeMs: 86400000, maxFutureSkewMs: 300000 });
  assert.equal(result.ok, false);
  assert.match(result.reason, /przyszlosci/);
});

test('znacznik czasu zbyt stary jest odrzucany', () => {
  const result = parseTimestamp(NOW - 2 * 86400000, NOW, { maxAgeMs: 86400000, maxFutureSkewMs: 300000 });
  assert.equal(result.ok, false);
  assert.match(result.reason, /stary/);
});

test('brak wspolrzednych jest odrzucany', () => {
  assert.equal(normalize({ lon: '21', time: String(NOW_SECONDS) }).ok, false);
  assert.equal(normalize({ lat: '52', time: String(NOW_SECONDS) }).ok, false);
});

test('niepoprawne wspolrzedne tekstowe sa odrzucane', () => {
  const result = normalize({ lat: 'piec', lon: '21', time: String(NOW_SECONDS) });
  assert.equal(result.ok, false);
  assert.match(result.reason, /wspolrzedne/);
});

test('wspolrzedne poza zakresem sa odrzucane', () => {
  assert.equal(normalize({ lat: '91', lon: '21', time: String(NOW_SECONDS) }).ok, false);
  assert.equal(normalize({ lat: '-91', lon: '21', time: String(NOW_SECONDS) }).ok, false);
  assert.equal(normalize({ lat: '52', lon: '181', time: String(NOW_SECONDS) }).ok, false);
  assert.equal(normalize({ lat: '52', lon: '-181', time: String(NOW_SECONDS) }).ok, false);
});

test('wspolrzedne 0,0 sa odrzucane jako brak pozycji', () => {
  const result = normalize({ lat: '0', lon: '0', time: String(NOW_SECONDS) });
  assert.equal(result.ok, false);
  assert.match(result.reason, /0,0/);
});

test('wysokosc poza zakresem jest odrzucana', () => {
  assert.equal(normalize({ lat: '52', lon: '21', alt: '20000', time: String(NOW_SECONDS) }).ok, false);
});

test('predkosc ujemna jest odrzucana', () => {
  assert.equal(normalize({ lat: '52', lon: '21', speed: '-1', time: String(NOW_SECONDS) }).ok, false);
});

test('kierunek 360 stopni jest zamieniany na 0', () => {
  const result = normalize({ lat: '52', lon: '21', bearing: '360', time: String(NOW_SECONDS) });
  assert.equal(result.ok, true);
  assert.equal(result.position.bearing, 0);
});

test('bateria powyzej 100 jest odrzucana', () => {
  assert.equal(normalize({ lat: '52', lon: '21', batt: '150', time: String(NOW_SECONDS) }).ok, false);
});

test('brak znacznika czasu jest odrzucany', () => {
  const result = normalize({ lat: '52', lon: '21' });
  assert.equal(result.ok, false);
  assert.match(result.reason, /znacznik/);
});

test('brakujace pola opcjonalne sa puste, a nie zerowe', () => {
  const result = normalize({ lat: '52', lon: '21', time: String(NOW_SECONDS) });
  assert.equal(result.ok, true);
  assert.equal(result.position.alt, null);
  assert.equal(result.position.speed, null);
  assert.equal(result.position.bearing, null);
  assert.equal(result.position.battery, null);
});

test('dane wejsciowe nieobiektowe sa odrzucane', () => {
  assert.equal(normalizePosition(null, { now, meta: { tracker: 'x' } }).ok, false);
  assert.equal(normalizePosition('lat=52', { now, meta: { tracker: 'x' } }).ok, false);
  assert.equal(normalizePosition([], { now, meta: { tracker: 'x' } }).ok, false);
});

test('brak kodu trackera w metadanych jest odrzucany', () => {
  const result = normalizePosition({ lat: '52', lon: '21', time: String(NOW_SECONDS) }, { now, meta: {} });
  assert.equal(result.ok, false);
  assert.match(result.reason, /kodu trackera/);
});

test('przecinek dziesietny jest akceptowany', () => {
  const result = normalize({ lat: '52,5', lon: '21,25', time: String(NOW_SECONDS) });
  assert.equal(result.ok, true);
  assert.equal(result.position.lat, 52.5);
  assert.equal(result.position.lon, 21.25);
});

test('toNumber zwraca null dla smieci', () => {
  assert.equal(toNumber(''), null);
  assert.equal(toNumber('abc'), null);
  assert.equal(toNumber(undefined), null);
  assert.equal(toNumber(NaN), null);
  assert.equal(toNumber('12.5'), 12.5);
});
