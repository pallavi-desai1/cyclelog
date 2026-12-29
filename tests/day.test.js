import { describe, it, expect } from 'vitest';
import { dayLabel, dayDetail } from '../src/day.js';
import { cycleBoundaries, cycleWindows } from '../src/phase.js';

const doc = (overrides = {}) => ({
  version: 1, days: {}, spans: [], gaps: [], birthControl: [], ...overrides,
});

const HISTORY = doc({
  spans: [
    { start: '2015-01-01', end: '2015-01-05', source: 'test' },
    { start: '2015-01-29', end: null, source: 'test' },
    { start: '2015-02-26', end: '2015-03-02', source: 'test' },
  ],
  days: {
    '2015-01-02': {
      flow: 'heavy', cramps: 'strong', spotting: null, pms: false,
      mood: ['sad', 'anxious'], discharge: null,
      tests: { ovulation: null, pregnancy: null }, pain: ['headache'],
      notes: 'rough day', source: 'clue', precision: 'exact',
    },
    '2015-01-20': {
      flow: null, cramps: null, spotting: 'brown', pms: true,
      mood: [], discharge: 'creamy',
      tests: { ovulation: 'positive', pregnancy: 'negative' }, pain: [],
      notes: '', source: 'legacy', precision: 'approx',
    },
  },
  birthControl: [
    { startedOn: '2015-02-01', endedOn: null, method: 'pill', expectedEffect: 'regulate' },
  ],
});

const HISTORY_BOUNDARIES = cycleBoundaries(HISTORY, { origin: '2015-02-26', length: 28, horizonISO: '2016-12-31' });

const on = (date, options = {}) => dayDetail(HISTORY, date, {
  todayISO: '2015-03-10', boundaries: HISTORY_BOUNDARIES, ...options,
});

describe('dayLabel', () => {
  it('writes a date a person would say out loud', () => {
    expect(dayLabel('2015-03-26')).toBe('26 March 2015');
  });

  it('does not pad the day number', () => {
    expect(dayLabel('2015-03-05')).toBe('5 March 2015');
  });
});

describe('where the day sits in the cycle', () => {
  it('counts from the period that started it', () => {
    const detail = on('2015-01-03');
    expect(detail.cycleStart).toBe('2015-01-01');
    expect(detail.cycleDay).toBe(3);
  });

  it('calls the first day of a period day one', () => {
    expect(on('2015-01-01').cycleDay).toBe(1);
  });

  it('keeps counting through a long cycle', () => {
    // 26 Feb started the current cycle; 10 March is day 13 of it.
    expect(on('2015-03-10').cycleDay).toBe(13);
  });

  it('has no cycle day before the first period ever logged', () => {
    const detail = on('2014-12-20');
    expect(detail.cycleStart).toBeNull();
    expect(detail.cycleDay).toBeNull();
  });

  it('counts a future day from the last period, since that is still known', () => {
    const detail = on('2015-03-20');
    expect(detail.cycleStart).toBe('2015-02-26');
    expect(detail.cycleDay).toBe(23);
    expect(detail.isFuture).toBe(true);
  });

  it('marks today', () => {
    expect(on('2015-03-10').isToday).toBe(true);
    expect(on('2015-03-09').isToday).toBe(false);
    expect(on('2015-03-09').isFuture).toBe(false);
  });
});

describe('bleeding days', () => {
  it('knows a day inside a period, and which day of it', () => {
    const detail = on('2015-01-03');
    expect(detail.isPeriod).toBe(true);
    expect(detail.periodDay).toBe(3);
  });

  it('knows a day outside any period', () => {
    const detail = on('2015-01-20');
    expect(detail.isPeriod).toBe(false);
    expect(detail.periodDay).toBeNull();
  });

  it('treats a period with no logged end as one day', () => {
    expect(on('2015-01-29').isPeriod).toBe(true);
    expect(on('2015-01-30').isPeriod).toBe(false);
  });
});

