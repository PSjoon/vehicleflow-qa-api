import {
  before,
  after,
  beforeEach,
  afterEach,
  describe,
  test,
} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startEnvironment, until } from './helpers/environment.js';
import type { Command } from '../src/contracts.js';

describe(
  'Express, simulador e SSE — integração em AAA',
  { concurrency: false },
  () => {
    let env: Awaited<ReturnType<typeof startEnvironment>>;

    before(async () => {
      env = await startEnvironment();
    });

    beforeEach(async () => {
      await env.reset();
    });

    afterEach(async () => {
      await env.cleanupStreams();
    });

    after(async () => {
      await env?.dispose();
    });

    test('health retorna mensagem OK e dados de disponibilidade', async () => {
      // Arrange
      const route = '/health';
      // Act
      const response = await env.http<{ status: string }>(route);

      // Assert
      assert.equal(response.status, 200);

      assert.equal(response.message, 'OK');
      assert.equal(response.data.status, 'ok');
    });

    test('listagem retorna mensagem mesmo quando os dados são um array', async () => {
      // Arrange
      const route = '/api/vehicles/vehicle-01/commands';
      // Act
      const response = await env.http<Command[]>(route);

      // Assert
      assert.equal(response.status, 200);

      assert.equal(response.message, 'OK');
      assert.deepEqual(response.data, []);
    });

    test('ação inválida retorna mensagem de erro sem criar comando', async () => {
      // Arrange
      const action = 'FLY';
      // Act
      const response = await env.command(action);

      // Assert
      assert.equal(response.status, 400);

      assert.equal(response.message, 'Entrada inválida.');
      assert.equal(env.api.store.commands.size, 0);
    });

    test('chave inválida retorna 400', async () => {
      // Arrange
      const key = 'invalid-key';
      // Act
      const response = await env.command('LOCK', key);

      // Assert
      assert.equal(response.status, 400);

      assert.ok(response.message);
      assert.equal(env.api.store.commands.size, 0);
    });

    test('configuração inválida não altera o cenário aplicado', async () => {
      // Arrange
      const body = { mode: 'delay', executionDelayMs: -1 };
      // Act
      const response = await env.http(
        '/demo/vehicles/vehicle-01/scenario',
        body,
        'PUT',
      );

      // Assert
      assert.equal(response.status, 400);

      assert.ok(response.message);
      assert.equal((await env.inspect()).mode, 'normal');
    });

    test('origem não permitida retorna 403 com mensagem', async () => {
      // Arrange
      const headers = { Origin: 'https://invalid.example' };
      // Act
      const response = await env.http(
        '/api/vehicles',
        undefined,
        'GET',
        headers,
      );

      // Assert
      assert.equal(response.status, 403);

      assert.equal(response.message, 'Origem não permitida.');
    });

    test('recurso inexistente retorna mensagem e 404', async () => {
      // Arrange
      const route = '/api/vehicles/missing';
      // Act
      const response = await env.http(route);

      // Assert
      assert.equal(response.status, 404);

      assert.equal(response.message, 'Veículo não encontrado.');
    });

    test('JSON malformado retorna mensagem e 400', async () => {
      // Arrange
      const options = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      };
      // Act
      const response = await fetch(env.baseUrl + '/demo/reset', options);
      const body = await response.json();

      // Assert
      assert.equal(response.status, 400);

      assert.equal(typeof body.message, 'string');
      assert.ok(body.message.length);
    });

    test('comando novo retorna 202 e só muda portas após confirmação', async () => {
      // Arrange
      await env.configure('normal', 50);
      // Act
      const response = await env.command();

      // Assert
      assert.equal(response.status, 202);

      assert.equal(response.message, 'OK');
      assert.equal(response.data.status, 'PENDING');
      await env.terminal(response.data.id, 'CONFIRMED');
      assert.equal((await env.inspect()).doorState, 'LOCKED');
    });

    test('replay retorna 200 sem nova execução', async () => {
      // Arrange
      const first = await env.confirmed();
      // Act
      const response = await env.command('LOCK', first.key);

      // Assert
      assert.equal(response.status, 200);

      assert.equal(response.message, 'OK');
      assert.equal(response.data.id, first.data.id);
      assert.equal((await env.inspect()).executionCount, 1);
    });

    test('reutilização da chave com outro conteúdo retorna conflito', async () => {
      // Arrange
      const first = await env.confirmed();
      // Act
      const response = await env.command('UNLOCK', first.key);

      // Assert
      assert.equal(response.status, 409);

      assert.equal(response.code, 'IDEMPOTENCY_CONFLICT');
      assert.ok(response.message);
      assert.equal((await env.inspect()).executionCount, 1);
    });

    test('simulador também deduplica entrega do mesmo comando', async () => {
      // Arrange
      const first = await env.confirmed();
      const snapshot = env.api.store.snapshot();
      const delivery = {
        commandId: first.data.id,
        vehicleId: 'vehicle-01',
        action: 'LOCK',
        expiresAt: first.data.expiresAt,
        streamEpoch: snapshot.streamEpoch,
      };
      // Act
      const response = await fetch(env.simulatorUrl + '/internal/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(delivery),
      });
      const body = await response.json();

      // Assert
      assert.equal(response.status, 200);

      assert.equal(body.message, 'OK');
      assert.equal(body.data.duplicate, true);
      assert.equal((await env.inspect()).executionCount, 1);
    });

    for (const action of ['LOCK', 'UNLOCK']) {
      test(
        'RN-10: ação já satisfeita ' + action + ' retorna 409 sem efeitos',
        async () => {
          // Arrange
          if (action === 'LOCK') await env.confirmed();

          const count = env.api.store.commands.size;
          const previous = await env.inspect();
          // Act
          const response = await env.command(action);

          // Assert
          assert.equal(response.status, 409);

          assert.equal(response.code, 'DOOR_ALREADY_IN_STATE');
          assert.equal(
            response.message,
            action === 'LOCK'
              ? 'As portas já estão travadas.'
              : 'As portas já estão destravadas.',
          );
          assert.equal(env.api.store.commands.size, count);
          assert.equal(
            (await env.inspect()).receivedCount,
            previous.receivedCount,
          );
        },
      );
    }

    test('NEG-01: offline rejeita novos comandos sem enviar ao veículo', async () => {
      // Arrange
      await env.configure('offline');
      // Act
      const response = await env.command();

      // Assert
      assert.equal(response.status, 409);

      assert.equal(response.code, 'VEHICLE_OFFLINE');
      assert.ok(response.message);
      assert.equal(env.api.store.commands.size, 0);
      const inspection = await env.inspect();
      assert.equal(inspection.receivedCount, 0);
      assert.equal(inspection.executionCount, 0);
      assert.equal(inspection.doorState, 'UNLOCKED');
    });

    test('offline aplicado antes da execução cancela entrega pendente', async () => {
      // Arrange
      await env.configure('normal', 100);
      const command = await env.command();
      await until(env.inspect, (s) => s.receivedCount === 1);
      // Act
      await env.configure('offline');
      // Assert
      await env.terminal(command.data.id, 'EXPIRED');
      const inspection = await env.inspect();
      assert.equal(inspection.executionCount, 0);
      assert.equal(inspection.pendingTasks, 0);
      assert.equal(inspection.doorState, 'UNLOCKED');
    });

    test('reconexão não revive entrega interrompida por offline', async () => {
      // Arrange
      await env.configure('normal', 100);
      const old = await env.command();
      await until(env.inspect, (s) => s.receivedCount === 1);
      await env.configure('offline');
      await env.terminal(old.data.id, 'EXPIRED');
      // Act
      await env.configure();
      const next = await env.command();
      // Assert
      await env.terminal(next.data.id, 'CONFIRMED');
      assert.equal((await env.state(old.data.id)).status, 'EXPIRED');
      assert.equal((await env.inspect()).executionCount, 1);
    });

    test('falha aplicada no veículo impede execução de comando já pendente', async () => {
      // Arrange
      await env.configure('normal', 100);
      const command = await env.command();
      await until(env.inspect, (s) => s.receivedCount === 1);
      // Act
      await env.configure('failure');
      // Assert
      await env.terminal(command.data.id, 'FAILED');
      const inspection = await env.inspect();
      assert.equal(inspection.executionCount, 0);
      assert.equal(inspection.doorState, 'UNLOCKED');
    });

    test('atraso aplicado ao veículo reagenda execução pendente', async () => {
      // Arrange
      await env.configure('normal', 100);
      const command = await env.command();
      await until(env.inspect, (s) => s.receivedCount === 1);
      // Act
      await env.configure('delay', 250);
      // Assert
      await env.terminal(command.data.id, 'EXPIRED');
      const inspection = await until(env.inspect, (s) => s.pendingTasks === 0);
      assert.equal(inspection.executionCount, 0);
    });

    test('interrupção após execução não entrega confirmação ao reconectar', async () => {
      // Arrange
      await env.configure('delay', 10, 300);
      const command = await env.command();
      await until(env.inspect, (s) => s.executionCount === 1);
      // Act
      await env.configure('offline');
      // Assert
      await env.terminal(command.data.id, 'EXPIRED');
      assert.equal((await env.inspect()).doorState, 'LOCKED');
      assert.equal(env.api.store.vehicle.knownDoorState, 'UNLOCKED');
      assert.equal((await env.inspect()).pendingTasks, 0);
    });

    test('NEG-02: falha explícita preserva portas', async () => {
      // Arrange
      await env.configure('failure');
      // Act
      const response = await env.command();
      // Assert
      const final = await env.terminal(response.data.id, 'FAILED');
      const inspection = await env.inspect();
      assert.equal(final.failureCode, 'SIMULATED_EXECUTION_FAILURE');
      assert.equal(inspection.executionCount, 0);
      assert.equal(inspection.executionAttemptCount, 1);
    });

    test('NEG-03: atraso além do prazo impede execução', async () => {
      // Arrange
      await env.configure('delay', 250);
      // Act
      const response = await env.command();
      // Assert
      await env.terminal(response.data.id, 'EXPIRED');
      const inspection = await until(env.inspect, (s) => s.pendingTasks === 0);
      assert.equal(inspection.executionCount, 0);
      assert.equal(inspection.doorState, 'UNLOCKED');
    });

    test('NEG-04: confirmação tardia não reverte expiração', async () => {
      // Arrange
      await env.configure('delay', 10, 300);
      // Act
      const response = await env.command();
      // Assert
      await env.terminal(response.data.id, 'EXPIRED');
      await until(
        () => env.events(response.data.id),
        (events) => events.some((e) => e.type === 'RESULT_IGNORED'),
      );
      assert.equal((await env.inspect()).doorState, 'LOCKED');
      assert.equal(env.api.store.vehicle.knownDoorState, 'UNLOCKED');
      assert.equal((await env.state(response.data.id)).status, 'EXPIRED');
    });

    test('NEG-05: concorrência aceita somente um comando', async () => {
      // Arrange
      await env.configure('delay', 100);
      // Act
      const responses = await Promise.all([env.command(), env.command()]);

      // Assert
      assert.deepEqual(responses.map((r) => r.status).sort(), [202, 409]);

      const accepted = responses.find((r) => r.status === 202)!;
      await env.terminal(accepted.data.id, 'CONFIRMED');
      assert.equal((await env.inspect()).executionCount, 1);
    });

    test('SSE retorna snapshot com mensagem e framing correto', async () => {
      // Arrange
      const expectedType = /text\/event-stream/;
      // Act
      const stream = await env.openStream();

      // Assert
      assert.match(stream.response.headers.get('content-type')!, expectedType);

      const snapshot = await stream.read();
      assert.match(snapshot, /event: state.snapshot/);
      assert.match(snapshot, /"message":"OK"/);
    });

    test('SSE notifica criação de comando', async () => {
      // Arrange
      const stream = await env.openStream();
      await stream.read();
      // Act
      const response = await env.command();
      // Assert
      const update = await stream.read();
      assert.match(update, /state.updated/);
      assert.ok(update.includes(response.data.id));
    });

    test('SSE reconectado recupera comando concluído durante a queda', async () => {
      // Arrange
      const oldStream = await env.openStream();
      await oldStream.read();
      oldStream.close();
      await env.cleanupStreams();
      const command = await env.confirmed();
      // Act
      const stream = await env.openStream();
      // Assert
      const snapshot = await stream.read();
      assert.match(snapshot, /CONFIRMED/);
      assert.ok(snapshot.includes(command.data.id));
    });

    test('fechar stream libera listeners', async () => {
      // Arrange
      const stream = await env.openStream();
      await stream.read();

      // Act
      stream.close();

      // Assert
      await until(
        async () => env.api.store.listenerCount('state'),
        (count) => count === 0,
      );
      assert.equal(env.api.store.listenerCount('state'), 0);
    });

    test('NEG-08: reset cancela tarefas da geração anterior', async () => {
      // Arrange
      await env.configure('delay', 10, 300);
      const old = await env.command();
      await until(env.inspect, (s) => s.executionCount === 1);
      const epoch = env.api.store.epoch;
      // Act
      await env.reset();

      // Assert
      assert.notEqual(env.api.store.epoch, epoch);

      assert.equal(env.api.store.commands.size, 0);
      const inspection = await env.inspect();
      assert.equal(inspection.pendingTasks, 0);
      assert.equal(inspection.executionCount, 0);
      assert.equal(inspection.doorState, 'UNLOCKED');
      assert.equal(
        (await env.http('/api/commands/' + old.data.id)).status,
        404,
      );
    });

    test('resultado de geração anterior é ignorado após reset', async () => {
      // Arrange
      const old = await env.confirmed();
      const epoch = env.api.store.epoch;
      await env.reset();
      const result = {
        commandId: old.data.id,
        vehicleId: 'vehicle-01',
        action: 'LOCK',
        type: 'confirmed',
        streamEpoch: epoch,
      };
      // Act
      const response = await env.http<{ accepted: boolean }>(
        '/internal/simulator/results',
        result,
      );

      // Assert
      assert.equal(response.message, 'OK');

      assert.equal(response.data.accepted, false);
      assert.equal(env.api.store.commands.size, 0);
      assert.equal(env.api.store.vehicle.knownDoorState, 'UNLOCKED');
    });
  },
);
