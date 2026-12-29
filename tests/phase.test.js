import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffDays } from '../src/dates.js';
import { firstProjection } from '../src/predict.js';
import {
  LUTEAL_DAYS, WINDOW_DAYS, DESCENT_POSITION,
  descentFor, windowFor, firstPositiveTest, applyTestOverride, cycleWindows, phaseAt, movedNextStart,
  cycleBoundaries, HORIZON_MONTHS, MAX_PROJECTED_CYCLES, cycleFor,
} from '../src/phase.js';

const diffInclusive = (a, b) => diffDays(a, b) + 1;

describe('constants', () => {
  it('pins the owner’s numbers', () => {
    expect(LUTEAL_DAYS).toBe(14);
    expect(WINDOW_DAYS).toBe(6);
    expect(DESCENT_POSITION).toBe(5);
  });
});

describe('descentFor', () => {
  it('counts back a fixed luteal phase from the next period start', () => {
    expect(descentFor('2015-03-29')).toBe('2015-03-15');
  });
});

describe('windowFor', () => {
  it('puts descent on the fifth of six days', () => {
    const w = windowFor('2015-03-15', '2015-03-01');
    expect(w).toEqual({ from: '2015-03-11', descent: '2015-03-15', to: '2015-03-16' });
    expect(diffInclusive(w.from, w.to)).toBe(WINDOW_DAYS);
    expect(diffInclusive(w.from, w.descent)).toBe(DESCENT_POSITION);
  });

  it('omits the window when descent lands on or before the cycle start', () => {
    // A 14-day cycle: 2015-03-15 minus 14 is the cycle’s own start.
    expect(windowFor(descentFor('2015-03-15'), '2015-03-01')).toBeNull();
  });

  it('clamps the window’s start to the cycle start rather than reaching into the previous cycle', () => {
    // A 15-day cycle: descent is day 2, so descent - 4 precedes the cycle.
    const w = windowFor(descentFor('2015-03-16'), '2015-03-01');
    expect(w).toEqual({ from: '2015-03-01', descent: '2015-03-02', to: '2015-03-03' });
  });
});

describe('firstPositiveTest', () => {
  const doc = { days: {
    '2015-03-05': { tests: { ovulation: 'negative' } },
    '2015-03-20': { tests: { ovulation: 'positive' } },
    '2015-03-24': { tests: { ovulation: 'positive' } },
    '2015-04-02': { tests: { ovulation: 'positive' } },
  } };

  it('finds the earliest positive inside the cycle, the surge', () => {
    expect(firstPositiveTest(doc, '2015-03-01', '2015-03-29')).toBe('2015-03-20');
  });

  it('excludes the next cycle’s start from the search', () => {
    expect(firstPositiveTest(doc, '2015-03-29', '2015-04-26')).toBe('2015-04-02');
  });

  it('does not count a positive on the next cycle’s own start day', () => {
    const edge = { days: { '2015-03-29': { tests: { ovulation: 'positive' } } } };
    expect(firstPositiveTest(edge, '2015-03-01', '2015-03-29')).toBeNull();
    expect(firstPositiveTest(edge, '2015-03-29', '2015-04-26')).toBe('2015-03-29');
  });

  it('ignores a negative result', () => {
    expect(firstPositiveTest(doc, '2015-03-01', '2015-03-10')).toBeNull();
  });

  it('tolerates a document with no days at all', () => {
    expect(firstPositiveTest({}, '2015-03-01', '2015-03-29')).toBeNull();
    expect(firstPositiveTest({ days: undefined }, '2015-03-01', '2015-03-29')).toBeNull();
  });

  it('tolerates day entries with no tests key, or tests: null (most logged days)', () => {
    const bare = { days: { '2015-03-02': { flow: 'light' } } };
    expect(firstPositiveTest(bare, '2015-03-01', '2015-03-29')).toBeNull();
    const nulled = { days: { '2015-03-02': { tests: null }, '2015-03-03': null } };
    expect(firstPositiveTest(nulled, '2015-03-01', '2015-03-29')).toBeNull();
    // ...and still finds a positive beside them.
    const mixed = { days: { '2015-03-02': { flow: 'light' }, '2015-03-09': { tests: { ovulation: 'positive' } } } };
    expect(firstPositiveTest(mixed, '2015-03-01', '2015-03-29')).toBe('2015-03-09');
  });
});

describe('applyTestOverride', () => {
  const w = { from: '2015-03-11', descent: '2015-03-15', to: '2015-03-16' };

  it('leaves the window alone when the test falls inside it', () => {
    expect(applyTestOverride(w, '2015-03-13', '2015-03-01')).toEqual({ ...w, fromTest: false });
    expect(applyTestOverride(w, '2015-03-13', '2015-03-01')).not.toHaveProperty('testedOn');
  });

  it('leaves the window alone on its first and last day', () => {
    expect(applyTestOverride(w, '2015-03-11', '2015-03-01').fromTest).toBe(false);
    expect(applyTestOverride(w, '2015-03-16', '2015-03-01').fromTest).toBe(false);
  });

  it('recentres on the test date when it falls outside', () => {
    expect(applyTestOverride(w, '2015-03-22', '2015-03-01')).toEqual({
      from: '2015-03-18', descent: '2015-03-22', to: '2015-03-23', fromTest: true, testedOn: '2015-03-22',
    });
  });

  it('keeps the arithmetic window when the test cannot anchor a window', () => {
    // A positive on the cycle's own first day: windowFor would be null.
    expect(applyTestOverride(w, '2015-03-01', '2015-03-01')).toEqual({ ...w, fromTest: false });
    expect(applyTestOverride(w, '2015-03-01', '2015-03-01').from).toBeDefined();
  });

  it('reports no override when there is no test', () => {
    expect(applyTestOverride(w, null, '2015-03-01')).toEqual({ ...w, fromTest: false });
  });
});

