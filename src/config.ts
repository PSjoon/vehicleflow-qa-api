import 'dotenv/config';
import { z } from 'zod';

const localUrl = z
  .string()
  .url()
  .refine((value) => {
    const u = new URL(value);
    return (
      u.protocol === 'http:' &&
      ['127.0.0.1', 'localhost'].includes(u.hostname) &&
      !u.username &&
      !u.password
    );
  }, 'Use uma URL HTTP de loopback.');

const env = z
  .object({
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    SIMULATOR_PORT: z.coerce.number().int().min(1).max(65535).default(3002),
    COMMAND_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(60000)
      .default(5000),
    SIMULATOR_BASE_URL: localUrl.default('http://127.0.0.1:3002'),
    API_INTERNAL_BASE_URL: localUrl.default('http://127.0.0.1:3001'),
    WEB_ORIGIN: localUrl.default('http://127.0.0.1:5173'),
    ENABLE_DEMO_CONTROLS: z.enum(['true', 'false']).default('false'),
  })
  .parse(process.env);

export const config = { ...env, demo: env.ENABLE_DEMO_CONTROLS === 'true' };
