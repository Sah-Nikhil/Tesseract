import { describe, expect, it } from 'bun:test';

import { bookmarkUrl, linkKey, parseLinkCapture, sameLink } from './link-capture';

describe('v0_18_1 parseLinkCapture', () => {
  it('treats a bare URL as a link with no comment', () => {
    expect(parseLinkCapture('https://example.com/a')).toEqual({
      url: 'https://example.com/a',
      comment: null,
    });
    expect(parseLinkCapture('  http://example.com  ')).toEqual({
      url: 'http://example.com',
      comment: null,
    });
  });

  it('keeps the surrounding words as the comment', () => {
    expect(parseLinkCapture('great thread on rust async https://x.test/t/1')).toEqual({
      url: 'https://x.test/t/1',
      comment: 'great thread on rust async',
    });
  });

  it('rejoins text on BOTH sides of the URL', () => {
    // The bug an "everything before the URL" implementation would have.
    expect(parseLinkCapture('see https://x.test/a for the benchmark')).toEqual({
      url: 'https://x.test/a',
      comment: 'see for the benchmark',
    });
  });

  it('strips trailing sentence punctuation off the URL', () => {
    // `openUrl` on a URL with a trailing '.' fails in a way that reads as a broken
    // link rather than a typo, so this is correctness, not tidiness.
    expect(parseLinkCapture('read this https://x.test/a.')?.url).toBe('https://x.test/a');
    expect(parseLinkCapture('(see https://x.test/a)')?.url).toBe('https://x.test/a');
    expect(parseLinkCapture('really? https://x.test/a!')?.url).toBe('https://x.test/a');
  });

  it("keeps a closing paren the URL actually owns", () => {
    const r = parseLinkCapture('https://en.wikipedia.org/wiki/Mercury_(planet)');
    expect(r?.url).toBe('https://en.wikipedia.org/wiki/Mercury_(planet)');
  });

  it('returns null for text with no URL, so it stays a Note', () => {
    expect(parseLinkCapture('just a thought')).toBeNull();
    expect(parseLinkCapture('')).toBeNull();
    expect(parseLinkCapture('   ')).toBeNull();
  });

  it('requires a scheme — a schemeless host stays a Note', () => {
    // Guards the false positives that make an ordinary thought become a Bookmark.
    expect(parseLinkCapture('example.com is down')).toBeNull();
    expect(parseLinkCapture('rewrite it in Node.js')).toBeNull();
    expect(parseLinkCapture('bumped to v1.2')).toBeNull();
  });

  it('returns null for two or more URLs', () => {
    // A message listing links is a note *about* them — there is no single URL a
    // Bookmark's `content` could carry, and picking the first would lose the rest.
    expect(parseLinkCapture('https://a.test and https://b.test')).toBeNull();
  });

  it('drops a comment that is only leftover punctuation', () => {
    expect(parseLinkCapture('- https://x.test/a')).toEqual({
      url: 'https://x.test/a',
      comment: null,
    });
    expect(parseLinkCapture('link: https://x.test/a')).toEqual({
      url: 'https://x.test/a',
      comment: 'link',
    });
  });

  it('handles a multi-line message', () => {
    expect(parseLinkCapture('todo: read this\nhttps://x.test/a')).toEqual({
      url: 'https://x.test/a',
      comment: 'todo: read this',
    });
  });
});

describe('v0_18_3 linkKey / sameLink', () => {
  it('folds the noise that makes two URLs the same page', () => {
    expect(sameLink('https://example.com/a', 'http://example.com/a')).toBe(true);
    expect(sameLink('https://example.com/a', 'https://WWW.Example.com/a')).toBe(true);
    expect(sameLink('https://example.com/a/', 'https://example.com/a')).toBe(true);
    expect(sameLink('https://example.com', 'https://example.com/')).toBe(true);
    expect(sameLink('https://example.com/a#notes', 'https://example.com/a')).toBe(true);
    expect(sameLink('https://example.com:443/a', 'https://example.com/a')).toBe(true);
  });

  it('keeps the query string, which is often the identity of the page', () => {
    expect(sameLink('https://y.test/watch?v=abc', 'https://y.test/watch?v=xyz')).toBe(false);
    expect(sameLink('https://y.test/watch?v=abc', 'https://y.test/watch')).toBe(false);
    // ...including tracking params: no rule strips utm without eating ?page=2.
    expect(sameLink('https://x.test/a?utm_source=n', 'https://x.test/a')).toBe(false);
  });

  it('keeps different paths and hosts apart', () => {
    expect(sameLink('https://x.test/a', 'https://x.test/b')).toBe(false);
    expect(sameLink('https://a.test/x', 'https://b.test/x')).toBe(false);
    // A subdomain is not a `www.` prefix.
    expect(sameLink('https://docs.x.test/a', 'https://x.test/a')).toBe(false);
  });

  it('falls back to the lowercased string for anything it cannot parse', () => {
    expect(linkKey('mailto:me@x.test')).toBe('mailto:me@x.test');
    expect(sameLink('not a url', 'not a url')).toBe(true);
    expect(sameLink('not a url', 'other')).toBe(false);
  });
});

describe('v0_31_1 bookmarkUrl', () => {
  it('puts https:// in front of a bare domain typed into Add bookmark', () => {
    expect(bookmarkUrl('nytimes.com')).toBe('https://nytimes.com');
    expect(bookmarkUrl('  www.example.org/a?b=1  ')).toBe('https://www.example.org/a?b=1');
    expect(bookmarkUrl('localhost:3000/x')).toBe('https://localhost:3000/x');
    expect(bookmarkUrl('münchen.de')).toBe('https://münchen.de');
  });

  it('keeps a typed http or https URL as it is', () => {
    expect(bookmarkUrl('https://x.test/a')).toBe('https://x.test/a');
    expect(bookmarkUrl('HTTP://Example.com')).toBe('HTTP://Example.com');
    expect(bookmarkUrl('http://user@host.test:8080/p')).toBe('http://user@host.test:8080/p');
  });

  it('refuses what can never be a web page', () => {
    for (const bad of ['', '   ', 'not a url', 'hello', 'mailto:me@x.test', 'ftp://x.test', 'javascript:alert(1)', 'http:x.test', 'https://', 'x.']) {
      expect(bookmarkUrl(bad)).toBeNull();
    }
  });
});
