import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { exchange } from './http.mjs';

const binary = process.env.PULSE_TEST_BINARY ?? fileURLToPath(new URL('../pulse-linux-amd64', import.meta.url));

test('Drop can inspect Pulse without environment, credentials, or a writable app directory', () => {
  const output = execFileSync(binary, ['--drop-manifest'], {
    env: {}, cwd: '/proc', timeout: 5000,
  });
  assert.ok(output.length <= 16 * 1024);
  const manifest = JSON.parse(output);
  assert.equal(manifest.schema, 'drop.manifest/v1');
  assert.match(manifest.app, /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/);
  assert.equal(manifest.http_port, 8080);
  assert.equal(manifest.hook_port, 0);
  assert.equal(manifest.health, 'tcp');
  assert.deepEqual(manifest.hooks, []);
  assert.deepEqual(manifest.requires, ['persistent_volume']);
  assert.deepEqual(manifest.minimum, { memory_mib: 256, cpu_quarters: 1, disk_mib: 2048 });
});

test('the Drop guest serves the public hostname and reopens its mounted SQLite volume', async t => {
  const volume = await mkdtemp(join(tmpdir(), 'pulse-drop-'));
  t.after(() => rm(volume, { recursive: true, force: true }));
  let child;
  let exit;
  const stop = async () => { child?.kill(); await exit; };
  t.after(stop);
  const hostKey = 'drop-test-host-key';
  const publicHost = 'dev-pulse.apps.example.test';

  async function start(key, port) {
    // Drop supplies NIBRUN_DATA_DIR and PORT. Use a random port for the
    // restart tests, after checking the manifest port with no override.
    const env = { NIBRUN_DATA_DIR: volume, NIBRUN_HOSTNAME: publicHost };
    if (key) env.PULSE_HOST_KEY = key;
    if (port) env.PORT = port;
    child = spawn(binary, [], { env, cwd: '/proc', stdio: ['ignore', 'ignore', 'pipe'] });
    exit = once(child, 'close');
    const lines = createInterface({ input: child.stderr });
    const output = [];
    const timeout = setTimeout(() => child.kill(), 10000);
    try {
      for await (const line of lines) {
        output.push(line);
        const address = line.match(/http:\/\/\[::\]:(\d+)$/);
        if (address) return { url: `http://127.0.0.1:${address[1]}`, port: address[1] };
      }
      throw new Error(output.join('\n') || 'Guest stopped before opening its HTTP listener');
    } finally {
      clearTimeout(timeout);
    }
  }

  const headers = { host: publicHost, origin: `https://${publicHost}` };
  const blank = await start();
  assert.equal(blank.port, '8080');
  assert.equal((await exchange(blank.url, '/healthz', { headers })).status, 200);
  assert.equal((await exchange(blank.url, '/api/host/login', {
    method: 'POST', headers, body: { key: '' },
  })).json().error.code, 'host_unconfigured');
  await stop();

  const configured = await start(hostKey, '0');
  assert.equal((await exchange(configured.url, '/', { headers })).status, 200);
  const login = await exchange(configured.url, '/api/host/login', { method: 'POST', headers, body: { key: hostKey } });
  assert.equal(login.status, 200);
  assert.match(login.headers['set-cookie'], /; Secure/);
  const authenticated = { ...headers, cookie: login.headers['set-cookie'].split(';')[0] };
  const create = await exchange(configured.url, '/api/events', {
    method: 'POST', headers: authenticated,
    body: { title: 'Drop persistence', question: 'Does the volume persist?', options: ['Yes', 'No'], requestId: 'drop-1' },
  });
  assert.equal(create.status, 201);
  assert.ok((await readdir(volume)).includes('pulse.sqlite'));
  await stop();

  const restarted = await start(hostKey, '0');
  const events = await exchange(restarted.url, '/api/events', { headers: authenticated });
  assert.equal(events.status, 200);
  assert.equal(events.json().events[0].id, create.json().event.id);
});
