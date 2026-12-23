import { expect, test } from 'bun:test';
import { createHttpClient } from 'stitchkit';
import { createCliInvoker } from 'stitchkit/cli';
import { ALL_TRANSPORTS, AppError, createContractFactory } from 'stitchkit/contract';
import { implementRemote } from 'stitchkit/remote';
import { createHandler, implement } from 'stitchkit/server';
import { createMcpHandler, createMcpHttpRoute } from 'stitchkit/tools/mcp';
import { z } from 'zod';
import { principalPolicy } from './principal';

test('published HTTP remote preserves explicit retryability and status defaults without replay', async () => {
  const { defineContract } = createContractFactory().configure({
    toolExposure: { default: ['HTTP'] },
  });
  const probeInput = z.object({
    status: z.union([z.literal(502), z.literal(409)]),
    retryable: z.boolean().optional(),
  });
  const probeOutput = z.object({ ok: z.boolean() });
  const contract = defineContract(
    { prefix: '', scope: 'account' },
    {
      probe: {
        method: 'POST',
        path: '/probe',
        desc: 'Fixture outcome',
        input: probeInput,
        output: probeOutput,
        expose: ALL_TRANSPORTS,
        tool: { name: 'probe' },
      },
    },
  );
  let calls = 0;
  const service = implement(contract, {
    probe: (ctx) => {
      calls++;
      throw new AppError('UNCERTAIN', {
        message: 'Inspect destination',
        status: ctx.input.status,
        retryable: ctx.input.retryable,
      });
    },
  });
  const access = {
    gate: { beforeHandle: principalPolicy('fixture-owner').authorize },
  };
  const mcp = createMcpHandler({
    access,
    serverInfo: { name: 'fixture', version: '1' },
    services: [service],
    auth: () => ({ kind: 'operator' }),
    context: () => ({ principal: { kind: 'operator' } }),
  });
  const handler = createHandler({
    services: [service],
    rawRoutes: [createMcpHttpRoute({ path: '/mcp', handler: mcp })],
  });
  const remote = implementRemote(
    contract,
    createHttpClient({
      baseUrl: 'http://localhost',
      retry: { limit: 0 },
      fetch: (input, init) => handler(new Request(input, init)),
    }),
  );
  const direct = await createCliInvoker({
    name: 'direct',
    access,
    services: [service],
    context: () => ({ principal: { kind: 'operator' } }),
  });
  const proxy = await createCliInvoker({
    name: 'remote',
    access,
    services: [remote],
    context: () => ({ principal: { kind: 'operator' } }),
  });
  try {
    for (const invoker of [direct, proxy]) {
      for (const status of [502, 409]) {
        for (const retryable of [true, false, undefined]) {
          const input = {
            status,
            ...(retryable !== undefined && { retryable }),
          };
          const before = calls;
          const result = await invoker.invoke('probe', input);
          expect(result.ok).toBe(false);
          expect(result.error?.retryable).toBe(retryable ?? status >= 500);
          expect(calls - before).toBe(1);
        }
      }
    }
    for (const status of [502, 409]) {
      for (const retryable of [true, false, undefined]) {
        const before = calls;
        const response = await handler(
          new Request('http://localhost/mcp', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              accept: 'application/json, text/event-stream',
              'mcp-protocol-version': '2025-11-25',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: {
                name: 'probe',
                arguments: {
                  status,
                  ...(retryable !== undefined && { retryable }),
                },
              },
            }),
          }),
        );
        const raw = await response.text();
        const body = response.headers.get('content-type')?.includes('text/event-stream')
          ? raw
              .split('\n')
              .find((line) => line.startsWith('data: '))
              ?.slice(6)
          : raw;
        if (!body) throw new Error('MCP result missing');
        const result = z
          .object({
            result: z.object({
              isError: z.literal(true),
              content: z.array(z.object({ text: z.string() })),
            }),
          })
          .parse(JSON.parse(body));
        const text = result.result.content.at(0)?.text;
        if (!text) throw new Error('MCP refusal missing');
        expect(
          z.object({ retryable: z.boolean() }).parse(JSON.parse(text)).retryable,
        ).toBe(retryable ?? status >= 500);
        expect(calls - before).toBe(1);
      }
    }
  } finally {
    await mcp.close();
  }
});
