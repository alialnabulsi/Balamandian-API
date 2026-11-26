import assert from 'node:assert/strict';
import test from 'node:test';
import { MessagingPresence } from '../dist/modules/messaging/messaging.presence.js';

test('foreground presence survives one device leaving and expires with credentials', () => {
  let now = 120_000;
  const presence = new MessagingPresence(() => now);
  presence.heartbeat('phone', 'member', new Date(now + 60_000));
  presence.heartbeat('tablet', 'member', new Date(now + 3_000));
  presence.heartbeat('phone', 'member', new Date(now + 60_000), false);
  assert.equal(presence.status('member').online, true);
  now += 3_001;
  assert.equal(presence.status('member').online, false);
  assert.equal(
    presence.status('member').lastSeen,
    new Date(120_000).toISOString(),
  );
  now += 3_600_000;
  assert.equal(presence.status('member').lastSeen, null);
});

test('typing uses a short lease, filters participants and deduplicates devices', () => {
  let now = 0;
  const presence = new MessagingPresence(() => now);
  assert.equal(presence.typing('one', 'group', 'member', true), true);
  assert.equal(presence.typing('one', 'group', 'member', true), false);
  presence.typing('two', 'group', 'member', true);
  presence.typing('stranger', 'group', 'outsider', true);
  assert.deepEqual(presence.typingUsers('group', new Set(['member'])), [
    'member',
  ]);
  assert.deepEqual(presence.typingUsers('other', new Set(['member'])), []);
  now = 6_501;
  assert.deepEqual(presence.typingUsers('group', new Set(['member'])), []);
});
