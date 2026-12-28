// Fertile-window arithmetic. Pure: no DOM, no clock; every date is an argument.
// Must never import predict.js (predict.js imports this module).
import { addDays } from './dates.js';
import { isNoMethod } from './cycles.js';

// Luteal phase is the steadier half of the cycle, so ovulation is counted
// back from the next period rather than forward from the last one.
export const LUTEAL_DAYS = 14;
export const WINDOW_DAYS = 6;
// 1-based position of the descent day inside the window: window = descent-4 … descent+1.
export const DESCENT_POSITION = 5;

// How far ahead projections run, and a hard cap on how many are built, so a
// pathological length (0.1 days rounds to a zero offset) cannot loop for ever.
export const HORIZON_MONTHS = 24;
export const MAX_PROJECTED_CYCLES = HORIZON_MONTHS * 31;

// Every cycle as { start, nextStart, source, index }: logged pairs, then the
// current cycle, then projections out to `horizonISO` (a parameter: no clock).
// `source` is 'logged' | 'current' | 'projected'; `index` numbers projections
// from 1 and is 0 otherwise.
//
// Contract: `origin` must be the LATEST logged span start (callers pass the
// anchor). Any other origin would overlap logged pairs and project from a
// stale base, so the current cycle and projections are then omitted, as they
// are when `length` is not finite and positive or `horizonISO` is not a
// non-empty string. Only logged pairs come back.
//
// Offsets are `origin + round(length * n)`: multiply first, round once. Never
// step a pre-rounded length, which drifts; projectedDates in src/calendar.js
// carries the same warning.
//
// `firstNext` (optional) is where the first projected cycle starts when a
// positive ovulation test moved the next period. It re-bases the PROJECTIONS
// only: projection n starts at firstNext + round(length * (n - 1)), still one
// rounding per offset. The current cycle's nextStart stays the ARITHMETIC
// origin + round(length) on purpose: the test override is applied exactly once,
// in cycleWindows (see the comment on nextStartForDoc). Handing the current
// cycle an already-moved date would make cycleWindows find the test inside the
// window it just created and report fromTest: false. Do not "unify" the two.
// A firstNext that is not a non-empty string is ignored.
export function cycleBoundaries(doc, { origin, length, horizonISO, firstNext = null }) {
  const starts = (doc?.spans ?? []).map(s => s.start).sort();
  const out = [];
  for (let i = 0; i + 1 < starts.length; i++) {
    out.push({ start: starts[i], nextStart: starts[i + 1], source: 'logged', index: 0 });
  }
  if (!origin || origin !== starts[starts.length - 1]) return out;
  if (!Number.isFinite(length) || !(length > 0)) return out;
  if (typeof horizonISO !== 'string' || horizonISO === '') return out;
  const moved = typeof firstNext === 'string' && firstNext !== '';
  const at = n => (moved
    ? addDays(firstNext, Math.round(length * (n - 1)))
    : addDays(origin, Math.round(length * n)));
  out.push({ start: origin, nextStart: addDays(origin, Math.round(length)), source: 'current', index: 0 });
  for (let n = 1; n <= MAX_PROJECTED_CYCLES; n++) {
    const start = at(n);
    if (start > horizonISO) break;
    out.push({ start, nextStart: at(n + 1), source: 'projected', index: n });
  }
  return out;
}

export function descentFor(nextStartISO) {
  return addDays(nextStartISO, -LUTEAL_DAYS);
}

export function windowFor(descentISO, cycleStartISO) {
  // Descent on or before the cycle's own first day means there is no window
  // inside this cycle at all.
  if (descentISO <= cycleStartISO) return null;
  const earliest = addDays(descentISO, -(DESCENT_POSITION - 1));
  // This clamp is NOT the truncation the spec forbids. The spec forbids cutting
  // a window at a birth-control method boundary, because a partial window there
  // overstates precision. Clamping at the cycle start only declines to claim
  // days that belong to the previous cycle. Do not "fix" one into the other.
  const from = earliest < cycleStartISO ? cycleStartISO : earliest;
  return { from, descent: descentISO, to: addDays(descentISO, WINDOW_DAYS - DESCENT_POSITION) };
}

// The earliest positive is the LH surge; later positives are the same surge.
// The next cycle's start is excluded: it belongs to the following cycle.
export function firstPositiveTest(doc, cycleStartISO, nextStartISO) {
  const days = doc?.days;
  if (!days) return null;
  let first = null;
  for (const [date, entry] of Object.entries(days)) {
    if (date < cycleStartISO || date >= nextStartISO) continue;
    if (entry?.tests?.ovulation !== 'positive') continue;
    if (first === null || date < first) first = date;
  }
  return first;
}

