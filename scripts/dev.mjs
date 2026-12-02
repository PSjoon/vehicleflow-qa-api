import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import 'dotenv/config';
const children = [];
let closing = false;

function stop(code = 0) {
  if (closing) return;
  closing = true;
  for (const child of children) child.kill();
  process.exitCode = code;
}

function start(file) {
  const child = spawn(process.execPath, ['--import', 'tsx', file], {
    stdio: 'inherit',
    env: process.env,
  });

  children.push(child);

  child.on('exit', (code) => {
    if (!closing) stop(code ?? 1);
  });

  return child;
}

start('src/simulator/server.ts');
const url = process.env.SIMULATOR_BASE_URL ?? 'http://127.0.0.1:3002';
let ready = false;

for (let n = 0; n < 60 && !closing; n++) {
  try {
    const response = await fetch(url + '/health');

    if (response.ok) {
      ready = true;
      break;
    }
  } catch {}

  await delay(200);
}

if (ready) start('src/api/server.ts');
else {
  console.error('Simulador não iniciou.');
  stop(1);
}

process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
