// StoreKitSessionUI prints one phase marker and one line per transaction snapshot.
// Repeated XCTest totals are expected for enclosing suites. All must agree.
function storeKitLog(raw) {
  const lines = raw.split(/\r?\n/);
  const single = prefix => {
    const matches = lines.filter(line => line.startsWith(prefix + ' '));
    return matches.length === 1 ? matches[0] : '';
  };
  const totals = lines.filter(line => /^\s*Executed \d+ tests?\b/.test(line));
  function consistent(tests, skipped, failures) {
    return totals.length > 0 && totals.every(line => {
      const match = /^\s*Executed (\d+) tests?, with (?:(\d+) tests? skipped and )?(\d+) failures?\b/.exec(line);
      return match && Number(match[1]) === tests && Number(match[2] ?? 0) === skipped && Number(match[3]) === failures;
    });
  }
  return { single, consistent, summary: totals[0] ?? '' };
}

// The sorted strings emitted by StoreKitSessionUI.ledger include both identifiers.
function transactions(line) {
  const match = /^PROBE-(?:TX-LEDGER|(?:TRANSACTIONS-AFTER|KEPT-TX) (\d+)) \[([^\]]+)\]$/.exec(line);
  if (!match) return [];
  const entries = match[2].split(',');
  if (match[1] && Number(match[1]) !== entries.length) return [];
  if (!entries.every(entry => /^top\.xujialiu\.openreader\.(trial|unlock)#id\d+#orig\d+$/.test(entry))) return [];
  return entries;
}

module.exports = { storeKitLog, transactions };
