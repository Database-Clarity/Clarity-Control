// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { DraftStatus, timingLine, type DraftTimingInfo } from './DraftTiming';
import type { Usage } from './adapters';
import type { DraftProgress } from './run';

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

  it('marks unsplit output tokens on writing as including thinking when reasoning ran', () => {
    expect(
      timingLine(
        run({
          calls: [
            { requestStart: 0, headers: 500, firstReasoning: 700, firstAnswer: 2700, end: 3100 },
          ],
          usage: [usage({ output: 60, reasoning: undefined })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash, low: first byte 0.5 s, thinking 2.0 s, writing 0.4 s (60 tokens, includes thinking), total 3.1 s',
    );
  });

  it('reads a long silent wait as hidden thinking when no reasoning delta arrives', () => {
    expect(
      timingLine(
        run({
          calls: [{ requestStart: 0, headers: 1600, firstAnswer: 14100, end: 15500 }],
          usage: [usage({ output: 3538, reasoning: undefined })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash, low: first byte 1.6 s, thinking 12.5 s, writing 1.4 s (3,538 tokens, includes thinking), total 15.5 s',
    );
  });

  it('keeps split reasoning tokens on thinking during a silent wait when reported', () => {
    expect(
      timingLine(
        run({
          calls: [{ requestStart: 0, headers: 1600, firstAnswer: 14100, end: 15500 }],
          usage: [usage({ output: 3538, reasoning: 2900 })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash, low: first byte 1.6 s, thinking 12.5 s (2,900 tokens), writing 1.4 s (638 tokens), total 15.5 s',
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

describe('DraftStatus', () => {
  it('ticks the seconds and names each phase, with only the phase in the live region', () => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const progress: DraftProgress = { repair: false, phase: 'waiting', words: 0 };
    const text = () => host.textContent;
    const tick = (delta: number) => {
      now += delta;
      act(() => vi.advanceTimersByTime(delta));
    };
    act(() => root.render(<DraftStatus progress={progress} startedAt={0} />));
    expect(text()).toBe('Waiting for the provider · 0 s');
    progress.phase = 'thinking';
    tick(1500);
    expect(text()).toBe('Thinking · 1 s');
    expect(host.querySelector('[role=status]')?.textContent).toBe('Thinking');
    progress.phase = 'writing';
    progress.words = 1;
    tick(500);
    expect(text()).toBe('Writing (1 word) · 2 s');
    progress.words = 42;
    tick(500);
    expect(text()).toBe('Writing (42 words) · 2 s');
    expect(host.querySelector('[role=status]')?.textContent).toBe('Writing');
    progress.repair = true;
    tick(500);
    expect(text()).toBe('Fixing markup (second call) · 3 s');
    act(() => root.unmount());
    host.remove();
    clock.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
