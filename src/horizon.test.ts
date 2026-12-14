import assert from 'node:assert/strict';
import test from 'node:test';
import { getSellingAssetType, parseTomlAssetListed } from './horizon.js';

test('getSellingAssetType selects credit_alphanum4 vs credit_alphanum12', () => {
  assert.equal(getSellingAssetType('USDC'), 'credit_alphanum4');
  assert.equal(getSellingAssetType('CNRY'), 'credit_alphanum4');
  assert.equal(getSellingAssetType('yUSDC'), 'credit_alphanum12');
  assert.equal(getSellingAssetType('LONGTOKEN12'), 'credit_alphanum12');
});

test('parseTomlAssetListed requires code and issuer in the same [[CURRENCIES]] block', () => {
  const validToml = `
VERSION="2.0.0"

[[CURRENCIES]]
code="yUSDC"
issuer="GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF"
display_decimals=7

[[CURRENCIES]]
code="AQUA"
issuer="GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA"
`;

  assert.equal(
    parseTomlAssetListed(
      validToml,
      'yUSDC',
      'GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF'
    ),
    true
  );

  // Code from block 1 paired with issuer from block 2 must NOT match
  assert.equal(
    parseTomlAssetListed(
      validToml,
      'yUSDC',
      'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA'
    ),
    false
  );
});