describe('cycleWindows', () => {
  const doc = { spans: [{ start: '2015-03-01', end: '2015-03-05' },
                        { start: '2015-03-29', end: '2015-04-02' }] };
  // Logged pair 03-01..03-29, then the current cycle 03-29..04-26. The horizon
  // equals the origin so no projection is added.
  const boundaries = cycleBoundaries(doc, { origin: '2015-03-29', length: 28, horizonISO: '2015-03-29' });

  it('builds one window per cycle that has a next start', () => {
    const windows = cycleWindows(doc, { boundaries, fromISO: '2015-03-01', toISO: '2015-04-30' });
    expect(windows.map(w => w.descent)).toEqual(['2015-03-15', '2015-04-12']);
    expect(windows.map(w => w.cycleStart)).toEqual(['2015-03-01', '2015-03-29']);
  });

  it('keeps only windows overlapping the requested range', () => {
    const windows = cycleWindows(doc, { boundaries, fromISO: '2015-04-01', toISO: '2015-04-30' });
    expect(windows.map(w => w.descent)).toEqual(['2015-04-12']);
  });

  it('omits a cycle whose next start is unknown', () => {
    const windows = cycleWindows(doc, {
      boundaries: [{ start: '2015-03-01', nextStart: null, source: 'current', index: 0 }],
      fromISO: '2015-03-01', toISO: '2015-04-30' });
    expect(windows).toEqual([]);
  });

  it('returns nothing for undefined boundaries', () => {
    expect(cycleWindows(doc, { fromISO: '2015-03-01', toISO: '2015-04-30' })).toEqual([]);
  });

  it('draws a window from a boundary alone, with no spans in the doc', () => {
    // cycleWindows reads boundaries, never doc.spans, and tolerates a bare doc.
    const b = [{ start: '2015-03-01', nextStart: '2015-03-29', source: 'logged', index: 0 }];
    expect(cycleWindows({}, { boundaries: b, fromISO: '2015-03-01', toISO: '2015-04-30' }).map(w => w.descent))
      .toEqual(['2015-03-15']);
  });

  // Its claim is about cycleBoundaries (no spans, no boundaries, so no windows).
  // The cycleWindows side is covered by 'omits a cycle whose next start is
  // unknown', 'returns nothing for undefined boundaries' and the test above.
  it('cycleBoundaries yields nothing, so no windows, when no period has been logged', () => {
    expect(cycleWindows({}, { boundaries: cycleBoundaries({}, {}), fromISO: '2015-03-01', toISO: '2015-04-30' })).toEqual([]);
  });

  it('skips a cycle too short to hold a window instead of throwing', () => {
    const short = { spans: [{ start: '2015-03-01' }] };
    expect(cycleWindows(short, {
      boundaries: [{ start: '2015-03-01', nextStart: '2015-03-10', source: 'current', index: 0 }],
      fromISO: '2015-03-01', toISO: '2015-03-31',
    })).toEqual([]);
  });

  it('recentres on a positive ovulation test and reports fromTest', () => {
    const tested = { ...doc, days: { '2015-03-22': { tests: { ovulation: 'positive' } } } };
    const windows = cycleWindows(tested, { boundaries, fromISO: '2015-03-01', toISO: '2015-03-31' });
    expect(windows[0]).toMatchObject({ descent: '2015-03-22', fromTest: true, testedOn: '2015-03-22' });
  });

  it('builds a window for a projected cycle', () => {
    const pdoc = { spans: [{ start: '2015-02-26' }] };
    const boundaries = cycleBoundaries(pdoc, { origin: '2015-02-26', length: 28, horizonISO: '2015-12-31' });
    const w = cycleWindows(pdoc, { boundaries, fromISO: '2015-04-01', toISO: '2015-04-30' });
    expect(w.map(x => `${x.from}..${x.to}`)).toEqual(['2015-04-05..2015-04-10']);
    expect(w[0]).toMatchObject({ cycleStart: '2015-03-26', descent: '2015-04-09', source: 'projected', index: 1 });
  });

  it('carries source and index from the boundary', () => {
    const b = cycleBoundaries(doc, { origin: '2015-03-29', length: 28, horizonISO: '2015-04-26' });
    const w = cycleWindows(doc, { boundaries: b, fromISO: '2015-03-01', toISO: '2015-06-30' });
    expect(w.map(x => [x.source, x.index])).toEqual([['logged', 0], ['current', 0], ['projected', 1]]);
  });

  it('judges suppression at the post-override descent, not the arithmetic one', () => {
    // Arithmetic descent 03-15; a positive on 03-22 moves it to 03-22. An implant
    // covers only 03-20..03-25, so only the moved descent is suppressed.
    const sdoc = { spans: [{ start: '2015-03-01' }],
      days: { '2015-03-22': { tests: { ovulation: 'positive' } } },
      birthControl: [{ method: 'implant', startedOn: '2015-03-20', endedOn: '2015-03-25', expectedEffect: 'suppress' }] };
    const boundaries = cycleBoundaries(sdoc, { origin: '2015-03-01', length: 28, horizonISO: '2015-03-01' });
    expect(cycleWindows(sdoc, { boundaries, fromISO: '2015-03-01', toISO: '2015-03-31' })).toEqual([]);
  });

  it('sorts spans before walking them', () => {
    const unsorted = { spans: [doc.spans[1], doc.spans[0]] };
    const windows = cycleWindows(unsorted, { boundaries, fromISO: '2015-03-01', toISO: '2015-04-30' });
    expect(windows.map(w => w.cycleStart)).toEqual(['2015-03-01', '2015-03-29']);
  });
});

