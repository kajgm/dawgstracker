import { test } from 'node:test';
import assert from 'node:assert/strict';
import { riot } from '../src/riot.ts';

test('a failed connection is retried instead of ending the pass', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    return new Response('{"ok":true}', { status: 200 });
  });
  assert.deepEqual(await riot('americas', '/x', 'key'), { ok: true });
  assert.equal(calls, 2);
});
