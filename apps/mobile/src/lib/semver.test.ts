import { isNewerVersion, parseVersion } from './semver';

describe('v0_2 semver', () => {
  it('parses with and without a leading v', () => {
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('v0.2.0')).toEqual([0, 2, 0]);
    expect(parseVersion('not-a-version')).toBeNull();
  });

  it('detects a strictly newer release across each component', () => {
    expect(isNewerVersion('0.3.0', '0.2.0')).toBe(true);
    expect(isNewerVersion('0.2.1', '0.2.0')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('v0.3.0', '0.2.0')).toBe(true);
  });

  it('returns false for equal or older releases', () => {
    expect(isNewerVersion('0.2.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.1.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.2.0', '0.2.1')).toBe(false);
  });

  it('never prompts on malformed input', () => {
    expect(isNewerVersion('garbage', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.3.0', 'garbage')).toBe(false);
  });
});