describe('cycleWindows suppression', () => {
  const spans = [{ start: '2015-03-01', end: '2015-03-05' }, { start: '2015-03-29' }];
  // Only the logged pair 03-01..03-29 (no origin, so no current cycle).
  const boundaries = cycleBoundaries({ spans }, {});
  const range = { boundaries, fromISO: '2015-03-01', toISO: '2015-03-31' };
  const withEpisode = episode => ({ spans, birthControl: [episode] });

  it('draws no window when the descent day is governed by a suppressing method', () => {
    const doc = withEpisode({ method: 'implant', startedOn: '2015-03-10', endedOn: null, expectedEffect: 'suppress' });
    expect(cycleWindows(doc, range)).toEqual([]);
  });

  it('draws no window under a regulating method either', () => {
    const doc = withEpisode({ method: 'pill', startedOn: '2015-03-10', endedOn: null, expectedEffect: 'regulate' });
    expect(cycleWindows(doc, range)).toEqual([]);
  });

  it('draws the window under a method with no hormonal effect', () => {
    const doc = withEpisode({ method: 'condoms', startedOn: '2015-03-10', endedOn: null, expectedEffect: 'none' });
    expect(cycleWindows(doc, range).map(w => w.descent)).toEqual(['2015-03-15']);
  });

  it('suppresses on an unrecognised effect, as sigmaForEffect does', () => {
    const doc = withEpisode({ method: 'mystery', startedOn: '2015-03-10', endedOn: null, expectedEffect: 'whatever' });
    expect(cycleWindows(doc, range)).toEqual([]);
  });

  it('suppresses when the effect is missing entirely', () => {
    const doc = withEpisode({ method: 'mystery', startedOn: '2015-03-10', endedOn: null });
    expect(cycleWindows(doc, range)).toEqual([]);
  });

  it('suppresses even when the method name is stripped', () => {
    const doc = withEpisode({ startedOn: '2015-03-10', endedOn: null, expectedEffect: 'suppress' });
    expect(cycleWindows(doc, range)).toEqual([]);
  });

  it('treats a row recorded as "nothing" as no episode at all, whatever effect it carries', () => {
    // The add form used to pre-select the first effect, so this is the likely save.
    const doc = withEpisode({ method: 'nothing', startedOn: '2015-03-10', endedOn: null, expectedEffect: 'suppress' });
    expect(cycleWindows(doc, range).map(w => w.descent)).toEqual(['2015-03-15']);
    expect(movedNextStart(doc, '2015-03-01', '2015-03-29')).toBeNull();
  });

  it('lets a real method govern where a later "nothing" row overlaps it', () => {
    const doc = { spans, birthControl: [
      { method: 'implant', startedOn: '2015-03-01', endedOn: null, expectedEffect: 'suppress' },
      { method: 'nothing', startedOn: '2015-03-10', endedOn: null, expectedEffect: 'none' },
    ] };
    expect(cycleWindows(doc, range)).toEqual([]);
  });

  it('still suppresses on his phone, where the method name is absent but not a no-method name', () => {
    // Ruling 1b: method undefined must not be read as "nothing".
    const doc = withEpisode({ method: undefined, startedOn: '2015-03-10', endedOn: null, expectedEffect: 'suppress' });
    expect(cycleWindows(doc, range)).toEqual([]);
  });

  it('shows the window whole or not at all across a method boundary', () => {
    // The method starts the day after descent, so the descent day is free and
    // the whole six days are drawn rather than the four before the boundary.
    const doc = withEpisode({ method: 'implant', startedOn: '2015-03-16', endedOn: null, expectedEffect: 'suppress' });
    const windows = cycleWindows(doc, range);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({ from: '2015-03-11', to: '2015-03-16' });
  });

  it('reads the most recently started episode when two overlap', () => {
    const doc = { spans, birthControl: [
      { method: 'implant', startedOn: '2015-03-01', endedOn: null, expectedEffect: 'suppress' },
      { method: 'condoms', startedOn: '2015-03-10', endedOn: null, expectedEffect: 'none' },
    ] };
    expect(cycleWindows(doc, range).map(w => w.descent)).toEqual(['2015-03-15']);
  });

  it('prefers the still-open episode when two share a start date', () => {
    // Open one listed first, so "last in stored order wins" would get it wrong.
    const doc = { spans, birthControl: [
      { method: 'condoms', startedOn: '2015-03-10', endedOn: null, expectedEffect: 'none' },
      { method: 'implant', startedOn: '2015-03-10', endedOn: '2015-03-20', expectedEffect: 'suppress' },
    ] };
    expect(cycleWindows(doc, range).map(w => w.descent)).toEqual(['2015-03-15']);
  });

  it('treats endedOn as inclusive: a method removed on descent day still governs it', () => {
    const doc = withEpisode({ method: 'implant', startedOn: '2015-03-01', endedOn: '2015-03-15', expectedEffect: 'suppress' });
    expect(cycleWindows(doc, range)).toEqual([]);
  });

  it('does not suppress once the method has ended before descent day', () => {
    const doc = withEpisode({ method: 'implant', startedOn: '2015-03-01', endedOn: '2015-03-14', expectedEffect: 'suppress' });
    expect(cycleWindows(doc, range).map(w => w.descent)).toEqual(['2015-03-15']);
  });

  it('suppresses on the recentred descent day when a test moves the window', () => {
    // Method starts 03-20; arithmetic descent 03-15 is free, test descent 03-22 is not.
    const doc = { spans, birthControl: [{ method: 'implant', startedOn: '2015-03-20', endedOn: null, expectedEffect: 'suppress' }],
      days: { '2015-03-22': { tests: { ovulation: 'positive' } } } };
    expect(cycleWindows(doc, range)).toEqual([]);
  });
});

