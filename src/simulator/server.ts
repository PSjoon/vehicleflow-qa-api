import { config } from '../config.js';
import { listen, close } from '../http.js';
import { createSimulator } from './app.js';
const simulator = await createSimulator({
  apiUrl: config.API_INTERNAL_BASE_URL,
  origin: config.WEB_ORIGIN,
});
const server = await listen(simulator.app, config.SIMULATOR_PORT);
console.log('Simulador: http://127.0.0.1:' + config.SIMULATOR_PORT);

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    simulator.dispose();
    void close(server).then(() => process.exit(0));
  });
