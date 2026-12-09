import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowserProxy } from './browser-proxy.mjs';
import { createPulseServer } from './runtime.mjs';

const { chromium } = await import(process.env.PULSE_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = await mkdtemp(join(tmpdir(), 'pulse-browser-'));
const hostKey = 'browser-smoke-host-key';
const app = await createPulseServer({ dbPath: join(directory, 'pulse.sqlite'), hostKey });
const proxied = process.env.PULSE_BROWSER_PROXY === '1';
const proxy = proxied ? await createBrowserProxy(app.server) : null;
const origin = proxy?.origin ?? app.server;
const browsers = [];
const pageErrors = [];

async function newBrowserSession(viewport) {
  const browser = await chromium.launch({ executablePath: process.env.PULSE_CHROMIUM_EXECUTABLE });
  browsers.push(browser);
  return browser.newContext({ viewport });
}

async function pageFrom(context, target) {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', failure => pageErrors.push(failure.message));
  await page.goto(new URL(target, origin).href);
  return page;
}

try {
  const organizer = await newBrowserSession({ width: 1440, height: 900 });
  const guest = await newBrowserSession({ width: 320, height: 720 });
  const moderatorSession = await newBrowserSession({ width: 1000, height: 850 });
  const presenterSession = proxied
    ? await organizer.browser().newContext({ colorScheme: 'dark', viewport: { width: 1440, height: 900 } })
    : organizer;
  let host = await pageFrom(organizer, '/');
  await host.getByLabel('Host password').fill(hostKey);
  await host.getByRole('button', { name: 'Sign in', exact: true }).click();
  const newEvent = host.getByRole('button', { name: 'New event' });
  await newEvent.press('Enter');
  const eventDialog = host.getByRole('dialog', { name: 'Create an event' });
  await eventDialog.waitFor();
  await host.waitForFunction(() => document.activeElement?.id === 'event-title');
  await host.keyboard.press('Escape');
  await eventDialog.waitFor({ state: 'hidden' });
  await host.waitForFunction(() => document.activeElement?.textContent?.trim() === 'New event');
  await newEvent.click();
  await host.getByLabel('Event name').fill('December all-hands');
  await host.getByRole('dialog').getByRole('button', { name: 'Create event' }).click();
  await host.getByRole('heading', { name: 'December all-hands' }).waitFor();
  await host.getByRole('button', { name: 'Add poll', exact: true }).click();
  await host.getByLabel('Poll question', { exact: true }).fill('What should we focus on next?');
  await host.getByLabel('Choice 1').fill('Product quality');
  await host.getByLabel('Choice 2').fill('Faster delivery');
  await host.getByRole('button', { name: 'Save poll', exact: true }).click();
  await host.emulateMedia({ colorScheme: 'dark' });
  await host.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  const themeToggle = host.getByRole('button', { name: 'Dark mode', exact: true });
  assert.equal(await themeToggle.getAttribute('aria-pressed'), 'true');
  await themeToggle.click();
  await host.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  assert.equal(await themeToggle.getAttribute('aria-pressed'), 'false');
  if (process.env.PULSE_SCREENSHOTS_DIR) await host.screenshot({ path: join(process.env.PULSE_SCREENSHOTS_DIR, 'pulse-light.png') });
  await themeToggle.click();
  await host.reload();
  await host.getByRole('heading', { name: 'December all-hands' }).waitFor();
  assert.equal(await themeToggle.getAttribute('aria-pressed'), 'true');
  await host.emulateMedia({ colorScheme: 'light' });
  assert.equal(await host.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark');
  if (process.env.PULSE_SCREENSHOTS_DIR) await host.screenshot({ path: join(process.env.PULSE_SCREENSHOTS_DIR, 'pulse-dark.png') });


  const privatePoll = 'Leave feedback for the host';
  await host.getByRole('button', { name: 'Add poll', exact: true }).click();
  const pollEditor = host.getByRole('dialog', { name: 'Add poll' });
  await pollEditor.getByLabel('Poll question', { exact: true }).fill(privatePoll);
  await pollEditor.getByLabel('Question type', { exact: true }).click();
  await host.getByRole('option', { name: 'Short text', exact: true }).click();
  await pollEditor.getByRole('button', { name: 'Save poll', exact: true }).click();
  await pollEditor.waitFor({ state: 'hidden' });

  const presenterLink = await host.getByRole('link', { name: 'Present', exact: true }).getAttribute('href');
  const moderatorLink = await host.getByRole('link', { name: 'Open moderator view' }).getAttribute('href');
  const presenter = await pageFrom(presenterSession, presenterLink);
  const moderator = await pageFrom(moderatorSession, moderatorLink);
  assert.equal(await presenter.getByRole('button', { name: 'Dark mode', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await moderator.getByRole('button', { name: 'Dark mode', exact: true }).getAttribute('aria-pressed'), 'false');
  const qr = presenter.getByRole('img', { name: /Scan this QR code/ });
  await qr.waitFor();
  assert.ok((await qr.locator('path').getAttribute('d')).length > 100);
  if (process.env.PULSE_QR_TEST_IMAGE) await qr.screenshot({ path: process.env.PULSE_QR_TEST_IMAGE });
  const joinLink = await presenter.getByRole('link', { name: /Open the event join page/ }).getAttribute('href');

  await host.locator('.console-poll-row').filter({ hasText: 'What should we focus on next?' }).getByRole('button', { name: 'Open poll' }).click();
  await host.getByRole('button', { name: 'Close poll' }).waitFor();
  const hostEventUrl = host.url();
  await host.close();

  let voteAttempts = 0;
  await guest.route('**/api/events/*/votes', async route => {
    voteAttempts++;
    if (voteAttempts > 1) return route.continue();
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.abort();
  });
  const attendee = await pageFrom(guest, joinLink);
  await attendee.getByRole('radio', { name: 'Product quality' }).press('Space');
  const retriedVote = attendee.waitForResponse(response => response.url().endsWith('/votes') && response.status() === 200);
  await attendee.getByRole('button', { name: 'Submit vote' }).click();
  await attendee.getByText('Vote submitted.', { exact: true }).waitFor();
  await presenter.locator('.aud-total').getByText('1 vote', { exact: true }).waitFor();
  await retriedVote;
  assert.equal(voteAttempts, 2);
  const isLiveStream = response => response.url().endsWith('/stream') && response.status() === 200;
  const reloadedStream = proxy && presenter.waitForResponse(isLiveStream);
  await presenter.reload();
  await presenter.locator('.aud-total').getByText('1 vote', { exact: true }).waitFor();
  await reloadedStream;
  await attendee.reload();
  await attendee.getByText('Vote submitted.', { exact: true }).waitFor();
  assert.equal(await attendee.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  const question = 'Can we see the roadmap?';
  await attendee.getByRole('tab', { name: 'Poll' }).press('ArrowRight');
  assert.equal(await attendee.getByRole('tab', { name: /Q&A/ }).getAttribute('aria-selected'), 'true');
  await attendee.getByLabel('Ask a question').fill(question);
  host = await pageFrom(organizer, hostEventUrl);
  const prepared = host.locator('.console-poll-row').filter({ hasText: privatePoll });
  if (proxy) assert.ok(proxy.cutPresenterStreams() > 0, 'proxy cut an active presenter stream');
  await prepared.getByRole('button', { name: 'Open poll', exact: true }).click();
  await presenter.getByText(privatePoll, { exact: true }).waitFor();
  if (proxy) {
    assert.ok(proxy.evidence().fallbackSnapshots > 0, 'presenter updated through snapshot polling');
    const resumedStream = presenter.waitForResponse(isLiveStream);
    proxy.resumePresenterStreams();
    await resumedStream;
  }
  assert.equal(await attendee.getByLabel('Ask a question').inputValue(), question);
  await attendee.getByRole('button', { name: 'Send question' }).click();
  await moderator.getByText(question).waitFor();
  assert.equal(await presenter.getByText(question).count(), 0);
  await moderator.getByRole('button', { name: 'Approve', exact: true }).click();
  await presenter.getByText(question).waitFor();

  await attendee.getByRole('tab', { name: 'Poll' }).click();
  const privateAnswer = 'Feedback only the host can read';
  await attendee.getByLabel('Your answer').fill(privateAnswer);
  await attendee.getByRole('button', { name: 'Submit response' }).click();
  await attendee.getByText('Response submitted.', { exact: true }).waitFor();
  await presenter.locator('.aud-total').getByText('1 response', { exact: true }).waitFor();
  assert.equal(await presenter.getByText(privateAnswer, { exact: true }).count(), 0);
  await prepared.getByRole('button', { name: 'View results' }).click();
  const results = host.getByRole('dialog', { name: 'Poll results' });
  await results.getByText(privateAnswer, { exact: true }).waitFor();
  await host.keyboard.press('Escape');
  await results.waitFor({ state: 'hidden' });

  const closeButton = host.getByRole('button', { name: 'Close event', exact: true });
  if (!await closeButton.isVisible()) {
    await host.getByRole('button', { name: 'December all-hands', exact: true }).first().click();
  }
  await closeButton.click();
  const confirmation = host.getByRole('alertdialog', { name: 'Close this event?' });
  await confirmation.getByRole('button', { name: 'Close event and finish' }).click();
  const download = host.getByRole('button', { name: 'Download CSV' });
  await download.waitFor();
  const downloaded = host.waitForEvent('download');
  await download.click();
  const exportFile = await downloaded;
  const csv = await readFile(await exportFile.path(), 'utf8');
  assert.match(csv, /"Product quality",1/);
  assert.match(csv, /"Faster delivery",0/);
  assert.ok(csv.includes(privateAnswer));
  if (proxy) {
    const access = host.getByRole('button', { name: 'Manage access' });
    await access.click();
    await host.getByRole('button', { name: 'Reset presenter link' }).click();
    await presenter.getByRole('heading', { name: 'Presenter view unavailable' }).waitFor();
    await access.click();
    await host.getByRole('button', { name: 'Reset moderator link' }).click();
    await moderator.getByRole('heading', { name: 'Moderator link unavailable' }).waitFor();

    const { roles, fallbackSnapshots, invalidCredentials } = proxy.evidence();
    assert.deepEqual(roles, ['display', 'host', 'moderator', 'participant']);
    assert.equal(invalidCredentials, 0);
    console.log(`Passed proxy-backed Chromium workflow in four independent sessions (${fallbackSnapshots} fallback snapshots).`);
  } else {
    console.log('Passed Chromium workflow with independent host, attendee and moderator sessions.');
  }
  assert.deepEqual(pageErrors, []);
} finally {
  await Promise.all(browsers.map(browser => browser.close()));
  await proxy?.close();
  await app.close();
  await rm(directory, { recursive: true, force: true });
}