describe('cycleWindows and a late period', () => {
  it('holds the current cycle’s window where it was predicted when a period is late', () => {
    const doc = { spans: [{ start: '2015-03-01', end: '2015-03-05' }] };
    // The current cycle's next start is pinned (Ruling 5), so the same window comes back
    // however late it gets. cycleWindows must not consult a clock of its own.
    const boundaries = cycleBoundaries(doc, { origin: '2015-03-01', length: 28, horizonISO: '2015-03-01' });
    const windows = cycleWindows(doc, { boundaries, fromISO: '2015-03-01', toISO: '2015-05-31' });
    expect(windows.map(w => w.descent)).toEqual(['2015-03-15']);
  });

  // The real enforcement of the test above. The current cycle's window is
  // pinned by the caller so it cannot creep forward a day per day while a
  // period is late; a window that walked away from days already shown as
  // fertile would un-mark them for someone using this to avoid pregnancy.
  // The structural guarantee is that this module cannot know what day it is,
  // so assert over the source: no clock, no today parameter.
  it('has no clock: src/phase.js neither calls new Date() nor takes todayISO', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const src = readFileSync(join(root, 'src/phase.js'), 'utf8');
    expect(src).toMatch(/export function cycleWindows/);
    expect(src).not.toMatch(/new Date\(/);
    expect(src).not.toMatch(/todayISO/);
    expect(src).not.toMatch(/Date\.now/);
  });
});

describe('phaseAt', () => {
  const doc = { spans: [{ start: '2015-03-01', end: '2015-03-05' }, { start: '2015-03-29' }] };
  // Cycle 03-01 runs to the logged 03-29 (descent 03-15, window 03-11..03-16);
  // the current cycle 03-29 + 28 days gives descent 04-12, window 04-08..04-13.
  const input = {
    boundaries: cycleBoundaries(doc, { origin: '2015-03-29', length: 28, horizonISO: '2015-12-31' }),
    periodLength: 5,
  };

  it('names a logged bleeding day', () => {
    expect(phaseAt(doc, '2015-03-03', input)).toBe('period');
  });
  it('names the days before the window', () => {
    expect(phaseAt(doc, '2015-03-08', input)).toBe('follicular');
  });
  it('names the window', () => {
    expect(phaseAt(doc, '2015-03-11', input)).toBe('fertile');
    expect(phaseAt(doc, '2015-03-16', input)).toBe('fertile');
  });
  it('names the days after the window', () => {
    expect(phaseAt(doc, '2015-03-20', input)).toBe('luteal');
  });
  it('covers an open span on its start day only, matching calendar and day', () => {
    expect(phaseAt(doc, '2015-03-29', input)).toBe('period');
    expect(phaseAt(doc, '2015-03-30', input)).not.toBe('period');
    expect(phaseAt(doc, '2015-03-31', input)).not.toBe('period');
  });
  it('matches the window of the cycle containing the date, not stored order', () => {
    expect(phaseAt(doc, '2015-04-05', input)).toBe('follicular');
    expect(phaseAt(doc, '2015-04-10', input)).toBe('fertile');
    expect(phaseAt(doc, '2015-04-20', input)).toBe('luteal');
  });
  it('is unknown with no cycle to count from', () => {
    expect(phaseAt({}, '2015-03-20', { boundaries: [], periodLength: 5 })).toBe('unknown');
  });
  it('is unknown when no boundary contains the date', () => {
    expect(phaseAt(doc, '2015-03-20', { boundaries: [], periodLength: 5 })).toBe('unknown');
  });
  it('keeps the fertile mark on a bleeding day in a short cycle, and still names the day period', () => {
    // A 21-day cycle: descent is day 8, so the window opens on day 4 — inside
    // a five-day period. Ruling 8: the mark stays, because hiding a day the
    // arithmetic flags is the one direction this feature may not fail in.
    const short = { spans: [{ start: '2015-03-01', end: '2015-03-05' }, { start: '2015-03-22' }] };
    const w = cycleWindows(short, {
      boundaries: cycleBoundaries(short, {}), fromISO: '2015-03-01', toISO: '2015-03-31',
    });
    const input = {
      boundaries: cycleBoundaries(short, { origin: '2015-03-22', length: 28, horizonISO: '2015-12-31' }),
      periodLength: 5,
    };
    expect(w[0]).toMatchObject({ from: '2015-03-04', descent: '2015-03-08', to: '2015-03-09' });
    expect(phaseAt(short, '2015-03-04', input)).toBe('period');
  });
});

describe('movedNextStart', () => {
  const doc = { days: { '2015-03-22': { tests: { ovulation: 'positive' } } } };

  it('moves the next start to a luteal phase after a test outside the window', () => {
    // Predicted next 2015-03-29 puts the window at 03-11..03-16; the test is
    // outside it, so descent becomes 03-22 and the period 14 days later.
    expect(movedNextStart(doc, '2015-03-01', '2015-03-29')).toBe('2015-04-05');
  });

  it('does not move when the test falls inside the window', () => {
    const inside = { days: { '2015-03-13': { tests: { ovulation: 'positive' } } } };
    expect(movedNextStart(inside, '2015-03-01', '2015-03-29')).toBeNull();
  });

  it('does not move without a positive test', () => {
    expect(movedNextStart({}, '2015-03-01', '2015-03-29')).toBeNull();
  });

  it('does not move when the cycle is too short to have a window', () => {
    expect(movedNextStart(doc, '2015-03-01', '2015-03-15')).toBeNull();
  });
});

