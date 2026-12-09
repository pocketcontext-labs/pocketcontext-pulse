import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { exchange } from './http.mjs';

export const pulseBinary = process.env.PULSE_TEST_BINARY ?? fileURLToPath(new URL('../pocketcontext-pulse', import.meta.url));
export const ownerPath = '/api/collections/users/auth-with-password';
export const ownerIdentity = 'me@pulse.localhost';

export function eventHeaders(role, token) {
  return { 'x-pulse-role': role, 'x-pulse-event-token': token };
}

export async function freePort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  listener.close();
  await once(listener, 'close');
  return port;
}

export async function pulseCommand(args, { input, env = process.env } = {}) {
  const child = spawn(pulseBinary, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const result = once(child, 'close');
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', data => { output += data; });
  }
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000);
  try {
    const [code, signal] = await result;
    if (code !== 0) throw new Error(`${args[0]} failed (${signal ?? code}): ${output}`);
    return output;
  } finally {
    clearTimeout(timeout);
  }
}

export async function createPulseServer({ dbPath, hostKey }) {
  const directory = await mkdtemp(join(tmpdir(), 'pulse-runtime-'));
  const db = dbPath === ':memory:' ? join(directory, 'pulse.db') : dbPath;
  const port = await freePort();
  const server = `http://127.0.0.1:${port}`;
  const env = { ...process.env, XDG_CACHE_HOME: join(directory, 'cache') };
  const child = spawn(pulseBinary, ['serve', '--db', db, '--tcp-only', '--port', String(port)], {
    env, stdio: ['ignore', 'ignore', 'pipe'],
  });
  const exit = once(child, 'close');
  let output = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => { output += data; });

  async function close() {
    try {
      child.kill();
      const timeout = setTimeout(() => child.kill('SIGKILL'), 12_000);
      try {
        const [code, signal] = await exit;
        if (code !== 0) throw new Error(`Pulse stopped (${signal ?? code}): ${output}`);
      } finally {
        clearTimeout(timeout);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  try {
    const deadline = Date.now() + 10_000;
    while (true) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('Pulse stopped before opening its listener');
      const info = await exchange(server, '/api/bundle/instance').catch(() => null);
      if (info?.status === 200 && info.json().app === 'pc-pulse') break;
      if (Date.now() >= deadline) throw new Error('Pulse did not open its listener');
      await pause(40);
    }
    const signIn = () => exchange(server, ownerPath, {
      method: 'POST', body: { identity: ownerIdentity, password: hostKey },
    });
    let login = await signIn();
    if (login.status !== 200) {
      await pulseCommand(['init', '--db', db, '--password-stdin'], { input: hostKey + '\n', env });
      login = await signIn();
    }
    if (login.status !== 200) throw new Error(`Core owner sign-in failed: ${login.text()}`);
    return { server, host: { authorization: `Bearer ${login.json().token}` }, close };
  } catch (error) {
    await close().catch(() => {});
    throw new Error(`${error.message}\n${output}`, { cause: error });
  }
}
