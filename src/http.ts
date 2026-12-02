import express, {
  type ErrorRequestHandler,
  type Express,
  type Response,
} from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { z, ZodError } from 'zod';
import { AppError } from './contracts.js';

export function success<T>(
  res: Response,
  data: T,
  message = 'OK',
  status = 200,
) {
  return res.status(status).json({ message, data });
}

export function baseApp(origin: string) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());

  app.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    res.setHeader('X-Request-ID', res.locals.requestId);
    if (req.headers.origin && req.headers.origin !== origin)
      return next(
        new AppError(403, 'ORIGIN_REJECTED', 'Origem não permitida.'),
      );
    next();
  });

  app.use(cors({ origin }));
  app.use(express.json({ limit: '16kb' }));

  app.get('/health', (_req, res) => {
    success(res, { status: 'ok' });
  });

  return app;
}

export function errors(app: Express) {
  app.use((_req, _res, next) =>
    next(new AppError(404, 'NOT_FOUND', 'Recurso não encontrado.')),
  );

  const handler: ErrorRequestHandler = (error, _req, res, _next) => {
    const status =
      error instanceof ZodError
        ? 400
        : error instanceof AppError
          ? error.statusCode
          : (error.status ?? 500);
    const code =
      error instanceof AppError
        ? error.code
        : status === 400
          ? 'INVALID_INPUT'
          : status === 413
            ? 'PAYLOAD_TOO_LARGE'
            : 'INTERNAL_ERROR';

    res.status(status).json({
      code,
      message:
        status >= 500
          ? 'Serviço temporariamente indisponível.'
          : error instanceof ZodError
            ? 'Entrada inválida.'
            : error.message,
      requestId: res.locals.requestId,
    });
  };

  app.use(handler);
}

export async function listen(app: Express, port: number): Promise<Server> {
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);

    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return server;
}

export async function close(server: Server) {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

export async function jsonFetch<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(2500),
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  if (!response.ok)
    throw new AppError(
      503,
      'DEPENDENCY_UNAVAILABLE',
      'Simulador indisponível.',
    );
  const body = z
    .object({ message: z.string().min(1), data: z.unknown() })
    .parse(await response.json());
  return body.data as T;
}