describe('movedNextStart on a hormonal method', () => {
  const days = { '2015-03-22': { tests: { ovulation: 'positive' } } };
  const on = effect => ({
    days,
    birthControl: [{ method: 'pill', startedOn: '2015-01-01', endedOn: null, expectedEffect: effect }],
  });

  it('does not move the date when the method suppresses, as the window is not drawn either', () => {
    expect(movedNextStart(on('suppress'), '2015-03-01', '2015-03-29')).toBeNull();
  });

  it('still moves the date on a method with effect none', () => {
    expect(movedNextStart(on('none'), '2015-03-01', '2015-03-29')).toBe('2015-04-05');
  });
});

describe('cycleBoundaries current cycle vs firstProjection', () => {
  const d = {
    spans: [{ start: '2015-01-01' }, { start: '2015-01-29' }, { start: '2015-02-26' }],
  };
  const current = (doc, opts) => cycleBoundaries(doc, { horizonISO: '2015-12-31', ...opts })
    .find(x => x.source === 'current');

  it('pins the current cycle to the first projection, with no clock to advance it', () => {
    // 2015-02-26 + 28 = 2015-03-26. Nothing in the signature is a date today.
    expect(current(d, { origin: '2015-02-26', length: 28 }).nextStart).toBe('2015-03-26');
    expect(current(d, { origin: '2015-02-26', length: 28 }).nextStart).toBe(firstProjection('2015-02-26', 28));
  });

  it('rounds a fractional length the way firstProjection does', () => {
    // round(28.5) = 29; 2015-02-26 + 29 = 2015-03-27.
    expect(current(d, { origin: '2015-02-26', length: 28.5 }).nextStart).toBe('2015-03-27');
    expect(current(d, { origin: '2015-02-26', length: 28.5 }).nextStart).toBe(firstProjection('2015-02-26', 28.5));
  });

  it('declines to name a current cycle when there is no prediction to pin', () => {
    expect(current(d, { origin: null, length: null })).toBeUndefined();
  });

  it('names no current cycle when the origin is not the latest logged start', () => {
    // The anchor 2015-03-05 is not the last logged start (2015-02-26), so the
    // projection does not belong to that cycle and nothing is claimed.
    expect(current(d, { origin: '2015-03-05', length: 28 })).toBeUndefined();
  });

  it('keeps the arithmetic date even when a positive test exists; cycleWindows applies the override', () => {
    // Positive on 03-16 is outside 03-08..03-13, but the override is applied once,
    // in cycleWindows, so the pinned date stays 02-26 + 28 = 03-26.
    const withTest = { ...d, days: { '2015-03-16': { tests: { ovulation: 'positive' } } } };
    expect(current(withTest, { origin: '2015-02-26', length: 28 }).nextStart).toBe('2015-03-26');
  });
});

