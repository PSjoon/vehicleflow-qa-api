import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Response } from 'express';
import { baseApp, errors, jsonFetch, success } from '../http.js';
import { Store } from '../domain/store.js';
import {
  AppError,
  actionSchema,
  resultSchema,
  scenarioSchema,
  vehicleId,
} from '../contracts.js';

export async function createApi(options: {
  simulatorUrl: string;
  origin: string;
  demo: boolean;
  timeoutMs?: number;
  logger?: boolean;
}) {
  const app = baseApp(options.origin);
  const store = new Store(options.timeoutMs);
  let operational = true;
  let tail: Promise<unknown> = Promise.resolve();

  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const work = tail.then(fn);
    tail = work.catch(() => {});
    return work;
  }

  const simulator = <T>(route: string, body?: unknown) =>
    jsonFetch<T>(
      options.simulatorUrl + route,
      body === undefined
        ? undefined
        : { method: 'POST', body: JSON.stringify(body) },
    );

  const demo = () => {
    if (!options.demo)
      throw new AppError(
        404,
        'NOT_FOUND',
        'Controles de demonstração desabilitados.',
      );
  };

  if (options.logger !== false)
    store.on('audit', (event) => console.log(JSON.stringify(event)));
  const expiry = setInterval(() => store.expireDue(), 25);
  expiry.unref();
  const peers = new Set<Response>();

  function dispose() {
    clearInterval(expiry);
    for (const peer of peers) peer.end();
  }

  app.get('/ready', async (_req, res) => {
    if (!operational)
      throw new AppError(503, 'RESET_REQUIRED', 'Reinicialize a demonstração.');
    await simulator('/health');
    success(res, { status: 'ready' }, 'OK', 200);
  });

  app.get('/api/vehicles', (_req, res) => {
    success(res, [store.snapshot().vehicle], 'OK', 200);
  });

  app.get('/api/vehicles/:vehicleId', (req, res) => {
    store.assertVehicle(req.params.vehicleId);
    success(res, store.snapshot().vehicle, 'OK', 200);
  });

  app.get('/api/commands/:commandId', (req, res) => {
    success(res, store.command(req.params.commandId), 'OK', 200);
  });

  app.get('/api/vehicles/:vehicleId/commands', (req, res) => {
    store.assertVehicle(req.params.vehicleId);
    const limit = z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(100)
      .parse(req.query.limit);
    success(res, store.snapshot().commands.slice(0, limit), 'OK', 200);
  });

  app.get('/api/commands/:commandId/events', (req, res) => {
    store.command(req.params.commandId);

    success(
      res,
      store.events.filter((e) => e.commandId === req.params.commandId),
      'OK',
      200,
    );
  });

  app.post('/api/vehicles/:vehicleId/commands', async (req, res) => {
    const body = z.object({ action: actionSchema }).strict().parse(req.body);
    const key = z.string().uuid().parse(req.headers['idempotency-key']);
    const result = await exclusive(async () => {
      if (!operational)
        throw new AppError(
          503,
          'RESET_REQUIRED',
          'Reinicialize a demonstração.',
        );
      return {
        ...store.create(req.params.vehicleId, body.action, key),
        streamEpoch: store.epoch,
      };
    });

    if (!result.replay) {
      const c = result.command;
      void simulator('/internal/commands', {
        commandId: c.id,
        vehicleId: c.vehicleId,
        action: c.action,
        expiresAt: c.expiresAt,
        streamEpoch: result.streamEpoch,
      })
        .then(() => {
          if (store.epoch === result.streamEpoch)
            store.audit(c.id, 'COMMAND_DISPATCHED');
        })
        .catch(() => {
          if (store.epoch === result.streamEpoch)
            store.audit(c.id, 'DISPATCH_UNCERTAIN');
        });
    }

    success(res, result.command, 'OK', result.replay ? 200 : 202);
  });

  app.post('/internal/simulator/results', (req, res) => {
    success(res, store.result(resultSchema.parse(req.body)), 'OK', 200);
  });

  app.get('/api/vehicles/:vehicleId/stream', (req, res) => {
    store.assertVehicle(req.params.vehicleId);

    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    res.flushHeaders();
    peers.add(res);
    res.write('retry: 1000\n\n');

    const send = (type: string, data: object) => {
      if (res.destroyed || res.writableEnded) return;

      if (res.writableLength > 65536) {
        res.destroy();
        return;
      }

      res.write(
        'event: ' +
          type +
          '\ndata: ' +
          JSON.stringify({ message: 'OK', ...data }) +
          '\n\n',
      );
    };

    // Subscription and snapshot are synchronous: no lost-update window.
    store.on('state', send);

    send('state.snapshot', store.snapshot());

    const heartbeat = setInterval(() => {
      if (res.writableLength > 65536) res.destroy();
      else res.write(': heartbeat\n\n');
    }, 15000);

    const cleanup = () => {
      clearInterval(heartbeat);
      store.off('state', send);
      peers.delete(res);
    };

    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  app.get('/demo/vehicles/:vehicleId/scenario', async (req, res) => {
    demo();
    store.assertVehicle(req.params.vehicleId);
    success(res, await simulator('/internal/vehicles/' + vehicleId), 'OK', 200);
  });

  app.put('/demo/vehicles/:vehicleId/scenario', async (req, res) => {
    demo();
    store.assertVehicle(req.params.vehicleId);
    const input = scenarioSchema.parse(req.body);

    success(
      res,
      await exclusive(async () => {
        if (!operational)
          throw new AppError(
            503,
            'RESET_REQUIRED',
            'Reinicialize a demonstração.',
          );
        const scenario = {
          ...input,
          scenarioVersion: store.scenario.scenarioVersion + 1,
        };

        try {
          await simulator('/internal/scenario', {
            ...scenario,
            streamEpoch: store.epoch,
          });
        } catch (error) {
          operational = false;
          throw error;
        }

        store.configure(scenario);
        return scenario;
      }),
      'OK',
      200,
    );
  });

  app.post('/demo/reset', async (_req, res) => {
    demo();

    success(
      res,
      await exclusive(async () => {
        operational = false;
        const epoch = randomUUID();
        await simulator('/internal/reset', { streamEpoch: epoch });
        store.reset(epoch);
        operational = true;
        return store.snapshot();
      }),
      'OK',
      200,
    );
  });

  errors(app);

  try {
    await simulator('/internal/reset', { streamEpoch: store.epoch });
  } catch (error) {
    dispose();
    throw error;
  }

  return { app, store, dispose };
}
