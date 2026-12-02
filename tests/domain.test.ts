import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../src/domain/store.js';
import type { Action, Result } from '../src/contracts.js';

function fixture() {
  let now = 100000;
  return {
    store: new Store(5000, () => now),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function confirmation(
  store: Store,
  id: string,
  action: Action = 'LOCK',
): Result {
  return {
    commandId: id,
    vehicleId: 'vehicle-01',
    action,
    streamEpoch: store.epoch,
    type: 'confirmed',
  };
}

test('RN-08: mesma chave retorna o comando pendente existente', () => {
  // Arrange
  const { store } = fixture();

  const key = randomUUID();
  const first = store.create('vehicle-01', 'LOCK', key);

  // Act
  const repeated = store.create('vehicle-01', 'LOCK', key);

  // Assert
  assert.equal(repeated.command.id, first.command.id);

  assert.equal(repeated.replay, true);
  assert.equal(store.commands.size, 1);
});

test('RN-08: chave reutilizada com outra ação gera conflito', () => {
  // Arrange
  const { store } = fixture();

  const key = randomUUID();
  store.create('vehicle-01', 'LOCK', key);

  // Act
  const act = () => store.create('vehicle-01', 'UNLOCK', key);

  // Assert
  assert.throws(act, { code: 'IDEMPOTENCY_CONFLICT' });

  assert.equal(store.commands.size, 1);
});

test('RN-09: segunda chave durante pendência gera conflito', () => {
  // Arrange
  const { store } = fixture();

  store.create('vehicle-01', 'LOCK', randomUUID());

  // Act
  const act = () => store.create('vehicle-01', 'LOCK', randomUUID());

  // Assert
  assert.throws(act, { code: 'COMMAND_PENDING' });

  assert.equal(store.commands.size, 1);
});

test('RN-03: confirmação incompatível não altera portas', () => {
  // Arrange
  const { store } = fixture();

  const command = store.create('vehicle-01', 'LOCK', randomUUID()).command;

  // Act
  const response = store.result(confirmation(store, command.id, 'UNLOCK'));

  // Assert
  assert.equal(response.accepted, false);

  assert.equal(command.status, 'PENDING');
  assert.equal(store.vehicle.knownDoorState, 'UNLOCKED');
});

test('RN-04/11: resultado duplicado não altera estado terminal', () => {
  // Arrange
  const { store } = fixture();

  const command = store.create('vehicle-01', 'LOCK', randomUUID()).command;
  store.result(confirmation(store, command.id));
  const revision = store.revision;

  // Act
  const response = store.result(confirmation(store, command.id));

  // Assert
  assert.equal(response.accepted, false);

  assert.equal(command.status, 'CONFIRMED');
  assert.equal(store.revision, revision);
});

test('RN-06: confirmação no limite exato do prazo é rejeitada', () => {
  // Arrange
  const { store, advance } = fixture();

  const command = store.create('vehicle-01', 'LOCK', randomUUID()).command;
  advance(5000);

  // Act
  const response = store.result(confirmation(store, command.id));

  // Assert
  assert.equal(response.accepted, false);

  assert.equal(command.status, 'EXPIRED');
  assert.equal(store.vehicle.knownDoorState, 'UNLOCKED');
  assert.ok(store.events.some((e) => e.type === 'RESULT_IGNORED'));
});

test('RN-07: falha explícita mantém portas e motivo', () => {
  // Arrange
  const { store } = fixture();

  const command = store.create('vehicle-01', 'LOCK', randomUUID()).command;

  // Act
  store.result({
    ...confirmation(store, command.id),
    type: 'failed',
    failureCode: 'SIMULATED_EXECUTION_FAILURE',
  });

  // Assert
  assert.equal(command.status, 'FAILED');

  assert.equal(command.failureCode, 'SIMULATED_EXECUTION_FAILURE');
  assert.equal(store.vehicle.knownDoorState, 'UNLOCKED');
});

test('reset invalida resultados da geração anterior', () => {
  // Arrange
  const { store } = fixture();

  const command = store.create('vehicle-01', 'LOCK', randomUUID()).command;
  const old = confirmation(store, command.id);
  store.reset(randomUUID());

  // Act
  const response = store.result(old);

  // Assert
  assert.equal(response.accepted, false);

  assert.equal(store.commands.size, 0);
  assert.equal(store.events.length, 0);
});

test('RN-01: veículo inexistente não cria comando', () => {
  // Arrange
  const { store } = fixture();

  // Act
  const act = () => store.create('missing', 'LOCK', randomUUID());

  // Assert
  assert.throws(act, { code: 'VEHICLE_NOT_FOUND' });

  assert.equal(store.commands.size, 0);
});

for (const action of ['LOCK', 'UNLOCK'] as const) {
  test(
    'RN-10: ação já satisfeita rejeita ' + action + ' sem reservar chave',
    () => {
      // Arrange
      const { store } = fixture();

      const key = randomUUID();

      if (action === 'LOCK') {
        const command = store.create(
          'vehicle-01',
          'LOCK',
          randomUUID(),
        ).command;
        store.result(confirmation(store, command.id));
      }

      const size = store.commands.size;
      const revision = store.revision;
      const events = store.events.length;

      // Act
      const act = () => store.create('vehicle-01', action, key);

      // Assert
      assert.throws(act, {
        statusCode: 409,
        code: 'DOOR_ALREADY_IN_STATE',
        message:
          action === 'LOCK'
            ? 'As portas já estão travadas.'
            : 'As portas já estão destravadas.',
      });

      assert.equal(store.commands.size, size);
      assert.equal(store.keys.has(key), false);
      assert.equal(store.revision, revision);
      assert.equal(store.events.length, events);
    },
  );
}

test('RN-08/10: replay confirmado continua permitido', () => {
  // Arrange
  const { store } = fixture();

  const key = randomUUID();
  const command = store.create('vehicle-01', 'LOCK', key).command;
  store.result(confirmation(store, command.id));

  // Act
  const response = store.create('vehicle-01', 'LOCK', key);

  // Assert
  assert.equal(response.replay, true);

  assert.equal(response.command.id, command.id);
  assert.equal(store.commands.size, 1);
});

test('offline rejeita novo comando sem reservar a chave', () => {
  // Arrange
  const { store } = fixture();

  const key = randomUUID();
  store.configure({ ...store.scenario, mode: 'offline' });

  // Act
  const act = () => store.create('vehicle-01', 'LOCK', key);

  // Assert
  assert.throws(act, { statusCode: 409, code: 'VEHICLE_OFFLINE' });

  assert.equal(store.commands.size, 0);
  assert.equal(store.keys.has(key), false);
});
