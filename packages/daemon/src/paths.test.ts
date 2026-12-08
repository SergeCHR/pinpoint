import { describe, expect, test } from 'bun:test';
import { dataDir } from './paths';

describe('dataDir', () => {
  test('linux uses XDG_DATA_HOME, else ~/.local/share', () => {
    expect(dataDir({ platform: 'linux', env: {}, home: '/home/me' })).toBe('/home/me/.local/share/pinpoint');
    expect(dataDir({ platform: 'linux', env: { XDG_DATA_HOME: '/xdg' }, home: '/home/me' })).toBe('/xdg/pinpoint');
  });

  test('macOS uses Application Support', () => {
    expect(dataDir({ platform: 'darwin', env: {}, home: '/Users/me' })).toBe('/Users/me/Library/Application Support/pinpoint');
  });

  test('windows uses LOCALAPPDATA, else the profile default', () => {
    const home = 'C:\\Users\\Jane Doe';
    expect(dataDir({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\Jane Doe\\AppData\\Local' }, home })).toBe(
      'C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint',
    );
    expect(dataDir({ platform: 'win32', env: {}, home })).toBe('C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint');
  });

  test('PINPOINT_DATA wins on every platform', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      expect(dataDir({ platform, env: { PINPOINT_DATA: '/custom', XDG_DATA_HOME: '/xdg', LOCALAPPDATA: 'L' }, home: '/h' })).toBe('/custom');
    }
  });
});
