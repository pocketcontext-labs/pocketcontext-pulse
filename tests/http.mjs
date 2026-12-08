import { request } from 'node:http';
import { EventEmitter, once } from 'node:events';

export function connect(server, path, { method = 'GET', headers = {}, body } = {}) {
  const events = new EventEmitter();
  let response;
  const data = body === undefined ? undefined : JSON.stringify(body);
  const fields = data === undefined ? headers : {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
    ...headers,
  };
  const req = request(new URL(path, server), { method, headers: fields, agent: false }, res => {
    const chunks = [];
    res.on('data', chunk => {
      chunks.push(chunk);
      const content = Buffer.concat(chunks);
      response = {
        status: res.statusCode,
        headers: { ...res.headers, 'set-cookie': res.headers['set-cookie']?.[0] },
        text: () => content.toString(),
        json: () => JSON.parse(content.toString()),
      };
      events.emit('response-data');
    });
    res.on('end', () => events.emit('complete', response));
    res.on('error', error => events.emit('error', error));
  });
  req.on('error', error => events.emit('error', error));
  req.end(data);
  events.destroy = () => req.destroy();
  events.response = () => response;
  events.on('error', () => {});
  return events;
}

export async function exchange(server, path, options) {
  const socket = connect(server, path, options);
  const [response] = await once(socket, 'complete', { signal: AbortSignal.timeout(5000) });
  return response;
}

export async function untilData(socket, predicate) {
  const signal = AbortSignal.timeout(5000);
  while (!predicate(socket.response())) await once(socket, 'response-data', { signal });
  return socket.response();
}
