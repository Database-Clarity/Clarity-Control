import { describe, expect, it } from 'vitest';
import { timingLine, type DraftTimingInfo } from './DraftTiming';
import type { Usage } from './adapters';

const usage = (value: Partial<Usage> = {}): Usage => ({
  input: 900,
  output: 3100,
  cacheRead: 0,
  cacheWrite: 0,
  ...value,
});

const run = (value: Partial<DraftTimingInfo> = {}): DraftTimingInfo => ({
  model: 'DeepSeek V4.1 Flash',
  effort: 'Low',
  calls: [{ requestStart: 0, headers: 2800, firstReasoning: 3000, firstAnswer: 34000, end: 43000 }],
  usage: [usage({ reasoning: 2400 })],
  ...value,
});

describe('timingLine', () => {
  it('reports first byte, thinking with reasoning tokens, writing, and the total', () => {
    expect(timingLine(run())).toBe(
      'DeepSeek V4.1 Flash, low: first byte 2.8 s, thinking 31.0 s (2,400 tokens), writing 9.0 s (700 tokens), total 43.0 s',
    );
  });

  it('shows thinking — when the provider sent no reasoning, and no effort for a default', () => {
    expect(
      timingLine(
        run({
          effort: '',
          calls: [{ requestStart: 0, headers: 500, firstAnswer: 800, end: 3100 }],
          usage: [usage({ output: 60, reasoning: undefined })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash: first byte 0.5 s, thinking —, writing 2.3 s (60 tokens), total 3.1 s',
    );
  });

  it('adds the repair call as its own duration', () => {
    expect(
      timingLine(
        run({
          calls: [
            { requestStart: 0, headers: 1000, firstAnswer: 2000, end: 4000 },
            { requestStart: 4100, headers: 5000, firstAnswer: 6000, end: 16000 },
          ],
          usage: [usage({ output: 100 }), usage({ output: 120 })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash, low: first byte 1.0 s, thinking —, writing 2.0 s (100 tokens), total 4.0 s, + markup fix 11.9 s',
    );
  });

  it('reports a failure before the stream as a total, with both phases missing', () => {
    expect(
      timingLine(
        run({
          calls: [{ requestStart: 0, end: 3200 }],
          usage: [usage({ output: 0 })],
        }),
      ),
    ).toBe('DeepSeek V4.1 Flash, low: thinking —, writing —, total 3.2 s');
  });

  it('has nothing to say for a cancelled run', () => {
    expect(timingLine(run({ calls: [] }))).toBeNull();
  });
});
