import { z } from 'zod';
import { baseApp, errors, jsonFetch, success } from '../http.js';
import {
  AppError,
  deliverySchema,
  scenarioSchema,
  vehicleId,
  type Delivery,
  type Result,
  type Scenario,
} from '../contracts.js';

interface Job {
  input: Delivery;
  receivedAt: number;
  executed: boolean;
  executionTimer?: ReturnType<typeof setTimeout>;
  resultTimer?: ReturnType<typeof setTimeout>;
}

export async function createSimulator(options: {
  apiUrl: string;
  origin: string;
  logger?: boolean;
}) {
  const app = baseApp(options.origin);
  let epoch = '';
  let doors = 'UNLOCKED';
  let scenario: Scenario = {
    mode: 'normal',
    executionDelayMs: 350,
    resultDelayMs: 0,
    scenarioVersion: 0,
  };
  let receivedCount = 0;
  let executionAttemptCount = 0;
  let executionCount = 0;
  const deliveries = new Set<string>();
  const jobs = new Map<string, Job>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  function later(fn: () => void, ms: number) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);

    timers.add(timer);
    return timer;
  }

  function cancel(timer?: ReturnType<typeof setTimeout>) {
    if (timer) {
      clearTimeout(timer);
      timers.delete(timer);
    }
  }

  function drop(job: Job) {
    cancel(job.executionTimer);
    cancel(job.resultTimer);
    jobs.delete(job.input.commandId);
  }

  function dispose() {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    jobs.clear();
  }

  function send(job: Job, type: Result['type']) {
    if (job.input.streamEpoch !== epoch || scenario.mode === 'offline') return;
    void jsonFetch(options.apiUrl + '/internal/simulator/results', {
      method: 'POST',
      body: JSON.stringify({
        commandId: job.input.commandId,
        vehicleId,
        action: job.input.action,
        streamEpoch: epoch,
        type,
        ...(type === 'failed'
          ? { failureCode: 'SIMULATED_EXECUTION_FAILURE' }
          : {}),
      }),
    }).catch((error) => {
      if (options.logger !== false)
        console.warn(
          JSON.stringify({
            commandId: job.input.commandId,
            message: 'RESULT_DELIVERY_FAILED',
            error: String(error),
          }),
        );
    });
  }

  function schedule(job: Job) {
    cancel(job.executionTimer);

    // Offline drops outstanding deliveries: reconnect never resurrects them.
    if (scenario.mode === 'offline') {
      drop(job);
      return;
    }

    if (job.executed) return;
    const due = job.receivedAt + scenario.executionDelayMs;
    job.executionTimer = later(
      () => {
        if (
          job.input.streamEpoch !== epoch ||
          scenario.mode === 'offline' ||
          Date.now() >= Date.parse(job.input.expiresAt)
        ) {
          drop(job);
          return;
        }

        executionAttemptCount++;

        if (scenario.mode === 'failure') {
          send(job, 'failed');
          drop(job);
          return;
        }

        doors = job.input.action === 'LOCK' ? 'LOCKED' : 'UNLOCKED';
        executionCount++;
        job.executed = true;
        send(job, 'executed');

        if (options.logger !== false)
          console.log(
            JSON.stringify({
              commandId: job.input.commandId,
              streamEpoch: epoch,
              scenarioVersion: scenario.scenarioVersion,
              type: 'VEHICLE_EXECUTED',
            }),
          );

        job.resultTimer = later(() => {
          send(job, 'confirmed');
          drop(job);
        }, scenario.resultDelayMs);
      },
      Math.max(0, due - Date.now()),
    );
  }

  app.post('/internal/reset', (req, res) => {
    const input = z
      .object({ streamEpoch: z.string().uuid() })
      .strict()
      .parse(req.body);
    dispose();
    epoch = input.streamEpoch;
    doors = 'UNLOCKED';
    deliveries.clear();
    receivedCount = 0;
    executionAttemptCount = 0;
    executionCount = 0;
    scenario = {
      mode: 'normal',
      executionDelayMs: 350,
      resultDelayMs: 0,
      scenarioVersion: 0,
    };
    success(res, { status: 'reset', streamEpoch: epoch });
  });

  app.post('/internal/scenario', (req, res) => {
    const input = scenarioSchema
      .extend({
        scenarioVersion: z.number().int().nonnegative(),
        streamEpoch: z.string().uuid(),
      })
      .strict()
      .parse(req.body);

    if (input.streamEpoch !== epoch)
      throw new AppError(409, 'OLD_GENERATION', 'Geração inválida.');
    const { streamEpoch: _, ...next } = input;
    scenario = next;

    // Revalidate jobs against the actual vehicle condition, not a request copy.
    for (const job of jobs.values()) schedule(job);

    success(res, scenario);
  });

  app.get('/internal/vehicles/:vehicleId', (req, res) => {
    if (req.params.vehicleId !== vehicleId)
      throw new AppError(404, 'VEHICLE_NOT_FOUND', 'Veículo não encontrado.');

    success(res, {
      vehicleId,
      streamEpoch: epoch,
      doorState: doors,
      ...scenario,
      receivedCount,
      executionAttemptCount,
      executionCount,
      pendingTasks: timers.size,
    });
  });

  app.post('/internal/commands', (req, res) => {
    const input = deliverySchema.parse(req.body);
    if (input.streamEpoch !== epoch)
      throw new AppError(409, 'OLD_GENERATION', 'Geração inválida.');
    receivedCount++;

    if (deliveries.has(input.commandId)) {
      success(res, { accepted: true, duplicate: true });
      return;
    }

    if (scenario.mode === 'offline')
      throw new AppError(409, 'VEHICLE_OFFLINE', 'O veículo está offline.');
    deliveries.add(input.commandId);
    const job: Job = { input, receivedAt: Date.now(), executed: false };
    jobs.set(input.commandId, job);
    schedule(job);
    success(res, { accepted: true }, 'OK', 202);
  });

  errors(app);
  return { app, dispose };
}