describe('what was logged', () => {
  it('lists only the fields that hold something', () => {
    const labels = on('2015-01-02').logged.map(item => item.label);
    expect(labels).toEqual(['Flow', 'Cramps', 'Mood', 'Pain', 'Notes']);
  });

  it('reads the values back', () => {
    const logged = Object.fromEntries(
      on('2015-01-02').logged.map(item => [item.label, item.value]),
    );
    expect(logged.Flow).toBe('heavy');
    expect(logged.Cramps).toBe('strong');
    expect(logged.Mood).toBe('sad, anxious');
    expect(logged.Pain).toBe('headache');
    expect(logged.Notes).toBe('rough day');
  });

  it('lists spotting, PMS, discharge and test results', () => {
    const logged = Object.fromEntries(
      on('2015-01-20').logged.map(item => [item.label, item.value]),
    );
    expect(logged.Spotting).toBe('brown');
    expect(logged.PMS).toBe('yes');
    expect(logged.Discharge).toBe('creamy');
    expect(logged['Ovulation test']).toBe('positive');
    expect(logged['Pregnancy test']).toBe('negative');
  });

  it('is empty for a day with no entry', () => {
    const detail = on('2015-01-15');
    expect(detail.logged).toEqual([]);
    expect(detail.hasEntry).toBe(false);
  });

  it('says where an entry came from', () => {
    expect(on('2015-01-02').source).toBe('clue');
    expect(on('2015-01-15').source).toBeNull();
  });

  // Spec §10.1: imported entries are marked, and approximate dates say so.
  it('flags an approximate date', () => {
    expect(on('2015-01-20').isApproximate).toBe(true);
    expect(on('2015-01-02').isApproximate).toBe(false);
  });
});

describe('context for the day', () => {
  it('names the birth control in force that day', () => {
    expect(on('2015-03-10').method).toEqual({ method: 'pill', startedOn: '2015-02-01' });
  });

  // A shared copy under the narrowest scope carries episode dates with no
  // method name at all (src/sync/scope.js EPISODE_FIELDS.dates). Returning
  // the episode anyway rendered "Method: undefined since 2015-02-01" on the
  // partner's screen — the same defect that was fixed in buildSummary, in
  // the one other place an episode is read.
  it('has no method when the episode carries dates but no method name', () => {
    const doc = {
      version: 1,
      birthControl: [{ startedOn: '2015-02-01', endedOn: null, expectedEffect: 'regulate' }],
      spans: [],
      days: {},
    };
    expect(dayDetail(doc, '2015-03-10', { todayISO: '2015-03-26' }).method).toBeNull();
  });

  it('has no method before the first episode', () => {
    expect(on('2015-01-02').method).toBeNull();
  });

  it('marks the day a period is expected', () => {
    const detail = on('2015-03-26', { adaptedDate: '2015-03-26' });
    expect(detail.predicted).toBe(true);
    expect(on('2015-03-26').predicted).toBe(false);
  });

  it('marks an upcoming projection separately', () => {
    const detail = on('2015-03-24', { upcomingDates: ['2015-03-24'] });
    expect(detail.upcoming).toBe(true);
    expect(detail.predicted).toBe(false);
  });

  it('reports a fertile day, the descent day, and a moved window', () => {
    const windows = [{ from: '2015-03-11', descent: '2015-03-15', to: '2015-03-16', cycleStart: '2015-03-01', fromTest: true }];
    expect(on('2015-03-12', { windows })).toMatchObject({ isFertile: true, isDescent: false, fromTest: true });
    expect(on('2015-03-15', { windows })).toMatchObject({ isFertile: true, isDescent: true });
    expect(on('2015-03-17', { windows }).isFertile).toBe(false);
  });

  it('names the test date on every day of a moved window, as fact', () => {
    // Moved to a positive on 2015-03-05: window 03-01 to 03-06, descent 03-05.
    const moved = [{ from: '2015-03-01', descent: '2015-03-05', to: '2015-03-06', cycleStart: '2015-03-01',
      fromTest: true, testedOn: '2015-03-05' }];
    for (const date of ['2015-03-01', '2015-03-03', '2015-03-05', '2015-03-06']) {
      expect(on(date, { windows: moved })).toMatchObject({ fromTest: true, testedLabel: '5 March 2015' });
    }
    expect(on('2015-03-08', { windows: moved }).testedLabel).toBeNull();
  });

  it('has no test label on a window that was not moved', () => {
    const still = [{ from: '2015-03-11', descent: '2015-03-15', to: '2015-03-16', cycleStart: '2015-03-01',
      fromTest: false, testedOn: '2015-03-05' }];
    expect(on('2015-03-12', { windows: still }).testedLabel).toBeNull();
  });

  it('reports no test-moved window on a window that was not moved, or outside one', () => {
    const windows = [{ from: '2015-03-11', descent: '2015-03-15', to: '2015-03-16', cycleStart: '2015-03-01', fromTest: false }];
    expect(on('2015-03-12', { windows }).fromTest).toBe(false);
    const moved = [{ ...windows[0], fromTest: true }];
    expect(on('2015-03-20', { windows: moved }).fromTest).toBe(false);
  });

  it('never reports descent on a day that is not fertile', () => {
    const odd = [{ from: '2015-03-11', descent: '2015-03-20', to: '2015-03-16', cycleStart: '2015-03-01', fromTest: false }];
    const detail = on('2015-03-20', { windows: odd });
    expect(detail.isFertile).toBe(false);
    expect(detail.isDescent).toBe(false);
  });

  it('reports no fertile fields when no windows are given', () => {
    expect(on('2015-03-12')).toMatchObject({ isFertile: false, isDescent: false, fromTest: false });
  });

  it('keeps the next period to its solid mark, as the grid does', () => {
    const detail = on('2015-03-26', { adaptedDate: '2015-03-26', upcomingDates: ['2015-03-26'] });
    expect(detail.predicted).toBe(true);
    expect(detail.upcoming).toBe(false);
  });

  it('carries the date and its label', () => {
    const detail = on('2015-03-10');
    expect(detail.date).toBe('2015-03-10');
    expect(detail.label).toBe('10 March 2015');
  });
});

