import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { badge, PUBLIC_LINK, testedBuild, token, TOKEN_LIFE } from '../../scripts/testflight-badge.mjs';

/**
 * #150: the TestFlight build feed names the build the TestFlight Beta's
 * public link installs, and nobody types it. scripts/testflight-badge.mjs asks
 * App Store Connect, `.github/workflows/pages.yml` publishes its answer as
 * testflight.json beside the site in Shields endpoint format. The README's
 * download button links to the same public invitation without naming a build.
 *
 * The badge was 1.0.0 (5) for as long as a person kept it, a build that never
 * entered external testing, while the link installed 6 and then 7. What is
 * held here is the part a wrong answer would come from: which build is picked.
 */

const ROOT = join(__dirname, '..', '..');

it('runs the TestFlight CLI through a symlink while imports stay silent (#225)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openreader-feed-'));
  try {
    const script = join(ROOT, 'scripts/testflight-badge.mjs');
    const link = join(dir, 'feed.mjs');
    symlinkSync(script, link);
    symlinkSync(join(ROOT, 'scripts'), join(dir, 'scripts'), 'dir');
    const run = (...args: string[]) => spawnSync(process.execPath, args, { env: { NODE_ENV: 'test' }, encoding: 'utf8' });
    expect(run('--input-type=module', '-e', "import './scripts/testflight-badge.mjs';"))
      .toMatchObject({ status: 0, stdout: '', stderr: '' });
    for (const file of [script, link, join(dir, 'scripts/testflight-badge.mjs')]) {
      expect(run(file), file).toMatchObject({ status: 1, stdout: '', stderr: expect.stringContaining('Set ASC_KEY_ID') });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** One build as App Store Connect lists it, with the two resources it points to. */
function build(number: string, state: string, version = '1.0.0') {
  return {
    data: {
      type: 'builds',
      id: `build-${number}`,
      attributes: { version: number },
      relationships: {
        preReleaseVersion: { data: { type: 'preReleaseVersions', id: `version-${version}` } },
        buildBetaDetail: { data: { type: 'buildBetaDetails', id: `build-${number}` } },
      },
    },
    included: [
      { type: 'preReleaseVersions', id: `version-${version}`, attributes: { version } },
      { type: 'buildBetaDetails', id: `build-${number}`, attributes: { externalBuildState: state } },
    ],
  };
}

/** The answer to a read of a group's builds. */
function listing(...builds: ReturnType<typeof build>[]) {
  return { data: builds.map((each) => each.data), included: builds.flatMap((each) => each.included) };
}

describe('#150: the build the TestFlight Beta installs', () => {
  it('is the highest Build Number in testing, written as records write a build', () => {
    // What App Store Connect answered on 2026-10-10, in an order it does not promise.
    expect(testedBuild(listing(build('6', 'IN_BETA_TESTING'), build('7', 'IN_BETA_TESTING')))).toBe('1.0.0 (7)');
  });

  it('is not a newer build that testers cannot install yet', () => {
    const waiting = ['WAITING_FOR_BETA_REVIEW', 'IN_BETA_REVIEW', 'BETA_APPROVED', 'READY_FOR_BETA_TESTING', 'READY_FOR_BETA_SUBMISSION', 'BETA_REJECTED', 'EXPIRED'];
    const newer = waiting.map((state, index) => build(String(8 + index), state));
    expect(testedBuild(listing(...newer, build('7', 'IN_BETA_TESTING')))).toBe('1.0.0 (7)');
  });

  it('compares Build Numbers as numbers, so 10 follows 9', () => {
    expect(testedBuild(listing(build('10', 'IN_BETA_TESTING'), build('9', 'IN_BETA_TESTING')))).toBe('1.0.0 (10)');
  });

  it("carries the build's own Version", () => {
    expect(testedBuild(listing(build('7', 'IN_BETA_TESTING'), build('10', 'IN_BETA_TESTING', '1.0.1')))).toBe('1.0.1 (10)');
  });

  it('is nothing when no build is in testing', () => {
    expect(testedBuild(listing(build('8', 'WAITING_FOR_BETA_REVIEW')))).toBeNull();
    expect(testedBuild({ data: [] })).toBeNull();
  });
});

describe('a failed TestFlight read cannot replace the last published answer (#867)', () => {
  const group = JSON.stringify({ data: [{ id: 'fixture' }] });
  const empty = JSON.stringify({ data: [] });
  const testing = build('10', 'IN_BETA_TESTING');

  function run(...answers: string[]) {
    // Isolated process with only synthetic environment values. Install the
    // stub before the real CLI starts so even a retry cannot reach Apple.
    const setup = `
      import { generateKeyPairSync } from 'node:crypto';
      const key = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
      process.env.ASC_PRIVATE_KEY = key.export({ type: 'pkcs8', format: 'pem' });
      const answers = ${JSON.stringify(answers)};
      let next;
      globalThis.fetch = async url => {
        if (next && url !== next) throw new Error('Unexpected continuation request');
        const body = answers.shift();
        try { next = JSON.parse(body).links?.next; } catch { /* Return unreadable fixtures as sent. */ }
        return new Response(body);
      };
    `;
    return spawnSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(setup), join(ROOT, 'scripts/testflight-badge.mjs'),
    ], { env: { NODE_ENV: 'test', ASC_KEY_ID: 'fixture', ASC_ISSUER_ID: 'fixture' }, encoding: 'utf8' });
  }

  it.each([
    ['truncated group', ['{"data":']],
    ['truncated builds', [group, '{"data":']],
    ['missing collection', ['{}']],
    ['missing group id', ['{"data":[{}]}', empty]],
    ['missing build collection', [group, '{}']],
  ] as const)('returns a failure and no publishable JSON for %s', (_reason, answers) => {
    const result = run(...answers);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('App Store Connect');
    expect(result.stdout).toBe('');
  });

  it.each(['buildBetaDetails', 'preReleaseVersions'])('refuses to infer an older build without %s', type => {
    const incomplete = { ...testing, included: testing.included.filter(row => row.type !== type) };
    const records = listing(build('9', 'IN_BETA_TESTING', '1.0.1'), incomplete);
    expect(() => testedBuild(records)).toThrow(/App Store Connect/);
  });

  const next = 'https://api.appstoreconnect.apple.com/v1/builds?cursor=fixture%2Bnext';
  const page = (row: ReturnType<typeof build>, url = next) => JSON.stringify({ ...listing(row), links: { next: url } });

  it('selects the highest testing Build Number across all pages (#1012)', () => {
    const waiting = page(build('11', 'BETA_APPROVED'));
    const old = build('9', 'IN_BETA_TESTING');
    const newest = JSON.stringify(listing(testing));
    for (const pages of [[waiting, newest], [page(old), newest], [page(testing), JSON.stringify(listing(old))],
      [waiting, page(old, next + '2'), newest]]) {
      const result = run(group, ...pages);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(badge('1.0.0 (10)'));
    }
  });

  it('never publishes a partial listing after a failed or repeated continuation (#1012)', () => {
    for (const pages of [[page(testing), '{"data":'], [page(testing), page(testing), empty],
      [page(testing, '/v1/betaGroups?cursor=wrong'), empty]]) {
      const result = run(group, ...pages);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('App Store Connect');
    }
  });

  it('reports none for a disabled link or empty group and still prints a verified build', () => {
    for (const answers of [[empty], [group, empty]]) {
      expect(JSON.parse(run(...answers).stdout)).toEqual(badge(null));
    }
    expect(JSON.parse(run(group, JSON.stringify(listing(testing))).stdout)).toEqual(badge('1.0.0 (10)'));
  });
});

