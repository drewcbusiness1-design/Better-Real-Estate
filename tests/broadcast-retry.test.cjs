'use strict';

const assert = require('node:assert/strict');

function member(id, changes = {}) {
  return { id, email: id + '@example.test', role: 'buyer', emailVerified: true, marketingOptIn: true, ...changes };
}

const savedBroadcast = {
  id: 'launch', status: 'sent', body: 'The app is live.', audience: { kind: 'all' },
  sentUserIds: ['already-sent'], failedUserIds: ['retry', 'opted-out', 'unverified', 'rejected'],
  sentCount: 1, failedCount: 4
};
let db = {
  users: [member('already-sent'), member('retry'), member('opted-out', { marketingUnsubscribedAt: 'today' }),
    member('unverified', { emailVerified: false }), member('rejected'), member('new-member')],
  emailBroadcasts: [savedBroadcast]
};
const calls = [];

function substitute(modulePath, exports) {
  const id = require.resolve(modulePath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

substitute('../store', {
  FILE_MODE: true,
  loadDB: async () => structuredClone(db),
  saveDB: async updated => { db = structuredClone(updated); }
});
substitute('../marketing', { configured: () => true, unsubscribeUrl: () => 'https://example.test/unsubscribe' });
substitute('../mailer', {
  sendAdminBroadcast: async (email, name, options) => {
    calls.push([email, options.idempotencyKey, options.body]);
    if (email.startsWith('rejected@')) throw new Error('Provider rejection');
    if (calls.length === 1) throw Object.assign(new Error('Rate limited'), { status: 429, retryAfter: '1' });
  }
});

async function run() {
  const { retryFailedBroadcast } = require('../communications');
  const start = Date.now();
  const running = retryFailedBroadcast('launch');
  assert.equal(await retryFailedBroadcast('launch'), null);
  const result = await running;
  assert.ok(Date.now() - start >= 1000, '429 retry honors the provider delay');
  assert.deepEqual(result, { recovered: 1, attempted: 2, pending: 0, sentCount: 2, failedCount: 3 });
  assert.deepEqual(calls, [
    ['retry@example.test', 'broadcast/launch/retry', 'The app is live.'],
    ['retry@example.test', 'broadcast/launch/retry', 'The app is live.'],
    ['rejected@example.test', 'broadcast/launch/rejected', 'The app is live.']
  ]);
  assert.deepEqual(db.emailBroadcasts[0].sentUserIds, ['already-sent', 'retry']);
  assert.deepEqual(db.emailBroadcasts[0].failedUserIds, ['opted-out', 'unverified', 'rejected']);
  assert.equal((await retryFailedBroadcast('launch')).recovered, 0);
  assert.equal(calls.filter(([email]) => email === 'retry@example.test').length, 2);
  assert.equal(await retryFailedBroadcast('unknown'), null);
  console.log('Broadcast retries preserve the original audience and skip successful, unsubscribed and unverified recipients.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
