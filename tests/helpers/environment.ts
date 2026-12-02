import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { createSimulator } from '../../src/simulator/app.js';
import { createApi } from '../../src/api/app.js';
import { listen, close } from '../../src/http.js';
import type { Command, AuditEvent, Scenario } from '../../src/contracts.js';

export interface Reply<T> {
  status: number;
  message: string;
  data: T;
  code?: string;
}
export interface Inspection {
  doorState: string;
  mode: string;
  receivedCount: number;
  executionAttemptCount: number;
  executionCount: number;
  pendingTasks: number;
  streamEpoch: string;
}

export async function until<T>(
  read: () => Promise<T>,
  matches: (value: T) => boolean,
  timeout = 2500,
): Promise<T> {
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const value = await read();
    if (matches(value)) return value;
    await delay(10);
  }

  throw new Error('Condição não observada no prazo.');
}

export async function startEnvironment() {
  const origin = 'http://127.0.0.1:5173';
  const simOptions = { apiUrl: '', origin, logger: false };
  const simulator = await createSimulator(simOptions);
  const simulatorServer = await listen(simulator.app, 0);
  const simulatorUrl =
    'http://127.0.0.1:' + (simulatorServer.address() as AddressInfo).port;
  const api = await createApi({
    simulatorUrl,
    origin,
    demo: true,
    timeoutMs: 180,
    logger: false,
  });
  const apiServer = await listen(api.app, 0);
  const baseUrl =
    'http://127.0.0.1:' + (apiServer.address() as AddressInfo).port;
  simOptions.apiUrl = baseUrl;
  const streams = new Set<AbortController>();

  async function http<T>(
    route: string,
    body?: unknown,
    method = 'POST',
    headers = {},
  ): Promise<Reply<T>> {
    const response = await fetch(baseUrl + route, {
      method: body === undefined ? 'GET' : method,
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, ...(await response.json()) };
  }

  async function data<T>(route: string) {
    const response = await http<T>(route);
    if (response.status !== 200) throw new Error('Falha ao consultar ' + route);
    return response.data;
  }

  async function configure(
    mode = 'normal',
    executionDelayMs = 10,
    resultDelayMs = 0,
  ) {
    const response = await http<Scenario>(
      '/demo/vehicles/vehicle-01/scenario',
      { mode, executionDelayMs, resultDelayMs },
      'PUT',
    );
    if (response.status !== 200)
      throw new Error('Configuração do cenário falhou.');
    return response.data;
  }

  async function reset() {
    const response = await http('/demo/reset', {});
    if (response.status !== 200) throw new Error('Reset falhou.');
    await configure();
  }

  async function command(action = 'LOCK', key: string = randomUUID()) {
    return {
      ...(await http<Command>(
        '/api/vehicles/vehicle-01/commands',
        { action },
        'POST',
        { 'Idempotency-Key': key },
      )),
      key,
    };
  }

  const state = (id: string) => data<Command>('/api/commands/' + id);
  const inspect = () => data<Inspection>('/demo/vehicles/vehicle-01/scenario');
  const events = (id: string) =>
    data<AuditEvent[]>('/api/commands/' + id + '/events');

  const terminal = (id: string, status: Command['status']) =>
    until(
      () => state(id),
      (c) => c.status === status,
    );

  async function confirmed(action = 'LOCK') {
    const accepted = await command(action);
    await terminal(accepted.data.id, 'CONFIRMED');
    return accepted;
  }

  async function openStream() {
    const abort = new AbortController();
    streams.add(abort);
    const response = await fetch(baseUrl + '/api/vehicles/vehicle-01/stream', {
      signal: abort.signal,
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    return {
      response,
      read: async () => decoder.decode((await reader.read()).value),
      close: () => {
        abort.abort();
        streams.delete(abort);
      },
    };
  }

  async function cleanupStreams() {
    for (const abort of streams) abort.abort();
    streams.clear();
    await until(
      async () => api.store.listenerCount('state'),
      (count) => count === 0,
    );
  }

  async function dispose() {
    await cleanupStreams();
    api.dispose();
    simulator.dispose();
    await Promise.all([close(apiServer), close(simulatorServer)]);
  }

  return {
    api,
    baseUrl,
    simulatorUrl,
    http,
    data,
    configure,
    reset,
    command,
    confirmed,
    state,
    inspect,
    events,
    terminal,
    openStream,
    cleanupStreams,
    dispose,
  };
}
