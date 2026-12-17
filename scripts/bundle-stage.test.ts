import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { keepPackagedFile, productionPackages, readVersions, tagVersion, versionsMatch, versionsMatchTag } from './bundle-stage.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('bundle:stage', () => {
  it('requires the three version fields to match the release tag', () => {
    expect(versionsMatch({ pkg: '0.1.8', tauri: '0.1.8', cargo: '0.1.8' })).toBe(true);
    expect(versionsMatch({ pkg: '0.1.8', tauri: '0.1.9', cargo: '0.1.8' })).toBe(false);
    expect(versionsMatch({ pkg: '', tauri: '', cargo: '' })).toBe(false);
    expect(tagVersion('v0.1.9')).toBe('0.1.9');
    expect(versionsMatchTag({ pkg: '0.1.9', tauri: '0.1.9', cargo: '0.1.9' }, 'v0.1.9')).toBe(true);
    expect(versionsMatchTag({ pkg: '0.1.8', tauri: '0.1.8', cargo: '0.1.8' }, 'v0.1.9')).toBe(false);
    const live = readVersions(root);
    expect(versionsMatch(live), JSON.stringify(live)).toBe(true);
  });

  it('keeps Windows production packages and drops other operating systems', () => {
    const packages = {
      'node_modules/left': { dependencies: { nested: '1' }, optionalDependencies: { 'only-mac': '1' } },
      'node_modules/nested': {},
      'node_modules/only-mac': { os: ['darwin'], optional: true },
      'node_modules/right': { peerDependencies: { peer: '1' } },
      'node_modules/peer': {},
      'node_modules/dev-only': { dev: true },
    };
    expect(productionPackages(packages, ['left', 'right']).sort()).toEqual([
      'node_modules/left', 'node_modules/nested', 'node_modules/peer', 'node_modules/right',
    ]);
    expect(keepPackagedFile('prebuilds/win32-x64.node')).toBe(true);
    expect(keepPackagedFile('prebuilds/win32-arm64.node')).toBe(true);
    expect(keepPackagedFile('prebuilds/darwin-x64.node')).toBe(false);
    expect(keepPackagedFile('prebuilds/linuxmusl-x64.node')).toBe(false);
    expect(keepPackagedFile('lib/index.js')).toBe(true);
    expect(keepPackagedFile('canvas-win32-x64-msvc/skia.dll')).toBe(true);
    expect(keepPackagedFile('foo-darwin-arm64/file.node')).toBe(false);
  });
});
