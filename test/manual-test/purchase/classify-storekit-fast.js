#!/usr/bin/env node
// Classify the cached single-test StoreKit diagnostic without treating an
// empty allTransactions result as a purchase success. This is a fast
// diagnostic observer, not the full run-storekit-ui.sh acceptance validator.
//
//   node classify-storekit-fast.js TEST_LOG_PATH
//
// Exit status: 0 GREEN, 1 RED, 69 BLOCKED/ambiguous.
const fs = require('node:fs');
const { storeKitLog, transactions } = require('./storekit-log');

function classify(raw) {
  const { single, consistent } = storeKitLog(raw);
  const mode = single('PROBE-MODE');
  const before = single('PROBE-TRANSACTIONS-BEFORE');
  const afterLine = single('PROBE-TRANSACTIONS-AFTER');
  const ledgerLine = single('PROBE-TX-LEDGER');
  const testStarted = /^Test Case '?-\[[^\]]+ test01BuyTrialAndSeeDaysLeft\]'? started\./m.test(raw);
  const outcomes = [...raw.matchAll(/^Test Case '?-\[[^\]]+ test01BuyTrialAndSeeDaysLeft\]'? (passed|failed|skipped) \(/gm)];
  const testPassed = outcomes.length === 1 && outcomes[0][1] === 'passed';
  const testFailed = outcomes.length === 1 && outcomes[0][1] === 'failed';
  const zeroFailures = consistent(1, 0, 0);
  const oneFailure = consistent(1, 0, 1);
  const storeKitError = /SK(?:Internal|Service)ErrorDomain/.test(raw);
  const trialLedger = transactions(afterLine).some(entry => entry.includes('.trial#'));
  const evidence = {
    mode,
    before,
    afterLine,
    ledgerLine,
    testStarted,
    testPassed,
    testFailed,
    zeroFailures,
    oneFailure,
    storeKitError,
    trialLedger,
  };

  if (mode === 'PROBE-MODE establish' && testStarted && testPassed && zeroFailures && trialLedger) {
    return { classification: 'GREEN', evidence, reason: 'passed test with a Trial transaction ledger' };
  }
  if (mode === 'PROBE-MODE establish' && testStarted && testFailed && oneFailure && storeKitError) {
    return { classification: 'RED', evidence, reason: 'establish test failed with a StoreKit error domain' };
  }
  return { classification: 'BLOCKED', evidence, reason: 'missing complete green or red evidence' };
}

if (require.main === module) {
  const path = process.argv[2];
  if (!path) {
    console.error('usage: classify-storekit-fast.js TEST_LOG_PATH');
    process.exit(2);
  }
  const result = classify(fs.readFileSync(path, 'utf8'));
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.classification === 'GREEN' ? 0 : result.classification === 'RED' ? 1 : 69);
}

module.exports = { classify };
