import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { backup, DatabaseSync } from 'node:sqlite';
import { exchange } from './http.mjs';
import { createPulseServer, eventHeaders, pulseCommand } from './runtime.mjs';

const oldBinary = process.env.PULSE_LEGACY_GO_BINARY;
if (!oldBinary) throw new Error('Set PULSE_LEGACY_GO_BINARY to a Go v1 or Go v2 Pulse executable.');
const directory = await mkdtemp(join(tmpdir(), 'pulse-cutover-'));
const oldPath = join(directory, 'old', 'pulse.sqlite');
const snapshotPath = join(directory, 'snapshot.sqlite');
const rollbackPath = join(directory, 'rollback', 'pulse.sqlite');
const newPath = join(directory, 'new', 'pulse.db');
const hostKey = 'synthetic-cutover-owner';
const importEnv = { ...process.env, XDG_CACHE_HOME: join(directory, 'import-cache') };

async function startLegacy(path) {
  const child = spawn(resolve(oldBinary), [], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', PULSE_DB: path, PULSE_HOST_KEY: hostKey, PULSE_SECURE_COOKIE: 'false' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const result = once(child, 'close');
  const stderr = createInterface({ input: child.stderr });
  const lines = [];
  const close = async () => {
    child.kill('SIGTERM');
    const [code, signal] = await result;
    assert.ok(code === 0 || signal === 'SIGTERM', `legacy exit ${signal ?? code}: ${lines.join('\n')}`);
  };
  const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000);
  try {
    for await (const line of stderr) {
      lines.push(line);
      const server = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (server) return { server, close };
    }
    await close();
    throw new Error(`legacy binary did not start: ${lines.join('\n')}`);
  } finally {
    clearTimeout(timeout);
    stderr.close();
    child.stderr.resume();
  }
}

async function post(server, path, body, headers, status = 200) {
  const response = await exchange(server, path, { method: 'POST', body, headers });
  assert.equal(response.status, status, response.text());
  return response.json();
}

async function digest(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

const began = performance.now();
let legacy, rollback, core;
try {
  for (const path of [oldPath, rollbackPath, newPath]) await mkdir(dirname(path));
  legacy = await startLegacy(oldPath);
  const login = await exchange(legacy.server, '/api/host/login', {
    method: 'POST', body: { key: hostKey },
  });
  assert.equal(login.status, 200);
  const cookie = { cookie: login.headers['set-cookie'].split(';')[0] };
  const input = {
    title: 'Synthetic cutover', question: 'Choose one', options: ['First', 'Second'], requestId: 'old-event',
  };
  const activeSetup = await post(legacy.server, '/api/events', input, cookie, 201);
  const active = await post(legacy.server, `/api/events/${activeSetup.event.id}/commands`, {
    action: 'open_poll', expectedRevision: activeSetup.event.revision,
  }, cookie);
  const activePath = `/api/events/${active.event.id}`;
  const joined = await post(legacy.server, '/api/join', { link: active.event.joinLink });
  const oldGuest = { 'x-pulse-role': 'participant', authorization: `Bearer ${joined.token}` };
  const ballot = { optionId: active.poll.options[0].id, generation: active.poll.generation, requestId: 'old-vote' };
  const receipt = await post(legacy.server, `${activePath}/votes`, ballot, oldGuest);
  await post(legacy.server, `${activePath}/questions`, { text: 'Pre-cutover question', requestId: 'old-question' }, oldGuest);

  const closedSetup = await post(legacy.server, '/api/events', { ...input, title: 'Historical', requestId: 'closed-event' }, cookie, 201);
  const closedPath = `/api/events/${closedSetup.event.id}`;
  await post(legacy.server, `${closedPath}/commands`, { action: 'close_event', expectedRevision: closedSetup.event.revision }, cookie);
  const csv = await exchange(legacy.server, `${closedPath}/report.csv`, { headers: cookie });
  assert.equal(csv.status, 200);

  await legacy.close();
  legacy = null;
  const fenced = performance.now();
  const sourceDigest = await digest(oldPath);
  const oldDatabase = new DatabaseSync(oldPath, { readOnly: true });
  try {
    await backup(oldDatabase, snapshotPath);
  } finally {
    oldDatabase.close();
  }
  const original = await digest(snapshotPath);
  const args = ['--source', snapshotPath, '--db', newPath];
  await pulseCommand(['import-legacy', ...args], { env: importEnv });
  await pulseCommand(['verify-import', ...args], { env: importEnv });
  const verified = performance.now();
  assert.equal(await digest(oldPath), sourceDigest);
  assert.equal(await digest(snapshotPath), original);

  await copyFile(snapshotPath, rollbackPath);
  rollback = await startLegacy(rollbackPath);
  const restored = await exchange(rollback.server, `${activePath}/snapshot`, { headers: oldGuest });
  assert.equal(restored.status, 200);
  assert.equal(restored.json().myVote.optionId, ballot.optionId);
  assert.equal((await exchange(rollback.server, `${closedPath}/report.csv`, { headers: cookie })).text(), csv.text());
  await rollback.close();
  rollback = null;
  const rollbackChecked = performance.now();

  core = await createPulseServer({ dbPath: newPath, hostKey });
  const guest = eventHeaders('participant', joined.token);
  const display = eventHeaders('display', active.event.displayToken);
  assert.equal((await exchange(core.server, '/api/events', { headers: cookie })).status, 401);
  assert.equal((await exchange(core.server, `${activePath}/snapshot`, { headers: display })).json().poll.totalVotes, 1);
  assert.equal((await exchange(core.server, `${closedPath}/report.csv`, { headers: core.host })).text(), csv.text());
  assert.deepEqual(await post(core.server, `${activePath}/votes`, ballot, guest), receipt);
  const newQuestion = { text: 'Accepted after reopening', requestId: 'after-cutover' };
  const newReceipt = await post(core.server, `${activePath}/questions`, newQuestion, guest);
  await core.close();
  core = null;
  core = await createPulseServer({ dbPath: newPath, hostKey });
  assert.deepEqual(await post(core.server, `${activePath}/questions`, newQuestion, guest), newReceipt);
  assert.deepEqual(await post(core.server, `${activePath}/votes`, ballot, guest), receipt);
  assert.equal(await digest(snapshotPath), original);
  const completed = performance.now();
  console.log(JSON.stringify({
    scenario: 'Legacy Go cutover and pre-open rollback',
    importAndVerificationMS: Math.round(verified - fenced),
    oldBinaryRollbackCheckMS: Math.round(rollbackChecked - verified),
    fullRehearsalMS: Math.round(completed - began),
    legacyVoteReceiptsReplayed: 2,
    newWriteRecovered: true,
  }));
} finally {
  await core?.close();
  await rollback?.close();
  await legacy?.close();
  await rm(directory, { recursive: true, force: true });
}
