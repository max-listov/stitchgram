import { expect, test } from 'bun:test';
import { createContractFactory } from 'stitchkit/contract';
import { createHandler, implement } from 'stitchkit/server';
import { z } from 'zod';
import { HttpError } from '../core/errors';
import { assertAuthorized } from './auth';
import { principalPolicy } from './principal';

const secret = 'fixture-secret';

function expectUnauthorized(run: () => void) {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(HttpError);
  if (caught instanceof HttpError) {
    expect(caught.status).toBe(401);
    expect(caught.message).toBe('Unauthorized');
  }
}

test('configured bearer and x-api-token are compared with secretsEqual; invalid tokens and empty headers throw 401', () => {
  const request = (headers?: HeadersInit) =>
    new Request('http://test.invalid', { headers });
  const sameLengthWrong = `${secret.slice(0, -1)}0`;
  expect(sameLengthWrong.length).toBe(secret.length);
  const nonAsciiSameLength = 'é'.repeat(secret.length);
  expect(nonAsciiSameLength.length).toBe(secret.length);
  expect(Buffer.byteLength(nonAsciiSameLength, 'utf8')).toBeGreaterThan(
    Buffer.byteLength(secret, 'utf8'),
  );

  expect(() =>
    assertAuthorized(request({ authorization: `Bearer ${secret}` }), secret),
  ).not.toThrow();
  expect(() =>
    assertAuthorized(request({ 'x-api-token': secret }), secret),
  ).not.toThrow();
  const empty: (HeadersInit | undefined)[] = [
    undefined,
    { 'x-api-token': '' },
    { authorization: 'Bearer ' },
    { authorization: '' },
  ];
  for (const headers of empty)
    expectUnauthorized(() => assertAuthorized(request(headers), ''));
  expect(() => principalPolicy('')).toThrow('operator key');

  const deniedHeaders: Array<HeadersInit | undefined> = [
    undefined,
    { authorization: '' },
    { 'x-api-token': '' },
    { authorization: `Bearer ${sameLengthWrong}` },
    { authorization: `Bearer ${secret.slice(0, -4)}` },
    { authorization: `Bearer ${secret}-extra` },
    { authorization: `Bearer ${nonAsciiSameLength}` },
    { authorization: `Basic ${secret}` },
    { authorization: `bearer ${secret}` },
    { authorization: `Bearer${secret}` },
    { authorization: secret },
    { 'x-api-token': sameLengthWrong },
    { 'x-api-token': secret.slice(0, -4) },
    { 'x-api-token': `${secret}-extra` },
    { 'x-api-token': nonAsciiSameLength },
  ];
  for (const headers of deniedHeaders) {
    expectUnauthorized(() => assertAuthorized(request(headers), secret));
  }
});

test('HTTP authorization hook admits valid tokens and returns HTTP 401 on wrong or empty headers', async () => {
  const PingOutputSchema = z.object({ ok: z.literal(true) });
  const { defineContract } = createContractFactory<'account'>().configure({
    toolExposure: { default: ['HTTP'] },
  });
  const probeContract = defineContract(
    { prefix: 'probe', scope: 'account' },
    {
      ping: {
        method: 'GET',
        path: '/',
        desc: 'Auth probe',
        output: PingOutputSchema,
      },
    },
  );
  const handler = createHandler({
    services: [implement(probeContract, { ping: () => ({ ok: true }) })],
    hooks: { authorize: principalPolicy(secret).authorize },
  });
  const send = (headers?: HeadersInit) =>
    handler(new Request('http://test.invalid/probe', { headers }));

  expect((await send({ authorization: `Bearer ${secret}` })).status).toBe(200);
  expect((await send({ 'x-api-token': secret })).status).toBe(200);
  expect((await send()).status).toBe(401);
  expect((await send({ authorization: '' })).status).toBe(401);
  expect((await send({ 'x-api-token': '' })).status).toBe(401);
  expect((await send({ authorization: `Bearer ${secret.slice(0, -1)}0` })).status).toBe(
    401,
  );
  expect((await send({ authorization: 'Bearer short' })).status).toBe(401);
  expect((await send({ 'x-api-token': 'é'.repeat(secret.length) })).status).toBe(401);
});
