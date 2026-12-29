import { parseISO, addDays, lastDayOfMonth, pad2 } from './dates.js';

// Sunday first: this is a US calendar, and the owner reads it at a glance.
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// A guard against a pathological length looping forever; a lifetime of
// cycles is comfortably under this.
export const MAX_PROJECTED = 2000;

// How many projected cycles get a coloured mark on the grid. Three, because the
// positional uncertainty of projection n grows as n x sigma: by the third a
// sigma of around 2 days puts the window's position within roughly +/-6 days,
// wider than the six-day window itself. Past that, a precise block on a grid
// asserts a precision the model does not have. The panel can hedge in words;
// a coloured cell cannot. This bounds what is DRAWN, never what is NAMED.
export const DRAWN_CYCLES = 3;

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// How far past today the PICKER reaches: a year, so she can plan around the
// phases of upcoming months. Twelve months is a navigation limit, not the
// model's: phaseAt names a phase out to HORIZON_MONTHS (24) in src/phase.js,
// and the eighteen-month regression case in spec §10 depends on it answering
// that far. Do not "align" HORIZON_MONTHS down to this number — the two bound
// different things, and a day the panel can be opened on must have an answer.
const MONTHS_AHEAD = 12;

export function monthOf(iso) {
  return iso.slice(0, 7);
}

export function shiftMonth(month, delta) {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1 + delta;
  // Math.floor, not a truncating divide: stepping back from January must land
  // in the previous December rather than rounding toward zero.
  const shiftedYear = year + Math.floor(index / 12);
  const shiftedMonth = ((index % 12) + 12) % 12;
  return `${shiftedYear}-${pad2(shiftedMonth + 1)}`;
}

export function monthLabel(month) {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

// Every date the projected cadence lands on inside a window. This is what
// lets the calendar show "and then roughly every N days after that" for any
// month, not just the next one.
//
// Counting starts at n = 1, one full cycle after the anchor: the anchor is a
// period that actually happened, so marking it as projected would claim a
// prediction where there is an observation.
//
// The offset is `round(length * n)` — multiplied first, rounded once. Adding
// a rounded step per cycle accumulates error: at 28.4 days that is a
// fortnight adrift over three years, and this exact bug has been found twice
// in this codebase already.
export function projectedDates(anchorISO, lengthDays, fromISO, toISO) {
  if (!anchorISO) return [];
  if (!Number.isFinite(lengthDays) || !(lengthDays > 0)) return [];

  const dates = [];
  for (let n = 1; n <= MAX_PROJECTED; n += 1) {
    const date = addDays(anchorISO, Math.round(lengthDays * n));
    if (date > toISO) break;
    if (date >= fromISO) dates.push(date);
  }
  return dates;
}

// Every month worth offering in the picker: from the earliest thing she ever
// recorded to a little past today. Paging years back one arrow at a time
// is not a navigation method.
export function monthRange(doc, todayISO) {
  const months = [monthOf(todayISO)];
  for (const span of doc.spans ?? []) {
    months.push(monthOf(span.start));
    if (span.end) months.push(monthOf(span.end));
  }
  for (const date of Object.keys(doc.days ?? {})) months.push(monthOf(date));
  for (const episode of doc.birthControl ?? []) months.push(monthOf(episode.startedOn));

  months.sort();
  return {
    first: months[0],
    last: shiftMonth(monthOf(todayISO), MONTHS_AHEAD),
  };
}

export function yearsInRange(range) {
  const firstYear = Number(range.first.slice(0, 4));
  const lastYear = Number(range.last.slice(0, 4));
  const years = [];
  for (let year = firstYear; year <= lastYear; year += 1) years.push(year);
  return years;
}

// Choosing a month and a year separately can land outside the range — picking
// December in a year whose range ends in August, say.
export function clampMonth(month, range) {
  if (month < range.first) return range.first;
  if (month > range.last) return range.last;
  return month;
}

function weekdayOf(iso) {
  return new Date(parseISO(iso)).getUTCDay();
}

// Every date a span covers. A span with no logged end covers its start only —
// guessing an end would draw days of bleeding that were never recorded.
function periodDays(spans) {
  const marked = new Set();
  for (const span of spans ?? []) {
    const end = span.end ?? span.start;
    for (let date = span.start; date <= end; date = addDays(date, 1)) {
      marked.add(date);
    }
  }
  return marked;
}

function cellFor(date, { month, todayISO, bleeding, days, adaptedDate, upcoming, fertile, descent, descentFromTest }) {
  const entry = days[date] ?? null;
  const isFertile = fertile.has(date);
  return {
    date,
    day: Number(date.slice(8, 10)),
    inMonth: monthOf(date) === month,
    isToday: date === todayISO,
    isPeriod: bleeding.has(date),
    flow: entry ? entry.flow ?? null : null,
    spotting: entry ? entry.spotting ?? null : null,
    pms: entry ? entry.pms === true : false,
    // Only a positive result earns a mark: a negative test is information
    // for the day panel, not something to colour a month with.
    testPositive: entry !== null && entry.tests !== undefined && entry.tests !== null
      && (entry.tests.ovulation === 'positive' || entry.tests.pregnancy === 'positive'),
    // Two separate marks, never one: the adapted prediction is a solid
    // outline and a later projection a dashed one, so they stay
    // distinguishable without relying on colour.
    predicted: adaptedDate !== null && date === adaptedDate,
    // The next period has its own solid mark. A dashed one means "and then
    // roughly every N days after that", so it never lands on or before it:
    // monthGrid must be safe whatever it is handed, not only what the call
    // site clips.
    upcoming: upcoming.has(date) && (adaptedDate === null || date > adaptedDate),
    isFertile,
    // Structurally tied to isFertile: the descent bar is drawn as a lone
    // indigo mark when nothing else says "fertile", and that would read as a
    // fertile marker on a day that is not predicted fertile.
    isDescent: isFertile && descent.has(date),
    fromTest: isFertile && descentFromTest.has(date),
    hasEntry: entry !== null,
  };
}

export function monthGrid(doc, {
  month, todayISO, adaptedDate = null, upcomingDates = [], windows = [],
}) {
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  const first = `${month}-01`;
  const last = lastDayOfMonth(year, monthNumber);

  // Whole weeks: back to the Sunday on or before the 1st, forward to the
  // Saturday on or after the last day.
  const start = addDays(first, -weekdayOf(first));
  const end = addDays(last, 6 - weekdayOf(last));

  const context = {
    month,
    todayISO,
    bleeding: periodDays(doc.spans),
    days: doc.days ?? {},
    adaptedDate,
    upcoming: new Set(upcomingDates),
    fertile: new Set(),
    descent: new Set(),
    descentFromTest: new Set(),
  };
  for (const window of windows) {
    for (let date = window.from; date <= window.to; date = addDays(date, 1)) {
      context.fertile.add(date);
    }
    context.descent.add(window.descent);
    if (window.fromTest) context.descentFromTest.add(window.descent);
  }

  const weeks = [];
  let week = [];
  for (let date = start; date <= end; date = addDays(date, 1)) {
    week.push(cellFor(date, context));
    if (week.length === 7) {
      weeks.push(week);
      week = [];
    }
  }

  return { month, label: monthLabel(month), weeks };
}
