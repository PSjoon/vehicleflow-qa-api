import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  AppError,
  vehicleId,
  type Action,
  type Command,
  type AuditEvent,
  type Result,
  type Scenario,
} from '../contracts.js';

export class Store extends EventEmitter {
  epoch: string = randomUUID();
  revision = 0;
  commands = new Map<string, Command>();
  keys = new Map<string, { action: Action; vehicleId: string; id: string }>();
  events: AuditEvent[] = [];

  vehicle = {
    id: vehicleId,
    name: 'Atlas E1',
    connectionStatus: 'ONLINE',
    knownDoorState: 'UNLOCKED',
    lastConfirmedAt: null as string | null,
  };

  scenario: Scenario = {
    mode: 'normal',
    executionDelayMs: 350,
    resultDelayMs: 0,
    scenarioVersion: 0,
  };

  constructor(
    public timeoutMs = 5000,
    public now: () => number = Date.now,
  ) {
    super();
  }

  assertVehicle(id: string) {
    if (id !== vehicleId)
      throw new AppError(404, 'VEHICLE_NOT_FOUND', 'Veículo não encontrado.');
  }

  command(id: string) {
    const item = this.commands.get(id);
    if (!item)
      throw new AppError(404, 'COMMAND_NOT_FOUND', 'Comando não encontrado.');
    return item;
  }

  snapshot() {
    return {
      streamEpoch: this.epoch,
      revision: this.revision,
      occurredAt: new Date(this.now()).toISOString(),
      vehicle: { ...this.vehicle },
      scenario: { ...this.scenario },
      commands: [...this.commands.values()]
        .reverse()
        .slice(0, 100)
        .map((c) => ({ ...c })),
    };
  }

  publish(event = 'state.updated') {
    this.revision++;
    this.emit('state', event, this.snapshot());
  }

  audit(id: string, type: string, details: Record<string, unknown> = {}) {
    this.events.push({
      id: randomUUID(),
      commandId: id,
      vehicleId,
      type,
      occurredAt: new Date(this.now()).toISOString(),
      details,
    });

    this.emit('audit', this.events.at(-1));
  }

  create(id: string, action: Action, key: string) {
    this.assertVehicle(id);
    const old = this.keys.get(key);

    if (old) {
      if (old.vehicleId !== id || old.action !== action)
        throw new AppError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Chave já utilizada para outro pedido.',
        );
      return { command: this.command(old.id), replay: true };
    }

    if (this.vehicle.connectionStatus === 'OFFLINE')
      throw new AppError(
        409,
        'VEHICLE_OFFLINE',
        'O veículo está offline. Reconecte-o antes de enviar comandos.',
      );

    this.expireDue();
    if ([...this.commands.values()].some((c) => c.status === 'PENDING'))
      throw new AppError(
        409,
        'COMMAND_PENDING',
        'Já existe um comando pendente para este veículo.',
      );

    const targetState = action === 'LOCK' ? 'LOCKED' : 'UNLOCKED';
    if (this.vehicle.knownDoorState === targetState)
      throw new AppError(
        409,
        'DOOR_ALREADY_IN_STATE',
        action === 'LOCK'
          ? 'As portas já estão travadas.'
          : 'As portas já estão destravadas.',
      );

    const command: Command = {
      id: randomUUID(),
      vehicleId: id,
      action,
      status: 'PENDING',
      createdAt: new Date(this.now()).toISOString(),
      expiresAt: new Date(this.now() + this.timeoutMs).toISOString(),
      completedAt: null,
      failureCode: null,
      scenarioVersion: this.scenario.scenarioVersion,
    };
    this.commands.set(command.id, command);
    this.keys.set(key, { action, vehicleId: id, id: command.id });

    this.audit(command.id, 'COMMAND_CREATED', {
      scenarioVersion: command.scenarioVersion,
      streamEpoch: this.epoch,
    });

    this.publish();
    return { command, replay: false };
  }

  finish(
    c: Command,
    status: 'EXPIRED' | 'CONFIRMED' | 'FAILED',
    failureCode: string | null = null,
  ) {
    if (c.status !== 'PENDING') return;
    c.status = status;
    c.failureCode = failureCode;
    c.completedAt = new Date(this.now()).toISOString();

    if (status === 'CONFIRMED') {
      this.vehicle.knownDoorState = c.action === 'LOCK' ? 'LOCKED' : 'UNLOCKED';
      this.vehicle.lastConfirmedAt = c.completedAt;
    }

    this.audit(c.id, 'COMMAND_' + status, { failureCode });
    this.publish();
  }

  expireDue() {
    for (const c of this.commands.values())
      if (c.status === 'PENDING' && this.now() >= Date.parse(c.expiresAt))
        this.finish(c, 'EXPIRED', 'CONFIRMATION_TIMEOUT');
  }

  result(r: Result) {
    if (r.streamEpoch !== this.epoch)
      return { accepted: false, reason: 'OLD_GENERATION' };
    const c = this.commands.get(r.commandId);

    if (!c || c.vehicleId !== r.vehicleId || c.action !== r.action) {
      this.audit(r.commandId, 'RESULT_IGNORED', { reason: 'MISMATCH' });
      return { accepted: false, reason: 'MISMATCH' };
    }

    this.expireDue();

    if (c.status !== 'PENDING') {
      this.audit(c.id, 'RESULT_IGNORED', {
        reason: 'TERMINAL',
        type: r.type,
      });

      return { accepted: false, reason: 'TERMINAL' };
    }

    if (r.type === 'executed') {
      this.audit(c.id, 'VEHICLE_EXECUTED');
      return { accepted: true };
    }

    this.finish(
      c,
      r.type === 'confirmed' ? 'CONFIRMED' : 'FAILED',
      r.type === 'failed' ? (r.failureCode ?? 'EXECUTION_FAILURE') : null,
    );
    return { accepted: true };
  }

  configure(scenario: Scenario) {
    this.scenario = scenario;
    this.vehicle.connectionStatus =
      scenario.mode === 'offline' ? 'OFFLINE' : 'ONLINE';
    this.publish();
  }

  reset(epoch: string) {
    this.epoch = epoch;
    this.revision = 0;
    this.commands.clear();
    this.keys.clear();
    this.events = [];
    this.vehicle = {
      id: vehicleId,
      name: 'Atlas E1',
      connectionStatus: 'ONLINE',
      knownDoorState: 'UNLOCKED',
      lastConfirmedAt: null,
    };
    this.scenario = {
      mode: 'normal',
      executionDelayMs: 350,
      resultDelayMs: 0,
      scenarioVersion: 0,
    };
    this.publish('state.snapshot');
  }
}
