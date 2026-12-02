import { config } from '../config.js';
import { listen, close } from '../http.js';
import { createApi } from './app.js';
const api = await createApi({
  simulatorUrl: config.SIMULATOR_BASE_URL,
  origin: config.WEB_ORIGIN,
  demo: config.demo,
  timeoutMs: config.COMMAND_TIMEOUT_MS,
});
const server = await listen(api.app, config.API_PORT);
console.log('API: http://127.0.0.1:' + config.API_PORT);

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    api.dispose();
    void close(server).then(() => process.exit(0));
  });
