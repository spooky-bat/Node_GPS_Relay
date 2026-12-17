'use strict';

/**
 * Testy ogranicznika pakietow (rate limiting).
 * Sprawdzaja limit, reset okna czasowego, niezaleznosc licznikow
 * i sprzatanie pamieci.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createRateLimiter } = require('../../src/core/rateLimiter');

function createTestLimiter(overrides = {}) {
  const clock = { value: 1000 };
  const limiter = createRateLimiter({
    limit: 3,
    windowMs: 1000,
    now: () => clock.value,
    ...overrides,
  });
  return { limiter, clock };
}

test('przepuszcza pakiety do limitu', () => {
  const { limiter } = createTestLimiter();
  assert.equal(limiter.check('a1').allowed, true);
  assert.equal(limiter.check('a1').allowed, true);
  const third = limiter.check('a1');
  assert.equal(third.allowed, true);
  assert.equal(third.remaining, 0);
});

test('blokuje pakiet ponad limit', () => {
  const { limiter } = createTestLimiter();
  limiter.check('a1');
  limiter.check('a1');
  limiter.check('a1');

  const blocked = limiter.check('a1');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterMs > 0);
});

test('po uplywie okna licznik startuje od nowa', () => {
  const { limiter, clock } = createTestLimiter();
  limiter.check('a1');
  limiter.check('a1');
  limiter.check('a1');
  assert.equal(limiter.check('a1').allowed, false);

  clock.value += 1000;
  assert.equal(limiter.check('a1').allowed, true);
});

test('liczniki roznych trackerow sa niezalezne', () => {
  const { limiter } = createTestLimiter();
  limiter.check('a1');
  limiter.check('a1');
  limiter.check('a1');

  assert.equal(limiter.check('a1').allowed, false);
  assert.equal(limiter.check('a2').allowed, true);
});

test('retryAfterMs maleje z uplywem czasu', () => {
  const { limiter, clock } = createTestLimiter();
  limiter.check('a1');
  limiter.check('a1');
  limiter.check('a1');

  const first = limiter.check('a1');
  clock.value += 500;
  const second = limiter.check('a1');

  assert.ok(second.retryAfterMs < first.retryAfterMs);
  assert.equal(second.retryAfterMs, 500);
});

test('sweep usuwa wygasle liczniki', () => {
  const { limiter, clock } = createTestLimiter();
  limiter.check('a1');
  limiter.check('a2');
  assert.equal(limiter.stats().trackedKeys, 2);

  clock.value += 1000;
  limiter.sweep();
  assert.equal(limiter.stats().trackedKeys, 0);
});

test('limit pracy pamieci: liczba kluczy nie rosnie bez konca', () => {
  const { limiter } = createTestLimiter({ maxKeys: 5, limit: 10 });
  for (let index = 0; index < 20; index += 1) {
    limiter.check(`tracker-${index}`);
  }
  assert.ok(limiter.stats().trackedKeys <= 10);
});

test('domyslne wartosci sa sensowne', () => {
  const limiter = createRateLimiter();
  const stats = limiter.stats();
  assert.equal(stats.limit, 60);
  assert.equal(stats.windowMs, 60000);
});