// Contract: always returns a usable {from, descent, to, fromTest[, testedOn]}; never null,
// never partial. Callers (the prediction hook) rely on this.
export function applyTestOverride(window, testISO, cycleStartISO) {
  if (testISO == null || (testISO >= window.from && testISO <= window.to)) {
    return { ...window, fromTest: false };
  }
  // A test outside the window wins: it is an observation, the window a guess.
  const recentred = windowFor(testISO, cycleStartISO);
  // A positive on the cycle's first day or two cannot anchor a window (descent
  // would land on or before the cycle start). Keep the arithmetic window then:
  // dropping it would erase fertile marks the arithmetic flags, and hiding a
  // flagged day is the one direction this feature may not fail in. Such a test
  // is more likely a mis-log or odd surge; it still shows in the day panel.
  if (recentred === null) return { ...window, fromTest: false };
  // testedOn is the observation the window moved to. It equals the descent day
  // today, but is carried explicitly so a reader says "moved by a test on X"
  // without having to know that.
  return { ...recentred, fromTest: true, testedOn: testISO };
}

// Where the next period moves to when a positive test outside the predicted
// window re-centres this cycle's window, else null. The arithmetic window is
// built from the predicted next start; an override that fires puts descent on
// the test day and the period one luteal phase later.
export function movedNextStart(doc, cycleStartISO, predictedNextISO) {
  const base = windowFor(descentFor(predictedNextISO), cycleStartISO);
  if (base === null) return null;
  const test = firstPositiveTest(doc, cycleStartISO, predictedNextISO);
  const w = applyTestOverride(base, test, cycleStartISO);
  if (!w.fromTest) return null;
  // The test governs both the window and the date, or neither: cycleWindows
  // draws no window when the method in force suppresses, judged at the
  // (re-centred) descent day. Moving the date on evidence the calendar declines
  // to draw would be the same incoherence inverted. Same check, same point.
  if (suppressed(doc, w.descent)) return null;
  return addDays(w.descent, LUTEAL_DAYS);
}

// Which birth-control episode governs `iso`, and what effect it expects.
//
// This DELIBERATELY duplicates the resolution rule of `episodeAt` in
// src/cycles.js (later start wins; a tie on start date goes to the episode
// still open; `endedOn` is inclusive). It is a ruled decision, not an
// oversight: fertile-window suppression must read `expectedEffect` WITHOUT
// passing through method-name resolution. Under the narrowest share scope the
// partner's copy has the method name stripped, so routing through `episodeAt`
// would silently switch suppression off on his phone. If the rule changes in
// cycles.js, change it here too.
const isOpenEpisode = e => e.endedOn === null || e.endedOn === undefined;

function governs(e, incumbent) {
  if (e.startedOn !== incumbent.startedOn) return e.startedOn > incumbent.startedOn;
  if (isOpenEpisode(e) !== isOpenEpisode(incumbent)) return isOpenEpisode(e);
  return true;
}

// Returns { covered, effect }: whether any episode covers `iso`, and the
// governing one's expectedEffect (undefined when absent).
function governingEffect(doc, iso) {
  let latest = null;
  for (const e of doc?.birthControl ?? []) {
    // A row recorded as "nothing" is no episode at all (design §7.4), whatever
    // effect it carries. isNoMethod is false for method: undefined, so the
    // partner's scope-stripped copy still suppresses off expectedEffect alone.
    if (isNoMethod(e)) continue;
    if (e.startedOn > iso || (!isOpenEpisode(e) && e.endedOn < iso)) continue;
    if (latest === null || governs(e, latest)) latest = e;
  }
  return latest === null ? { covered: false } : { covered: true, effect: latest.expectedEffect };
}

// Only no covering episode, or one with effect 'none', leaves a window shown.
// Anything else, including a missing or unrecognised value, suppresses:
// imported documents are not guaranteed a validated effect, and hiding a
// flagged day is the direction this feature may not fail in.
function suppressed(doc, iso) {
  const { covered, effect } = governingEffect(doc, iso);
  return covered && effect !== 'none';
}

// One window per cycle with a known next start, overlapping [fromISO, toISO].
// `nextStartFor` is supplied by the caller (logged next period, or the pinned
// projection for the current cycle) so this module needs no clock and no
// import of predict.js. Suppression is judged at the descent day only: a window
// is shown whole or not at all, since a window cut at a method boundary would
// read as a narrower, more precise claim than the six days really are.
export function cycleWindows(doc, { nextStartFor, fromISO, toISO }) {
  const starts = (doc?.spans ?? []).map(s => s.start).sort();
  const out = [];
  for (const cycleStart of starts) {
    const nextStart = nextStartFor(cycleStart);
    if (nextStart == null) continue;
    const base = windowFor(descentFor(nextStart), cycleStart);
    if (base === null) continue;
    const w = applyTestOverride(base, firstPositiveTest(doc, cycleStart, nextStart), cycleStart);
    if (w.from > toISO || w.to < fromISO) continue;
    if (suppressed(doc, w.descent)) continue;
    out.push({ ...w, cycleStart });
  }
  return out;
}

