import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ExportedConfig } from 'expo/config-plugins';
import { describe, expect, it } from 'vitest';
import config from '../app.config';
import withDuoSceneOrientation, { duoSceneSource, withoutLegacyDuoOrientation } from '../plugins/with-duo-scene-orientation';

const policy = readFileSync(new URL('../plugins/duo-scene-orientation.swift', import.meta.url), 'utf8');
const template = 'import Expo\n\nclass SceneDelegate: ExpoAppSceneDelegate {\n}\n';
const appTemplate = 'internal import Expo\n\n@main\nclass AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {\n  // upstream factory/lifecycle\n}\n';

describe('Reader and Duo orientation extend the upstream scene (#346, #748)', () => {
  it('extends the existing Expo scene for Duo and window traits', () => {
    expect(config.plugins).toContain('./plugins/with-duo-scene-orientation.ts');
    expect(config.ios).toMatchObject({ supportsTablet: true, requireFullScreen: false });
    expect(config.plugins).not.toContain('./plugins/with-ui-scene-lifecycle.ts');
  });

  it('updates only its owned generated subclass and is idempotent', () => {
    const once = duoSceneSource(template, policy);
    expect(duoSceneSource(once, policy)).toBe(once);
    expect(once.match(/class SceneDelegate:/g)).toHaveLength(1);
    expect(once.match(/^import UIKit$/gm)).toHaveLength(1);
    expect(once).toContain('super.scene(scene, willConnectTo: session, options: connectionOptions)');
    const updated = duoSceneSource(once, policy.replace('positive hinge evidence', 'confirmed hinge evidence'));
    expect(updated).toContain('confirmed hinge evidence');
    expect(updated).not.toContain('positive hinge evidence');
  });

  it('refuses an unexpected subclass or broken markers instead of overwriting another writer', () => {
    for (const source of [
      template.replace('ExpoAppSceneDelegate', 'UIResponder'),
      template.replace('{\n}', '{\n  func anotherPolicy() {}\n}'),
      template + '\nclass SceneDelegate: ExpoAppSceneDelegate {}\n',
      template + '\n// openreader-duo-orientation:start\n',
    ]) expect(() => duoSceneSource(source, policy)).toThrow(/Expected one empty|inconsistent owned markers/);
  });

  it('works on the exact installed Expo template and keeps its existing compiled-scene entry', () => {
    const directory = mkdtempSync(join(tmpdir(), 'openreader-duo-template-'));
    try {
      execFileSync('tar', ['-xf', resolve('node_modules/expo/template.tgz'), '-C', directory]);
      const native = join(directory, 'package', 'ios');
      const source = readFileSync(join(native, 'HelloWorld', 'SceneDelegate.swift'), 'utf8');
      const scene = duoSceneSource(source, policy);
      expect(scene).toContain('UIHingeInteraction');
      expect(scene.indexOf('internal import OpenReaderWindow')).toBeGreaterThanOrEqual(0);
      expect(scene.indexOf('internal import OpenReaderWindow')).toBeLessThan(scene.indexOf('@objc(SceneDelegate)'));
      expect(scene.slice(scene.indexOf('@objc(SceneDelegate)'), scene.indexOf('class SceneDelegate'))).not.toMatch(/^.*import /m);
      expect(duoSceneSource(scene, policy)).toBe(scene);
      const application = readFileSync(join(native, 'HelloWorld', 'AppDelegate.swift'), 'utf8');
      expect(withoutLegacyDuoOrientation(application)).toBe(application);
      expect(application).toContain('return super.application(application, didFinishLaunchingWithOptions: launchOptions)');
      expect(application).toContain('class ReactNativeDelegate: ExpoReactNativeFactoryDelegate');
      expect(readFileSync(join(native, 'HelloWorld.xcodeproj', 'project.pbxproj'), 'utf8')).toContain('SceneDelegate.swift in Sources');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('runs the registered file mod without changing the plist masks or upstream factory/lifecycle', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'openreader-duo-mod-'));
    try {
      mkdirSync(join(directory, 'OpenReader'));
      writeFileSync(join(directory, 'OpenReader', 'SceneDelegate.swift'), template);
      writeFileSync(join(directory, 'OpenReader', 'AppDelegate.swift'), appTemplate);
      const base = { name: 'OpenReader', slug: 'openreader', ios: { infoPlist: {
        UISupportedInterfaceOrientations: ['UIInterfaceOrientationPortrait', 'UIInterfaceOrientationPortraitUpsideDown'],
        'UISupportedInterfaceOrientations~ipad': ['UIInterfaceOrientationPortrait', 'UIInterfaceOrientationLandscapeLeft'],
      } } };
      const before = JSON.stringify(base.ios);
      const mods = (withDuoSceneOrientation(base) as ExportedConfig).mods?.ios;
      const mod = mods?.dangerous;
      const applicationMod = mods?.appDelegate;
      if (!mod || !applicationMod) throw new Error('Missing iOS source mods');
      await mod({ ...base, modRawConfig: base, modResults: {}, modRequest: {
        projectRoot: resolve('.'), platformProjectRoot: directory, projectName: 'OpenReader',
        modName: 'dangerous', platform: 'ios', introspect: false,
      } });
      expect(JSON.stringify(base.ios)).toBe(before);
      // AppDelegate goes through its supported mod, not a dangerous side write
      // that a later Expo writer could overwrite.
      expect(readFileSync(join(directory, 'OpenReader', 'AppDelegate.swift'), 'utf8')).toBe(appTemplate);
      const application = await applicationMod({ ...base, modRawConfig: base,
        modResults: { language: 'swift', path: join(directory, 'OpenReader', 'AppDelegate.swift'), contents: appTemplate },
        modRequest: { projectRoot: resolve('.'), platformProjectRoot: directory, projectName: 'OpenReader',
          modName: 'appDelegate', platform: 'ios', introspect: false },
      });
      expect(application.modResults.contents).toBe(appTemplate);
      expect(readFileSync(join(directory, 'OpenReader', 'SceneDelegate.swift'), 'utf8')).toContain('supportedInterfaceOrientations(for windowScene:');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('removes the old route-dependent orientation override on incremental prebuilds', () => {
    const owned = '  // openreader-duo-application:start\n  override func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask { .portrait }\n  // openreader-duo-application:end\n';
    const previous = appTemplate.replace('  // upstream factory/lifecycle', `${owned}  // upstream factory/lifecycle`);
    expect(withoutLegacyDuoOrientation(previous)).toBe(appTemplate);
    expect(withoutLegacyDuoOrientation(withoutLegacyDuoOrientation(previous))).toBe(appTemplate);
    expect(() => withoutLegacyDuoOrientation(`${appTemplate}// openreader-duo-application:start`)).toThrow(/inconsistent owned/);
  });

  it('applies the all-orientations container and geometry request only to a confirmed Duo', () => {
    const refresh = policy.slice(policy.indexOf('private func refreshDuoOrientations'));
    expect(refresh.indexOf('guard hasHinge(in: scene)')).toBeGreaterThanOrEqual(0);
    expect(refresh.indexOf('window.rootViewController = DuoOrientationContainer')).toBeGreaterThan(refresh.indexOf('guard hasHinge(in: scene)'));
    expect(refresh).toContain('scene.requestGeometryUpdate(.iOS(interfaceOrientations: .all))');
    expect(refresh).toContain('addChild(content)');
    expect(refresh).toContain('content.didMove(toParent: self)');
    expect(refresh).toContain('supportedInterfaceOrientations: UIInterfaceOrientationMask { .all }');
    expect(policy.match(/requestGeometryUpdate/g)).toHaveLength(1);
    expect(policy).toContain('if hasHinge(in: windowScene) { return .all }');
    expect(policy).toContain('ExpoAppDelegateSubscriberManager.application(.shared, supportedInterfaceOrientationsFor: window)');
    expect(policy).not.toMatch(/readerFocused|pendingPortraitReturn|transitionCoordinator|UIDevice\.current\.orientation/);
  });

  it('reports geometry changes to interested views in that scene, including equal-size landscape swaps', () => {
    expect(policy).toContain('#if canImport(UIKit, _version: 9127.0.85)');
    expect(policy).toContain('update.hinge != nil');
    expect(policy).toContain('hingeSession == scene.session.persistentIdentifier');
    const geometry = policy.slice(0, policy.indexOf('#if canImport'));
    expect(geometry).toContain('didUpdate previousCoordinateSpace');
    expect(geometry).toContain('didUpdateEffectiveGeometry');
    expect(geometry.match(/post\(name: \.openReaderWindowTraitsDidChange, object: windowScene\)/g)).toHaveLength(2);
    const observer = readFileSync('modules/open-reader-window/ios/OpenReaderWindowModule.swift', 'utf8');
    expect(observer).toContain('removeObserver(self, name: .openReaderWindowTraitsDidChange');
    expect(observer).toContain('guard watchesPhoneEdge, let scene = window?.windowScene else { return }');
    expect(observer).toContain('name: .openReaderWindowTraitsDidChange, object: scene)');
  });
});
