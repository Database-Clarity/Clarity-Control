import { describe, expect, it } from 'vitest';
import { displayText, displayRevision, resolveReportAnchor } from './displayText.js';
import { reportAnchorSchema, reportSubmissionSchema, reportVideoSchema } from './schemas.js';
describe('report selectors', () => {
  it('uses the real markup renderer, excludes popovers, and preserves UTF-16', async () => {
    const display = displayText('<solar/>🡅 <bold Café />');
    expect(display).toBe('🡅 Café');
    const rev = await displayRevision(display);
    const anchor = { rev, exact: '🡅', prefix: '', suffix: ' Café', start: 0, end: 2, line: 0 };
    expect(reportAnchorSchema.parse(anchor)).toEqual(anchor);
    expect(resolveReportAnchor(display, rev, anchor)).toEqual({
      status: 'exact',
      start: 0,
      end: 2,
    });
    expect(resolveReportAnchor('new ' + display, 'b'.repeat(16), anchor)).toEqual({
      status: 'moved',
      start: 4,
      end: 6,
    });
    expect(resolveReportAnchor('changed', rev, anchor)).toEqual({ status: 'stale' });
    expect(
      resolveReportAnchor('🡅 🡅', 'b'.repeat(16), { ...anchor, prefix: '', suffix: '' }),
    ).toEqual({ status: 'stale' });
  });
  it('bounds offsets, lengths, and controls', () => {
    expect(
      reportAnchorSchema.safeParse({
        rev: 'a'.repeat(16),
        exact: 'x',
        prefix: '',
        suffix: '',
        start: 4096,
        end: 4097,
        line: 0,
      }).success,
    ).toBe(false);
    expect(reportSubmissionSchema.safeParse({}).success).toBe(false);
  });
});

describe('report video links', () => {
  it.each([
    'https://www.youtube.com/watch?v=E4WIUXrJgy4',
    'https://youtube.com/watch?v=E4WIUXrJgy4',
    'https://m.youtube.com/shorts/E4WIUXrJgy4',
    'https://music.youtube.com/watch?v=E4WIUXrJgy4',
    'https://youtu.be/E4WIUXrJgy4?t=10',
    'https://clips.twitch.tv/ExampleClip',
    'https://twitch.tv/example/clip/ExampleClip',
    'https://www.twitch.tv/example/clip/ExampleClip',
    'https://m.twitch.tv/example/clip/ExampleClip',
    'https://streamable.com/abc123',
    'https://www.streamable.com/abc123',
    'https://m.streamable.com/abc123',
    'https://imgur.com/a/abc123',
    'https://www.imgur.com/gallery/abc123',
    'https://m.imgur.com/a/abc123',
    'https://i.imgur.com/abc123.mp4',
  ])('keeps the original approved URL %s', (url) => {
    expect(reportVideoSchema.parse(url)).toBe(url);
  });

  it.each([
    'https://',
    'https://www.youtube.com.example.org/watch?v=E4WIUXrJgy4',
    'https://example-youtube.com/watch?v=E4WIUXrJgy4',
    'https://other.youtube.com/watch?v=E4WIUXrJgy4',
    'https://www.m.youtube.com/watch?v=E4WIUXrJgy4',
    'https://other.twitch.tv/example/clip/ExampleClip',
    'https://cdn.discordapp.com/file',
    'http://www.youtube.com/watch?v=E4WIUXrJgy4',
    'https://user:password@www.youtube.com/watch?v=E4WIUXrJgy4',
    'javascript:void(0)',
    'https://www.youtube.com/watch?v=E4WIUXrJgy4\u202e',
  ])('rejects disallowed URLs (%j)', (url) => {
    expect(reportVideoSchema.safeParse(url).success).toBe(false);
  });
});