// The one place the "next start" of each cycle is decided, shared by the
// summary and the calendar so the two cannot diverge. A cycle with a logged
// following period uses that date. The CURRENT cycle (the anchor's) uses the
// PINNED first projection, anchor + round(length): the date the period was
// actually due. It must not be the first projection on or after today
// (predict.js's projectForward): that advances with the clock, and
// descent = nextStart - 14 would advance with it, so a late period would drag
// the fertile window forward a day per day and un-mark days it marked
// yesterday. Pinned, the window holds still and falls into the past.
// It returns the ARITHMETIC date only. A positive test outside the window is
// applied once, by cycleWindows (applyTestOverride), which then reports
// fromTest truthfully; applying movedNextStart here as well would hand
// cycleWindows an already-moved date, find the test inside the window, and
// lose the provenance.
//
// The rounding below mirrors predict.js's firstProjection, which this module
// may not import (predict.js imports this one); a test pins their equality.
export function nextStartForDoc(doc, { anchor, length }) {
  const starts = (doc?.spans ?? []).map(s => s.start).sort();
  return function nextStartFor(cycleStartISO) {
    const following = starts.find(s => s > cycleStartISO);
    if (following !== undefined) return following;
    if (!anchor || cycleStartISO !== anchor) return null;
    if (!Number.isFinite(length) || !(length > 0)) return null;
    return addDays(anchor, Math.round(length));
  };
}

// The cycle of `boundaries` that contains `iso`, or null. `asOfISO` is the
// caller's reference point (the module has no clock): days up to it have
// happened. Resolution order is logged, then current, then projected, and the
// order is load-bearing. The current cycle covers `iso` when iso < nextStart,
// OR when iso <= asOfISO. The second half is the deliberate overlap: while a
// period is late, its projected cycle 1 overlaps the current cycle, and a day
// that has actually happened belongs to the cycle anchored on an observation
// ("day 44 of this cycle"), never to a projection that would name it 'period'
// while she is not bleeding. A date after asOfISO and past nextStart is
// genuinely future and gets its projected cycle. With no usable asOfISO the
// current cycle extends indefinitely: it names nothing it cannot support.
// Do not collapse the overlap by picking the first match in list order.
export function cycleFor(boundaries, iso, asOfISO = null) {
  const asOf = typeof asOfISO === 'string' && asOfISO !== '' ? asOfISO : null;
  const logged = boundaries.find(b => b.source === 'logged' && b.start <= iso && iso < b.nextStart);
  if (logged) return logged;
  const current = boundaries.find(b => b.source === 'current' && b.start <= iso
    && (asOf === null || iso < b.nextStart || iso <= asOf));
  if (current) return current;
  return boundaries.find(b => b.source === 'projected' && b.start <= iso && iso < b.nextStart) ?? null;
}

// Names the phase of `iso` from `boundaries` (cycleBoundaries) and the
// caller's `periodLength` (null when unknown). Optional `windows` is
// cycleWindows output; `asOfISO` is cycleFor's reference point.
// Order matters. A logged bleeding day is 'period' first: it is an
// observation, and suppression silences only what arithmetic would assert.
// Then suppression silences the name to 'unknown', then the boundary
// resolution. In a short cycle the window can open while she is still
// bleeding; the day is then named 'period' while cycleWindows still carries
// the fertile mark, so nothing the arithmetic flags is hidden. An open span
// covers its start day only (`end ?? start`, as everywhere else in the app).
// Suppression reuses suppressed(), which reads expectedEffect alone: the
// partner's copy has the method name stripped. It is judged at `iso` and at
// the used window's descent day (the day cycleWindows judges), so the name is
// silent wherever either the day or its window would be.
export function phaseAt(doc, iso, { boundaries, periodLength, asOfISO = null, windows = null }) {
  if ((doc?.spans ?? []).some(s => s.start <= iso && iso <= (s.end ?? s.start))) return 'period';
  const cycle = cycleFor(boundaries, iso, asOfISO);
  if (cycle === null) return 'unknown';
  // A window the caller computed for this cycle carries any ovulation-test
  // override, so it is the one the calendar marks; use it. An absent window
  // means "not in the range asked for", never "no fertile days": fall back to
  // the arithmetic descent rather than turning a fertile day into another name.
  const given = (windows ?? []).find(x => x.cycleStart === cycle.start);
  // Suppression is judged at the descent of the window actually used, the
  // point cycleWindows and movedNextStart judge: a moved window must not be
  // taken on evidence the calendar declines to draw.
  const descent = given?.descent ?? descentFor(cycle.nextStart);
  if (suppressed(doc, iso) || suppressed(doc, descent)) return 'unknown';
  // A projected cycle has no logged bleeding, so its period block is the
  // median length; with none known it has no block rather than a zero-day one.
  if (cycle.source === 'projected' && Number.isFinite(periodLength)
      && iso <= addDays(cycle.start, periodLength - 1)) return 'period';
  const w = given ?? windowFor(descent, cycle.start);
  if (w === null) return 'unknown';
  if (iso < w.from) return 'follicular';
  if (iso > w.to) return 'luteal';
  return 'fertile';
}
