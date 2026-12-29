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
