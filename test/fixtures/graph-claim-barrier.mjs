import fs from 'node:fs';
import path from 'node:path';
import { ClaimsLedgerStore } from '../../dist/graph/claims-ledger.js';

// Stop only the child, after it has derived a proposal and before it takes a lease.
const propose = ClaimsLedgerStore.prototype.propose;
ClaimsLedgerStore.prototype.propose = function (...args) {
  const proposal = propose.apply(this, args);
  if (!proposal.bytes) throw Error('Expected a new binding');
  ClaimsLedgerStore.prototype.propose = propose;
  const dir = process.env.RHO_TEST_BARRIER;
  fs.writeFileSync(path.join(dir, 'waiting'), 'ready');
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (const end = Date.now() + 30000; !fs.existsSync(path.join(dir, 'continue'));) {
    if (Date.now() > end) throw Error('Claim barrier timed out');
    Atomics.wait(wait, 0, 0, 10);
  }
  return proposal;
};
