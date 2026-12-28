import { diffDays } from './dates.js';
import { monthLabel } from './calendar.js';
import { currentEpisode } from './episodes.js';
import { cycleFor, phaseAt } from './phase.js';

export function dayLabel(iso) {
  return `${Number(iso.slice(8, 10))} ${monthLabel(iso.slice(0, 7))}`;
}

function spanCovering(doc, iso) {
  for (const span of doc.spans ?? []) {
    const end = span.end ?? span.start;
    if (span.start <= iso && iso <= end) return span;
  }
  return null;
}

// Only what was actually recorded: a day editor shows empty fields, but a
// day *view* listing "Discharge: none" for every blank would bury the two
// things she did write down.
function loggedItems(entry) {
  if (entry === null) return [];
  const items = [];
  const add = (label, value) => { if (value) items.push({ label, value }); };

  add('Flow', entry.flow);
  add('Cramps', entry.cramps);
  add('Spotting', entry.spotting);
  if (entry.pms === true) items.push({ label: 'PMS', value: 'yes' });
  add('Mood', (entry.mood ?? []).join(', '));
  add('Discharge', entry.discharge);
  add('Ovulation test', entry.tests ? entry.tests.ovulation : null);
  add('Pregnancy test', entry.tests ? entry.tests.pregnancy : null);
  add('Pain', (entry.pain ?? []).join(', '));
  add('Medicine', (entry.medicine ?? []).join(', '));
  add('Notes', entry.notes);

  return items;
}

// `boundaries` (cycleBoundaries output) is required in substance: it is the
// only thing that says which cycle a day belongs to. Absent or empty, the
// detail reports no cycle position (cycleStart, cycleDay, cycleSource null;
// phase 'unknown'; cyclesAhead 0; uncertaintyDays null) rather than an
// old-style count from the last logged period, which would read "day 44" for a
// projected day with nothing to show it was wrong. It never throws: a blank
// field beats a blank screen. `todayISO` is also the reference date that tells
// a late day from a future one.
export function dayDetail(doc, dateISO, {
  todayISO, adaptedDate = null, upcomingDates = [], windows = [],
  boundaries = [], periodLength = null, sigma = null,
}) {
  const entry = (doc.days ?? {})[dateISO] ?? null;
  const span = spanCovering(doc, dateISO);
  // The cycle that owns this day: logged, current, or a projection. `todayISO`
  // is cycleFor's reference point, which is what separates a late day (still
  // the current cycle) from a future one (its projection).
  const known = Array.isArray(boundaries) ? boundaries : [];
  const cycle = cycleFor(known, dateISO, todayISO);
  const cycleStart = cycle === null ? null : cycle.start;
  const cyclesAhead = cycle !== null && cycle.source === 'projected' ? cycle.index : 0;
  // Uncertainty compounds linearly. A rounded zero is withheld: it would claim
  // a precision the model has not earned.
  const rounded = Number.isFinite(sigma) && sigma > 0 ? Math.round(cyclesAhead * sigma) : 0;
  const episode = currentEpisode(doc, dateISO);
  const window = windows.find(w => w.from <= dateISO && dateISO <= w.to) ?? null;

  return {
    date: dateISO,
    label: dayLabel(dateISO),
    isToday: dateISO === todayISO,
    isFuture: dateISO > todayISO,

    cycleStart,
    cycleDay: cycleStart === null ? null : diffDays(cycleStart, dateISO) + 1,
    cycleSource: cycle === null ? null : cycle.source,
    cyclesAhead,
    uncertaintyDays: rounded > 0 ? rounded : null,
    phase: phaseAt(doc, dateISO, {
      boundaries: known, periodLength, asOfISO: todayISO, windows,
    }),

    isPeriod: span !== null,
    periodDay: span === null ? null : diffDays(span.start, dateISO) + 1,

    hasEntry: entry !== null,
    logged: loggedItems(entry),
    source: entry ? entry.source ?? null : null,
    isApproximate: entry ? entry.precision === 'approx' : false,

    // `episode.method === undefined` is the shape a shared copy has under
    // the narrowest scope, which sends episode dates without the method's
    // name (src/sync/scope.js EPISODE_FIELDS.dates). Without this guard the
    // partner's day panel renders "Method: undefined since <date>".
    method: episode === null || episode.method === undefined
      ? null
      : { method: episode.method, startedOn: episode.startedOn },

    predicted: adaptedDate !== null && dateISO === adaptedDate,
    // Same clip as the grid: the next period keeps its solid mark alone.
    upcoming: upcomingDates.includes(dateISO)
      && (adaptedDate === null || dateISO > adaptedDate),
    isFertile: window !== null,
    // Descent and fromTest exist only inside a window, as on the grid.
    isDescent: window !== null && window.descent === dateISO,
    // Every day of a moved window, not just the descent day: the window as a
    // whole was moved. `testedLabel` says by which test, so the panel can word
    // it as a fact about the window rather than about "here".
    fromTest: window !== null && window.fromTest === true,
    testedLabel: window !== null && window.fromTest === true && typeof window.testedOn === 'string'
      ? dayLabel(window.testedOn)
      : null,
  };
}