describe('cycleBoundaries', () => {
  const doc = { spans: [{ start: '2015-01-01' }, { start: '2015-01-29' }, { start: '2015-02-26' }] };
  const opts = { origin: '2015-02-26', length: 28, horizonISO: '2015-06-30' };

  it('pairs logged spans, then the current cycle, then projections', () => {
    const b = cycleBoundaries(doc, opts);
    expect(b.filter(x => x.source === 'logged').map(x => [x.start, x.nextStart]))
      .toEqual([['2015-01-01', '2015-01-29'], ['2015-01-29', '2015-02-26']]);
    expect(b.find(x => x.source === 'current')).toMatchObject({ start: '2015-02-26', nextStart: '2015-03-26' });
    expect(b.filter(x => x.source === 'projected').map(x => x.start))
      .toEqual(['2015-03-26', '2015-04-23', '2015-05-21', '2015-06-18']);
  });

  it('numbers projections from one', () => {
    const p = cycleBoundaries(doc, opts).filter(x => x.source === 'projected');
    expect(p.map(x => x.index)).toEqual([1, 2, 3, 4]);
  });

  it('stops at the horizon', () => {
    const b = cycleBoundaries(doc, { ...opts, horizonISO: '2015-04-01' });
    expect(b.filter(x => x.source === 'projected').map(x => x.start)).toEqual(['2015-03-26']);
  });

  it('includes a projection starting exactly on the horizon', () => {
    const b = cycleBoundaries(doc, { ...opts, horizonISO: '2015-04-23' });
    expect(b.filter(x => x.source === 'projected').map(x => x.start)).toEqual(['2015-03-26', '2015-04-23']);
  });

  it('yields no current or projected cycle without a usable origin and length', () => {
    for (const bad of [{ origin: null, length: 28 }, { origin: '2015-02-26', length: 0 }, { origin: '2015-02-26', length: NaN }]) {
      const b = cycleBoundaries(doc, { ...bad, horizonISO: '2015-06-30' });
      expect(b.every(x => x.source === 'logged')).toBe(true);
    }
  });

  it('yields no current or projected cycle when the origin is not a logged span start', () => {
    const b = cycleBoundaries(doc, { ...opts, origin: '2015-02-27' });
    expect(b.every(x => x.source === 'logged')).toBe(true);
  });

  it('yields logged pairs only when the origin is an earlier span start', () => {
    const b = cycleBoundaries(doc, { ...opts, origin: '2015-01-29' });
    expect(b.every(x => x.source === 'logged')).toBe(true);
    expect(b).toHaveLength(2);
  });

  it('yields logged pairs only without a usable horizon', () => {
    for (const horizonISO of [undefined, '', null]) {
      const b = cycleBoundaries(doc, { ...opts, horizonISO });
      expect(b.every(x => x.source === 'logged')).toBe(true);
    }
  });

  it('is bounded by MAX_PROJECTED_CYCLES when the length is tiny', () => {
    const b = cycleBoundaries(doc, { origin: '2015-02-26', length: 0.4, horizonISO: '2017-02-26' });
    expect(b.filter(x => x.source === 'projected')).toHaveLength(MAX_PROJECTED_CYCLES);
  });

  describe('firstNext', () => {
    // arithmetic next start is 2015-03-26; a test moved it a week later
    const moved = { ...opts, firstNext: '2015-04-02' };

    it('leaves the current cycle on the arithmetic next start', () => {
      expect(cycleBoundaries(doc, moved).find(x => x.source === 'current'))
        .toMatchObject({ start: '2015-02-26', nextStart: '2015-03-26' });
    });

    it('starts projections at firstNext, then steps by the length', () => {
      const p = cycleBoundaries(doc, moved).filter(x => x.source === 'projected');
      expect(p[0]).toMatchObject({ start: '2015-04-02', nextStart: '2015-04-30', index: 1 });
      expect(p[1]).toMatchObject({ start: '2015-04-30', index: 2 });
    });

    it('multiplies before rounding from firstNext', () => {
      const b = cycleBoundaries(doc, { ...opts, length: 28.5, firstNext: '2015-04-02' });
      const p = b.filter(x => x.source === 'projected');
      // +round(28.5)=29, +round(57)=57 (not 58)
      expect(p.slice(0, 3).map(x => x.start)).toEqual(['2015-04-02', '2015-05-01', '2015-05-29']);
    });

    it('ignores an unusable firstNext', () => {
      const base = cycleBoundaries(doc, opts);
      for (const firstNext of ['', null, undefined, 5]) {
        expect(cycleBoundaries(doc, { ...opts, firstNext })).toEqual(base);
      }
    });
  });

  it('returns nothing for a document with no spans', () => {
    expect(cycleBoundaries({}, opts)).toEqual([]);
  });

  it('does not drift when the length rounds to a half day', () => {
    // 28.5 rounds up at every odd n and down at every even one. Multiplying first
    // and rounding once keeps each start exact; stepping a rounded 29 would be
    // 6 days adrift by the twelfth cycle.
    const b = cycleBoundaries(doc, { origin: '2015-02-26', length: 28.5, horizonISO: '2016-03-01' });
    const starts = b.filter(x => x.source === 'projected').map(x => x.start);
    expect(starts[0]).toBe('2015-03-27');   // +round(28.5)  = 29
    expect(starts[1]).toBe('2015-04-24');   // +round(57.0)  = 57
    expect(starts[11]).toBe('2016-02-03');  // +round(342.0) = 342
  });

  it('pins the horizon at twenty-four months', () => {
    expect(HORIZON_MONTHS).toBe(24);
  });
});

describe('cycleFor', () => {
  const doc = { spans: [{ start: '2015-01-01' }, { start: '2015-01-29' }, { start: '2015-02-26' }] };
  const b = cycleBoundaries(doc, { origin: '2015-02-26', length: 28, horizonISO: '2015-12-31' });

  it('finds the logged cycle containing a past date', () => {
    expect(cycleFor(b, '2015-01-15')).toMatchObject({ start: '2015-01-01', source: 'logged' });
  });
  it('finds the projected cycle containing a future date', () => {
    // As of 03-26, 04-10 is genuinely future.
    expect(cycleFor(b, '2015-04-10', '2015-03-26')).toMatchObject({ start: '2015-03-26', source: 'projected', index: 1 });
  });
  it('returns null before the first logged period', () => {
    expect(cycleFor(b, '2014-12-01')).toBeNull();
  });
  it('keeps a late day in the current cycle rather than projected cycle 1', () => {
    // Due 2015-03-26 and not logged. On 04-10 she is 15 days overdue; "day 44 of
    // this cycle" is the useful statement, so the current cycle, anchored on an
    // observation, outranks the projection that overlaps it.
    const late = { spans: [{ start: '2015-02-26' }] };
    const lb = cycleBoundaries(late, { origin: '2015-02-26', length: 28, horizonISO: '2015-12-31' });
    // As of 04-10 the day has happened.
    expect(cycleFor(lb, '2015-04-10', '2015-04-10')).toMatchObject({ start: '2015-02-26', source: 'current' });
  });
  it('keeps a not-yet-happened day inside the current cycle in the current cycle', () => {
    // 03-10 is after asOf but before the current cycle's nextStart (03-26).
    expect(cycleFor(b, '2015-03-10', '2015-03-01')).toMatchObject({ start: '2015-02-26', source: 'current' });
  });
  it('extends the current cycle indefinitely without a usable reference point', () => {
    const lb = cycleBoundaries({ spans: [{ start: '2015-02-26' }] }, { origin: '2015-02-26', length: 28, horizonISO: '2015-12-31' });
    expect(cycleFor(lb, '2015-04-10')).toMatchObject({ source: 'current' });
    expect(cycleFor(lb, '2015-04-10', '')).toMatchObject({ source: 'current' });
    expect(cycleFor(lb, '2015-04-10', null)).toMatchObject({ source: 'current' });
  });
});

