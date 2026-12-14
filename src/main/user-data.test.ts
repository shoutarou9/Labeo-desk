import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyUserDataPath } from './user-data';
import { labeoPaths } from './paths';

const APPDATA = 'C:\\Users\\dev\\AppData\\Roaming';

function fakeApp(isPackaged: boolean) {
  const set: string[] = [];
  return { set, isPackaged, getPath: () => APPDATA, setPath: (_n: 'userData', v: string) => { set.push(v); } };
}

describe('installed-app data separation', () => {
  it('uses %APPDATA%\\Labeo-App for userData when packaged', () => {
    const app = fakeApp(true);
    expect(applyUserDataPath(app)).toBe(path.join(APPDATA, 'Labeo-App'));
    expect(app.set).toEqual([path.join(APPDATA, 'Labeo-App')]);
  });

  it('leaves the development userData untouched', () => {
    const app = fakeApp(false);
    expect(applyUserDataPath(app)).toBeNull();
    expect(app.set).toEqual([]);
  });

  it('keeps the database and logs apart too', () => {
    const env = { LOCALAPPDATA: 'C:\\L' };
    expect(labeoPaths(env, true).root).toBe(path.join('C:\\L', 'Labeo-App'));
    expect(labeoPaths(env, false).root).toBe(path.join('C:\\L', 'Labeo'));
    expect(labeoPaths(env, false).skills).toBe(path.join('C:\\L', 'Labeo', 'skills'));
    expect(labeoPaths(env, true).skills).toBe(path.join('C:\\L', 'Labeo-App', 'skills'));
    expect(labeoPaths({ ...env, LABEO_DATA_ROOT: 'D:\\x' }, true).root).toBe('D:\\x');
    expect(labeoPaths({ ...env, LABEO_DATA_ROOT: 'D:\\x' }, true).skills).toBe(path.join('D:\\x', 'skills'));
  });
});
