import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const dist = new URL('../internal/appconfig/ui/dist/', import.meta.url);

async function readerBundle(page) {
  const html = await readFile(new URL(page, dist), 'utf8');
  const roots = Array.from(html.matchAll(/(?:src|href)="\/assets\/([\w-]+\.js)"/g), match => match[1]);
  assert.ok(roots.length, `${page} must load an embedded JavaScript entry`);
  const seen = new Set();
  const sources = [];
  while (roots.length) {
    const name = roots.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const source = await readFile(new URL(`assets/${name}`, dist), 'utf8');
    sources.push(source);
    for (const [, imported] of source.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']\.\/([\w-]+\.js)["']/g)) {
      roots.push(imported);
    }
  }
  return sources.join('\n');
}

test('Core owner sign-in and report download stay in the host entry', async () => {
  const ownerOnly = /pulse\.reader\.auth|auth-with-password|auth-with-otp|auth-refresh|\/api\/drop\/sign-in|\/report\.csv/;
  assert.match(await readerBundle('index.html'), ownerOnly);
  for (const page of ['join.html', 'present.html', 'moderate.html']) {
    assert.doesNotMatch(await readerBundle(page), ownerOnly, page);
  }
});
