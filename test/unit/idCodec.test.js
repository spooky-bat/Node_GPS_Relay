'use strict';

/**
 * Testy modulu idCodec - sprawdzaja, jakie kody trackera serwer akceptuje,
 * a jakie odrzuca, oraz czy generator zwraca poprawne kody.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { normalizeTrackerCode, generateTrackerCode } = require('../../src/core/idCodec');

test('przyjmuje typowy kod i ujednolica wielkosc liter', () => {
  const result = normalizeTrackerCode('  Kontener-04  ');
  assert.equal(result.ok, true);
  assert.equal(result.code, 'kontener-04');
});

test('przyjmuje kod z kropka, dwukropkiem i podkresleniem', () => {
  assert.equal(normalizeTrackerCode('abc.123_x:y').ok, true);
});

test('odrzuca brak kodu', () => {
  assert.equal(normalizeTrackerCode(undefined).ok, false);
  assert.equal(normalizeTrackerCode(null).ok, false);
  assert.equal(normalizeTrackerCode(12345).ok, false);
});

test('odrzuca pusty kod', () => {
  const result = normalizeTrackerCode('   ');
  assert.equal(result.ok, false);
  assert.match(result.reason, /pusty/);
});

test('odrzuca kod za dlugi', () => {
  const result = normalizeTrackerCode('a'.repeat(10), { maxLength: 4 });
  assert.equal(result.ok, false);
  assert.match(result.reason, /dluzszy/);
});

test('odrzuca niedozwolone znaki', () => {
  for (const candidate of ['abc def', 'abc/def', 'abc?def', 'abc#def', 'kod@example']) {
    assert.equal(normalizeTrackerCode(candidate).ok, false, `powinno odrzucic: ${candidate}`);
  }
});

test('odrzuca kod zaczynajacy sie od znaku innego niz litera lub cyfra', () => {
  assert.equal(normalizeTrackerCode('-abc').ok, false);
  assert.equal(normalizeTrackerCode('.abc').ok, false);
});

test('generator zwraca kod o zadanej dlugosci i z dozwolonych znakow', () => {
  const code = generateTrackerCode({ length: 8 });
  assert.equal(code.length, 8);
  assert.match(code, /^[a-z0-9]+$/);
  assert.equal(normalizeTrackerCode(code).ok, true);
});

test('generator zwraca rozne kody', () => {
  const codes = new Set();
  for (let index = 0; index < 50; index += 1) {
    codes.add(generateTrackerCode());
  }
  assert.equal(codes.size, 50);
});