// Critical 1 (whole-branch review): when a positive ovulation test moves the
// next period, the current cycle's nextStart stays ARITHMETIC on purpose (the
// override is applied once, in cycleWindows) while projection 1 starts at the
// MOVED date. Coverage must follow the moved date in both directions, or the
// days between the two dates belong to no cycle at all (forward) or to the
// wrong one (backward).
describe('cycleFor across a test-moved next period', () => {
  const doc = { spans: [{ start: '2015-06-20' }, { start: '2015-07-18' }] };
  // Current cycle 2015-07-18, arithmetic nextStart 2015-07-18 + 28 = 2015-08-15.
  const build = firstNext => cycleBoundaries(doc, {
    origin: '2015-07-18', length: 28, horizonISO: '2016-07-18', firstNext,
  });

  it('keeps the days up to a forward-moved next period in the current cycle', () => {
    // Positive test on 2015-08-14 moves the period to 08-14 + 14 = 2015-08-28,
    // so projection 1 runs 08-28 .. 09-25 and 08-15 .. 08-27 sit between the
    // arithmetic date and the moved one. As of 08-14 they are all future.
    const b = build('2015-08-28');
    expect(b.find(x => x.source === 'current')).toMatchObject({ nextStart: '2015-08-15' });
    expect(b.filter(x => x.source === 'projected')[0])
      .toMatchObject({ start: '2015-08-28', nextStart: '2015-09-25', index: 1 });
    const gap = ['2015-08-15', '2015-08-20', '2015-08-27'];
    for (const iso of gap) {
      expect(cycleFor(b, iso, '2015-08-14')).toMatchObject({ start: '2015-07-18', source: 'current' });
    }
    // The moved date itself is projection 1's first day, not a late day.
    expect(cycleFor(b, '2015-08-28', '2015-08-14'))
      .toMatchObject({ start: '2015-08-28', source: 'projected', index: 1 });
  });

  it('hands the days from a backward-moved next period to projection 1', () => {
    // Positive test on 2015-07-25 moves the period to 07-25 + 14 = 2015-08-08,
    // a week EARLIER than the arithmetic 08-15. 08-08 .. 08-14 are the first
    // days of projection 1, which is what the calendar marks there.
    const b = build('2015-08-08');
    expect(b.find(x => x.source === 'current')).toMatchObject({ nextStart: '2015-08-15' });
    for (const iso of ['2015-08-08', '2015-08-11', '2015-08-14']) {
      expect(cycleFor(b, iso, '2015-07-26'))
        .toMatchObject({ start: '2015-08-08', source: 'projected', index: 1 });
    }
    // The day before the moved date is still the current cycle's.
    expect(cycleFor(b, '2015-08-07', '2015-07-26'))
      .toMatchObject({ start: '2015-07-18', source: 'current' });
    // ...and a day that has actually happened still belongs to the cycle
    // anchored on an observation, moved date or not (the asOfISO overlap).
    expect(cycleFor(b, '2015-08-11', '2015-08-20'))
      .toMatchObject({ start: '2015-07-18', source: 'current' });
  });

  it('names a phase for every day up to a forward-moved next period', () => {
    // The moved window is descent 08-14, 08-10 .. 08-15 (cycleWindows applies
    // the override); 08-16 onwards is luteal against the moved prediction.
    const b = build('2015-08-28');
    const windows = cycleWindows(
      { ...doc, days: { '2015-08-14': { tests: { ovulation: 'positive' } } } },
      { boundaries: b, fromISO: '2015-07-01', toISO: '2015-09-30' },
    );
    const at = iso => phaseAt(doc, iso, { boundaries: b, periodLength: 5, asOfISO: '2015-08-14', windows });
    expect(at('2015-08-15')).toBe('fertile');
    expect(at('2015-08-16')).toBe('luteal');
    expect(at('2015-08-27')).toBe('luteal');
  });
});

describe('phaseAt on boundaries', () => {
  const doc = { spans: [{ start: '2015-01-01', end: '2015-01-05' }, { start: '2015-01-29', end: '2015-02-02' }, { start: '2015-02-26', end: '2015-03-02' }] };
  const at = (iso, periodLength = 5) => phaseAt(doc, iso, {
    boundaries: cycleBoundaries(doc, { origin: '2015-02-26', length: 28, horizonISO: '2016-12-31' }),
    periodLength,
    asOfISO: '2015-03-05',
  });

  it('no longer answers luteal for every future day', () => {
    // The regression this feature exists to fix: before boundaries, any future
    // date fell in the current cycle after its window and read 'luteal'.
    expect(at('2016-06-01')).not.toBe('luteal');
  });
  it('names the phases of a projected cycle', () => {
    // Projected cycle 1: 2015-03-26 .. 2015-04-23. Period 03-26..03-30 (5 days).
    // Descent 04-23 - 14 = 04-09, window 04-05..04-10.
    expect(at('2015-03-28')).toBe('period');
    // Five days from 03-26: the last is 03-30, the next day is follicular.
    expect(at('2015-03-30')).toBe('period');
    expect(at('2015-03-31')).toBe('follicular');
    expect(at('2015-04-02')).toBe('follicular');
    expect(at('2015-04-09')).toBe('fertile');
    expect(at('2015-04-15')).toBe('luteal');
  });
  it('gives a projected cycle no period block when no length is known', () => {
    expect(at('2015-03-28', null)).toBe('follicular');
    expect(at('2015-03-26', null)).toBe('follicular');
  });
  it('lets a logged bleeding day outrank the arithmetic', () => {
    expect(at('2015-03-01')).toBe('period');
  });
  it('names the window edges inclusively', () => {
    expect(at('2015-04-05')).toBe('fertile');
    expect(at('2015-04-10')).toBe('fertile');
    expect(at('2015-04-04')).toBe('follicular');
    expect(at('2015-04-11')).toBe('luteal');
  });
  it('is unknown past the horizon', () => {
    // Past the 2016-12-31 horizon, yet inside the fixture date range.
    expect(at('2017-12-01')).toBe('unknown');
  });
});

