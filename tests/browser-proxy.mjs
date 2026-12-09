import { once } from 'node:events';
import { createServer, request } from 'node:http';

export async function createBrowserProxy(upstreamOrigin) {
  const upstreamHost = new URL(upstreamOrigin).host;
  const livePresenterStreams = new Set();
  const successfulStreams = new Set();
  let presenterInterrupted = false;
  let fallbackSnapshots = 0;
  let invalidCredentials = 0;
  let origin;

  const listener = createServer((incoming, downstream) => {
    const url = new URL(incoming.url, origin);
    const operation = incoming.method === 'GET'
      ? url.pathname.match(/^\/api\/events\/[^/]+\/(stream|snapshot)$/)?.[1]
      : null;
    const owner = Boolean(incoming.headers.authorization);
    const eventRole = incoming.headers['x-pulse-role'];
    const hasEventToken = Boolean(incoming.headers['x-pulse-event-token']);
    const presenter = eventRole === 'display';
    if (operation === 'stream') {
      const expectedCredentials = owner
        ? !eventRole && !hasEventToken
        : ['display', 'moderator', 'participant'].includes(eventRole) && hasEventToken;
      if (!expectedCredentials || url.search) invalidCredentials++;
    }

    // Require streamed presenter updates in steady state, and require
    // snapshot polling while the presenter stream is interrupted.
    if (presenter && ((operation === 'stream' && presenterInterrupted)
        || (operation === 'snapshot' && !presenterInterrupted))) {
      downstream.writeHead(503, { 'Cache-Control': 'no-store' }).end();
      return;
    }

    // Core's local project listener recognizes its own loopback authority.
    // Relay only the browser's same-origin value as the upstream origin.
    const headers = { ...incoming.headers, host: upstreamHost };
    if (headers.origin === origin) headers.origin = upstreamOrigin;
    const forwarded = request(upstreamOrigin + url.pathname + url.search, {
      method: incoming.method,
      headers,
    }, response => {
      downstream.writeHead(response.statusCode, response.headers);
      if (operation === 'stream' && response.statusCode === 200
          && response.headers['content-type']?.startsWith('text/event-stream')) {
        successfulStreams.add(owner ? 'host' : eventRole);
        if (presenter) livePresenterStreams.add(downstream);
        downstream.flushHeaders();
      }
      if (operation === 'snapshot' && presenter && presenterInterrupted && response.statusCode === 200) {
        fallbackSnapshots++;
      }
      response.on('error', () => downstream.destroy());
      response.pipe(downstream);
    });
    downstream.on('close', () => {
      livePresenterStreams.delete(downstream);
      forwarded.destroy();
    });
    forwarded.on('error', () => {
      if (downstream.headersSent) downstream.destroy();
      else downstream.writeHead(502).end();
    });
    incoming.pipe(forwarded);
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  origin = `http://127.0.0.1:${listener.address().port}`;

  return {
    origin,
    cutPresenterStreams() {
      presenterInterrupted = true;
      const active = livePresenterStreams.size;
      for (const stream of livePresenterStreams) stream.destroy();
      return active;
    },
    resumePresenterStreams() { presenterInterrupted = false; },
    evidence() {
      return { roles: [...successfulStreams].sort(), fallbackSnapshots, invalidCredentials };
    },
    async close() {
      const closed = once(listener, 'close');
      listener.close();
      listener.closeAllConnections();
      await closed;
    },
  };
}