describe('#150: the badge', () => {
  it('names the build in the blue the README has always drawn it in', () => {
    expect(badge('1.0.0 (7)')).toEqual({ schemaVersion: 1, label: 'TestFlight', message: '1.0.0 (7)', color: '0D96F6' });
  });

  it('reads none, in grey, when the link installs nothing', () => {
    expect(badge(null)).toEqual({ schemaVersion: 1, label: 'TestFlight', message: 'none', color: 'lightgrey' });
  });
});

describe('#150: the token a read is made with', () => {
  // A key of the kind App Store Connect issues: P-256, PKCS#8. Made here, and good for nothing.
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const path = '/v1/builds?filter[app]=1&limit=200';
  const now = Date.UTC(2026, 9, 10, 6, 0, 0);
  const signed = token({ keyId: 'KEYID12345', issuerId: 'issuer-id', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), path, now });
  const [header, payload, signature] = signed.split('.');
  const decoded = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

  it('is a JWT the key signed, in the form App Store Connect verifies', () => {
    expect(decoded(header)).toEqual({ alg: 'ES256', kid: 'KEYID12345', typ: 'JWT' });
    const valid = verify('sha256', Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
    expect(valid).toBe(true);
  });

  it('lasts five minutes, inside the twenty Apple allows', () => {
    const { iat, exp, iss, aud } = decoded(payload);
    expect({ iat, iss, aud }).toEqual({ iat: now / 1000, iss: 'issuer-id', aud: 'appstoreconnect-v1' });
    expect(exp - iat).toBe(TOKEN_LIFE);
    expect(TOKEN_LIFE).toBeLessThanOrEqual(20 * 60);
  });

  it('allows the one read it was signed for, query included', () => {
    expect(decoded(payload).scope).toEqual([`GET ${path}`]);
  });

  it('carries no scope for a write, which App Store Connect answers with 405 when scoped', () => {
    const write = token({ keyId: 'KEYID12345', issuerId: 'issuer-id', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), path: '/v1/betaBuildLocalizations/1', method: 'PATCH', now });
    expect(decoded(write.split('.')[1])).not.toHaveProperty('scope');
  });
});

describe('#150: the published build feed and the README share the public link', () => {
  const PUBLISHED = 'https://xujialiu.github.io/OpenReader/testflight.json';
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'pages.yml'), 'utf8');

  it('names no build of its own, which is how the badge fell behind', () => {
    expect(readme).not.toMatch(/TestFlight-\d/);
    expect(readme).not.toMatch(/alt="TestFlight \d/);
  });

  it('is published there by the workflow, from what the script prints', () => {
    expect(workflow).toContain(PUBLISHED);
    expect(workflow).toContain('node scripts/testflight-badge.mjs');
    expect(workflow).toContain('site/testflight.json');
  });

  it('restricts both Pages jobs to the upstream repository even when the feed job was skipped', () => {
    const upstream = "github.repository == 'xujialiu/OpenReader'";
    const conditions = [...workflow.matchAll(/^    if: (.+)$/gm)].map(match => match[1]);
    expect(conditions).toEqual([
      upstream,
      "${{ " + upstream + " && !cancelled() && (github.event_name != 'schedule' || needs.testflight.outputs.changed == 'true') }}",
    ]);
  });

  it('asks about the link the README gives', () => {
    expect(readme).toContain(PUBLIC_LINK);
  });
});
