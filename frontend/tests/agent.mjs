import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const { chromium } = await import(process.env.PULSE_PLAYWRIGHT_MODULE ?? 'playwright');
const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  optimizeDeps: { include: ['@ui-sdk/react/agent', '@ui-sdk/react/toggle'] },
  server: { host: '127.0.0.1', port: 0 },
});
let browser;
try {
  await server.listen();
  const port = server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: process.env.PULSE_CHROMIUM_EXECUTABLE });
  const page = await browser.newPage();
  const event = { id: 'event-1', title: 'Quarterly all-hands', code: '123456', status: 'ready', revision: 1 };
  const owner = { token: 'test-owner', record: { collectionName: 'users', id: 'local-owner' } };
  await page.addInitScript(session => localStorage.setItem('pulse.reader.auth', JSON.stringify(session)), owner);
  await page.route('**/api/collections/users/auth-refresh', route => route.fulfill({ json: owner }));
  await page.route('**/api/events/event-1/stream', route => route.abort());
  await page.route('**/api/events', route => route.fulfill({ json: { events: [event] } }));
  await page.route('**/api/events/event-1/snapshot', route => route.fulfill({ json: {
    event, version: 1, poll: null, polls: [], questions: [],
  } }));
  await page.goto(`http://127.0.0.1:${port}/?event=${event.id}`);

  async function checkControls(labels) {
    const controls = await page.evaluate(async () => {
      const { agent } = await import('/tests/agent-bridge.js');
      return agent.snapshot().filter(entry => !entry.offPage && entry.component !== 'more');
    });
    assert.ok(controls.every(control => control.label), JSON.stringify(controls));
    for (const label of labels) {
      assert.ok(controls.some(control => control.label === label), `Missing ${label}`);
    }
  }

  async function act(steps) {
    const result = await page.evaluate(async steps => {
      const { agent } = await import('/tests/agent-bridge.js');
      return agent.act({ steps });
    }, steps);
    assert.equal(result.ok, true, result.error?.message);
  }

  await page.getByRole('button', { name: 'New event' }).click();
  const eventDialog = page.getByRole('dialog', { name: 'Create an event' });
  await eventDialog.waitFor();
  await checkControls(['Event name']);
  await act([{ ref: 'Event name', action: 'setValue', args: ['Quarterly all-hands'] }]);
  assert.equal(await eventDialog.getByLabel('Event name').inputValue(), 'Quarterly all-hands');
  await eventDialog.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Add poll', exact: true }).click();
  const pollDialog = page.getByRole('dialog', { name: 'Add poll' });
  await pollDialog.waitFor();
  await checkControls(['Poll question', 'Question type', 'Choice 1', 'Choice 2', 'Audience results']);
  await act([
    { ref: 'Poll question', action: 'setValue', args: ['Where can we follow up?'] },
    { ref: 'Question type', action: 'setValue', args: ['Email'] },
    { ref: 'Audience results', action: 'setValue', args: ['Show after the poll closes'] },
  ]);
  assert.equal(await pollDialog.getByLabel('Poll question').inputValue(), 'Where can we follow up?');
  assert.match(await pollDialog.getByRole('combobox', { name: 'Question type' }).innerText(), /Email/);
  assert.match(await pollDialog.getByRole('combobox', { name: 'Audience results' }).innerText(), /Show after the poll closes/);
  await checkControls(['Answer placeholder (optional)']);
  console.log('The ui-sdk agent discovered the event form and edited a typed poll.');
} finally {
  await browser?.close();
  await server.close();
}
