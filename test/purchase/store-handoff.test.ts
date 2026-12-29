import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Exercise the actual decision after Product.products(for:) returns. Neither
// UIKit nor StoreKit is linked into the host probe.
it.runIf(process.platform === 'darwin')('starts a native purchase only while still in the foreground (#955)', () => {
  const module = readFileSync('modules/open-reader-store/ios/OpenReaderStoreModule.swift', 'utf8');
  const buy = module.match(/@MainActor\s+private static func buy\([^]*?\n  }/)?.[0];
  expect(buy).toBeDefined();
  const output = execFileSync('swift', ['-'], { encoding: 'utf8', input: `
class UIScene {
  enum State { case foregroundActive, background }
  var activationState: State = .foregroundActive
}
class UIWindowScene: UIScene {}
@MainActor class UIApplication {
  enum State { case active, inactive, background }
  static let shared = UIApplication()
  var applicationState: State = .active
  var connectedScenes: [UIScene] = [UIWindowScene()]
}
@MainActor struct Product {
  enum PurchaseResult { case purchased, userCancelled }
  func purchase(confirmIn: UIWindowScene) async throws -> PurchaseResult { print("scene purchase"); return .purchased }
  func purchase() async throws -> PurchaseResult { print("purchase"); return .purchased }
}
enum Handoff {
  ${buy}
  @MainActor static func check() async throws {
    let app = UIApplication.shared
    for state in [UIApplication.State.active, .background, .inactive, .active] {
      let product = Product()
      app.applicationState = state
      app.connectedScenes[0].activationState = state == .active ? .foregroundActive : .background
      print(state, try await buy(product))
    }
  }
}
try await Handoff.check()
` });
  expect(output.trim().split('\n')).toEqual([
    'scene purchase', 'active purchased',
    'background userCancelled', 'inactive userCancelled',
    'scene purchase', 'active purchased',
  ]);
}, 30_000);

// Run the real module hooks and detached loop. Like Expo's emitter, the
// sink can deliver an event only to a listener already observing it.
it.runIf(process.platform === 'darwin')('hands verified launch and reconnect transactions to Purchase in order (#1107)', () => {
  const module = readFileSync('modules/open-reader-store/ios/OpenReaderStoreModule.swift', 'utf8');
  const fields = module.slice(module.indexOf('  private var updates:'), module.indexOf('  public func definition()'));
  const hooks = module.slice(module.indexOf('    OnCreate {'), module.indexOf('    AsyncFunction("products")'));
  const listener = module.slice(module.indexOf('  private func listen()'), module.indexOf('  /// From iOS 18.2'));
  const output = execFileSync('swift', ['-'], { encoding: 'utf8', input: `
import Foundation
enum StoreKit {
  enum Result { case verified(Transaction), unverified }
  struct Transaction {
    let id: String
    static var finished = [String]()
    static var observe: (Bool) -> Void = { _ in }
    static var updates: some AsyncSequence<Result, Never> {
      AsyncStream<String> { stream in
        for item in ["approval", "refund", "unverified", "attach", "live", "detach", "later", "attach", "detach", "attach"] {
          stream.yield(item)
        }
        stream.finish()
      }.map { item -> Result in
        switch item {
        case "attach", "detach": observe(item == "attach"); return .unverified
        case "unverified": return .unverified
        default: return .verified(Transaction(id: item))
        }
      }
    }
    func finish() async { Self.finished.append(id) }
  }
}
final class OpenReaderStoreModule {
  var create = {}, destroy = {}, begin = {}, end = {}
  var subscribed = false, received = [String]()
  func OnCreate(_ f: @escaping () -> Void) { create = f }
  func OnDestroy(_ f: @escaping () -> Void) { destroy = f }
  func OnStartObserving(_ f: @escaping () -> Void) { begin = f }
  func OnStopObserving(_ f: @escaping () -> Void) { end = f }
  func sendEvent(_ name: String, _ data: [String: Any]) {
    if subscribed && name == "transaction" { received.append(data["id"] as! String) }
  }
  static func describe(_ transaction: StoreKit.Transaction) -> [String: Any] { ["id": transaction.id] }
  ${fields}
  func run() async {
    ${hooks}
    StoreKit.Transaction.observe = { active in
      self.subscribed = active
      if active { self.begin() } else { self.end() }
      print(self.received.joined(separator: ","))
    }
    create()
    await updates?.value
    destroy()
    print(StoreKit.Transaction.finished.joined(separator: ","))
  }
  ${listener}
}
await OpenReaderStoreModule().run()
` });
  expect(output.trimEnd().split('\n')).toEqual([
    'approval,refund', 'approval,refund,live', 'approval,refund,live,later',
    'approval,refund,live,later', 'approval,refund,live,later', 'approval,refund,live,later',
  ]);
}, 30_000);
