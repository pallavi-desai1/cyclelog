import { days, FIXED_CAVEAT } from '../summary.js';
import { WEEKDAYS as WEEKDAY_NAMES, MONTH_NAMES, yearsInRange, DRAWN_CYCLES } from '../calendar.js';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, character => ENTITIES[character]);
}

const one = value => (Number.isFinite(value) ? value.toFixed(1) : '');

// Every line is built only when its data exists, which is what keeps "null"
// and "NaN" off a screen she reads out at an appointment.
function line(label, value, className = '') {
  if (value === null || value === undefined || value === '') return '';
  const classes = className ? ` class="${className}"` : '';
  return `<p${classes}><span class="label">${escapeHtml(label)}</span> <span class="value">${value}</span></p>`;
}

// One vocabulary for phase names. 'unknown' is the absence of a phase, not a
// phase: null, and nothing is printed.
function phaseBase(phase) {
  if (!phase || !phase.name || phase.name === 'unknown') return null;
  const name = phase.name === 'fertile' ? 'fertile window' : phase.name;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// The calendar mark and legend's form of the name: a fertile day is a
// prediction wherever it falls, and says so.
function phaseLabel(phase) {
  const name = phaseBase(phase);
  return name !== null && phase.name === 'fertile' ? `${name}, predicted` : name;
}

// The phase sentence, hedged by FUTURITY: a day that has not happened is a
// prediction, whichever cycle it sits in. Three wordings: plain for a day that
// is past or today; "Predicted phase" for a future day within the drawn
// horizon (carrying the error when the data has one); and, beyond the horizon,
// the distance and the error. Everything arrives decided: `uncertaintyDays` is
// null when there is no honest number, and then the floor is said in words.
// Nothing is computed from sigma in this file. A future fertile day names the
// base phase only ("Fertile window"): "predicted" is already in the wording.
function phaseSentence(detail) {
  const phase = { name: detail.phase };
  if (phaseBase(phase) === null) return null;
  if (!detail.isFuture) return escapeHtml(phaseLabel(phase));
  const named = `Predicted phase — ${escapeHtml(phaseBase(phase))}`;
  const honest = Number.isFinite(detail.uncertaintyDays) && detail.uncertaintyDays > 0;
  const ahead = detail.cyclesAhead;
  if (!Number.isFinite(ahead) || ahead <= DRAWN_CYCLES) {
    return honest ? `${named}. Could be off by ${escapeHtml(days(detail.uncertaintyDays))}.` : named;
  }
  const off = honest ? escapeHtml(days(detail.uncertaintyDays)) : 'a week or more';
  return `${named}. That is ${escapeHtml(ahead)} cycles ahead, so it could be off by ${off}.`;
}

// The caveat strings arrive built, in the data; this only prints them.
// Called only where a fertile mark is on screen. If a call site forgot to pass
// a caveat, this FAILS SAFE: it prints the fixed standing warning rather than
// nothing (and rather than throwing, which would blank her screen). The
// uncertainty line is deliberately NOT reconstructed here: it needs the
// model's sigma and sample size, and the renderer must not compute thresholds.
function caveatParagraph(caveat) {
  if (!caveat || !caveat.fixed) return `<p class="caveat">${escapeHtml(FIXED_CAVEAT)}</p>`;
  const uncertainty = caveat.uncertainty ? ` ${escapeHtml(caveat.uncertainty)}` : '';
  return `<p class="caveat">${escapeHtml(caveat.fixed)}${uncertainty}</p>`;
}

export function renderSummary(summary) {
  const { lastPeriod, history, method, headline, adapted, phase } = summary;

  const parts = [`<section class="card headline ${escapeHtml(headline.kind)}">`];
  parts.push(`<h2>${escapeHtml(headline.text)}</h2>`);

  if (headline.kind === 'no-period' && headline.daysLate !== null) {
    parts.push(`<p class="since">${escapeHtml(days(headline.daysLate))} since one was due</p>`);
  }

  const phaseName = phaseLabel(phase);
  if (phaseName !== null) {
    const day = Number.isFinite(phase.cycleDay) ? `, Day ${escapeHtml(phase.cycleDay)}` : '';
    parts.push(line('Phase', `${escapeHtml(phaseName)}${day}`, 'phase'));
  }

  // The caveats are built in buildSummary and printed as given. Gated on the
  // window covering today, not on the phase name: a short cycle can bleed
  // inside its window (Ruling 8), phaseAt then says 'period', and the day is
  // still flagged. Hiding the line there would hide a flagged day.
  const w = phase.window;
  if (w && w.from <= summary.asOf && summary.asOf <= w.to) parts.push(caveatParagraph(phase.caveat));

  if (lastPeriod === null) {
    parts.push('<p>No periods logged yet.</p>');
  } else {
    const span = lastPeriod.end
      ? `${escapeHtml(lastPeriod.start)} to ${escapeHtml(lastPeriod.end)} (${escapeHtml(days(lastPeriod.lengthDays))})`
      : escapeHtml(lastPeriod.start);
    parts.push(line('Last period', span));
    if (lastPeriod.dayOfCycle !== null) {
      parts.push(line('Cycle', `Day ${escapeHtml(lastPeriod.dayOfCycle)}`));
    }
  }

  if (history.median !== null) {
    parts.push(line(
      'Cycle length',
      `${escapeHtml(one(history.median))} days typical, ${escapeHtml(one(history.mean))} average over ${escapeHtml(history.usableCycles)} cycles`,
    ));
  }

  if (method !== null) {
    parts.push(line('Method', `${escapeHtml(method.method)} since ${escapeHtml(method.startedOn)}`));
  }
  parts.push('</section>');

  parts.push('<section class="card predictions">');
  if (adapted.available) {
    // The no-period state carries `confidence: null` from buildSummary, so
    // there is nothing here to print even if this template changed. A date
    // moved by a positive ovulation test is an observation, not a model
    // output, so a percentage beside it would be a false precision.
    const note = adapted.fromTest === true
      ? ' — from your positive ovulation test'
      : adapted.confidence === null ? '' : ` — ${escapeHtml(adapted.confidence)}% confident`;
    const label = adapted.status === 'not-expected' ? 'If one comes' : 'Next expected';
    parts.push(line(label, `${escapeHtml(adapted.date)}${note}`));
  } else {
    parts.push(line('Next expected', 'not enough data yet'));
  }

  parts.push('</section>');

  return parts.join('');
}

// The month grid. Every state is drawn as a shape — a filled dot scaled by
// flow, a ring for spotting, an underline for PMS, an outline for a predicted
// day — and named in the cell's aria-label, so nothing depends on colour
// alone (§10.3).
// Flow arrives from imported data, so it is whitelisted into a class rather
// than interpolated: an unrecognised value gets the plain period dot instead
// of a new selector built from whatever the file contained.
const FLOW_CLASS = { light: 'flow-light', medium: 'flow-medium', heavy: 'flow-heavy' };

function cellLabel(cell) {
  const parts = [`${cell.day}`];
  if (cell.isToday) parts.push('today');
  if (cell.flow) parts.push(`${cell.flow} flow`);
  else if (cell.isPeriod) parts.push('period');
  if (cell.spotting) parts.push(`spotting: ${cell.spotting}`);
  if (cell.pms) parts.push('PMS');
  if (cell.predicted) parts.push('period expected');
  if (cell.isFertile) parts.push('fertile window, predicted');
  if (cell.isDescent) parts.push('egg expected to descend');
  if (cell.fromTest) parts.push('moved here by a positive ovulation test');
  if (cell.upcoming) parts.push('period expected later');
  return parts.join(', ');
}

const FILL_CLASS = {
  light: 'cal-flow-light', medium: 'cal-flow-medium', heavy: 'cal-flow-heavy',
};

function cellClasses(cell) {
  const classes = ['cal-cell'];
  if (!cell.inMonth) classes.push('cal-out');
  if (cell.isToday) classes.push('cal-today');
  // A filled day is what makes a month readable at a glance; the date number
  // on top switches to an ink dark enough to stay legible on every fill.
  if (cell.isPeriod || FLOW_CLASS[cell.flow]) {
    classes.push('cal-period', FILL_CLASS[cell.flow] ?? 'cal-flow-medium');
  }
  if (cell.pms) classes.push('cal-pms');
  if (cell.spotting) classes.push('cal-spotting');
  if (cell.testPositive) classes.push('cal-test');
  if (cell.predicted) classes.push('cal-predicted');
  if (cell.upcoming) classes.push('cal-upcoming');
  if (cell.isFertile) classes.push('cal-fertile');
  if (cell.isDescent) classes.push('cal-descent');
  return classes.join(' ');
}

// Shown under the grid, because a colour nobody can name is a colour that
// means nothing. Each swatch carries the same class as the cells it explains,
// so the legend cannot drift away from the calendar.
const LEGEND = [
  ['cal-swatch-light', 'Light'],
  ['cal-swatch-medium', 'Medium'],
  ['cal-swatch-heavy', 'Heavy'],
  ['cal-spotting', 'Spotting'],
  ['cal-pms', 'PMS'],
  ['cal-test', 'Positive test'],
  ['cal-predicted', 'Period expected'],
  ['cal-upcoming', 'Period expected later'],
  ['cal-fertile', 'Fertile window (predicted)'],
  ['cal-fertile cal-descent', 'Egg expected to descend'],
];

function renderLegend() {
  const items = LEGEND.map(([className, label]) => (
    `<li><span class="cal-swatch ${className}"></span>${escapeHtml(label)}</li>`
  )).join('');
  return `<ul class="cal-legend">${items}</ul>`;
}


function flowDot(cell) {
  const className = FLOW_CLASS[cell.flow];
  if (className) return `<span class="cal-dot ${className}"></span>`;
  // A period day with no recorded intensity still reads as bleeding.
  return cell.isPeriod ? '<span class="cal-dot flow-medium"></span>' : '';
}

export function renderCalendar(grid, { caveat } = {}) {
  const head = WEEKDAY_NAMES
    .map(name => `<div class="cal-weekday">${escapeHtml(name)}</div>`)
    .join('');

  // Buttons, not divs: every day is tappable, reachable by keyboard, and
  // announced with its own label. The date rides on the element so the click
  // handler never has to recompute which cell was pressed.
  const cells = grid.weeks.flat().map(cell => (
    `<button type="button" class="${cellClasses(cell)}" data-date="${escapeHtml(cell.date)}"`
    + ` aria-label="${escapeHtml(cellLabel(cell))}">`
    + `<span class="cal-day">${escapeHtml(cell.day)}</span>`
    + flowDot(cell)
    + '</button>'
  )).join('');

  // Printed under the legend whenever a fertile mark is on screen, and not
  // otherwise: the caveat belongs to the mark. It is printed as given.
  const marked = grid.weeks.flat().some(cell => cell.isFertile);
  const note = marked ? caveatParagraph(caveat) : '';

  return `<div class="cal-grid">${head}${cells}</div>${renderLegend()}${note}`;
}

// The panel under the calendar: what this day was, where it sits in the
// cycle, and only what was actually recorded on it.
// `canEdit` is false on the partner's screen. The button's handler needs
// `selectedDate`, which only the owner's device sets, so rendering it there
// produced a control that did nothing — a read-only view must not offer the
// action at all rather than offer it and ignore the tap.
export function renderDay(detail, { canEdit = true } = {}) {
  const parts = [`<section class="card day${detail.isToday ? ' day-today' : ''}">`];
  parts.push(`<h3>${escapeHtml(detail.label)}${detail.isToday ? ' — today' : ''}</h3>`);

  if (detail.cycleDay !== null) {
    const cycle = detail.isPeriod && detail.periodDay !== null
      ? `Day ${escapeHtml(detail.cycleDay)} of this cycle — day ${escapeHtml(detail.periodDay)} of your period`
      : `Day ${escapeHtml(detail.cycleDay)} of this cycle`;
    parts.push(line('Cycle', cycle));
  }

  const phaseText = phaseSentence(detail);
  if (phaseText !== null) parts.push(line(detail.isFuture ? '' : 'Phase', phaseText));

  if (detail.isFuture) parts.push(line('', 'Still to come'));
  if (detail.predicted) parts.push(line('', 'Period expected on this day'));
  if (detail.upcoming) parts.push(line('', 'Period expected later'));
  if (detail.isFertile) {
    parts.push(line('', 'Fertile window — predicted'));
    if (detail.isDescent) parts.push(line('', 'Egg expected to descend on this day'));
    if (detail.fromTest) {
      const on = detail.testedLabel ? ` on ${escapeHtml(detail.testedLabel)}` : '';
      parts.push(line('', `This window was moved by a positive ovulation test${on}`));
    }
    parts.push(caveatParagraph(detail.caveat));
  } else if (detail.phase === 'fertile') {
    // Deliberate fail-safe, a second line behind the wiring: the phase line
    // above can say "Fertile window" on a day whose window the call site did
    // not hand to dayDetail (isFertile is only "a window in the list covers
    // this day"; phase falls back to arithmetic). The caveat must not depend
    // on which window list a call site happened to pass, so it prints here
    // too. Once only: this branch is the isFertile-false half.
    parts.push(caveatParagraph(detail.caveat));
  }
  if (detail.method !== null) {
    parts.push(line('Method', `${escapeHtml(detail.method.method)} since ${escapeHtml(detail.method.startedOn)}`));
  }

  if (detail.logged.length === 0) {
    parts.push('<p class="day-empty">Nothing logged on this day.</p>');
  } else {
    for (const item of detail.logged) {
      parts.push(line(item.label, escapeHtml(item.value)));
    }
  }

  // Spec §10.1: imported entries are marked, and approximate dates say so —
  // a date she is unsure of should not read as a measurement. Her own
  // entries (source 'manual') are not an import and must not read as one —
  // "imported from manual" is nonsense on a day she typed herself.
  const provenance = [];
  if (detail.source && detail.source !== 'manual') {
    provenance.push(`imported from ${escapeHtml(detail.source)}`);
  }
  if (detail.isApproximate) provenance.push('date is approximate');
  if (provenance.length > 0) {
    parts.push(`<p class="day-source">${provenance.join(', ')}</p>`);
  }

  if (canEdit) parts.push('<button id="edit-day" type="button">Edit this day</button>');
  parts.push('</section>');
  return parts.join('');
}

// Month and year as two native selects rather than one list of a hundred
// months: on a phone the native control is a wheel she already knows, and
// twelve months beside eleven years beats scrolling a hundred-odd entries.
export function renderMonthPicker({ month, range }) {
  const currentMonth = month.slice(5, 7);
  const currentYear = month.slice(0, 4);

  const months = MONTH_NAMES.map((name, index) => {
    const value = String(index + 1).padStart(2, '0');
    return `<option value="${value}"${value === currentMonth ? ' selected' : ''}>`
      + `${escapeHtml(name)}</option>`;
  }).join('');

  const years = yearsInRange(range).map(year => (
    `<option value="${year}"${String(year) === currentYear ? ' selected' : ''}>${year}</option>`
  )).join('');

  return '<div class="cal-picker-row">'
    + `<select id="cal-month" aria-label="Month">${months}</select>`
    + `<select id="cal-year" aria-label="Year">${years}</select>`
    + '</div>';
}
