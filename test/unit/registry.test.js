'use strict';

/**
 * Testy rejestru operacji - najwazniejsze: czas zycia (TTL), limity pamieci
 * i powiazanie kodu trackera z operacja.
 *
 * Zamiast czekac prawdziwe 2 minuty, podstawiamy wlasny zegar ("now"),
 * ktory przesuwamy recznie. Dlatego testy trwaja milisekundy.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createRegistry } = require('../../src/core/registry');

function createTestRegistry(overrides = {}) {
  const clock = { value: 1000 };
  const expired = [];
  const registry = createRegistry({
    ttlMs: 1000,
    sweepIntervalMs: 0, // bez automatycznego sprzatania - sprzatamy recznie
    maxOperations: 3,
    maxTrackersPerOperation: 2,
    maxLabelLength: 12,
    now: () => clock.value,
    onExpire: (entry) => expired.push(entry.operation),
    ...overrides,
  });
  return { registry, clock, expired };
}

test('rejestracja operacji zwraca wpis z metadanymi', () => {
  const { registry } = createTestRegistry();
  const result = registry.registerOperation({ operation: 'transport-1', group: 'logistyka', user: 'wojtek' });

  assert.equal(result.ok, true);
  assert.equal(result.created, true);
  assert.equal(result.entry.operation, 'transport-1');
  assert.equal(result.entry.group, 'logistyka');
  assert.equal(result.entry.user, 'wojtek');
  assert.equal(result.entry.expiresAt, 2000); // 1000 + ttl 1000
});

test('ponowna rejestracja tej samej operacji nie tworzy duplikatu', () => {
  const { registry, clock } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  clock.value = 1500;
  const second = registry.registerOperation({ operation: 'transport-1', group: 'nowa-grupa' });

  assert.equal(second.created, false);
  assert.equal(second.entry.group, 'nowa-grupa');
  assert.equal(second.entry.expiresAt, 2500);
  assert.equal(registry.stats().operations, 1);
});

test('pusty identyfikator operacji jest odrzucany', () => {
  const { registry } = createTestRegistry();
  assert.equal(registry.registerOperation({}).ok, false);
  assert.equal(registry.registerOperation({ operation: '   ' }).ok, false);
});

test('kod trackera wskazuje swoja operacje', () => {
  const { registry } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  const added = registry.addTracker('transport-1', { code: 'kontener-04', label: 'Kontener 04' });

  assert.equal(added.ok, true);
  assert.equal(added.created, true);
  assert.equal(registry.resolveCode('kontener-04').operation, 'transport-1');
  assert.deepEqual(registry.listTrackers('transport-1'), [{ code: 'kontener-04', label: 'Kontener 04' }]);
});

test('jeden kod nie moze nalezec do dwoch operacji', () => {
  const { registry } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  registry.registerOperation({ operation: 'transport-2' });
  registry.addTracker('transport-1', { code: 'kontener-04' });

  const result = registry.addTracker('transport-2', { code: 'kontener-04' });
  assert.equal(result.ok, false);
  assert.match(result.reason, /innej operacji/);
});

test('ponowne dodanie kodu aktualizuje nazwe, a nie tworzy duplikatu', () => {
  const { registry } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  registry.addTracker('transport-1', { code: 'a1', label: 'Stara nazwa' });
  const second = registry.addTracker('transport-1', { code: 'a1', label: 'Nowa nazwa' });

  assert.equal(second.created, false);
  assert.equal(registry.listTrackers('transport-1').length, 1);
  assert.equal(registry.listTrackers('transport-1')[0].label, 'Nowa nazwa');
});

test('pozycja bez kodu operacji: tracker nie moze byc dodany', () => {
  const { registry } = createTestRegistry();
  const result = registry.addTracker('nieistniejaca', { code: 'a1' });
  assert.equal(result.ok, false);
});

test('operacja wygasa po TTL i znika z rejestru', () => {
  const { registry, clock, expired } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  registry.addTracker('transport-1', { code: 'a1' });

  clock.value = 1999;
  assert.equal(registry.resolveCode('a1').operation, 'transport-1');

  clock.value = 2000;
  assert.equal(registry.resolveCode('a1'), null);
  assert.deepEqual(expired, ['transport-1']);
  assert.equal(registry.stats().operations, 0);
  assert.equal(registry.stats().trackers, 0);
});

test('pakiet z trackera odswieza termin waznosci', () => {
  const { registry, clock } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  registry.addTracker('transport-1', { code: 'a1' });

  clock.value = 900;
  assert.equal(registry.touchByCode('a1'), true);

  clock.value = 1800;
  assert.equal(registry.resolveCode('a1').operation, 'transport-1');
});

test('heartbeat odswieza termin waznosci', () => {
  const { registry, clock } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });

  clock.value = 900;
  assert.equal(registry.touchOperation('transport-1'), true);

  clock.value = 1800;
  assert.equal(registry.getOperation('transport-1').operation, 'transport-1');
});

test('touch na nieistniejacej operacji zwraca false', () => {
  const { registry } = createTestRegistry();
  assert.equal(registry.touchByCode('brak'), false);
  assert.equal(registry.touchOperation('brak'), false);
});

test('sweep usuwa wygasle operacje i zwraca ich liczbe', () => {
  const { registry, clock } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  registry.registerOperation({ operation: 'transport-2' });

  clock.value = 5000;
  assert.equal(registry.sweep(), 2);
  assert.equal(registry.stats().operations, 0);
});

test('limit liczby operacji chroni pamiec', () => {
  const { registry } = createTestRegistry({ maxOperations: 2 });
  assert.equal(registry.registerOperation({ operation: 'op-1' }).ok, true);
  assert.equal(registry.registerOperation({ operation: 'op-2' }).ok, true);

  const third = registry.registerOperation({ operation: 'op-3' });
  assert.equal(third.ok, false);
  assert.match(third.reason, /limit/);
});

test('limit trackerow w operacji chroni pamiec', () => {
  const { registry } = createTestRegistry({ maxTrackersPerOperation: 2 });
  registry.registerOperation({ operation: 'transport-1' });
  assert.equal(registry.addTracker('transport-1', { code: 'a1' }).ok, true);
  assert.equal(registry.addTracker('transport-1', { code: 'a2' }).ok, true);

  const third = registry.addTracker('transport-1', { code: 'a3' });
  assert.equal(third.ok, false);
  assert.match(third.reason, /limit/);
});

test('nazwa trackera jest przycinana do limitu znakow', () => {
  const { registry } = createTestRegistry({ maxLabelLength: 12 });
  registry.registerOperation({ operation: 'transport-1' });
  registry.addTracker('transport-1', { code: 'a1', label: 'Bardzo dluga nazwa trackera' });

  assert.equal(registry.listTrackers('transport-1')[0].label.length, 12);
});

test('podlaczenie i odpiecie polaczenia WebSocket', () => {
  const { registry } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  const socket = { id: 'socket-1' };

  registry.attachSocket(socket, 'transport-1');
  assert.equal(registry.stats().sockets, 1);

  assert.equal(registry.detachSocket(socket), 1);
  assert.equal(registry.stats().sockets, 0);
  // Drugie odpiecie nic nie robi.
  assert.equal(registry.detachSocket(socket), 0);
});

test('jedno polaczenie moze byc podlaczone do wielu operacji', () => {
  const { registry } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  registry.registerOperation({ operation: 'transport-2' });
  const socket = { id: 'socket-1' };

  registry.attachSocket(socket, 'transport-1');
  registry.attachSocket(socket, 'transport-2');
  assert.equal(registry.stats().sockets, 2);

  assert.equal(registry.detachSocket(socket), 2);
  assert.equal(registry.stats().sockets, 0);
});

test('wygasniecie usuwa rowniez polaczenia z wpisu', () => {
  const { registry, clock } = createTestRegistry();
  registry.registerOperation({ operation: 'transport-1' });
  registry.attachSocket({ id: 'socket-1' }, 'transport-1');

  clock.value = 5000;
  registry.sweep();
  assert.equal(registry.stats().sockets, 0);
});
