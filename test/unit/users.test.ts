import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import nock from 'nock';
import { Skinshark } from '../../src/index.js';

const BASE = 'https://api.skinshark.gg';
const API_KEY = 'sk_test_users';

beforeEach(() => {
  if (!nock.isActive()) nock.activate();
  nock.disableNetConnect();
});
afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});

describe('users.fund — idempotency', () => {
  it('auto-generates Idempotency-Key when not provided', async () => {
    let receivedKey: string | undefined;
    nock(BASE)
      .post('/merchant/users/u1/fund', { amount: '50.00' })
      .reply(function () {
        receivedKey = this.req.headers['idempotency-key'] as string | undefined;
        return [200, {
          requestId: 'req-f1', success: true,
          data: { transactionId: 't-1', idempotent: false },
        }];
      });

    const sdk = new Skinshark({ apiKey: API_KEY });
    const result = await sdk.users.fund('u1', { amount: '50.00' });
    expect(result.transactionId).toBe('t-1');
    expect(receivedKey).toBeDefined();
    // UUID version nibble in byte 6 → string char position 14. v4 is the default.
    expect(receivedKey?.[14]).toBe('4');
  });

  it('honors caller-supplied Idempotency-Key', async () => {
    nock(BASE, { reqheaders: { 'idempotency-key': 'tx-abc' } })
      .post('/merchant/users/u1/fund')
      .reply(200, {
        requestId: 'req-f2', success: true,
        data: { transactionId: 't-2', idempotent: true },
      });

    const sdk = new Skinshark({ apiKey: API_KEY });
    const result = await sdk.users.fund('u1', { amount: '50.00' }, { idempotencyKey: 'tx-abc' });
    expect(result.transactionId).toBe('t-2');
    expect(result.idempotent).toBe(true);
  });

  it('surfaces INSUFFICIENT_BALANCE cleanly', async () => {
    nock(BASE)
      .post('/merchant/users/u1/fund')
      .reply(422, {
        requestId: 'req-f3', success: false,
        error: { code: 1500, key: 'INSUFFICIENT_BALANCE', message: 'Insufficient balance' },
      });

    const sdk = new Skinshark({ apiKey: API_KEY, retries: false });
    await expect(sdk.users.fund('u1', { amount: '50.00' })).rejects.toMatchObject({
      key: 'INSUFFICIENT_BALANCE', code: 1500,
    });
  });
});

describe('users.defund', () => {
  it('posts to the defund path with an auto-generated Idempotency-Key', async () => {
    let receivedKey: string | undefined;
    nock(BASE)
      .post('/merchant/users/u1/defund', { amount: '20.00' })
      .reply(function () {
        receivedKey = this.req.headers['idempotency-key'] as string | undefined;
        return [200, {
          requestId: 'req-d1', success: true,
          data: { transactionId: 't-d1', idempotent: false },
        }];
      });

    const sdk = new Skinshark({ apiKey: API_KEY });
    const result = await sdk.users.defund('u1', { amount: '20.00' });
    expect(result.transactionId).toBe('t-d1');
    expect(receivedKey?.[14]).toBe('4');
  });

  it('honors caller-supplied Idempotency-Key', async () => {
    nock(BASE, { reqheaders: { 'idempotency-key': 'back-1' } })
      .post('/merchant/users/u1/defund')
      .reply(200, {
        requestId: 'req-d2', success: true,
        data: { transactionId: 't-d2', idempotent: true },
      });

    const sdk = new Skinshark({ apiKey: API_KEY });
    const result = await sdk.users.defund('u1', { amount: '20.00' }, { idempotencyKey: 'back-1' });
    expect(result).toEqual({ transactionId: 't-d2', idempotent: true });
  });
});