describe('the phase of the day', () => {
  // HISTORY's three spans with no open method: an open 'regulate' episode
  // would silence every projected phase to 'unknown'.
  const CLEAN = { ...HISTORY, birthControl: [] };
  const boundaries = cycleBoundaries(CLEAN, { origin: '2015-02-26', length: 28, horizonISO: '2016-12-31' });
  const probe = (date, options = {}, d = CLEAN) => dayDetail(d, date, {
    todayISO: '2015-03-10', boundaries, periodLength: 5, ...options,
  });

  it('names the phase and how far ahead the cycle is', () => {
    // Projection 1 runs 03-26 .. 04-23; its window is 04-05..04-10, so 04-10 is
    // the window's last day.
    expect(probe('2015-04-10')).toMatchObject({ phase: 'fertile', cycleSource: 'projected', cyclesAhead: 1 });
    expect(probe('2015-04-15')).toMatchObject({ phase: 'luteal', cycleSource: 'projected', cyclesAhead: 1 });
    expect(probe('2015-01-02')).toMatchObject({ phase: 'period', cycleSource: 'logged', cyclesAhead: 0 });
    expect(probe('2015-03-01')).toMatchObject({ phase: 'period', cycleSource: 'current', cyclesAhead: 0 });
  });

  it("counts the cycle day within the day's own cycle, not from the last logged period", () => {
    // 2015-04-10 is day 16 of projected cycle 1 (starts 2015-03-26), not day 44
    // counted from the anchor.
    expect(probe('2015-04-10').cycleDay).toBe(16);
  });

  it('regression guard: a logged day counts from its cycle start', () => {
    // For a logged day the owning cycle and lastPeriodStartOnOrBefore agree, so
    // this cannot catch a revert to the old source; it catches a mistake such
    // as measuring from nextStart. The projected-day test above is the one
    // that separates the two definitions.
    // 01-20 sits in the logged cycle 01-01 -> 01-29.
    expect(probe('2015-01-20')).toMatchObject({ cycleStart: '2015-01-01', cycleDay: 20, cycleSource: 'logged' });
  });

  it('scales the uncertainty linearly with cycles ahead', () => {
    // Projection starts: 03-26, 04-23, 05-21, 06-18, 07-16, 08-13. 08-05 is
    // in the fifth.
    expect(probe('2015-08-05', { sigma: 2 })).toMatchObject({ cyclesAhead: 5, uncertaintyDays: 10 });
    expect(probe('2015-04-10', { sigma: 2 }).uncertaintyDays).toBe(2);
  });

  it('withholds a number rather than printing a fabricated zero', () => {
    expect(probe('2015-04-10', { sigma: 0 }).uncertaintyDays).toBeNull();
    expect(probe('2015-04-10', { sigma: null }).uncertaintyDays).toBeNull();
    expect(probe('2015-04-10', { sigma: Infinity }).uncertaintyDays).toBeNull();
    expect(probe('2015-04-10', { sigma: NaN }).uncertaintyDays).toBeNull();
    // Rounds to zero: 1 cycle x 0.4.
    expect(probe('2015-04-10', { sigma: 0.4 }).uncertaintyDays).toBeNull();
    // Logged and current cycles are not ahead of anything.
    expect(probe('2015-03-10', { sigma: 2 }).uncertaintyDays).toBeNull();
  });

  it('reports no cycle position at all without boundaries', () => {
    const detail = dayDetail(CLEAN, '2015-04-10', { todayISO: '2015-03-10', sigma: 2 });
    expect(detail).toMatchObject({
      cycleStart: null, cycleDay: null, cycleSource: null,
      phase: 'unknown', cyclesAhead: 0, uncertaintyDays: null,
    });
    expect(dayDetail(CLEAN, '2015-04-10', { todayISO: '2015-03-10', boundaries: [] }))
      .toMatchObject({ cycleStart: null, cycleDay: null, cycleSource: null, phase: 'unknown' });
  });

  it('resolves a late day by the reference date it is given', () => {
    // 03-28 is past the current cycle's end (03-26). Once 03-28 has happened it
    // is a late day of the current cycle; before that it is projection 1.
    const late = probe('2015-03-28', { todayISO: '2015-03-30' });
    expect(late).toMatchObject({ cycleSource: 'current', cyclesAhead: 0, cycleDay: 31 });
    const ahead = probe('2015-03-28', { todayISO: '2015-03-10' });
    expect(ahead).toMatchObject({ cycleSource: 'projected', cyclesAhead: 1, cycleDay: 3, phase: 'period' });
    expect(late.phase).not.toBe('period');
  });

  it('names a test-moved fertile day fertile, in agreement with the mark', () => {
    // A positive on 03-14 sits outside the arithmetic window (03-07..03-12)
    // and moves it to 03-10..03-15.
    const tested = {
      ...CLEAN,
      days: { ...CLEAN.days, '2015-03-14': { tests: { ovulation: 'positive', pregnancy: null } } },
    };
    const b = cycleBoundaries(tested, { origin: '2015-02-26', length: 28, horizonISO: '2016-12-31' });
    const windows = cycleWindows(tested, { boundaries: b, fromISO: '2015-01-01', toISO: '2015-12-31' });
    const detail = dayDetail(tested, '2015-03-14', {
      todayISO: '2015-03-20', boundaries: b, periodLength: 5, windows,
    });
    expect(detail.isFertile).toBe(true);
    expect(detail.phase).toBe('fertile');
  });
});