describe('suppression silences the phase name', () => {
  const spans = [{ start: '2015-02-26', end: '2015-03-02' }];
  const input = d => ({
    boundaries: cycleBoundaries(d, { origin: '2015-02-26', length: 28, horizonISO: '2016-12-31' }),
    periodLength: 5,
    asOfISO: '2015-03-05',
  });
  const at = (bc, iso) => {
    const d = { spans, birthControl: bc };
    return phaseAt(d, iso, input(d));
  };
  const open = effect => [{ method: 'implant', startedOn: '2015-03-10', endedOn: null, expectedEffect: effect }];

  it('names nothing in a projected cycle under an open suppressing method', () => {
    expect(at(open('suppress'), '2015-04-09')).toBe('unknown');
  });
  it('names nothing under a regulating method either', () => {
    expect(at(open('regulate'), '2015-04-09')).toBe('unknown');
  });
  it('still names phases under a method with no hormonal effect', () => {
    expect(at(open('none'), '2015-04-09')).toBe('fertile');
  });
  it('silences on an unrecognised or missing effect, as cycleWindows does', () => {
    expect(at(open('mystery'), '2015-04-09')).toBe('unknown');
    expect(at([{ method: 'x', startedOn: '2015-03-10', endedOn: null }], '2015-04-09')).toBe('unknown');
  });
  it('silences on the partner copy, where the method name is stripped', () => {
    // EPISODE_FIELDS.dates omits `method`, so his episodes carry only dates and
    // expectedEffect. Suppression must fire off the effect alone.
    const d = { spans, birthControl: [{ startedOn: '2015-03-10', endedOn: null, expectedEffect: 'suppress' }] };
    expect(phaseAt(d, '2015-04-09', input(d))).toBe('unknown');
  });
  it('silences when only the window descent is covered, not the day', () => {
    // Episode starts 04-01; 03-28 is uncovered but projected cycle 1's descent (04-09) is.
    const e = [{ method: 'implant', startedOn: '2015-04-01', endedOn: null, expectedEffect: 'suppress' }];
    expect(at(e, '2015-03-28')).toBe('unknown');
  });
  it('silences when only the day is covered, not the window descent', () => {
    // Episode 03-10..04-01 covers 03-28 but ended before the descent (04-09).
    const e = [{ method: 'implant', startedOn: '2015-03-10', endedOn: '2015-04-01', expectedEffect: 'suppress' }];
    expect(at(e, '2015-03-28')).toBe('unknown');
  });
  it('judges suppression at the moved window descent, not the arithmetic one', () => {
    // A test moved projected cycle 1's window to 04-10..04-15 (descent 04-14).
    // The episode starts 04-12: it covers the moved descent, not the arithmetic
    // one (04-09), and not the day itself (04-11).
    const e = [{ method: 'implant', startedOn: '2015-04-12', endedOn: null, expectedEffect: 'suppress' }];
    const d = { spans, birthControl: e };
    const moved = [{ from: '2015-04-10', descent: '2015-04-14', to: '2015-04-15', cycleStart: '2015-03-26', fromTest: true }];
    expect(phaseAt(d, '2015-04-11', { ...input(d), windows: moved })).toBe('unknown');
    // Arithmetic window 04-05..04-10, so 04-11 is luteal and nothing is covered.
    expect(phaseAt(d, '2015-04-11', input(d))).toBe('luteal');
  });
  it('still names a logged bleeding day inside an open suppressing episode', () => {
    // Bleeding she recorded is an observation; suppression silences only what
    // the arithmetic would otherwise assert.
    expect(at(open('suppress'), '2015-03-01')).toBe('period');
  });
});

describe('phaseAt with computed windows', () => {
  // Cycle 03-01 + 28: arithmetic descent 03-15, window 03-11..03-16. A positive
  // test moved the window to 03-17..03-22 (as cycleWindows would report).
  const doc = { spans: [{ start: '2015-03-01', end: '2015-03-05' }] };
  const base = {
    boundaries: cycleBoundaries(doc, { origin: '2015-03-01', length: 28, horizonISO: '2015-12-31' }),
    periodLength: 5,
    asOfISO: '2015-03-01',
  };
  const moved = [{ from: '2015-03-17', descent: '2015-03-20', to: '2015-03-22', cycleStart: '2015-03-01', fromTest: true }];

  it('uses the override-applied window for the resolved cycle', () => {
    expect(phaseAt(doc, '2015-03-20', { ...base, windows: moved })).toBe('fertile');
    expect(phaseAt(doc, '2015-03-12', { ...base, windows: moved })).toBe('follicular');
  });
  it('falls back to the arithmetic window when none is passed', () => {
    expect(phaseAt(doc, '2015-03-12', base)).toBe('fertile');
    expect(phaseAt(doc, '2015-03-12', { ...base, windows: [] })).toBe('fertile');
    expect(phaseAt(doc, '2015-03-12', { ...base, windows: [{ ...moved[0], cycleStart: '2015-01-01' }] })).toBe('fertile');
  });
});
