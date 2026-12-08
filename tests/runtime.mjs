import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function createPulseServer({ dbPath, hostKey }) {
  const binary = process.env.PULSE_TEST_BINARY ?? fileURLToPath(new URL('../pulse', import.meta.url));
  const child = spawn(binary, [], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', PULSE_DB: dbPath, PULSE_HOST_KEY: hostKey, PULSE_SECURE_COOKIE: 'false' },
    stdio: ['ignore', 'inherit', 'pipe'],
  });
  const exit = once(child, 'close');
  const stderr = createInterface({ input: child.stderr });
  try {
    const [line] = await once(stderr, 'line', { signal: AbortSignal.timeout(5000) });
    const address = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (!address) throw new Error(line);
    stderr.on('line', line => console.error(line));
    return {
      server: address,
      async close() {
        child.kill();
        await exit;
      },
    };
  } catch (error) {
    child.kill();
    await exit;
    throw error;
  }
}
