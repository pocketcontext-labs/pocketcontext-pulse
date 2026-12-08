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
  await page.route('**/api/host/session', route => route.fulfill({ json: { role: 'host' } }));
  await page.route('**/api/events', route => route.fulfill({ json: { events: [] } }));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create an event' });
  await dialog.waitFor();
  const controls = await page.evaluate(async () => {
    const { agent } = await import('/tests/agent-bridge.js');
    return agent.snapshot().filter(entry => !entry.offPage && entry.component !== 'more');
  });
  assert.ok(controls.every(control => control.label), JSON.stringify(controls));
  for (const label of ['Event name', 'Poll question', 'Choice 1', 'Choice 2', 'Audience results']) {
    assert.ok(controls.some(control => control.label === label), `Missing ${label}`);
  }
  const result = await page.evaluate(async () => {
    const { agent } = await import('/tests/agent-bridge.js');
    return agent.act({ steps: [
      { ref: 'Event name', action: 'setValue', args: ['Quarterly all-hands'] },
      { ref: 'Audience results', action: 'setValue', args: ['Show after the poll closes'] },
    ] });
  });
  assert.equal(result.ok, true, result.error?.message);
  assert.equal(await dialog.getByLabel('Event name').inputValue(), 'Quarterly all-hands');
  assert.match(await dialog.getByRole('combobox', { name: 'Audience results' }).innerText(), /Show after the poll closes/);
  console.log('The ui-sdk agent discovered the event form and changed its name and visibility.');
} finally {
  await browser?.close();
  await server.close();
}