// Spec §13 Ruling 1's second sentence, as finally ruled: the projections are
// still generated (dropping them in summary.js also dropped the fertile window
// of any cycle falling after a method's recorded end — hiding a flagged day),
// and the PANEL withholds the cycle position wherever it declines to name a
// projected cycle's phase. Without that, a day under a "No period expected"
// headline read "Cycle Day 3 of this cycle" with no phase and no hedge beside
// it, and on her partner's copy the method line that hints at why is stripped.
// End to end, through the real buildSummary and the real scope projection: the
// bug was in the seam between the summary's boundaries and the panel.
describe('a projected cycle whose phase the app will not name', () => {
  const FOUR_SPANS = [
    { start: '2015-01-01', end: '2015-01-05', source: 'test' },
    { start: '2015-01-29', end: '2015-02-02', source: 'test' },
    { start: '2015-02-26', end: '2015-03-02', source: 'test' },
    { start: '2015-03-26', end: '2015-03-30', source: 'test' },
  ];
  // Anchor 2015-03-26, length 28, so the projections start 04-23, 05-21, 06-18,
  // 07-16, 08-13, 09-10 (index 6) and 10-08 (index 7).
  const withMethod = episode => doc({ spans: FOUR_SPANS, birthControl: [episode] });
  const OPEN_IMPLANT = { startedOn: '2015-06-01', endedOn: null, method: 'implant', expectedEffect: 'suppress' };
  const TODAY = '2015-07-15';

  // The panel exactly as src/ui/app.js assembles it: the summary's own
  // boundaries, and the windows built from that one list.
  const panel = async (d, dateISO, todayISO = TODAY) => {
    const { buildSummary } = await import('../src/summary.js');
    const summary = buildSummary(d, todayISO);
    const windows = cycleWindows(d, {
      boundaries: summary.phase.boundaries, fromISO: '0000-01-01', toISO: '9999-12-31',
    });
    return {
      summary,
      detail: dayDetail(d, dateISO, {
        todayISO,
        adaptedDate: summary.adapted.date,
        windows,
        boundaries: summary.phase.boundaries,
        periodLength: summary.phase.periodLength,
        sigma: summary.phase.sigma,
      }),
    };
  };

  it('reports no cycle position on a suppressed future day, though the projection exists', async () => {
    const d = withMethod(OPEN_IMPLANT);
    const { summary, detail } = await panel(d, '2015-10-10');
    expect(summary.headline.kind).toBe('no-period');
    // The projection IS generated: this is a withheld position, not a missing
    // cycle, which is what keeps post-method windows alive (see below).
    expect(summary.phase.boundaries.some(b => b.source === 'projected')).toBe(true);
    expect(detail.phase).toBe('unknown');
    expect(detail).toMatchObject({
      cycleStart: null, cycleDay: null, cycleSource: null,
      cyclesAhead: 0, uncertaintyDays: null,
    });
  });

  it('does the same on the partner’s copy, which carries no method name', async () => {
    const { projectDocument } = await import('../src/sync/scope.js');
    const his = projectDocument(withMethod(OPEN_IMPLANT), 'dates');
    expect(his.birthControl[0].method).toBeUndefined();
    const { detail } = await panel(his, '2015-10-10');
    expect(detail.phase).toBe('unknown');
    expect(detail).toMatchObject({ cycleStart: null, cycleDay: null, cyclesAhead: 0 });
  });

  it('withholds the position for every reason the phase is unknown, not only suppression', async () => {
    // An unrecognised expectedEffect silences the phase (imported documents are
    // not guaranteed a validated value) while the prediction still reads 'late',
    // so the projections are there and the position must still be withheld.
    const d = withMethod({ startedOn: '2015-06-01', endedOn: null, method: 'implant', expectedEffect: 'mystery' });
    const { summary, detail } = await panel(d, '2015-10-10');
    expect(summary.adapted.status).toBe('late');
    expect(summary.phase.boundaries.some(b => b.source === 'projected')).toBe(true);
    expect(detail.phase).toBe('unknown');
    expect(detail).toMatchObject({ cycleStart: null, cycleDay: null, cyclesAhead: 0 });
  });

  it('keeps the window, the phase and the position past a method’s recorded end', async () => {
    // The regression this reshape exists to prevent. The implant is recorded as
    // ending 2015-09-01, so today still reads "No period expected" — but
    // projection 6 (09-10 .. 10-08) has its descent on 09-24, after the method
    // is gone. Its window (09-20 .. 09-25) must be drawn, named and positioned.
    const d = withMethod({ ...OPEN_IMPLANT, endedOn: '2015-09-01' });
    const { summary, detail } = await panel(d, '2015-09-24');
    expect(summary.adapted.status).toBe('not-expected');
    expect(detail.isFertile).toBe(true);
    expect(detail.phase).toBe('fertile');
    expect(detail).toMatchObject({ cycleStart: '2015-09-10', cycleDay: 15, cyclesAhead: 6 });
    // ...while a day inside the suppressed stretch still says nothing: projection
    // 5's descent (08-27) falls before the method's end.
    const earlier = await panel(d, '2015-08-27');
    expect(earlier.detail.isFertile).toBe(false);
    expect(earlier.detail).toMatchObject({ phase: 'unknown', cycleStart: null, cycleDay: null });
  });

  it('leaves today and past days exactly as they were', async () => {
    const d = withMethod(OPEN_IMPLANT);
    // Today is day 112 of the current cycle, anchored on a logged start: that
    // number is arithmetic from an observation and must survive.
    const { detail } = await panel(d, TODAY);
    expect(detail).toMatchObject({ cycleSource: 'current', cycleStart: '2015-03-26', cycleDay: 112 });
    const logged = await panel(d, '2015-01-20');
    expect(logged.detail).toMatchObject({ cycleSource: 'logged', cycleStart: '2015-01-01', cycleDay: 20 });
  });
});
