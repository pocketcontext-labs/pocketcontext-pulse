import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createPulseServer as startGo } from './runtime.mjs';
import { exchange } from './http.mjs';

const nodeServer = process.env.PULSE_NODE_SERVER;
if (!nodeServer) throw new Error('Set PULSE_NODE_SERVER to the original Node app’s server/index.mjs.');
const { createPulseServer: startNode } = await import(pathToFileURL(resolve(nodeServer)).href);

const directory = await mkdtemp(join(tmpdir(), 'pulse-compat-'));
const config = { hostKey: 'compatibility-test-key', dbPath: join(directory, 'pulse.sqlite') };
const node = startNode(config);
let go;
try {
  node.server.listen(0, '127.0.0.1');
  await once(node.server, 'listening');
  const origin = `http://127.0.0.1:${node.server.address().port}`;
  const post = (server, path, body, headers) => exchange(server, path, { method: 'POST', body, headers });
  const login = await post(origin, '/api/host/login', { key: config.hostKey });
  const host = { cookie: login.headers['set-cookie'].split(';')[0] };
  const creation = {
    title: 'Compatibility',
    question: 'Choose\u2028one',
    options: ['First', 'Second'],
    requestId: 'original-creation',
  };
  const { event, poll } = (await post(origin, '/api/events', creation, host)).json();
  const path = `/api/events/${event.id}`;
  const { token } = (await post(origin, '/api/join', { code: event.code })).json();
  const guest = { 'x-pulse-role': 'participant', authorization: `Bearer ${token}` };
  const open = await post(origin, `${path}/commands`, { action: 'open_poll', expectedRevision: event.revision }, host);
  assert.equal(open.status, 200);
  const ballot = { optionId: poll.options[0].id, generation: open.json().poll.generation, requestId: 'old-vote' };
  const accepted = await post(origin, `${path}/votes`, ballot, guest);
  assert.equal(accepted.status, 200);
  await node.close();

  go = await startGo(config);
  const duplicate = await post(go.server, '/api/events', creation, host);
  assert.equal(duplicate.status, 201);
  assert.equal(duplicate.json().event.id, event.id);
  const display = { 'x-pulse-role': 'display', authorization: `Bearer ${event.displayToken}` };
  const projection = await exchange(go.server, `${path}/snapshot`, { headers: display });
  assert.equal(projection.status, 200);
  assert.equal(projection.json().poll.totalVotes, 1);
  const retry = await post(go.server, `${path}/votes`, ballot, guest);
  assert.deepEqual(retry.json(), accepted.json());
  console.log('Go reopened the Node database and honored existing sessions, display access and vote receipts.');
} finally {
  await go?.close();
  await node.close();
  await rm(directory, { recursive: true, force: true });
}
