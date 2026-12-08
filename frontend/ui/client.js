import { useEffect, useEffectEvent, useState } from 'react';

export function eventPath(eventId, suffix = '') {
  return `/api/events/${encodeURIComponent(eventId)}${suffix}`;
}

export async function api(path, { method = 'GET', body, role, token, signal } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (role && role !== 'host') headers['X-Pulse-Role'] = role;
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(result?.error?.message ?? 'Pulse could not complete the request.'), {
      status: response.status,
      code: result?.error?.code,
      details: result?.error?.details,
    });
  }
  return result;
}

export function useLiveSnapshot({ eventId, role, token, onSnapshot, onError }) {
  const [status, setStatus] = useState('connecting');
  const receive = useEffectEvent((snapshot) => onSnapshot?.(snapshot));
  const fail = useEffectEvent((error) => onError?.(error));

  useEffect(() => {
    if (!eventId || (role && role !== 'host' && !token)) return;
    const controller = new AbortController();
    const snapshotPath = eventPath(eventId, '/snapshot');
    const streamPath = new URL(eventPath(eventId, '/stream'), window.location.origin);
    if (role && role !== 'host') {
      streamPath.searchParams.set('role', role);
      streamPath.searchParams.set('token', token);
    }

    let stream;
    let timer;
    let polling = false;
    let latestVersion = -1;
    let failures = 0;

    function update(snapshot) {
      if (controller.signal.aborted || snapshot.version < latestVersion) return;
      latestVersion = snapshot.version;
      receive(snapshot);
    }

    function stopPolling() {
      polling = false;
      window.clearTimeout(timer);
    }

    function schedulePoll(delay = 0) {
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, delay);
    }

    async function poll() {
      if (!polling || controller.signal.aborted) return;
      try {
        const snapshot = await api(snapshotPath, { role, token, signal: controller.signal });
        update(snapshot);
        failures = 0;
        if (polling) setStatus('polling');
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error.status === 401 || error.status === 403 || error.status === 404) {
          stopPolling();
          stream?.close();
          setStatus('offline');
          fail(error);
          return;
        }
        failures += 1;
        if (polling) setStatus('offline');
      }
      if (polling) {
        const backoff = Math.min(20_000, 5_000 * 2 ** failures);
        schedulePoll(backoff + Math.random() * 500);
      }
    }

    function startPolling() {
      if (polling) return;
      polling = true;
      schedulePoll();
    }

    setStatus('connecting');
    if ('EventSource' in window) {
      stream = new EventSource(streamPath);
      stream.addEventListener('snapshot', (event) => {
        try {
          update(JSON.parse(event.data));
          stopPolling();
          setStatus('live');
        } catch {
          setStatus('reconnecting');
          startPolling();
        }
      });
      stream.addEventListener('access-revoked', () => {
        stopPolling();
        stream.close();
        controller.abort();
        setStatus('offline');
        fail(Object.assign(new Error('This event access has ended. Open a current link to continue.'), { status: 401 }));
      });
      stream.onerror = () => {
        setStatus(navigator.onLine ? 'reconnecting' : 'offline');
        startPolling();
      };
    }

    // Obtain initial state immediately and keep reading if the stream cannot connect.
    startPolling();
    return () => {
      controller.abort();
      stopPolling();
      stream?.close();
    };
  }, [eventId, role, token]);

  return status;
}
