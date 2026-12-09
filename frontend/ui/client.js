import { useEffect, useEffectEvent, useState } from 'react';

export function eventPath(eventId, suffix = '') {
  return `/api/events/${encodeURIComponent(eventId)}${suffix}`;
}

export function accessHeaders({ role, token }) {
  if (!token) return {};
  if (role === 'host') return { Authorization: `Bearer ${token}` };
  return { 'X-Pulse-Role': role, 'X-Pulse-Event-Token': token };
}

async function responseError(response) {
  const result = await response.json().catch(() => null);
  return Object.assign(new Error(result?.error?.message ?? result?.message ?? 'Pulse could not complete the request.'), {
    status: response.status,
    code: result?.error?.code,
    details: result?.error?.details,
  });
}

export async function api(path, { method = 'GET', body, role, token, signal, download = false } = {}) {
  const headers = { Accept: download ? 'text/csv' : 'application/json', ...accessHeaders({ role, token }) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw await responseError(response);
  return download ? response.blob() : response.json();
}

export async function readEventStream(body, onEvent) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let name = '';
  let data = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (!line) {
          if (data.length) onEvent(name || 'message', data.join('\n'));
          name = '';
          data = [];
        } else if (line.startsWith('event:')) {
          name = line.slice(6).replace(/^ /, '');
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''));
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function useLiveSnapshot({ eventId, role, token, onSnapshot, onError }) {
  const [status, setStatus] = useState('connecting');
  const receive = useEffectEvent((snapshot) => onSnapshot?.(snapshot));
  const fail = useEffectEvent((error) => onError?.(error));

  useEffect(() => {
    if (!eventId || !token) return;
    const controller = new AbortController();
    const snapshotPath = eventPath(eventId, '/snapshot');
    let pollTimer;
    let reconnectTimer;
    let polling = false;
    let latestVersion = -1;
    let pollFailures = 0;
    let streamFailures = 0;

    function update(snapshot) {
      if (controller.signal.aborted || snapshot.version < latestVersion) return;
      latestVersion = snapshot.version;
      receive(snapshot);
    }

    function stopPolling() {
      polling = false;
      window.clearTimeout(pollTimer);
    }

    function stop() {
      controller.abort();
      stopPolling();
      window.clearTimeout(reconnectTimer);
    }

    function terminal(error) {
      if (![401, 403, 404].includes(error.status)) return false;
      stop();
      setStatus('offline');
      fail(error);
      return true;
    }

    async function poll() {
      if (!polling || controller.signal.aborted) return;
      try {
        const snapshot = await api(snapshotPath, { role, token, signal: controller.signal });
        update(snapshot);
        pollFailures = 0;
        if (polling) setStatus('polling');
      } catch (error) {
        if (controller.signal.aborted || terminal(error)) return;
        pollFailures += 1;
        if (polling) setStatus('offline');
      }
      if (polling) {
        const delay = Math.min(20_000, 5_000 * 2 ** pollFailures);
        pollTimer = window.setTimeout(poll, delay + Math.random() * 500);
      }
    }

    function startPolling() {
      if (polling) return;
      polling = true;
      pollTimer = window.setTimeout(poll, 0);
    }

    async function connect() {
      try {
        const response = await fetch(eventPath(eventId, '/stream'), {
          headers: { Accept: 'text/event-stream', ...accessHeaders({ role, token }) },
          signal: controller.signal,
        });
        if (!response.ok) throw await responseError(response);
        if (!response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
          throw new Error('The live connection did not return an event stream.');
        }
        await readEventStream(response.body, (name, data) => {
          if (controller.signal.aborted) return;
          if (name === 'access-revoked') {
            terminal(Object.assign(new Error('This event access has ended. Open a current link to continue.'), { status: 401 }));
          } else if (name === 'snapshot') {
            update(JSON.parse(data));
            stopPolling();
            streamFailures = 0;
            setStatus('live');
          }
        });
      } catch (error) {
        if (controller.signal.aborted || terminal(error)) return;
      }
      if (controller.signal.aborted) return;
      setStatus(navigator.onLine ? 'reconnecting' : 'offline');
      startPolling();
      const delay = Math.min(20_000, 500 * 2 ** streamFailures++);
      reconnectTimer = window.setTimeout(connect, delay + Math.random() * 250);
    }

    setStatus('connecting');
    startPolling();
    void connect();
    return stop;
  }, [eventId, role, token]);

  return status;
}
