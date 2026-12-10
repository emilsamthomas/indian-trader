import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEgressAddress } from '../server/egressGuard.mjs';

test('parseEgressAddress accepts plain and common JSON echo responses', () => {
  assert.equal(parseEgressAddress('203.0.113.10'), '203.0.113.10');
  assert.equal(parseEgressAddress('{"ip":"2001:db8::1"}'), '2001:db8::1');
  assert.equal(parseEgressAddress('{"origin":"203.0.113.10, 2001:db8::1"}'), '203.0.113.10');
  assert.equal(parseEgressAddress('{"message":"not an address"}'), null);
});
