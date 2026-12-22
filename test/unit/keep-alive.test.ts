import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import nock from 'nock';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Skinshark } from '../../src/index.js';

let server: Server;
let ports: Array<number | undefined>;

beforeEach(async () => {
  nock.restore();
  ports = [];
  server = createServer((req, res) => {
    ports.push(req.socket.remotePort);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ requestId: 'r', success: true, data: {} }));
  });
  server.keepAliveTimeout = 60_000;
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
});

it('keeps its connection through an idle spell longer than the 5 s Node drops one after', async () => {
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sdk = new Skinshark({ apiKey: 'sk_test_x', baseUrl, retries: false });
  await sdk.raw.get('/market/prices');
  await new Promise((done) => setTimeout(done, 5_600));
  await sdk.raw.get('/market/prices');
  expect(ports).toHaveLength(2);
  expect(ports[1]).toBe(ports[0]);
}, 10_000);

it('connects where the caller’s own lookup points, and still keeps the connection', async () => {
  const { port } = server.address() as AddressInfo;
  const sdk = new Skinshark({
    apiKey: 'sk_test_x',
    baseUrl: `http://api.skinshark.test:${port}`,
    retries: false,
    agent: { lookup: (_host, _opts, done) => done(null, [{ address: '127.0.0.1', family: 4 }]) },
  });
  await sdk.raw.get('/market/prices');
  await sdk.raw.get('/market/prices');
  expect(ports).toHaveLength(2);
  expect(ports[1]).toBe(ports[0]);
});
