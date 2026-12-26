import assert from 'node:assert/strict';
import test from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { clearQuorumStore, getQuorumSummary, recordPeerAttestation } from './quorum.js';
import { signAlertAttestation } from './soroban.js';
import { CanaryAlert } from './types.js';

function makeBaseAlert(evidenceHash: string): CanaryAlert {
  return {
    id: 'alt_quorum_1',
    assetId: 'mainnet:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    network: 'mainnet',
    code: 'USDC',
    issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    triggerType: 'FLAG_TOGGLE',
    triggerMask: 2,
    severity: 95,
    title: 'Quorum test',
    details: 'Details',
    evidenceHash,
    ledgerSequence: 99999,
    createdAt: '2026-12-26T00:00:00.000Z',
    simulated: false,
  };
}

test('recordPeerAttestation enforces peer allowlist and reaches M-of-N quorum', () => {
  clearQuorumStore();
  const peer1 = Keypair.random();
  const peer2 = Keypair.random();
  const rogue = Keypair.random();

  const prevPeers = process.env.WATCHTOWER_PEERS;
  const prevThreshold = process.env.QUORUM_THRESHOLD;
  const prevSecret = process.env.WATCHTOWER_SECRET;

  process.env.WATCHTOWER_PEERS = `${peer1.publicKey()},${peer2.publicKey()}`;
  process.env.QUORUM_THRESHOLD = '2';

  try {
    const hash = 'cd'.repeat(32);
    const base = makeBaseAlert(hash);

    // Rogue signer rejected
    process.env.WATCHTOWER_SECRET = rogue.secret();
    const rogueSig = signAlertAttestation(base)!;
    const rogueRes = recordPeerAttestation({ ...base, ...rogueSig });
    assert.equal(rogueRes.accepted, false);

    // Peer 1 accepted, quorum not yet reached
    process.env.WATCHTOWER_SECRET = peer1.secret();
    const sig1 = signAlertAttestation(base)!;
    const res1 = recordPeerAttestation({ ...base, ...sig1 });
    assert.equal(res1.accepted, true);
    assert.equal(res1.record?.quorumReached, false);
    assert.equal(res1.record?.signers.length, 1);

    // Duplicate vote from Peer 1 does not double count
    const dupRes = recordPeerAttestation({ ...base, ...sig1 });
    assert.equal(dupRes.record?.signers.length, 1);

    // Peer 2 reaches 2-of-2 quorum
    process.env.WATCHTOWER_SECRET = peer2.secret();
    const sig2 = signAlertAttestation(base)!;
    const res2 = recordPeerAttestation({ ...base, ...sig2 });
    assert.equal(res2.accepted, true);
    assert.equal(res2.record?.quorumReached, true);
    assert.equal(res2.record?.signers.length, 2);

    const summary = getQuorumSummary();
    assert.equal(summary.threshold, 2);
    assert.equal(summary.trackedEvidenceCount, 1);
  } finally {
    if (prevPeers !== undefined) process.env.WATCHTOWER_PEERS = prevPeers;
    else delete process.env.WATCHTOWER_PEERS;
    if (prevThreshold !== undefined) process.env.QUORUM_THRESHOLD = prevThreshold;
    else delete process.env.QUORUM_THRESHOLD;
    if (prevSecret !== undefined) process.env.WATCHTOWER_SECRET = prevSecret;
    else delete process.env.WATCHTOWER_SECRET;
  }
});
