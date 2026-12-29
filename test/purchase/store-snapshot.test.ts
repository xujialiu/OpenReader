import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Run the native snapshot closure and its source helpers without linking StoreKit.
function snapshot(probe: string) {
  const module = readFileSync('modules/open-reader-store/ios/OpenReaderStoreModule.swift', 'utf8');
  const read = module.match(/AsyncFunction\("snapshot"\) (\{[^]*?\n    })/)?.[1];
  expect(read).toBeDefined();
  const helpers = module.slice(module.indexOf('  private static func source('), module.lastIndexOf('}'));
  return execFileSync('swift', ['-'], { encoding: 'utf8', input: `
import Foundation
struct Exception: Error {
  let name: String
  let description: String
}
enum AppStore {
  enum Environment: String { case production, sandbox, xcode, unknown }
}
enum Proof<T> { case verified(T), unverified }
struct AppTransaction {
  let environment: AppStore.Environment
  let appTransactionID: String
  static var app: Proof<AppTransaction> = .unverified
  static var shared: Proof<AppTransaction> { get async throws { app } }
}
enum StoreKit {
  struct Transaction {
    let id: UInt64
    let productID: String
    let environment: AppStore.Environment
    let appTransactionID: String
    let purchaseDate = Date(timeIntervalSince1970: 100)
    var revocationDate: Date? = nil
    static var live: [Transaction] = []
    static var refunds: [Transaction] = []
    static var currentEntitlements: AsyncStream<Proof<Transaction>> {
      AsyncStream { stream in
        for entry in live { stream.yield(.verified(entry)) }
        stream.finish()
      }
    }
    static func latest(for id: String) async -> Proof<Transaction>? {
      refunds.first { $0.productID == id }.map { .verified($0) }
    }
  }
}
typealias Tx = StoreKit.Transaction
let unlock = Tx(id: 1, productID: "unlock", environment: .production, appTransactionID: "")
let sandbox = Tx(id: 1, productID: "unlock", environment: .sandbox, appTransactionID: "")
let trial = Tx(id: 2, productID: "trial", environment: .production, appTransactionID: "reader")
enum OpenReaderStoreModule {
${helpers}
  static let snapshot = ${read}
}
${probe}
` }).trim().split('\n');
}

it.runIf(process.platform === 'darwin')('checks environments even without a reusable source (#957)', () => {
  const output = snapshot(`
func check(_ products: [Tx]) async {
  Tx.live = products
  do {
    let reply = try await OpenReaderStoreModule.snapshot(["trial", "unlock"])
    let owned = reply["owned"] as! [[String: Any]]
    print(owned.count, owned.first?["source"] is NSNull)
  } catch { print("rejected") }
}
for account in ["reader", ""] {
  AppTransaction.app = .verified(.init(environment: .production, appTransactionID: account))
  await check([sandbox])
  await check([unlock])
  await check([trial])
}
AppTransaction.app = .unverified
await check([sandbox, trial])
await check([trial, sandbox])
await check([sandbox])
`);
  expect(output).toEqual([
    'rejected', '1 true', '1 false',
    'rejected', '1 true', '1 false',
    'rejected', 'rejected', '1 true',
  ]);
}, 30_000);

it.runIf(process.platform === 'darwin')('keeps an unscoped refund with the exact live transaction (#961)', () => {
  const output = snapshot(`
func check(_ products: [Tx], refund: Tx) async throws {
  Tx.live = products
  var revoked = refund
  revoked.revocationDate = Date()
  Tx.refunds = [revoked]
  let reply = try await OpenReaderStoreModule.snapshot(["trial", "unlock"])
  let refunds = reply["revokedTransactions"] as! [[String: Any]]
  print((reply["revoked"] as! [String]).count, refunds.first?["transactionId"] as? String ?? "-",
        refunds.first?["source"] is NSNull)
}
for account in ["reader", ""] {
  AppTransaction.app = .verified(.init(environment: .production, appTransactionID: account))
  try await check([unlock], refund: unlock)
  try await check([trial, unlock], refund: unlock)
  try await check([unlock], refund: sandbox)
}
AppTransaction.app = .verified(.init(environment: .production, appTransactionID: "reader"))
try await check([unlock], refund: Tx(id: 3, productID: "unlock", environment: .production, appTransactionID: ""))
try await check([], refund: unlock)
`);
  expect(output).toEqual([
    '1 1 true', '1 1 true', '0 - false',
    '1 1 true', '1 1 true', '0 - false',
    '0 - false', '0 - false',
  ]);
}, 30_000);
