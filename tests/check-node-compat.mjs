import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createPulseServer, eventHeaders, pulseCommand } from './runtime.mjs';
import { exchange } from './http.mjs';

const nodeServer = process.env.PULSE_NODE_SERVER;
if (!nodeServer) throw new Error('Set PULSE_NODE_SERVER to the original Node app’s server/index.mjs.');
const { createPulseServer: startNode } = await import(pathToFileURL(resolve(nodeServer)).href);

const directory = await mkdtemp(join(tmpdir(), 'pulse-compat-'));
const config = { hostKey: 'compatibility-test-key', dbPath: join(directory, 'pulse.sqlite') };
const destination = join(directory, 'core', 'pulse.db');
const node = startNode(config);
let app;
try {
  node.server.listen(0, '127.0.0.1');
  await once(node.server, 'listening');
  const origin = `http://127.0.0.1:${node.server.address().port}`;
  const post = (server, path, body, headers) => exchange(server, path, { method: 'POST', body, headers });
  const login = await post(origin, '/api/host/login', { key: config.hostKey });
  const oldHost = { cookie: login.headers['set-cookie'].split(';')[0] };
  const creation = {
    title: 'Compatibility',
    question: 'Choose\u2028one',
    options: ['First', 'Second'],
    requestId: 'original-creation',
  };
  const { event, poll } = (await post(origin, '/api/events', creation, oldHost)).json();
  const path = `/api/events/${event.id}`;
  const { token } = (await post(origin, '/api/join', { code: event.code })).json();
  const oldGuest = { 'x-pulse-role': 'participant', authorization: `Bearer ${token}` };
  const open = await post(origin, `${path}/commands`, { action: 'open_poll', expectedRevision: event.revision }, oldHost);
  assert.equal(open.status, 200);
  const ballot = { optionId: poll.options[0].id, generation: open.json().poll.generation, requestId: 'old-vote' };
  const accepted = await post(origin, `${path}/votes`, ballot, oldGuest);
  assert.equal(accepted.status, 200);
  const question = await post(origin, `${path}/questions`, { text: 'Still waiting for the host', requestId: 'old-question' }, oldGuest);
  assert.equal(question.status, 200, question.text());
  await node.close();

  const snapshot = await readFile(config.dbPath);
  await mkdir(dirname(destination));
  const env = { ...process.env, XDG_CACHE_HOME: join(directory, 'import-cache') };
  const sourceArgs = ['--source', config.dbPath, '--db', destination];
  await pulseCommand(['import-legacy', ...sourceArgs], { env });
  await pulseCommand(['verify-import', ...sourceArgs], { env });
  await pulseCommand(['import-legacy', ...sourceArgs], { env });
  assert.deepEqual(await readFile(config.dbPath), snapshot);

  app = await createPulseServer({ ...config, dbPath: destination });
  const staleOwner = await exchange(app.server, '/api/events', { headers: oldHost });
  assert.equal(staleOwner.status, 401);
  const duplicate = await post(app.server, '/api/events', creation, app.host);
  assert.equal(duplicate.status, 201, duplicate.text());
  assert.equal(duplicate.json().event.id, event.id);
  for (const screen of [`/join/${event.joinLink}`, `/present/${event.id}`, `/moderate/${event.id}`]) {
    const page = await exchange(app.server, screen);
    assert.equal(page.status, 200, screen);
    assert.match(page.headers['content-type'], /text\/html/);
  }
  const display = eventHeaders('display', event.displayToken);
  const projection = await exchange(app.server, `${path}/snapshot`, { headers: display });
  assert.equal(projection.status, 200);
  assert.equal(projection.json().poll.totalVotes, 1);
  assert.equal(projection.json().questions.length, 0);
  const moderator = await exchange(app.server, `${path}/snapshot`, { headers: eventHeaders('moderator', event.moderatorToken) });
  assert.equal(moderator.status, 200);
  assert.equal(moderator.json().questions[0].status, 'pending');
  const retry = await post(app.server, `${path}/votes`, ballot, eventHeaders('participant', token));
  assert.equal(retry.status, 200, retry.text());
  assert.deepEqual(retry.json(), accepted.json());
  console.log('Core imported Node v1, preserved guest access and pending Q&A, and replayed the same vote receipt.');
} finally {
  await app?.close();
  await node.close();
  await rm(directory, { recursive: true, force: true });
}
