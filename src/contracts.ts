import { z } from 'zod';
export const vehicleId = 'vehicle-01';
export const actionSchema = z.enum(['LOCK', 'UNLOCK']);

export const scenarioSchema = z
  .object({
    mode: z.enum(['normal', 'offline', 'delay', 'failure']),
    executionDelayMs: z.number().int().min(0).max(30000).default(350),
    resultDelayMs: z.number().int().min(0).max(30000).default(0),
  })
  .strict();

export type Scenario = z.infer<typeof scenarioSchema> & {
  scenarioVersion: number;
};
export type Action = z.infer<typeof actionSchema>;
export type Status = 'PENDING' | 'CONFIRMED' | 'FAILED' | 'EXPIRED';
export interface Command {
  id: string;
  vehicleId: string;
  action: Action;
  status: Status;
  createdAt: string;
  expiresAt: string;
  completedAt: string | null;
  failureCode: string | null;
  scenarioVersion: number;
}
export interface AuditEvent {
  id: string;
  commandId: string;
  vehicleId: string;
  type: string;
  occurredAt: string;
  details: Record<string, unknown>;
}

export const resultSchema = z
  .object({
    commandId: z.string().uuid(),
    vehicleId: z.string(),
    action: actionSchema,
    streamEpoch: z.string().uuid(),
    type: z.enum(['executed', 'confirmed', 'failed']),
    failureCode: z.string().max(100).optional(),
  })
  .strict();

export type Result = z.infer<typeof resultSchema>;

export const deliverySchema = z
  .object({
    commandId: z.string().uuid(),
    vehicleId: z.literal(vehicleId),
    action: actionSchema,
    expiresAt: z.string().datetime(),
    streamEpoch: z.string().uuid(),
  })
  .strict();

export type Delivery = z.infer<typeof deliverySchema>;
export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
