import { describe, expect, it } from 'vitest';
import { updateFeedOverride } from './build-channel';

describe('update feed override (decision M1-6)', () => {
  it('is ignored in stable builds', () => {
    expect(updateFeedOverride({ LABEO_UPDATE_FEED: 'https://evil.example/feed' }, 'stable')).toBe(null);
  });
  it('is honoured in staging builds for https and loopback http only', () => {
    expect(updateFeedOverride({ LABEO_UPDATE_FEED: 'https://feed.example/staging' }, 'staging')).toBe('https://feed.example/staging');
    expect(updateFeedOverride({ LABEO_UPDATE_FEED: 'http://127.0.0.1:4100/' }, 'staging')).toBe('http://127.0.0.1:4100/');
    expect(updateFeedOverride({ LABEO_UPDATE_FEED: 'http://feed.example/' }, 'staging')).toBe(null);
    expect(updateFeedOverride({ LABEO_UPDATE_FEED: 'file:///C:/x' }, 'staging')).toBe(null);
    expect(updateFeedOverride({}, 'staging')).toBe(null);
  });
});
