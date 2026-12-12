import { describe, expect, it, vi } from 'vitest';
import { createBymaClient } from './byma.js';

const response = (body) => ({ ok: true, status: 200, json: async () => body });

describe('BYMA morning settlement fallback', () => {
  it('keeps 0002 rows primary and adds only symbols absent there from 0001', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (url.endsWith('/oauth/token/')) return response({ access_token: 'test-token' });
      if (url.includes('settlPeriod=0002')) return response({ result: [
        { symbol: 'AL30', previous_close: 100 }, { symbol: 'GD30', previous_close: 90 },
      ] });
      if (url.includes('settlPeriod=0001')) return response({ result: [
        { symbol: 'GD30', previous_close: 80 }, { symbol: 'CO26', previous_close: 50 },
      ] });
      throw new Error(`Unexpected URL ${url}`);
    });
    const result = await createBymaClient({
      env: { BYMA_CLIENT_ID: 'id', BYMA_CLIENT_SECRET: 'secret' }, fetchImpl,
    }).fetchGroup('bonosARS', { fallbackSettlement: '0001' });
    expect(result.result).toEqual([
      { symbol: 'AL30', previous_close: 100 },
      { symbol: 'GD30', previous_close: 90 },
      { symbol: 'CO26', previous_close: 50 },
    ]);
  });
  it('retains primary quotes if the supplementary settlement is unavailable', async () => {
    const client = createBymaClient({
      env: { BYMA_CLIENT_ID: 'id', BYMA_CLIENT_SECRET: 'secret' },
      fetchImpl: async (url) => {
        if (url.endsWith('/oauth/token/')) return response({ access_token: 'test' });
        if (url.includes('settlPeriod=0002')) return response({ result: [{ symbol: 'AL30' }] });
        throw new Error('provider unavailable');
      },
    });
    expect(await client.fetchGroup('bonosARS', { fallbackSettlement: '0001' })).toEqual({
      result: [{ symbol: 'AL30' }], supplementalError: 'BYMA_SUPPLEMENT_UNAVAILABLE',
    });
  });

});

it.each([
  [response({ type: 'OOS', status: 200 }), 'BYMA_OUT_OF_SERVICE'],
  [{ ok: false, status: 502 }, 'BYMA_BAD_GATEWAY'],
])('classifies provider failures without reading them as prices', async (reply, code) => {
  const client = createBymaClient({
    env: { BYMA_CLIENT_ID: 'test', BYMA_CLIENT_SECRET: 'test' },
    fetchImpl: async url => url.endsWith('/oauth/token/') ? response({ access_token: 'test' }) : reply,
  });
  await expect(client.fetchGroup('acciones')).rejects.toMatchObject({ code });
});
