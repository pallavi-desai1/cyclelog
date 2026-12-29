import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

// src/ui/app.js touches `navigator` and `document` at module scope, so it is
// read as text rather than imported. These assertions pin the wiring that the
// manual pass in Step 7 then confirms actually works.
const root = join(import.meta.dirname, '..');
const app = () => readFileSync(join(root, 'src/ui/app.js'), 'utf8');
const html = () => readFileSync(join(root, 'index.html'), 'utf8');
const sw = () => readFileSync(join(root, 'sw.js'), 'utf8');

// Slices the drawn-horizon block (DRAWN_CYCLES, windowsForPanel, windowsFor)
// out of app.js and runs it against the real modules.
async function loadWindowFns() {
  const { cycleWindows } = await import('../src/phase.js');
  const { addDays } = await import('../src/dates.js');
  const { DRAWN_CYCLES } = await import('../src/calendar.js');
  const text = app();
  const start = text.indexOf('function windowsForPanel(');
  const end = text.indexOf('\n}\n', text.indexOf('function windowsFor(')) + 2;
  return new Function('cycleWindows', 'addDays', 'DRAWN_CYCLES',
    `${text.slice(start, end)}\nreturn { windowsFor, windowsForPanel, DRAWN_CYCLES };`)(cycleWindows, addDays, DRAWN_CYCLES);
}

// The boundary list buildSummary puts on `summary.phase`, which windowsForPanel
// now consumes instead of deriving a second one: built here exactly as
// src/summary.js builds it, so these stub summaries carry the real shape. The
// horizon stands in for the summary's today + 24 months; cycleWindows
// range-filters by the grid, so any horizon past the grid returns the same rows.
async function withBoundaries(doc, summary, horizonISO = '2017-12-31') {
  const { cycleBoundaries } = await import('../src/phase.js');
  return {
    ...summary,
    phase: {
      boundaries: cycleBoundaries(doc, {
        origin: summary.adapted.anchor,
        length: summary.adapted.length,
        horizonISO,
        firstNext: summary.adapted.fromTest ? summary.adapted.date : null,
      }),
    },
  };
}

// Extracts the balanced-brace body of `function name(...) { ... }` from the
// given source text, so error-handling assertions check inside the actual
// function rather than matching a `catch` anywhere in the file.
function functionBody(text, name) {
  const marker = `function ${name}(`;
  const markerIndex = text.indexOf(marker);
  if (markerIndex === -1) return null;
  // Step over the parameter list by balancing its parentheses before looking
  // for the opening brace: a destructured parameter (`{ navigate = true }`)
  // puts a `{` ahead of the body, and taking that one as the body's start
  // returned the parameter object instead of the function.
  let parens = 0;
  let paramsEnd = markerIndex + marker.length - 1;
  for (let i = paramsEnd; i < text.length; i++) {
    if (text[i] === '(') parens++;
    else if (text[i] === ')') {
      parens--;
      if (parens === 0) { paramsEnd = i; break; }
    }
  }
  const braceStart = text.indexOf('{', paramsEnd);
  let depth = 0;
  for (let i = braceStart; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(braceStart, i + 1);
    }
  }
  return null;
}

// Extracts the balanced-brace block immediately following `marker` (which
// must end just before the opening `{`) — for checking what IS and is NOT
// inside a specific nested `if { ... }`, rather than searching the first
// occurrence of a token (like `return;`) anywhere in the enclosing function,
// which can land on an earlier, unrelated guard.
function balancedBlockAfter(text, marker) {
  const markerIndex = text.indexOf(marker);
  if (markerIndex === -1) return null;
  const braceStart = text.indexOf('{', markerIndex);
  let depth = 0;
  for (let i = braceStart; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(braceStart, i + 1);
    }
  }
  return null;
}

describe('index.html first-run markup', () => {
  it('has the setup screen the app drives', () => {
    for (const id of [
      'setup', 'setup-passphrase', 'setup-confirm', 'clue-file', 'legacy-file',
      'create', 'setup-error', 'setup-progress',
    ]) {
      expect(html(), id).toContain(`id="${id}"`);
    }
  });

  it('accepts the two export formats and nothing else', () => {
    expect(html()).toMatch(/id="clue-file"[^>]*accept="[^"]*\.json/);
    expect(html()).toMatch(/id="legacy-file"[^>]*accept="[^"]*\.txt/);
  });

  it('offers a lock button once unlocked', () => {
    expect(html()).toContain('id="lock-now"');
  });
});

describe('app wiring', () => {
  it('stores through IndexedDB, not memory', () => {
    expect(app()).toContain('indexedDbBackend()');
    expect(app()).not.toContain('memoryBackend');
  });

  it('renders through the tested renderer', () => {
    expect(app()).toContain('renderSummary(');
    expect(app()).toContain('buildSummary(');
  });

  it('dates the summary with local parts', () => {
    expect(app()).toContain('localToday()');
  });

  it('assigns only the renderer output to innerHTML', () => {
    // Markup reaches the page from the two tested renderers or not at all;
    // anything else here would be a string built outside their escaping.
    const squash = text => text.replace(/\s+/g, ' ').trim();
    const allowed = [
      'renderSummary(openSummary)',
      'renderCalendar(grid, { caveat: openSummary.phase.caveat })',
      "''",
      'renderDay({ ...dayDetail(openDoc, date, { todayISO: localToday(), adaptedDate: openSummary.adapted.date, upcomingDates: upcomingDatesFor(openSummary, monthOf(date)), windows: windowsForPanel(openDoc, openSummary, monthOf(date)), boundaries: openSummary.phase.boundaries, periodLength: openSummary.phase.periodLength, sigma: openSummary.phase.sigma, }), caveat: openSummary.phase.caveat, })',
      'renderMonthPicker({ month: viewMonth, range: monthRange(openDoc, localToday()), })',
      'renderEditor(dayDetail(openDoc, date, { todayISO: localToday(), adaptedDate: openSummary.adapted.date, upcomingDates: upcomingDatesFor(openSummary, monthOf(date)), windows: windowsForPanel(openDoc, openSummary, monthOf(date)), boundaries: openSummary.phase.boundaries, periodLength: openSummary.phase.periodLength, sigma: openSummary.phase.sigma, }))',
      "renderShareCard({ state, fingerprint: state.key === null ? '' : await fingerprint(state.key), ownerUid: state.identity === null ? null : state.identity.uid, })",
      "renderViewerHeader({ scope: null, updatedAt: null, label: '', uid: viewerRecordData.identity.uid })",
      "renderViewerHeader({ scope, updatedAt, label: 'her', uid: viewerRecordData.identity.uid }) + renderSummary(summary)",
      'renderCalendar(grid, { caveat: viewerSummary === null ? null : viewerSummary.phase.caveat, })',
      'renderDay({ ...dayDetail(viewerShared.doc, viewerDate, { todayISO: localToday(), adaptedDate: viewerSummary === null ? null : viewerSummary.adapted.date, upcomingDates: viewerSummary === null ? [] : upcomingDatesFor(viewerSummary, monthOf(viewerDate)), windows: viewerSummary === null ? [] : windowsForPanel(viewerShared.doc, viewerSummary, monthOf(viewerDate)), boundaries: viewerSummary === null ? [] : viewerSummary.phase.boundaries, periodLength: viewerSummary === null ? null : viewerSummary.phase.periodLength, sigma: viewerSummary === null ? null : viewerSummary.phase.sigma, }), caveat: viewerSummary === null ? null : viewerSummary.phase.caveat, }, { canEdit: false })',
      'renderEpisodes(openDoc.birthControl)',
      'renderEpisodeForm({ episode: null, index: null })',
      'renderSwitchForm({ current: (openDoc.birthControl ?? []).find(episode => episode.endedOn === null) ?? null, todayISO: localToday(), })',
      'renderEndForm({ episode, index, todayISO: localToday(), })',
      'renderEpisodeForm({ episode, index })',
      'renderBackupWarning(await readLastBackup(backend), localToday())',
    ];
    for (const [, expression] of app().matchAll(/innerHTML = ([^;]+);/g)) {
      expect(allowed).toContain(squash(expression));
    }
  });

  it('locks when the page is hidden, so a backgrounded app is not open', () => {
    // Before the fix, the hidden branch called vault.touch() (extending the
    // session across backgrounding) instead of vault.lock(). Assert the real
    // behaviour, not just that the string "visibilitychange" appears.
    const text = app();
    expect(text).toContain('visibilitychange');
    const handlerMatch = text.match(
      /addEventListener\('visibilitychange', \(\) => \{([\s\S]*?)\n\}\);/,
    );
    expect(handlerMatch, 'visibilitychange handler').not.toBeNull();
    const handler = handlerMatch[1];
    const hiddenBranchMatch = handler.match(
      /if \(document\.visibilityState === 'hidden'\) \{([\s\S]*?)\}/,
    );
    expect(hiddenBranchMatch, 'hidden branch').not.toBeNull();
    const hiddenBranch = hiddenBranchMatch[1];
    expect(hiddenBranch).toContain('vault.lock()');
    expect(hiddenBranch).not.toContain('vault.touch()');
    expect(text).toContain('maybeIdleLock');
  });

  it('offers Face ID only when the browser could support it', () => {
    expect(app()).toContain('biometricSupported(');
    expect(app()).toContain('readCredentialId(');
  });

  it('enrolls the wrapping before remembering the credential', () => {
    // This assertion used to run the other way round, on the stated grounds
    // that "enrollWrapping re-reads the meta, so the reverse order drops
    // it". That is not what the code does: both writes read the meta back
    // and spread it, so on success either order preserves both fields
    // (checked by driving the two orders against memoryBackend). What the
    // order decides is which half-finished write she is left with, and the
    // two are not equally bad. enrollWrapping calls requireUnlocked() and
    // throws when a lock lands during the two-prompt Face ID ceremony,
    // which is the failure that actually happens; writing the credential id
    // first stored a new credential against the old wrapping, so a Face ID
    // that had been working stopped. Wrapping first leaves that same throw
    // with the old, working pair untouched.
    const text = app();
    expect(text.indexOf('enrollWrapping(')).toBeLessThan(text.indexOf('rememberCredentialId('));
  });

  it('never writes the document or the passphrase to the console', () => {
    for (const [, argument] of app().matchAll(/console\.\w+\(([^)]*)\)/g)) {
      expect(argument).not.toMatch(/document|passphrase|summary|doc\b/);
    }
  });

  it('clears the passphrase field after using it', () => {
    expect(app()).toMatch(/\.value = ''/);
  });
});

describe('error handling', () => {
  it('catches inside every top-level async entry point', () => {
    const text = app();
    for (const name of ['create', 'unlock', 'faceIdUnlock', 'start']) {
      const body = functionBody(text, name);
      expect(body, name).not.toBeNull();
      expect(body, name).toMatch(/\bcatch\b/);
    }
  });

  it('shows a visible message rather than failing silently', () => {
    // A catch block that does nothing is as silent as no catch at all, so
    // the text after each `catch` must still call `say(...)`.
    const text = app();
    for (const name of ['create', 'unlock', 'faceIdUnlock', 'start']) {
      const body = functionBody(text, name);
      const afterCatch = body.slice(body.search(/\bcatch\b/));
      expect(afterCatch, name).toMatch(/say\(/);
    }
  });
});

describe('idle locking', () => {
  it('evaluates the idle clock on a timer, not only on visibility change', () => {
    // Before this fix, maybeIdleLock() was only called from the
    // visibilitychange handler, so a foregrounded, untouched app never
    // locked. A second call site driven by setInterval is required.
    const text = app();
    expect(text).toMatch(/setInterval\(/);
    const calls = (text.match(/maybeIdleLock\(\)/g) || []).length;
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('touches the vault on real user activity', () => {
    // Without this, a real idle timer would lock the screen mid-use even
    // while she is actively reading the card. (Page-hide is deliberately NOT
    // one of these sites any more: hiding now locks immediately rather than
    // extending the session — see the visibilitychange test above.)
    const text = app();
    expect(text).toContain("addEventListener('pointerdown'");
    expect(text).toContain("addEventListener('keydown'");
    const touches = (text.match(/vault\.touch\(\)/g) || []).length;
    expect(touches).toBeGreaterThanOrEqual(2);
  });

  it('shares one lock-and-clear sequence across every lock site', () => {
    // lock-now, the visibility branch and the timer all return to the lock
    // screen through returnToLock(); no other site clears rendered markup, so
    // there is exactly one place that can forget a pane.
    const text = app();
    const helper = functionBody(text, 'returnToLock');
    const inHelper = (helper.match(/innerHTML = ''/g) || []).length;
    const everywhere = (text.match(/innerHTML = ''/g) || []).length;
    expect(inHelper).toBe(11);             // the summary, the calendar, the day panel, the share card, his viewer pane, his calendar, his day panel, the episode list, the change-method form host, the episode form host and the backup warning
    expect(helper).toMatch(/closePicker\(\)/);   // the picker, through its own helper
    // Those six are the only sites that clear rendered markup, so there is
    // exactly one place that can forget a pane.
    // +4, not +1: closePicker clears the month picker, drawViewerDay clears
    // his day pane when there is no shared copy or no day selected,
    // settings-back discards the episode form on the way out of Settings,
    // and saveEpisode clears the form host after a successful save so
    // drawSettings's "already rendered" check does not skip resetting it
    // to the empty add-form. +7 now, not +4: endEpisodeAt, removeEpisodeAt
    // and importMore clear the form host too, because each of them moves
    // the positions an open form's remembered index refers to, and saving a
    // stale index overwrote a different episode than the one on screen.
    // +8 now, not +7: repaintFromSettings clears the day panel, which would
    // otherwise go on showing predictions computed before the episode change.
    // +11 now, not +9: recording a method change and ending one each clear
    // the episode form host after their write (its remembered index refers
    // to positions that have just moved), and the end form's Cancel clears
    // it too. endEpisodeAt no longer clears anything — it renders the date
    // form rather than writing. The eleven outside returnToLock are
    // repaintFromSettings, saveEpisode, saveEndDate, switchMethodNow,
    // removeEpisodeAt, importMore, the episode-form-host Cancel listener,
    // the settings-back listener, closePicker, drawViewerCalendar and
    // drawViewerDay.
    expect(everywhere).toBe(inHelper + 11);
  });
});

describe('setup robustness', () => {
  it('isolates a Face ID enrolment failure from the setup result', () => {
    // Before this fix, offerFaceId() had no catch of its own: a throw from
    // rememberCredentialId or enrollWrapping (both touch IndexedDB) would
    // propagate into create()'s outer catch and report a vault that was
    // already created and written as a failed setup.
    const text = app();
    const body = functionBody(text, 'offerFaceId');
    expect(body, 'offerFaceId').not.toBeNull();
    expect(body).toMatch(/\bcatch\b/);
  });

  it('runs paint() unconditionally after offering Face ID, passing the import note through', () => {
    // Before this fix, create() called `paint();` with no argument, and a
    // throw inside offerFaceId (now caught there, but the ordering itself
    // matters) would have skipped paint() entirely, leaving the setup screen
    // up over an already-created vault.
    // paint() is awaited now (Important 7, final review): it itself awaits
    // any pendingSave before reading, and must stay inside create()'s try
    // so a parseDocument throw there is still caught there.
    const body = functionBody(app(), 'create');
    expect(body).toMatch(/await offerFaceId\(\);\s*(\/\/[^\n]*\n\s*)*await paint\(importNote\);/);
  });

  it('shows the Face ID button immediately on successful enrolment, not only on next start()', () => {
    const body = functionBody(app(), 'offerFaceId');
    expect(body).toContain("show('faceid')");
  });

  it('disables "Create my vault" for the duration of create(), re-enabling in a finally', () => {
    // Two concurrent create() runs each mint their own data key; whichever
    // writeMeta lands second can seal the stored blob with a key the stored
    // meta does not wrap, leaving the vault permanently unopenable. Guard: a
    // second click while disabled must be a no-op, and `disabled` must
    // return to false even on failure.
    const body = functionBody(app(), 'create');
    expect(body).toMatch(/if \(el\('create'\)\.disabled\) return;/);
    expect(body).toMatch(/el\('create'\)\.disabled = true;/);
    expect(body).toMatch(/finally\s*\{[\s\S]*el\('create'\)\.disabled = false;[\s\S]*\}/);
  });

  it('disables "Unlock" for the duration of unlock(), re-enabling in a finally', () => {
    const body = functionBody(app(), 'unlock');
    expect(body).toMatch(/if \(el\('unlock'\)\.disabled\) return;/);
    expect(body).toMatch(/el\('unlock'\)\.disabled = true;/);
    expect(body).toMatch(/finally\s*\{[\s\S]*el\('unlock'\)\.disabled = false;[\s\S]*\}/);
  });

  it('reports what was imported instead of discarding warnings and counts', () => {
    // documentFromSources returns { doc, warnings, conflicts }; before this
    // fix create() destructured only .doc, so a dropped period or an
    // unparsed legacy line was invisible, with no way to fix it from inside
    // the app (import only runs during first-run setup). describeImport (in
    // src/import.js, tested directly in tests/import.test.js) computes the
    // message; this only pins that create() actually calls it rather than
    // discarding .warnings the way it used to.
    const text = app();
    expect(text).toContain('describeImport(');
    expect(text).not.toMatch(/documentFromSources\([^)]*\)\.doc\b/);
  });

  it('requires an explicit second press before creating an empty vault', () => {
    // No file chosen used to fall straight through to emptyDocument() with
    // no confirmation, so a mis-tap silently produced a vault with no
    // history and nothing on screen saying so.
    const text = app();
    expect(text).toContain('awaitingEmptyConfirm');
    expect(text).toMatch(/No files chosen\. Press Create again/);
  });
});

describe('setup is not interrupted by a lock', () => {
  // The bug this pins: returnToLock() switched screens unconditionally, so a
  // page-hide during first-run setup — picking a file, taking a call, glancing
  // at another app — replaced the setup screen with a lock screen for a vault
  // that did not exist yet. Her passphrase then "did not work", because there
  // was nothing to unlock, and only a reload got her back.
  it('does not show the lock screen when no vault exists', () => {
    const body = functionBody(app(), 'returnToLock');
    expect(body, 'returnToLock').not.toBeNull();
    const guard = body.indexOf('hasVault');
    const switchToLock = body.indexOf("screen('lock')");
    expect(guard, 'guards on hasVault').toBeGreaterThan(-1);
    expect(guard, 'guard precedes the screen switch').toBeLessThan(switchToLock);
  });

  it('records that a vault exists once setup completes', () => {
    const body = functionBody(app(), 'create');
    expect(body).toMatch(/hasVault = true/);
  });

  it('records what start() found, so a reload knows too', () => {
    const body = functionBody(app(), 'start');
    expect(body).toMatch(/hasVault = /);
  });
});

describe('an empty vault is not reported as a bad passphrase', () => {
  // src/unlock.js distinguishes 'empty' from 'wrong-passphrase' precisely so
  // this message can be honest. Collapsing them tells her a correct
  // passphrase was wrong.
  it('reads the reason rather than assuming a wrong passphrase', () => {
    const body = functionBody(app(), 'unlock');
    expect(body).toMatch(/reason === 'empty'/);
  });

  it('sends her back to setup when there is nothing to unlock', () => {
    const body = functionBody(app(), 'unlock');
    const emptyBranch = body.slice(body.indexOf("reason === 'empty'"));
    expect(emptyBranch).toMatch(/screen\('setup'\)/);
  });
});

describe('the calendar', () => {
  it('has its markup and its month controls', () => {
    for (const id of ['calendar', 'cal-label', 'cal-prev', 'cal-next']) {
      expect(html(), id).toContain(`id="${id}"`);
    }
  });

  it('renders the grid through the tested renderer', () => {
    expect(app()).toContain('renderCalendar(');
    expect(app()).toContain('monthGrid(');
  });

  it('draws the month that contains today on first paint', () => {
    expect(app()).toMatch(/monthOf\(/);
  });

  it('steps the month without unlocking or re-reading the vault', () => {
    const text = app();
    expect(text).toContain("shiftMonth(");
    expect(text).toMatch(/cal-prev'\)\.addEventListener/);
    expect(text).toMatch(/cal-next'\)\.addEventListener/);
  });

  it('feeds the calendar both predicted dates', () => {
    const body = functionBody(app(), 'drawCalendar');
    expect(body, 'drawCalendar').not.toBeNull();
    expect(body).toMatch(/adaptedDate/);
    expect(body).toMatch(/windows:/);
    expect(body).toMatch(/upcomingDates:/);
  });

  it('clears the grid when the vault locks', () => {
    const body = functionBody(app(), 'returnToLock');
    expect(body).toMatch(/calendar'\)\.innerHTML = ''/);
  });
});

describe('precache', () => {
  it('lists every module the app now imports', () => {
    for (const module of [
      'src/today.js', 'src/summary.js', 'src/import.js', 'src/ui/render.js', 'src/phase.js',
    ]) {
      expect(sw(), module).toContain(module);
    }
  });
});

describe('tapping a day', () => {
  it('has somewhere to put the day panel', () => {
    expect(html()).toContain('id="day-detail"');
  });

  it('renders the panel through the tested renderer', () => {
    expect(app()).toContain('renderDay(');
    expect(app()).toContain('dayDetail(');
  });

  // One delegated listener on the grid, not one per cell: the grid is
  // re-rendered on every month step, and per-cell listeners would be
  // re-attached (or silently lost) each time.
  it('listens once on the grid rather than per cell', () => {
    const text = app();
    expect(text).toMatch(/calendar'\)\.addEventListener\('click'/);
    expect(text).toMatch(/closest\('\[data-date\]'\)|dataset\.date/);
  });

  it('clears the panel when the vault locks', () => {
    expect(functionBody(app(), 'returnToLock')).toMatch(/day-detail'\)\.innerHTML = ''/);
  });

  it('keeps the selected day across a month step', () => {
    expect(functionBody(app(), 'stepMonth')).not.toMatch(/selectedDate = null/);
  });
});

describe('phases and ovulation across every month', () => {
  it('no longer mentions the ghost', () => {
    expect(app()).not.toContain('ghostDatesFor');
    expect(app()).not.toContain('baselineDates');
  });

  it('projects forward from the anchor, with no silent fallback', () => {
    const body = functionBody(app(), 'upcomingDatesFor');
    expect(body, 'upcomingDatesFor').not.toBeNull();
    expect(body).toMatch(/projectedDates\(/);
    expect(body).toMatch(/adapted\.anchor/);
    expect(body).not.toMatch(/anchor \?\?/);
  });

  it('clips forward projections to after the next predicted period', () => {
    // Unclipped, "Period expected later" lands on past months where her real
    // periods already sit.
    expect(functionBody(app(), 'upcomingDatesFor')).toMatch(/adapted\.date/);
  });

  it('actually drops projections on or before the next predicted period', async () => {
    // The text check above is satisfied by merely reading adapted.date, so
    // run the real function body against the real helpers.
    const { projectedDates } = await import('../src/calendar.js');
    const { addDays } = await import('../src/dates.js');
    const text = app();
    const start = text.indexOf('function upcomingDatesFor(');
    const end = text.indexOf('\n}\n', start) + 2;
    const upcomingDatesFor = new Function('projectedDates', 'addDays',
      `${text.slice(start, end)}\nreturn upcomingDatesFor;`)(projectedDates, addDays);
    // Anchor 2016-01-01, 28-day cycles: 02-26, 03-25, 04-22, 05-20. Next
    // predicted is 04-22 itself, so the boundary must be excluded too.
    const summary = { adapted: { anchor: '2016-01-01', length: 28, date: '2016-04-22' } };
    const got = upcomingDatesFor(summary, '2016-03');
    expect(got).toEqual([]);
    expect(got).not.toContain('2016-02-26');
    expect(got).not.toContain('2016-03-25');
    expect(upcomingDatesFor(summary, '2016-05')).toContain('2016-05-20');
    expect(upcomingDatesFor(summary, '2016-05')).not.toContain('2016-04-22');
    expect(upcomingDatesFor({ adapted: { anchor: null, length: null, date: null } }, '2016-03')).toEqual([]);
  });

  it('projects from the moved date when a test moved the prediction, so one date is drawn (Ruling 6)', async () => {
    const { projectedDates } = await import('../src/calendar.js');
    const { addDays } = await import('../src/dates.js');
    const text = app();
    const start = text.indexOf('function upcomingDatesFor(');
    const end = text.indexOf('\n}\n', start) + 2;
    const upcomingDatesFor = new Function('projectedDates', 'addDays',
      `${text.slice(start, end)}\nreturn upcomingDatesFor;`)(projectedDates, addDays);
    // Anchor 2015-02-26, 28-day cycles: arithmetic next is 2015-03-26. A positive
    // test on 03-05 (outside the window) moves the prediction to 03-05 + 14 = 03-19.
    const moved = { adapted: { anchor: '2015-02-26', length: 28, date: '2015-03-19', fromTest: true } };
    // From the moved date the cadence runs 04-16, 05-14. From the anchor it would
    // draw 03-26 and 04-23: a second, contradictory mark a week after the solid one.
    expect(upcomingDatesFor(moved, '2015-03')).toEqual([]);
    expect(upcomingDatesFor(moved, '2015-04')).toEqual(['2015-04-16', '2015-05-14']);
    // Not moved: unchanged, from the anchor.
    const plain = { adapted: { anchor: '2015-02-26', length: 28, date: '2015-03-26', fromTest: false } };
    expect(upcomingDatesFor(plain, '2015-03')).toEqual([]);
    expect(upcomingDatesFor(plain, '2015-04')).toContain('2015-04-23');
  });

  // Important 3 (whole-branch review): there were two parallel derivations of
  // the boundaries — the summary's, which the panel's phase NAME reads, and a
  // second one here with a different horizon, which the panel's fertile MARK
  // read. Spec §9 allows one source of truth per repaint, so the panel helper
  // now consumes summary.phase.boundaries and derives nothing.
  it('builds the windows through the one shared builder', () => {
    const body = functionBody(app(), 'windowsForPanel');
    expect(body, 'windowsForPanel').not.toBeNull();
    expect(body).toMatch(/summary\.phase\.boundaries/);
    expect(body).toMatch(/cycleWindows\(/);
    // No second derivation anywhere in the file: the boundaries are built once,
    // in src/summary.js, and the next-start rule lives in cycleBoundaries alone.
    expect(app()).not.toMatch(/cycleBoundaries\(/);
    expect(app()).not.toMatch(/projectForward|firstProjection/);
  });

  it('draws the panel windows from the summary\'s own boundary list, not from adapted', async () => {
    const { windowsForPanel } = await loadWindowFns();
    const doc = { spans: [{ start: '2015-02-26' }], days: {}, birthControl: [] };
    // The summary exposes ONE boundary; `adapted` would, if re-derived here,
    // yield the current cycle (03-26) and a run of projections past it. The
    // panel must follow the list, so only that one window comes back — this is
    // what §13 Ruling 1's dropped projections depend on reaching the panel.
    const summary = {
      adapted: { available: true, anchor: '2015-02-26', length: 28, date: '2015-03-26', fromTest: false },
      phase: { boundaries: [{ start: '2015-02-26', nextStart: '2015-03-26', source: 'current', index: 0 }] },
    };
    const ws = windowsForPanel(doc, summary, '2015-03');
    expect(ws.map(w => w.descent)).toEqual(['2015-03-12']);
    expect(windowsForPanel(doc, summary, '2015-06')).toEqual([]);
  });

  it('draws fertile marks on the partner\'s narrowest-scope copy, and none under a suppressing method', async () => {
    // Design §12's named mitigation for his screen diverging from hers: the
    // real round trip, scope projection to grid, through the real windowsFor.
    const { cycleWindows, cycleBoundaries } = await import('../src/phase.js');
    const { addDays } = await import('../src/dates.js');
    const { projectDocument } = await import('../src/sync/scope.js');
    const { buildSummary } = await import('../src/summary.js');
    const { monthGrid } = await import('../src/calendar.js');
    const { windowsFor } = await loadWindowFns();

    const hers = {
      version: 1, days: {}, gaps: [],
      spans: ['2015-01-01', '2015-01-29', '2015-02-26', '2015-03-26', '2015-04-23', '2015-05-21',
        '2015-06-18', '2015-07-16'].map(d => ({ start: d, source: 'test' })),
      // Covers the descent days of the 04-23 and 05-21 cycles (05-07, 06-04).
      // A non-hormonal method since 07-20 covers the current descent day: his
      // marks survive only if expectedEffect 'none' travels with the episode.
      birthControl: [
        { method: 'implant', startedOn: '2015-05-01', endedOn: '2015-06-10', expectedEffect: 'suppress' },
        { method: 'condoms', startedOn: '2015-07-20', endedOn: null, expectedEffect: 'none' },
      ],
    };
    const his = projectDocument(hers, 'dates');
    // The scope really did strip the method name; suppression must not need it.
    expect(his.birthControl[0].method).toBeUndefined();

    const today = '2015-08-05';
    const fertileDates = (doc, month) => {
      const summary = buildSummary(doc, today);
      const grid = monthGrid(doc, { month, todayISO: today, adaptedDate: summary.adapted.date,
        upcomingDates: [], windows: windowsFor(doc, summary, month) });
      return grid.weeks.flat().filter(c => c.isFertile).map(c => c.date);
    };

    // Current cycle 07-16 + 28 = 08-13, descent 07-30, window 07-26 to 07-31.
    // Projection 1 starts 08-13, next 09-10, descent 08-27, window 08-23 to 08-28:
    // the August grid (07-22..09-15) now draws it too, as the first drawn projection.
    expect(fertileDates(his, '2015-08')).toEqual(
      ['2015-07-26', '2015-07-27', '2015-07-28', '2015-07-29', '2015-07-30', '2015-07-31',
        '2015-08-23', '2015-08-24', '2015-08-25', '2015-08-26', '2015-08-27', '2015-08-28']);
    expect(fertileDates(his, '2015-08')).toEqual(fertileDates(hers, '2015-08'));
    // May: descents 05-07 and 06-04 both fall inside the suppressing episode.
    expect(fertileDates(his, '2015-05')).toEqual([]);
    expect(fertileDates(his, '2015-05')).toEqual(fertileDates(hers, '2015-05'));
  });

  it('actually builds windows from the doc, and returns none when she has no anchor', async () => {
    const { cycleWindows, cycleBoundaries } = await import('../src/phase.js');
    const { addDays } = await import('../src/dates.js');
    const { windowsFor } = await loadWindowFns();
    const doc = { spans: [
      { start: '2016-01-01', end: '2016-01-05', source: 'test' },
      { start: '2016-01-29', end: '2016-02-02', source: 'test' },
    ], days: {}, birthControl: [] };
    // Logged next start 2016-01-29: descent 01-15. Current cycle (anchor
    // 01-29, length 28) is pinned to 02-26: descent 02-12.
    const summary = await withBoundaries(doc, { adapted: { anchor: '2016-01-29', length: 28, date: '2016-02-26' } });
    const jan = windowsFor(doc, summary, '2016-01');
    expect(jan.map(w => w.descent)).toContain('2016-01-15');
    const feb = windowsFor(doc, summary, '2016-02');
    expect(feb.map(w => w.descent)).toContain('2016-02-12');
    // No anchor: the current cycle has no next start, the logged one still does.
    const none = await withBoundaries(doc, { adapted: { anchor: null, length: null, date: null } });
    expect(windowsFor(doc, none, '2016-02').map(w => w.descent)).not.toContain('2016-02-12');
    expect(windowsFor(doc, none, '2016-01').map(w => w.descent)).toEqual(['2016-01-15']);
  });

  it('draws windows for three projected cycles and no further', async () => {
    const { windowsFor } = await loadWindowFns();
    const doc = { spans: [{ start: '2015-02-26' }] };
    const summary = await withBoundaries(doc, { adapted: { available: true, anchor: '2015-02-26', length: 28, date: '2015-03-26', fromTest: false } });
    const drawn = month => windowsFor(doc, summary, month).map(w => w.index);
    // The March grid is built over 2015-02-19 .. 2015-04-15, so it carries both
    // the current cycle's window (03-08..03-13) and projection 1's (04-05..04-10).
    expect(drawn('2015-03')).toEqual([0, 1]);
    expect(drawn('2015-06')).toEqual([3]);
    expect(drawn('2015-07')).toEqual([]);
  });

  it('names a fertile day past the drawn horizon, so the caveat still fires', async () => {
    const { windowsFor, windowsForPanel } = await loadWindowFns();
    const doc = { spans: [{ start: '2015-02-26' }] };
    const summary = await withBoundaries(doc, { adapted: { available: true, anchor: '2015-02-26', length: 28, date: '2015-03-26', fromTest: false } });
    // The September grid runs 2015-08-22 .. 2015-10-16 and holds two windows:
    // projection 6 (08-23..08-28) and projection 7 (09-20..09-25). Both are named
    // for the panel; neither is drawn.
    const far = windowsForPanel(doc, summary, '2015-09');
    expect(far.map(w => w.index)).toEqual([6, 7]);
    expect(windowsFor(doc, summary, '2015-09')).toEqual([]);
  });

  it('the calendar draws the horizon-filtered list but the panel helper is never filtered', async () => {
    const { windowsFor, windowsForPanel, DRAWN_CYCLES } = await loadWindowFns();
    expect(DRAWN_CYCLES).toBe(3);
    const doc = { spans: [{ start: '2015-02-26' }] };
    const summary = await withBoundaries(doc, { adapted: { available: true, anchor: '2015-02-26', length: 28, date: '2015-03-26', fromTest: false } });
    // Every window the panel is given carries the same rows the calendar would
    // draw, plus the ones beyond it: the filtered list is a subset, never the source.
    const panel = windowsForPanel(doc, summary, '2015-06');
    expect(panel.map(w => w.index)).toEqual([3, 4]);
    expect(windowsFor(doc, summary, '2015-06').map(w => w.index)).toEqual([3]);
    // The filter must not live in the panel helper's body.
    expect(functionBody(app(), 'windowsForPanel')).not.toMatch(/DRAWN_CYCLES|\.filter\(/);
  });

  it('runs the projections from a test-moved date while the current cycle keeps its provenance', async () => {
    const { windowsForPanel } = await loadWindowFns();
    // A positive test on 03-05 sits outside the arithmetic window (03-08..03-13)
    // and moves the next period to 03-05 + 14 = 03-19.
    const doc = { spans: [{ start: '2015-02-26' }], days: { '2015-03-05': { tests: { ovulation: 'positive' } } }, birthControl: [] };
    const summary = await withBoundaries(doc, { adapted: { available: true, anchor: '2015-02-26', length: 28, date: '2015-03-19', fromTest: true } });
    const ws = windowsForPanel(doc, summary, '2015-03');
    const current = ws.find(w => w.index === 0);
    const first = ws.find(w => w.index === 1);
    // The current cycle is untouched: still the anchor's, still flagged fromTest.
    expect(current.cycleStart).toBe('2015-02-26');
    expect(current.fromTest).toBe(true);
    expect(current.testedOn).toBe('2015-03-05');
    // The current window is the test's own, recentred on the surge day (03-05,
    // from four days earlier); the move to 03-19 does not touch it. (The
    // 03-12 / 03-08 figures belong to the unmoved 03-26 arithmetic, not here.)
    expect(current.descent).toBe('2015-03-05');
    expect(current.from).toBe('2015-03-01');
    // Projection 1 starts at the moved date, not 28 days past the anchor (03-26).
    expect(first.cycleStart).toBe('2015-03-19');
    // Its next start is one length later (04-16): descent 04-02, window 03-29..04-03.
    expect(first.descent).toBe('2015-04-02');
    expect(first.from).toBe('2015-03-29');
  });

  it('never hands the viewer an always-empty marks expression', () => {
    for (const name of ['drawViewerCalendar', 'drawViewerDay']) {
      const body = functionBody(app(), name);
      expect(body, name).not.toMatch(/\?\s*\[\]\s*:\s*\[\]/);
      expect(body, name).toMatch(/:\s*windowsFor(Panel)?\(viewerShared\.doc, viewerSummary,/);
      expect(body, name).toMatch(/:\s*upcomingDatesFor\(viewerSummary,/);
    }
  });

  it('feeds the same marks to the grid, the day panel and the editor', () => {
    for (const name of ['drawCalendar', 'selectDay', 'openEditor']) {
      const body = functionBody(app(), name);
      expect(body, name).toMatch(/upcomingDatesFor\(/);
      expect(body, name).toMatch(/windowsFor(Panel)?\(/);
    }
  });

  it('feeds the day panel the phase inputs at every call site', () => {
    for (const fn of ['selectDay', 'openEditor', 'drawViewerDay']) {
      const body = functionBody(app(), fn);
      expect(body, fn).toMatch(/boundaries:/);
      expect(body, fn).toMatch(/periodLength:/);
      expect(body, fn).toMatch(/sigma:/);
    }
  });

  it('reads the phase inputs from the summary, never rebuilding them at a call site', () => {
    for (const fn of ['selectDay', 'openEditor']) {
      expect(functionBody(app(), fn), fn).toMatch(/openSummary\.phase\.boundaries/);
    }
    expect(functionBody(app(), 'drawViewerDay')).toMatch(/viewerSummary\.phase\.boundaries/);
    for (const fn of ['selectDay', 'openEditor', 'drawViewerDay']) {
      expect(functionBody(app(), fn), fn).not.toMatch(/cycleBoundaries\(/);
    }
  });

  it('gives the viewer his own boundaries, not hers', () => {
    const body = functionBody(app(), 'drawViewerDay');
    expect(body).toMatch(/viewerShared\.doc/);
    expect(body).not.toMatch(/openDoc/);
    expect(body).not.toMatch(/openSummary/);
    expect(body).toMatch(/viewerSummary === null/);
  });

  it('feeds the panels unfiltered windows and the grids filtered ones', () => {
    for (const fn of ['selectDay', 'openEditor', 'drawViewerDay']) {
      expect(functionBody(app(), fn), fn).toMatch(/windowsForPanel\(/);
    }
    for (const fn of ['drawCalendar', 'drawViewerCalendar']) {
      const body = functionBody(app(), fn);
      expect(body, fn).toMatch(/windowsFor\(/);
      expect(body, fn).not.toMatch(/windowsForPanel\(/);
    }
  });

  it('puts the caveat on the day detail and the calendar, where the renderers fail open', () => {
    expect(functionBody(app(), 'drawCalendar')).toMatch(/caveat: openSummary\.phase\.caveat/);
    expect(functionBody(app(), 'selectDay')).toMatch(/caveat: openSummary\.phase\.caveat/);
    expect(functionBody(app(), 'drawViewerCalendar')).toMatch(/caveat:/);
    expect(functionBody(app(), 'drawViewerDay')).toMatch(/caveat:/);
  });

  it('feeds the viewer calendar the same marks her own gets', () => {
    const body = functionBody(app(), 'drawViewerCalendar');
    expect(body).toMatch(/windows:/);
    expect(body).toMatch(/upcomingDates:/);
    expect(body).not.toMatch(/windows:\s*\[\]/);
    expect(body).not.toMatch(/upcomingDates:\s*\[\]/);
    expect(body).toMatch(/viewerShared\.doc/);
    expect(body).not.toMatch(/openSummary|openDoc/);
  });
});

describe('editing a day', () => {
  it('offers an edit button on the day panel', () => {
    // index.html holds only the empty #day-detail container — every day's
    // markup, this button included, comes from renderDay() in render.js.
    const render = () => readFileSync(join(root, 'src/ui/render.js'), 'utf8');
    expect(render()).toContain('id="edit-day"');
  });

  it('renders the form through the tested renderer', () => {
    expect(app()).toContain('renderEditor(');
  });

  it('builds the patch through the tested function', () => {
    expect(app()).toContain('patchFromValues(');
  });

  // Critical 1 (final review): saveDay used to call setDayFields/setFlow
  // directly, calling setFlow unconditionally even when the flow had not
  // changed — which read an untouched save on an entry-less day as a
  // deliberate clear and corrupted the period it fell inside. applyDayEdit
  // (src/edit.js, tested directly in tests/edit.test.js) is the guarded
  // composition; saveDay must delegate to it rather than re-implementing
  // the guard itself where no test here could exercise it.
  it('composes the edit through the guarded, tested applyDayEdit rather than the raw functions', () => {
    const body = functionBody(app(), 'saveDay');
    expect(body, 'saveDay').not.toBeNull();
    expect(body).toMatch(/applyDayEdit\(/);
    expect(body).not.toMatch(/\bsetFlow\(/);
    expect(body).not.toMatch(/\bsetDayFields\(/);
  });

  it('persists through the vault rather than writing storage directly', () => {
    expect(functionBody(app(), 'saveDay')).toMatch(/vault\.save\(/);
    expect(functionBody(app(), 'saveDay')).toMatch(/serializeDocument\(/);
  });

  // Review Focus 1: a failed save must never look like a successful one.
  it('keeps the form open and says so when the save fails', () => {
    const body = functionBody(app(), 'saveDay');
    expect(body).toMatch(/catch/);
    expect(body).toMatch(/edit-error/);
  });

  it('only adopts the new document after the save resolves', () => {
    // The write is issued as vault.save(...) and awaited separately as
    // `await writePromise;` (so pendingSave can hold the same promise for
    // paint() to wait on) — that second line is the actual await point.
    const body = functionBody(app(), 'saveDay');
    expect(body.indexOf('vault.save(')).toBeGreaterThan(-1);
    expect(body.indexOf('await writePromise;')).toBeLessThan(body.indexOf('openDoc = '));
  });

  it('re-renders the card and the grid from the saved document', () => {
    expect(functionBody(app(), 'saveDay')).toMatch(/paint\(|drawCalendar\(/);
  });

  it('drops a draft when the vault locks', () => {
    expect(functionBody(app(), 'returnToLock')).toMatch(/editing = null/);
  });

  it('guards the save button against a second tap', () => {
    const body = functionBody(app(), 'saveDay');
    expect(body).toMatch(/disabled/);
    expect(body).toMatch(/finally/);
  });

  // Critical 1 (review, round 1): vault.save awaits two IndexedDB round
  // trips (seal(), then backend.set()). A lock firing in that window must
  // not let the continuation bring the decrypted document back into memory
  // or repaint the summary, calendar and day panel on top of the lock
  // screen once the save resolves.
  it('bumps the session epoch on every path back to the lock screen', () => {
    expect(functionBody(app(), 'returnToLock')).toMatch(/sessionEpoch \+= 1/);
  });

  // Critical 2 (review, round 2): the epoch means "the vault locked", full
  // stop. Opening a different editor mid-save is a separate event — the
  // save in flight still needs to land in memory, which bumping this same
  // counter there would have prevented. One counter, one meaning.
  it('does not bump the session epoch when a fresh editor opens — only a lock does', () => {
    expect(functionBody(app(), 'openEditor')).not.toMatch(/sessionEpoch/);
  });

  // Critical 2 (review, round 3): `editing` holds a date, not a session
  // identity, so two sessions opened back-to-back on the SAME day (open X,
  // Save pending, Cancel, reopen X, type new values) are otherwise
  // indistinguishable by date alone when the first save resolves. A real
  // token, bumped on every open, is what tells them apart.
  it('gives every fresh editor its own session token', () => {
    expect(functionBody(app(), 'openEditor')).toMatch(/editSession \+= 1;/);
  });

  it('captures the session token before the first await, alongside the epoch', () => {
    const body = functionBody(app(), 'saveDay');
    const sessionCaptureIndex = body.indexOf('const session = editSession;');
    const awaitIndex = body.indexOf('await writePromise;');
    expect(sessionCaptureIndex, 'const session = editSession;').toBeGreaterThan(-1);
    expect(awaitIndex, 'await writePromise;').toBeGreaterThan(-1);
    expect(sessionCaptureIndex).toBeLessThan(awaitIndex);
  });

  // The date dropped out of saveOutcome entirely in round 3 — a session
  // token implies its date, and only the token can tell two sessions on the
  // same day apart. Pin that saveDay passes tokens, not editing/date.
  it('calls saveOutcome with both session tokens, not with editing/date', () => {
    const body = functionBody(app(), 'saveDay');
    const calls = [...body.matchAll(/saveOutcome\(\{([^}]*)\}\)/g)];
    // Without this, removing every call would make the loop below run zero
    // times and the test would pass having asserted nothing. There are two
    // call sites — the success path and the failure path.
    expect(calls.length, 'saveOutcome( call sites').toBeGreaterThanOrEqual(2);
    for (const [, call] of calls) {
      expect(call).toMatch(/sessionAtStart:\s*session/);
      expect(call).toMatch(/sessionNow:\s*editSession/);
      expect(call).not.toMatch(/\bediting\b/);
      expect(call).not.toMatch(/\bdate\b/);
    }
  });

  // Critical 2 (review, round 2): the data-loss mechanism after round 1's
  // fix was that openDoc was only resynced when the save was still the
  // visible session — so a superseded save's write landed in the vault but
  // never in memory, and the next save computed `next` from that stale
  // base and overwrote it. openDoc must be assigned on every outcome except
  // 'abandon' (the vault locked, so memory must stay null), and specifically
  // before the 'adopt-only' check that decides whether to also repaint.
  it('updates memory on an abandoned-screen save too, before deciding whether to repaint', () => {
    const body = functionBody(app(), 'saveDay');
    const abandonIndex = body.indexOf("outcome === 'abandon'");
    const openDocIndex = body.indexOf('openDoc = next;');
    const adoptOnlyIndex = body.indexOf("outcome === 'adopt-only'");
    expect(abandonIndex, "the 'abandon' check").toBeGreaterThan(-1);
    expect(openDocIndex, 'openDoc = next;').toBeGreaterThan(abandonIndex);
    expect(adoptOnlyIndex, "the 'adopt-only' check").toBeGreaterThan(openDocIndex);
  });

  it('decides with the pure, tested saveOutcome function rather than its own logic', () => {
    expect(functionBody(app(), 'saveDay')).toMatch(/saveOutcome\(/);
  });

  // Critical 2 (review, round 2): the button's `disabled` attribute is not a
  // lock — Cancel/openEditor re-render the panel and hand out a brand-new,
  // enabled button while an earlier save is still pending. A real flag at
  // module scope is what actually serialises concurrent saves.
  it('serialises saves with a real in-flight flag, not just the button attribute', () => {
    const body = functionBody(app(), 'saveDay');
    expect(body).toMatch(/saveInFlight = true;/);
    expect(body).toMatch(/finally\s*\{[\s\S]*saveInFlight = false;[\s\S]*\}/);
  });

  // Critical 2 follow-up (review, round 2): round 1's in-flight flag made a
  // tap during a pending save a dead click — it returned with no message and
  // no visible change. The block must say so instead of doing nothing.
  it('tells her when a tap is blocked because a save is already in flight', () => {
    const body = functionBody(app(), 'saveDay');
    const guardIndex = body.indexOf('if (saveInFlight)');
    expect(guardIndex, 'the saveInFlight guard').toBeGreaterThan(-1);
    const guardBlock = body.slice(guardIndex, body.indexOf('saveInFlight = true;'));
    expect(guardBlock).toMatch(/edit-error/);
    expect(guardBlock).toMatch(/errorField !== null/);
  });

  // Critical 2 (review, round 1): before this fix, the failure branch called
  // say('edit-error', ...), which assumes the element exists. #edit-error
  // can be gone by the time a stale save's catch runs (a later re-render
  // replaced the panel), and a throw inside a catch is worse than the
  // silent failure it would be reporting.
  it('does not assume #edit-error still exists when reporting a failure', () => {
    const body = functionBody(app(), 'saveDay');
    const catchBody = body.slice(body.search(/\bcatch\b/));
    expect(catchBody).toMatch(/getElementById\('edit-error'\)/);
    expect(catchBody).toMatch(/if \(errorField !== null\)/);
  });

  // Important (review, round 4): open day X's editor, Save (pending),
  // Cancel, tap day Y on the calendar — editSession has not moved (only
  // openEditor bumps it, and nothing reopened), so the outcome is
  // 'adopt-and-render'. The summary and calendar must still refresh and
  // `editing` must still clear, but pulling the panel back to X with
  // selectDay(date) would yank her away from Y, which she never asked for.
  it('refreshes the summary and calendar unconditionally, but only repaints the panel if she is still looking at that day', () => {
    const body = functionBody(app(), 'saveDay');
    const summaryIndex = body.indexOf("el('summary').innerHTML = renderSummary(openSummary);");
    const drawIndex = body.indexOf('drawCalendar();');
    const clearIndex = body.indexOf('editing = null;');
    const guardIndex = body.indexOf('if (selectedDate === date) selectDay(date);');
    expect(summaryIndex, "el('summary').innerHTML = ...").toBeGreaterThan(-1);
    expect(drawIndex, 'drawCalendar();').toBeGreaterThan(summaryIndex);
    expect(clearIndex, 'editing = null;').toBeGreaterThan(drawIndex);
    expect(guardIndex, 'if (selectedDate === date) selectDay(date);').toBeGreaterThan(clearIndex);
  });

  // Important 4 (final review): openSummary was recomputed in the
  // 'adopt-only' branch but the function then returned without repainting
  // #summary or the calendar — so recording today as heavy flow while a
  // different editor happened to be open left the card showing stale
  // lateness over a period that was now in the vault. The summary/calendar
  // refresh must sit BEFORE the 'adopt-only' check, so it runs on that
  // outcome too; only the panel repaint and clearing `editing` stay gated.
  it("repaints the summary and calendar even when the outcome is 'adopt-only'", () => {
    const body = functionBody(app(), 'saveDay');
    const openDocIndex = body.indexOf('openDoc = next;');
    const summaryIndex = body.indexOf("el('summary').innerHTML = renderSummary(openSummary);");
    const drawIndex = body.indexOf('drawCalendar();');
    const adoptOnlyIndex = body.indexOf("outcome === 'adopt-only'");
    expect(openDocIndex, 'openDoc = next;').toBeGreaterThan(-1);
    expect(summaryIndex, "el('summary').innerHTML = ...").toBeGreaterThan(openDocIndex);
    expect(drawIndex, 'drawCalendar();').toBeGreaterThan(summaryIndex);
    expect(adoptOnlyIndex, "the 'adopt-only' check").toBeGreaterThan(drawIndex);
  });

  // Important 3 (final review): on the failure path, both 'abandon' and
  // 'adopt-only' used to return with no trace at all — a save that failed
  // while the vault was locking, or while a different editor was open, left
  // nothing recorded anywhere. unsavedWarning (surfaced by paint()) is the
  // one place left that can still tell her, on the next unlock.
  it('remembers a failed save that could not show its own message', () => {
    const body = functionBody(app(), 'saveDay');
    const catchBody = body.slice(body.search(/\bcatch\b/));
    const outcomeCheckIndex = catchBody.indexOf("outcome !== 'adopt-and-render'");
    const warningIndex = catchBody.indexOf('unsavedWarning = date;');
    expect(outcomeCheckIndex, "the 'adopt-and-render' check").toBeGreaterThan(-1);
    expect(warningIndex, 'unsavedWarning = date;').toBeGreaterThan(outcomeCheckIndex);
  });

  it('surfaces a remembered save failure the next time paint() runs, then forgets it', () => {
    const body = functionBody(app(), 'paint');
    expect(body, 'paint').not.toBeNull();
    expect(body).toMatch(/unsavedWarning !== null/);
    expect(body).toMatch(/unsavedWarning = null;/);
  });

  // Important 7 (final review): an unlock arriving while a save was still
  // writing used to call vault.read() immediately, reading the pre-save
  // document; her next save would then compute from that stale base and
  // silently overwrite the earlier edit. paint() must wait for any pending
  // write before it reads.
  it('holds the in-flight save so paint() can wait for it before reading', () => {
    const body = functionBody(app(), 'saveDay');
    expect(body).toMatch(/pendingSave = writePromise;/);
    const paintBody = functionBody(app(), 'paint');
    expect(paintBody, 'paint').not.toBeNull();
    const pendingIndex = paintBody.indexOf('await pendingSave');
    const readIndex = paintBody.indexOf('vault.read()');
    expect(pendingIndex, 'await pendingSave').toBeGreaterThan(-1);
    expect(readIndex, 'vault.read()').toBeGreaterThan(pendingIndex);
  });

  it('awaits paint() in unlock and faceIdUnlock, so a throw inside it is still caught there', () => {
    // create()'s own await-paint wiring has its own test above
    // ("runs paint() unconditionally..."); this covers the other two
    // call sites, which this round's fix (paint() now awaits pendingSave
    // first) turned into real await points for the first time.
    expect(functionBody(app(), 'unlock')).toMatch(/await paint\(\);/);
    expect(functionBody(app(), 'faceIdUnlock')).toMatch(/await paint\(\);/);
  });

  // Data loss (review, round 4), pre-existing but the same class of problem
  // this whole task has been about: the calendar's click listener used to
  // call selectDay(cell.dataset.date) unconditionally, replacing
  // #day-detail wholesale and wiping a half-typed entry with no warning.
  describe('tapping the calendar while the editor is open', () => {
    const calendarHandler = () => {
      const match = app().match(/calendar'\)\.addEventListener\('click', event => \{([\s\S]*?)\n\}\);/);
      expect(match, 'calendar click handler').not.toBeNull();
      return match[1];
    };

    it('checks editing before ever calling selectDay', () => {
      const handler = calendarHandler();
      const guardIndex = handler.indexOf('editing !== null');
      const selectDayIndex = handler.lastIndexOf('selectDay(date)');
      expect(guardIndex, 'editing !== null check').toBeGreaterThan(-1);
      expect(selectDayIndex, 'selectDay(date) call').toBeGreaterThan(guardIndex);
    });

    // Minor (final branch review): the earlier version of this test anchored
    // on the first `return;` in the handler, which is the `cell === null`
    // guard at the very top — it would not have caught selectDay being
    // called from inside the `editing !== date` sub-branch. This extracts
    // the `if (editing !== null) { ... }` block itself by balanced braces,
    // so it can assert selectDay is nowhere inside it, and still runs once
    // that block is behind it.
    it('never calls selectDay from inside the editing guard, but still reaches it once editing is null', () => {
      const handler = calendarHandler();
      const guardBlock = balancedBlockAfter(handler, 'if (editing !== null)');
      expect(guardBlock, 'if (editing !== null) { ... } block').not.toBeNull();
      expect(guardBlock).not.toContain('selectDay(');
      const afterGuard = handler.slice(handler.indexOf(guardBlock) + guardBlock.length);
      expect(afterGuard).toContain('selectDay(date)');
    });

    it('warns rather than silently discarding when a different day is tapped mid-edit', () => {
      const handler = calendarHandler();
      expect(handler).toMatch(/editing !== date/);
      expect(handler).toMatch(/edit-error/);
      expect(handler).toMatch(/Save or cancel this day first/);
    });
  });
});

describe('the Today button', () => {
  it('sits in the calendar head', () => {
    expect(html()).toContain('id="cal-today"');
    // After the next-month arrow, which is where she asked for it.
    expect(html().indexOf('id="cal-today"')).toBeGreaterThan(html().indexOf('id="cal-next"'));
  });

  it('is wired to a handler', () => {
    expect(app()).toMatch(/cal-today'\)\.addEventListener\('click'/);
  });

  it('jumps to the month that contains today, not a hardcoded one', () => {
    const body = functionBody(app(), 'goToToday');
    expect(body, 'goToToday').not.toBeNull();
    expect(body).toMatch(/monthOf\(localToday\(\)\)/);
  });

  it('selects today as well as its month, since that is the date she asked for', () => {
    expect(functionBody(app(), 'goToToday')).toMatch(/selectDay\(localToday\(\)\)/);
  });

  it('closes the month picker on the way', () => {
    expect(functionBody(app(), 'goToToday')).toMatch(/closePicker\(\)/);
  });

  // The same rule the calendar cells follow: navigation must not destroy a
  // half-typed entry.
  it('refuses to navigate out from under an open editor', () => {
    const body = functionBody(app(), 'goToToday');
    const guard = body.indexOf('editing !== null');
    const jump = body.indexOf('viewMonth =');
    expect(guard, 'editing guard').toBeGreaterThan(-1);
    expect(guard, 'guard precedes the jump').toBeLessThan(jump);
  });

  it('does nothing while the vault is locked', () => {
    expect(functionBody(app(), 'goToToday')).toMatch(/openDoc === null/);
  });
});

describe('export', () => {
  it('offers all four of the spec outputs', () => {
    for (const id of ['export-backup', 'export-data', 'export-days', 'export-cycles']) {
      expect(html(), id).toContain(`id="${id}"`);
    }
  });

  it('builds every file through the tested formatters', () => {
    const text = app();
    for (const builder of ['backupBundle(', 'documentJson(', 'daysCsv(', 'cyclesCsv(']) {
      expect(text, builder).toContain(builder);
    }
  });

  it('names the files as the spec does, rather than inventing names', () => {
    expect(app()).toContain('FILENAMES.');
    expect(app()).not.toMatch(/'cyclelog-[a-z]+\.(json|csv)'/);
  });

  // Spec §9: a plaintext export is confirmed behind an explicit warning
  // naming what is about to leave the encrypted store.
  it('warns before anything plaintext leaves the vault', () => {
    const body = functionBody(app(), 'exportPlaintext');
    expect(body, 'exportPlaintext').not.toBeNull();
    expect(body).toMatch(/confirm\(/);
    expect(body).toMatch(/not encrypted|unencrypted|plain text/i);
  });

  it('does not warn for the encrypted backup, which needs no warning', () => {
    expect(functionBody(app(), 'exportBackup')).not.toMatch(/confirm\(/);
  });

  it('reads the sealed blob and the key material straight from the store', () => {
    const body = functionBody(app(), 'exportBackup');
    expect(body).toMatch(/readMeta\(/);
    expect(body).toMatch(/VAULT_KEY/);
  });

  it('downloads through a Blob, with no network anywhere in it', () => {
    const body = functionBody(app(), 'download');
    expect(body, 'download').not.toBeNull();
    expect(body).toMatch(/new Blob\(/);
    expect(body).toMatch(/createObjectURL/);
    expect(body).toMatch(/revokeObjectURL/);
    expect(body).not.toMatch(/fetch\(|XMLHttpRequest|\.send\(/);
  });

  it('does nothing while the vault is locked', () => {
    for (const fn of ['exportBackup', 'exportPlaintext']) {
      expect(functionBody(app(), fn), fn).toMatch(/openDoc === null|status\(\)/);
    }
  });
});

describe('restore and storage durability', () => {
  it('offers a restore picker on the setup screen', () => {
    expect(html()).toContain('id="restore-file"');
    expect(html()).toMatch(/id="restore-file"[^>]*accept="[^"]*\.json/);
  });

  it('classifies the picked file rather than guessing from its name', () => {
    expect(app()).toContain('classifyRestoreFile(');
  });

  it('restores an encrypted backup through the tested path', () => {
    const body = functionBody(app(), 'create');
    expect(body).toMatch(/parseBackupBundle\(/);
    expect(body).toMatch(/restoreBackup\(/);
  });

  // A backup carries its own key material, so the passphrase that opens it is
  // the one it was made with — not whatever she typed into the setup form.
  it('opens a restored backup with the passphrase typed on the form', () => {
    const body = functionBody(app(), 'create');
    const restore = body.indexOf('restoreBackup(');
    const unlock = body.indexOf('vault.unlock(');
    expect(restore).toBeGreaterThan(-1);
    expect(unlock).toBeGreaterThan(restore);
  });

  it('treats a plaintext data export as a document to seal under a new passphrase', () => {
    const body = functionBody(app(), 'create');
    expect(body).toMatch(/'document'/);
    expect(body).toMatch(/parseDocument\(/);
  });

  it('asks the browser to keep the vault rather than treat it as cache', () => {
    expect(app()).toContain('requestPersistentStorage(');
  });

  it('records when a backup was taken, and shows it', () => {
    expect(functionBody(app(), 'exportBackup')).toMatch(/markBackup\(/);
    expect(app()).toMatch(/readLastBackup\(/);
  });

  it('says plainly when no backup has ever been taken', () => {
    expect(app()).toMatch(/No backup yet|never backed up/i);
  });
});

describe('the owner side of sharing', () => {
  it('has somewhere to put the share card', () => {
    expect(html()).toContain('id="share"');
  });

  it('renders it through the tested renderer', () => {
    expect(app()).toContain('renderShareCard(');
  });

  it('signs in anonymously rather than with Google', () => {
    expect(app()).toContain('signInAnonymously(');
    expect(app()).not.toMatch(/GoogleAuthProvider|accounts\.google\.com|gapi/);
  });

  it('loads no Firebase SDK', () => {
    expect(app()).not.toMatch(/firebase\/app|firebase-app|firebase\.initializeApp/);
    expect(html()).not.toMatch(/gstatic\.com|firebasejs/);
  });

  it('pushes through the tested payload builder, never a raw document', () => {
    const body = functionBody(app(), 'pushShare');
    expect(body, 'pushShare').not.toBeNull();
    const built = body.match(/(\w+)\s*=\s*await\s+buildPayload\(/);
    expect(built, 'builds the payload via buildPayload(...)').not.toBeNull();
    const [, payloadVar] = built;
    const call = body.match(/putVault\(\{[\s\S]*?\}\)/);
    expect(call, 'calls putVault(...)').not.toBeNull();
    expect(call[0]).toMatch(new RegExp(`[{,]\\s*(payload:\\s*)?${payloadVar}\\s*[,}]`));
  });

  // Review Focus 3: the status she reads has to come from what happened.
  it('records the outcome of every push, success or failure', () => {
    const body = functionBody(app(), 'pushShare');
    expect(body).toMatch(/withPushResult\(/);
    expect(body).toMatch(/catch/);
    expect(body).toMatch(/error\.kind|'offline'|'denied'/);
  });

  it('debounces the push rather than writing on every keystroke', () => {
    expect(app()).toMatch(/PUSH_DEBOUNCE_MS/);
    expect(app()).toMatch(/setTimeout\(/);
  });

  it('never blocks a save on the network', () => {
    // The vault write is hers; the push is a courtesy to him.
    const body = functionBody(app(), 'saveDay');
    expect(body).not.toMatch(/await pushShare/);
  });

  it('drops the share card with everything else on lock', () => {
    expect(functionBody(app(), 'returnToLock')).toMatch(/share'\)\.innerHTML = ''/);
  });

  // A lock can run to completion during any await in these handlers,
  // nulling openDoc out from under the resumed code — the handler must
  // notice and stop rather than read `.sharing` off null or build a `with*`
  // call from a document that no longer exists.
  it('re-checks openDoc after every await that could straddle a lock', () => {
    for (const name of [
      'syncIdentity', 'pushShare', 'startSharing', 'changeShareScope',
      'addShareViewer', 'removeShareViewer', 'rekeyShare', 'stopSharing',
    ]) {
      const body = functionBody(app(), name);
      expect(body, name).not.toBeNull();
      const awaits = (body.match(/\bawait\b/g) || []).length;
      const guards = (body.match(/openDoc === null/g) || []).length;
      // Every handler already guards at entry (one of these `openDoc ===
      // null` checks pays for that, not a post-await recheck), so there
      // must be strictly more awaits than there are guards accounted for
      // by entry checks alone — i.e. at least one guard survives per
      // function beyond the first.
      expect(guards, `${name}: no post-await null check found`).toBeGreaterThanOrEqual(2);
      expect(awaits, `${name}: expected at least one await`).toBeGreaterThanOrEqual(1);
    }
  });

  // persistShareDoc is the one place every handler writes the sharing
  // section to the vault; it must not adopt a write into memory before that
  // write is confirmed, and it must not revive the document after a lock
  // already cleared it out from under an in-flight write.
  it('does not adopt a write into memory before the vault confirms it', () => {
    const body = functionBody(app(), 'persistShareDoc');
    expect(body, 'persistShareDoc').not.toBeNull();
    const save = body.indexOf('vault.save(');
    // The local is `next` since persistShareDoc took a mutator; the
    // assertion is unchanged — the write must precede the adoption.
    const adopt = body.indexOf('openDoc = next');
    expect(save).toBeGreaterThan(-1);
    expect(adopt).toBeGreaterThan(save);
  });

  it('say() is null-safe, so a stale element reference cannot throw', () => {
    const text = app();
    const match = text.match(/const say = \(id, message\) => \{([\s\S]*?)\n\};/);
    expect(match, 'say() definition').not.toBeNull();
    expect(match[1]).toMatch(/if\s*\([^)]*!==\s*null\)/);
  });

  // Review Focus 2: the card must never say "off" while the document says
  // "on" — if the network step after the local write fails, she must still
  // see that a key exists, or a second press mints and silently discards it.
  it('redraws the card on a failed start, not just on success', () => {
    const body = functionBody(app(), 'startSharing');
    expect(body, 'startSharing').not.toBeNull();
    const catchBlock = body.slice(body.indexOf('} catch'));
    expect(catchBlock).toMatch(/drawShare\(/);
  });

  // §7.5: a partial revoke failure must say sharing is still on, not just
  // "something went wrong" — she is mid-withdrawal and needs to know a retry
  // is required.
  it('tells her plainly when stopping sharing did not fully succeed', () => {
    const body = functionBody(app(), 'stopSharing');
    expect(body, 'stopSharing').not.toBeNull();
    const catchBlock = body.slice(body.indexOf('} catch'));
    expect(catchBlock).toMatch(/still on/i);
  });

  // Important 5 (whole-branch review): without deleting the owner document,
  // revoking every viewer and dropping the key still leaves the ciphertext
  // sitting on Google's servers forever, and a later "Start sharing" mints
  // a second orphan beside it. The delete has to happen before the key is
  // dropped — it is the key (via the identity it unlocked) that lets her
  // authenticate as the uid that owns the document at all.
  it('deletes the vault document before dropping the key, so the ciphertext is not orphaned', () => {
    const body = functionBody(app(), 'stopSharing');
    const del = body.indexOf('deleteVault(');
    const drop = body.indexOf('withoutSharing(');
    expect(del, 'deleteVault(').toBeGreaterThan(-1);
    expect(drop, 'withoutSharing(').toBeGreaterThan(-1);
    expect(del).toBeLessThan(drop);
  });

  // Critical 2: grantViewer must never be handed a label — the field the
  // old implementation sent as a plain stringValue, and the one thing
  // §7.7 and the README both promise Google never sees.
  it('never sends the viewer label to grantViewer', () => {
    const body = functionBody(app(), 'addShareViewer');
    const call = body.match(/grantViewer\(\{[\s\S]*?\}\)/);
    expect(call, 'grantViewer(...)').not.toBeNull();
    expect(call[0]).not.toMatch(/label/);
  });

  // Important 9: a fresh key fails every one of his refreshes with no way
  // for him to tell "revoked" apart from "re-keyed" — the only warning he
  // gets is this confirm, naming what has to happen next.
  it('warns before re-keying that he must be re-paired in person', () => {
    const body = functionBody(app(), 'rekeyShare');
    expect(body, 'rekeyShare').not.toBeNull();
    expect(body).toMatch(/confirm\(/);
    expect(body).toMatch(/re-paired|in person/i);
  });

  // Important 10: schedulePush now awaits a vault write before arming its
  // timer, so a rejection from that write can reach a caller that invokes
  // it bare — the same unhandled-rejection shape Task 5 already fixed
  // elsewhere, here in the one place that fix did not reach.
  it('catches a rejection at every bare invocation of schedulePush or pushShare', () => {
    const text = app();
    expect(text).toMatch(/schedulePush\(\)\.catch\(\(\) => \{\}\);/);
    expect(text).toMatch(/pushShare\(\)\.catch\(\(\) => \{\}\);/);
  });

  // Critical 3: the card must read "not yet sent" from the instant a save
  // schedules a push, not only once the debounce timer actually fires —
  // and a push interrupted by a lock (returnToLock clears the timer; iOS
  // can lock within the 5s debounce window) must get another chance, which
  // only the next paint() can give it.
  it('schedulePush persists a pending result before arming the debounce timer', () => {
    const body = functionBody(app(), 'schedulePush');
    expect(body, 'schedulePush').not.toBeNull();
    const pending = body.indexOf("status: 'pending'");
    const timer = body.indexOf('setTimeout(');
    expect(pending, "status: 'pending'").toBeGreaterThan(-1);
    expect(timer, 'setTimeout(').toBeGreaterThan(pending);
  });

  it('retries an interrupted push on the next unlock', () => {
    const body = functionBody(app(), 'paint');
    expect(body, 'paint').not.toBeNull();
    expect(body).toMatch(/lastPush\.status !== 'ok'/);
    expect(body).toMatch(/schedulePush\(\)/);
  });

  it('builds every share write from the document at write time, not before', () => {
    const body = app();
    // A prebuilt document computed from openDoc before an await is exactly
    // what let a push write revert a settings write that landed first.
    expect(body).not.toMatch(/persistShareDoc\(\s*with[A-Za-z]+\(openDoc/);
    const helper = functionBody(body, 'persistShareDoc');
    expect(helper).toMatch(/pendingSave/);
    expect(helper).toMatch(/mutate\(openDoc\)/);
  });
});

describe('the settings screen', () => {
  it('exists as its own screen', () => {
    expect(html()).toContain('id="settings"');
    expect(app()).toMatch(/'settings'/);
  });

  it('is reachable from home and goes back', () => {
    expect(html()).toContain('id="go-settings"');
    expect(html()).toContain('id="settings-back"');
    expect(app()).toMatch(/go-settings'\)\.addEventListener/);
    expect(app()).toMatch(/settings-back'\)\.addEventListener/);
  });

  it('holds the share card and the exports, which are no longer on home', () => {
    const text = html();
    // Moved, not copied: two copies would mean two sets of controls bound to
    // the same ids, and the handlers would only ever find the first.
    expect((text.match(/id="share"/g) || []).length).toBe(1);
    expect((text.match(/id="export-backup"/g) || []).length).toBe(1);
    const settingsAt = text.indexOf('id="settings"');
    expect(settingsAt).toBeGreaterThan(-1);
    // Containment, not ordering: #settings appears before #app in the file,
    // so "after the settings tag" is also true of everything inside #app.
    // Slice the settings screen out and look inside it.
    const settingsBlock = text.slice(
      text.indexOf('<main id="settings"'),
      text.indexOf('<main', text.indexOf('<main id="settings"') + 5),
    );
    expect(settingsBlock).toContain('id="share"');
    expect(settingsBlock).toContain('id="export-backup"');
  });

  it('has somewhere to put the episode list and form', () => {
    expect(html()).toContain('id="episodes"');
    expect(html()).toContain('id="episode-form-host"');
  });

  it('renders episodes, the form and the backup warning through the tested renderers', () => {
    const body = functionBody(app(), 'drawSettings');
    expect(body, 'drawSettings').not.toBeNull();
    expect(body).toMatch(/renderEpisodes\(/);
    expect(body).toMatch(/renderEpisodeForm\(/);
    expect(body).toMatch(/renderBackupWarning\(/);
  });

  it('clears the settings panes on lock, like every other pane', () => {
    const helper = functionBody(app(), 'returnToLock');
    expect(helper).toMatch(/episodes'\)\.innerHTML = ''/);
    expect(helper).toMatch(/episode-form-host'\)\.innerHTML = ''/);
  });

  it('precaches the new modules, so settings works offline', () => {
    const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
    expect(sw).toContain('src/ui/settings.js');
    expect(sw).toContain('src/episodes-edit.js');
  });

  it('refreshes the staleness warning after a backup, not only on re-entry', () => {
    const body = functionBody(app(), 'exportBackup');
    expect(body, 'exportBackup').not.toBeNull();
    expect(body).toMatch(/markBackup\(/);
    const markAt = body.indexOf('markBackup(');
    const warnAt = body.indexOf('renderBackupWarning(');
    expect(warnAt).toBeGreaterThan(markAt);
  });

  // She asked for this directly: the section must let her put in the date she
  // changed method. It already had Started on / Ended on, but recording a
  // change meant two edits whose dates the overlap rule would reject if given
  // the obvious answer, and the end date went through a typed prompt.
  // Spec §14 names a post-bulk-edit backup prompt as a mitigation, and the
  // re-import is the one bulk edit this screen has. The reminder existed; the
  // prompt did not.
  it('asks for a fresh backup after an import that changed something', () => {
    const body = functionBody(app(), 'importMore');
    // `fresh backup`, not `backup`: this function also refuses an encrypted
    // backup file much earlier, and a bare /backup/i matched that instead.
    expect(body).toMatch(/fresh backup/i);
    // Only when something actually changed — a no-op import must not nag.
    expect(body).toMatch(/Nothing new/);
  });

  it('has a place to record the date she changed method', () => {
    expect(html()).toContain('id="switch-form-host"');
    const body = functionBody(app(), 'drawSettings');
    expect(body).toMatch(/renderSwitchForm\(/);
  });

  it('records a change through the guarded model function, in one write', () => {
    const body = functionBody(app(), 'switchMethodNow');
    expect(body, 'switchMethodNow').not.toBeNull();
    expect(body).toMatch(/switchMethod\(/);
    expect(body).toMatch(/saveSettingsDoc\(/);
    expect(body).toMatch(/switch-error/);
  });

  it('takes the end date from a date input rather than a typed prompt', () => {
    const body = app();
    // window.prompt was the only free-text date entry left in the app.
    expect(functionBody(body, 'endEpisodeAt')).not.toMatch(/window\.prompt/);
    expect(body).toMatch(/renderEndForm\(/);
    expect(functionBody(body, 'saveEndDate')).toMatch(/endEpisode\(/);
  });

  it('saves an episode through the guarded model functions, not by hand', () => {
    const body = app();
    expect(body).toMatch(/addEpisode\(/);
    expect(body).toMatch(/updateEpisode\(/);
    expect(body).toMatch(/endEpisode\(/);
    expect(body).toMatch(/removeEpisode\(/);
    // Never assembling birthControl in the glue: the model owns overlap
    // rejection and the sort order, and a second path around it would not
    // have either.
    expect(body).not.toMatch(/birthControl\.push|birthControl:\s*\[\.\.\./);
  });

  it('re-renders the summary after an episode changes, because predictions moved', () => {
    const body = functionBody(app(), 'saveEpisode');
    expect(body, 'saveEpisode').not.toBeNull();
    // repaintFromSettings wraps paint() so the repaint happens without also
    // navigating away from Settings — see "stays on settings after an
    // episode change" below.
    expect(body).toMatch(/paint\(\)|drawSummary|openSummary =|repaintFromSettings\(/);
  });

  it('tells her what was wrong instead of failing silently', () => {
    const body = functionBody(app(), 'saveEpisode');
    expect(body).toMatch(/episode-error/);
  });

  it('confirms before removing an episode, naming what goes', () => {
    const body = functionBody(app(), 'removeEpisodeAt');
    expect(body, 'removeEpisodeAt').not.toBeNull();
    expect(body).toMatch(/confirm\(/);
  });

  it('guards every settings write against a lock arriving mid-save', () => {
    for (const name of ['saveEpisode', 'saveEndDate', 'switchMethodNow', 'removeEpisodeAt', 'importMore']) {
      const body = functionBody(app(), name);
      expect(body, name).not.toBeNull();
      // The guard that matters is the one AFTER the write resolves. Slicing
      // at the FIRST await made this vacuous for importMore, whose routing
      // loop awaits file.text() and is followed by its own openDoc check:
      // that satisfied the regex on its own, so deleting the post-write
      // guard left the test green. Anchor on the write instead.
      const writeAt = body.lastIndexOf('await saveSettingsDoc(');
      expect(writeAt, name).toBeGreaterThan(-1);
      expect(body.slice(writeAt), name).toMatch(/openDoc === null|ok === false|!ok/);
    }
    // The handlers' check is only half of it: it is satisfied by `ok ===
    // false`, and with saveSettingsDoc's own post-write recheck deleted the
    // helper returns true, so this test stayed green against the failure its
    // name forbids. The recheck itself is pinned here and, in order, in
    // "rechecks the session epoch after the settings write resolves".
    const helper = functionBody(app(), 'saveSettingsDoc');
    expect(helper, 'saveSettingsDoc').not.toBeNull();
    expect(helper).toMatch(/sessionEpoch !== epoch\) return false;/);
  });

  // Review Focus 5: importing a fresh export after months of manual logging
  // must not discard the manual entries.
  it('merges a re-import into what is already there rather than replacing it', () => {
    const body = functionBody(app(), 'importMore');
    expect(body, 'importMore').not.toBeNull();
    // The behaviour itself is covered by tests that execute mergeIntoDocument
    // (tests/merge.test.js); this only pins that importMore goes through it
    // rather than building a replacement document of its own.
    expect(body).toMatch(/mergeIntoDocument\(/);
    expect(body).toMatch(/openDoc/);
  });

  it('has a file input for a re-import', () => {
    expect(html()).toContain('id="settings-import"');
  });

  it('stays on settings after an episode change rather than bouncing home', () => {
    for (const name of ['saveEpisode', 'saveEndDate', 'switchMethodNow', 'removeEpisodeAt', 'importMore']) {
      const body = functionBody(app(), name);
      expect(body, name).toMatch(/repaintFromSettings\(/);
      // paint() ends with screen('app'); calling it directly from a settings
      // handler is what sent her back to the calendar mid-edit.
      expect(body, name).not.toMatch(/await paint\(\)/);
    }
  });

  it('still recomputes the summary an episode change invalidated', () => {
    const body = functionBody(app(), 'repaintFromSettings');
    expect(body, 'repaintFromSettings').not.toBeNull();
    // paint's navigate:false opt-out: the summary is still recomputed, but
    // without ending on the app screen and bouncing back.
    expect(body).toMatch(/await paint\('', \{ navigate: false \}\)/);
    // 'paint(' alone matched the comment at the top of the body, so this
    // ordering assertion could no longer fail. Anchor on the call itself.
    const paintAt = body.indexOf('await paint(');
    const screenAt = body.indexOf("screen('settings')");
    expect(screenAt).toBeGreaterThan(paintAt);
  });

  it('offers a passphrase change, Face ID and erase', () => {
    const text = html();
    expect(text).toContain('id="passphrase-current"');
    expect(text).toContain('id="passphrase-next"');
    expect(text).toContain('id="passphrase-confirm"');
    expect(text).toContain('id="passphrase-change"');
    expect(text).toContain('id="faceid-enroll"');
    expect(text).toContain('id="erase-all"');
  });

  it('checks the current passphrase before re-wrapping', () => {
    const body = functionBody(app(), 'changePassphrase');
    expect(body, 'changePassphrase').not.toBeNull();
    expect(body).toMatch(/verifyPassphrase\(/);
    const verifyAt = body.indexOf('verifyPassphrase(');
    const changeAt = body.indexOf('vault.changePassphrase(');
    expect(verifyAt).toBeGreaterThan(-1);
    expect(changeAt).toBeGreaterThan(verifyAt);
  });

  it('requires the new passphrase twice and checks its length', () => {
    const body = functionBody(app(), 'changePassphrase');
    expect(body).toMatch(/passphrase-confirm/);
    expect(body).toMatch(/length < 8|length >= 8/);
  });

  it('reuses the one Face ID enrolment path rather than a second copy', () => {
    const body = app();
    expect((body.match(/async function offerFaceId/g) || []).length).toBe(1);
    expect(functionBody(body, 'enrollFaceIdNow')).toMatch(/offerFaceId\(/);
  });

  // Review Focus 2: vault.erase() clears local storage only. Erasing while
  // sharing is on would strand the uploaded ciphertext and the viewer grants
  // on Google's servers forever, because the key that manages them is in the
  // vault being destroyed.
  it('stops sharing before erasing, so no ciphertext is orphaned', () => {
    const body = functionBody(app(), 'eraseEverything');
    expect(body, 'eraseEverything').not.toBeNull();
    const stopAt = body.search(/stopSharing\(|revokeViewer\(|deleteVault\(/);
    const eraseAt = body.indexOf('vault.erase(');
    expect(stopAt).toBeGreaterThan(-1);
    expect(eraseAt).toBeGreaterThan(stopAt);
  });

  // Ordering alone is not enough: stopSharing swallows its own failures and
  // asks for its own confirmation, either of which would return normally
  // with sharing still on and let the erase below orphan the ciphertext
  // anyway. The erase path must re-check the document rather than assume.
  it('refuses to erase if the teardown left sharing on', () => {
    const body = functionBody(app(), 'eraseEverything');
    const stopAt = body.indexOf('stopSharing(');
    const eraseAt = body.indexOf('vault.erase(');
    const recheck = body.slice(stopAt, eraseAt);
    expect(recheck).toMatch(/shareState\(openDoc\)\.key !== null/);
    expect(recheck).toMatch(/openDoc === null/);
  });

  // A silent teardown that still swallowed its errors would report success
  // to the erase path; it has to rethrow so the erase is abandoned.
  it('lets a silent teardown failure reach its caller rather than swallowing it', () => {
    const body = functionBody(app(), 'stopSharing');
    const catchBlock = body.slice(body.indexOf('} catch'));
    expect(catchBlock).toMatch(/if \(silent\) throw/);
  });

  it('makes her type the word rather than tapping once', () => {
    const body = functionBody(app(), 'eraseEverything');
    expect(body).toMatch(/prompt\(/);
    expect(body).toMatch(/erase/i);
    // The /erase/i above cannot fail inside a function called
    // eraseEverything, so the rule itself lives in src/restore.js where
    // tests can execute it (see "the erase confirmation" in
    // tests/restore.test.js). This is the line that keeps the screen
    // attached to the tested rule rather than to a copy of it.
    expect(body).toMatch(/eraseConfirmed\(typed\)/);
  });

  // The recheck before the erase can only see the document. It cannot see a
  // push already armed by her last save: PUSH_DEBOUNCE_MS later its putVault
  // would land after the uploaded copy was deleted, recreating it under a uid
  // whose refresh token the erase then destroys. returnToLock clears the
  // timer, but only at the very end, two awaits past the teardown.
  it('disarms a queued push and drains an in-flight save before the teardown', () => {
    const body = functionBody(app(), 'eraseEverything');
    const clearAt = body.indexOf('clearTimeout(pushTimer)');
    const drainAt = body.indexOf('await pendingSave?.catch(');
    const stopAt = body.indexOf('stopSharing(');
    const eraseAt = body.indexOf('vault.erase(');
    expect(clearAt, 'clearTimeout(pushTimer)').toBeGreaterThan(-1);
    expect(drainAt, 'await pendingSave').toBeGreaterThan(-1);
    expect(eraseAt).toBeGreaterThan(clearAt);
    expect(eraseAt).toBeGreaterThan(drainAt);
    // Before the teardown, not merely before the erase: deleteVault runs
    // inside stopSharing, so a push landing after it is the orphan this
    // whole ordering exists to prevent.
    expect(stopAt).toBeGreaterThan(clearAt);
    expect(stopAt).toBeGreaterThan(drainAt);
  });

  // eraseAll deletes the meta first and the blob second, and the first delete
  // takes the wrapped key with it. A failure between them leaves her history
  // already unreadable, which is the one case where "Nothing was erased" is
  // the worst possible thing to put on the screen.
  it('tells her the truth when the erase failed after the key was already gone', () => {
    const body = functionBody(app(), 'eraseEverything');
    const catchBlock = balancedBlockAfter(body, '} catch');
    expect(catchBlock, 'catch block').not.toBeNull();
    // Asked, not assumed: the message is chosen from what the vault reports.
    expect(catchBlock).toMatch(/vault\.status\(\)/);
    expect(catchBlock).toMatch(/=== 'empty'/);
    expect(catchBlock).toMatch(/can no longer be opened/);
    expect(catchBlock).toMatch(/Nothing was erased/);
    // An unreadable vault must not leave the screen believing it has one.
    expect(catchBlock).toMatch(/hasVault = false/);
  });

  it('names what erase destroys, including that a backup is the only way back', () => {
    const body = functionBody(app(), 'eraseEverything');
    expect(body).toMatch(/backup/i);
  });

  // Review Focus 4: both actions sit on a screen an idle lock can replace
  // underneath them, and the vault throws when locked. This used to assert
  // /try\s*{/ and /catch/ over the body, which a comment satisfies: dropping
  // the `return` from changePassphrase's catch — so a failed change cleared
  // the three fields and announced "Changed." — kept the suite green. What
  // matters is not that a catch exists but that it stops.
  it('stops rather than falling through when the vault locks underneath either action', () => {
    for (const name of ['changePassphrase', 'eraseEverything']) {
      const body = functionBody(app(), name);
      expect(body, name).not.toBeNull();
      const catchBlock = balancedBlockAfter(body, '} catch');
      expect(catchBlock, name).not.toBeNull();
      // Comments stripped, so prose about returning cannot stand in for a
      // return — the exact substitution that made the old assertion vacuous.
      const code = catchBlock.replace(/\/\/[^\n]*/g, '');
      expect(code, name).toMatch(/\breturn\b/);
    }
  });

  // Both handlers are read-modify-write on the same meta record, and neither
  // button was disabled while its async work ran. Overlapping runs could lose
  // the biometric wrapping, or leave the OLD passphrase working after the
  // screen said "Changed." — the guard every other async button here has.
  it('refuses a second tap while the first is still running', () => {
    for (const [name, id] of [['changePassphrase', 'passphrase-change'], ['enrollFaceIdNow', 'faceid-enroll']]) {
      const body = functionBody(app(), name);
      expect(body, name).not.toBeNull();
      expect(body, name).toContain(`if (el('${id}').disabled) return;`);
      expect(body, name).toContain(`el('${id}').disabled = true;`);
      // Restored in a finally, or one failure disables the button for good.
      const finallyBlock = balancedBlockAfter(body, '} finally');
      expect(finallyBlock, name).not.toBeNull();
      expect(finallyBlock, name).toContain(`el('${id}').disabled = false;`);
    }
  });

  // True when she has Face ID enrolled, and verified so. But the notice never
  // asked, so a user who never enrolled was promised a biometric fallback she
  // does not have — on the one screen where she has just replaced the only key
  // to her history. The backup half of the sentence is true either way.
  it('only promises Face ID still works when there is a wrapping to say it about', () => {
    const body = functionBody(app(), 'changePassphrase');
    expect(body).toMatch(/readCredentialId\(backend\)/);
    const promise = body.indexOf('Face ID still works');
    expect(promise).toBeGreaterThan(-1);
    expect(body.indexOf('readCredentialId(backend)')).toBeLessThan(promise);
    expect(body).toMatch(/credentialId !== null/);
    // And the other branch still carries the claim that is true regardless.
    expect((body.match(/old passphrase/g) || []).length).toBe(2);
  });

  it('clears a typed passphrase on lock, like every other plaintext input', () => {
    const helper = functionBody(app(), 'returnToLock');
    expect(helper).toMatch(/clear\('passphrase-current'\)/);
    expect(helper).toMatch(/clear\('passphrase-next'\)/);
    expect(helper).toMatch(/clear\('passphrase-confirm'\)/);
  });

  // It holds describeImport output, which is derived from her document, and
  // it was cleared by neither the lock nor drawSettings — so the first visit
  // to Settings after Erase and a fresh setup still described the history
  // that had just been destroyed.
  it('clears the import notice on lock, so no trace of the document survives it', () => {
    const helper = functionBody(app(), 'returnToLock');
    expect(helper).toMatch(/say\('settings-import-notice', ''\)/);
  });
});

describe('the viewer mode', () => {
  it('offers it on the setup screen', () => {
    expect(html()).toContain('id="setup-viewer"');
    expect(html()).toContain('id="viewer-owner-uid"');
    expect(html()).toContain('id="viewer-key"');
  });

  it('has a screen of its own', () => {
    expect(html()).toContain('id="viewer"');
  });

  it('stores his key and identity in his own vault, under his own passphrase', () => {
    const body = functionBody(app(), 'createViewer');
    expect(body, 'createViewer').not.toBeNull();
    expect(body).toMatch(/viewerRecord\(/);
    expect(body).toMatch(/vault\.setup\(/);
  });

  it('shows the fingerprint so he can check it against her screen', () => {
    expect(functionBody(app(), 'createViewer')).toMatch(/fingerprint\(/);
  });

  // Review Focus 5: read-only is not a hidden button.
  it('has no editor and no write path in viewer mode', () => {
    const body = functionBody(app(), 'paintViewer');
    expect(body, 'paintViewer').not.toBeNull();
    expect(body).not.toMatch(/renderEditor|applyDayEdit|openEditor/);
  });

  // She asked for this after using it: a calendar he cannot open is a
  // calendar that answers only "did it start", never "what was that day
  // like". Same renderers as her screen, no editor anywhere near them.
  it('lets him open a day and see its detail', () => {
    const body = functionBody(app(), 'drawViewerDay');
    expect(body, 'drawViewerDay').not.toBeNull();
    expect(body).toMatch(/renderDay\(/);
    expect(body).toMatch(/dayDetail\(/);
  });

  it('builds his day detail from the shared copy, never from her document', () => {
    const body = functionBody(app(), 'drawViewerDay');
    expect(body).toMatch(/viewerShared/);
    expect(body).not.toMatch(/openDoc/);
  });

  it('keeps his day panel read-only', () => {
    const body = functionBody(app(), 'drawViewerDay');
    expect(body).not.toMatch(/renderEditor|applyDayEdit|openEditor/);
    // Not enough on its own: renderDay emits the Edit button itself, so the
    // pane has to ask for it to be left out.
    expect(body).toMatch(/canEdit: false/);
  });

  it('has a pane for his day detail, outside the one refresh replaces', () => {
    expect(html()).toContain('id="viewer-day"');
  });

  it('wires his calendar taps to the day panel', () => {
    // #viewer-calendar, not #viewer: the cells moved there so the month head
    // could sit above them, and a listener left on #viewer would have gone
    // quietly dead.
    expect(app()).toMatch(/viewer-calendar'\)\.addEventListener\('click'/);
  });

  it('clears his day panel when the shared copy goes away', () => {
    // A stale day card under a header that now says "nothing received yet"
    // would be the same lie the cache-clearing exists to prevent.
    const body = functionBody(app(), 'drawViewerDay');
    expect(body).toMatch(/viewerShared === null|viewerDate === null/);
  });

  // She reported this from his phone: when the month turned over, he had no
  // way to look back at the month her period was actually in. His calendar
  // was pinned to monthOf(localToday()) and the arrows, the label and Today
  // are static markup inside #app — her screen. He never had navigation at
  // all; the month boundary is just when that started to matter.
  it('gives him month navigation of his own', () => {
    const text = html();
    expect(text).toContain('id="viewer-prev"');
    expect(text).toContain('id="viewer-next"');
    expect(text).toContain('id="viewer-today"');
    expect(text).toContain('id="viewer-label"');
    expect(app()).toMatch(/viewer-prev'\)\.addEventListener/);
    expect(app()).toMatch(/viewer-next'\)\.addEventListener/);
    expect(app()).toMatch(/viewer-today'\)\.addEventListener/);
  });

  it('draws his calendar from the month he is looking at, not from today', () => {
    const body = functionBody(app(), 'drawViewerCalendar');
    expect(body, 'drawViewerCalendar').not.toBeNull();
    expect(body).toMatch(/viewerMonth/);
    // The defect itself: a hardcoded current month is what left him stuck.
    expect(body).not.toMatch(/month: monthOf\(localToday\(\)\)/);
  });

  it('keeps his paging inside the months her shared copy covers', () => {
    const body = functionBody(app(), 'stepViewerMonth');
    expect(body, 'stepViewerMonth').not.toBeNull();
    expect(body).toMatch(/shiftMonth\(/);
    expect(body).toMatch(/clampMonth\(|monthRange\(/);
  });

  it('lets him get back to today in one tap', () => {
    const body = functionBody(app(), 'viewerToday');
    expect(body, 'viewerToday').not.toBeNull();
    expect(body).toMatch(/localToday\(\)/);
  });

  // The calendar moves out of #viewer into its own element so the month head
  // can sit above it. Both of these pointed at #viewer and would have gone
  // quietly dead.
  it('still finds his calendar cells after the calendar moves', () => {
    expect(html()).toContain('id="viewer-calendar"');
    const tap = app();
    expect(tap).toMatch(/viewer-calendar'\)\.addEventListener\('click'/);
    const marker = functionBody(tap, 'markViewerSelected');
    expect(marker, 'markViewerSelected').not.toBeNull();
    expect(marker).toMatch(/viewer-calendar/);
    expect(marker).not.toMatch(/el\('viewer'\)/);
  });

  // Introduced by the month-navigation fix: moving his grid into a sibling
  // element meant it stopped being covered by #viewer's single innerHTML
  // assignment, so the branch that handles "her copy is gone" no longer
  // cleared it. She revokes his access, he taps Refresh, the header blanks
  // and the error says sharing stopped — and her month grid, period days and
  // all, stays on screen under a frozen month label.
  it('clears his calendar when her shared copy is gone, not just when it is there', () => {
    const body = functionBody(app(), 'paintViewer');
    const start = body.indexOf('if (viewerShared === null) {');
    expect(start, 'the viewerShared === null branch').toBeGreaterThan(-1);

    // Brace-match the whole if/else so the assertion is about structure
    // rather than proximity: a first attempt at this test compared character
    // distances and stayed green when the call was moved back inside the
    // else, which is the exact regression it exists to catch.
    let depth = 0;
    let end = -1;
    for (let at = body.indexOf('{', start); at < body.length; at += 1) {
      if (body[at] === '{') depth += 1;
      if (body[at] === '}') {
        depth -= 1;
        if (depth === 0) {
          const rest = body.slice(at + 1);
          // Step over `} else {` to keep matching the same statement.
          const next = rest.match(/^\s*else\s*\{/);
          if (next === null) { end = at; break; }
          at += next[0].length;
          depth = 1;
        }
      }
    }
    expect(end, 'the end of the if/else').toBeGreaterThan(start);
    const insideBranches = body.slice(start, end);
    const afterBranches = body.slice(end);
    expect(insideBranches).not.toMatch(/drawViewerCalendar\(\)/);
    expect(afterBranches).toMatch(/drawViewerCalendar\(\)/);
  });

  it('clamps the month he comes back to, not only the ones he steps to', () => {
    // A month that was in range can fall out of it when she narrows the
    // scope, and from outside the range both arrows clamp to the same end —
    // so Previous moved him forward by years.
    const body = functionBody(app(), 'paintViewer');
    expect(body).toMatch(/clampMonth\(/);
  });

  it('clears his month panes on lock like every other pane', () => {
    const helper = functionBody(app(), 'returnToLock');
    expect(helper).toMatch(/viewer-calendar'\)\.innerHTML = ''/);
  });

  it('renders her data with the same tested renderers', () => {
    const body = functionBody(app(), 'paintViewer');
    expect(body).toMatch(/renderSummary\(/);
    expect(body).toMatch(/renderViewerHeader\(/);
    // The calendar is drawn by drawViewerCalendar now, so the chain stays
    // closed here rather than ending: paintViewer must still reach it, and
    // it must still be the tested renderer at the other end.
    expect(body).toMatch(/drawViewerCalendar\(\)/);
    expect(functionBody(app(), 'drawViewerCalendar')).toMatch(/renderCalendar\(/);
  });

  it('refreshes on open and on an explicit refresh, since there is no push', () => {
    expect(html()).toContain('id="viewer-refresh"');
    expect(app()).toMatch(/viewer-refresh'\)\.addEventListener/);
  });

  it('tells him when a refresh was refused rather than showing stale data as current', () => {
    const body = functionBody(app(), 'refreshViewer');
    expect(body).toMatch(/catch/);
    expect(body).toMatch(/viewer-error/);
  });

  it('drops her data from his screen when his vault locks', () => {
    expect(functionBody(app(), 'returnToLock')).toMatch(/viewer'\)\.innerHTML = ''/);
  });

  // Fix (post-review): the key is sealed into his vault by vault.setup(), so
  // nothing is left for a plaintext <input> to keep holding — on success or
  // on a failed pairing, which must not leave it sitting there just as long.
  it('clears the sync id and key fields once pairing succeeds, so the key does not sit in plaintext', () => {
    const body = functionBody(app(), 'createViewer');
    const setupIndex = body.indexOf('vault.setup(');
    const clearUidIndex = body.indexOf("clear('viewer-owner-uid');");
    const clearKeyIndex = body.indexOf("clear('viewer-key');");
    expect(setupIndex, 'vault.setup(').toBeGreaterThan(-1);
    expect(clearUidIndex, "clear('viewer-owner-uid');").toBeGreaterThan(setupIndex);
    expect(clearKeyIndex, "clear('viewer-key');").toBeGreaterThan(setupIndex);
  });

  it('clears the same fields on a failed pairing, not just on success', () => {
    const body = functionBody(app(), 'createViewer');
    const catchBody = body.slice(body.search(/\bcatch\b/));
    expect(catchBody).toMatch(/clear\('viewer-owner-uid'\);/);
    expect(catchBody).toMatch(/clear\('viewer-key'\);/);
  });

  // Fix (post-review): every other async button here guards against a
  // second tap while the first is still in flight; viewer-refresh was the
  // one exception, letting two fast taps on a flaky connection interleave.
  it('guards viewer-refresh against a second tap while a fetch is already in flight', () => {
    const body = functionBody(app(), 'paintViewer');
    expect(body, 'paintViewer').not.toBeNull();
    expect(body).toMatch(/if \(el\('viewer-refresh'\)\.disabled\) return;/);
    expect(body).toMatch(/el\('viewer-refresh'\)\.disabled = true;/);
    expect(body).toMatch(/finally\s*\{[\s\S]*el\('viewer-refresh'\)\.disabled = false;[\s\S]*\}/);
  });

  // Important 6: create() already offers Face ID on the owner's device
  // (spec §7.4 step 5, Review Focus 5); createViewer never did, leaving his
  // vault passphrase-only forever.
  it('offers Face ID on his device too, the same as the owner gets', () => {
    expect(functionBody(app(), 'createViewer')).toMatch(/offerFaceId\(\)/);
  });

  // Important 9: rekeyShare strands him with no recovery but setting the
  // vault up a second time (which would cost him his own passphrase for
  // nothing of hers). This control rewrites just the key, in place, under
  // his existing passphrase.
  it('offers a control to re-enter her key without setting the vault up again', () => {
    expect(html()).toContain('id="viewer-rekey-input"');
    expect(html()).toContain('id="viewer-rekey"');
    const body = functionBody(app(), 'rekeyViewer');
    expect(body, 'rekeyViewer').not.toBeNull();
    expect(body).toMatch(/importSyncKey\(/);
    expect(body).toMatch(/vault\.save\(/);
    expect(body).not.toMatch(/vault\.setup\(/); // in place, not a fresh vault
  });

  it('clears a typed replacement key on lock, the same as the first-pairing input', () => {
    expect(functionBody(app(), 'returnToLock')).toMatch(/viewer-rekey-input/);
  });
});
describe('the refusal a stale grant produces', () => {
  // A 403 here almost always means his sync id changed (pairing again mints
  // a new one), not that she revoked him. The message must point at the
  // value that fixes it, which is now on his screen.
  it('tells him to read her his sync id rather than only that it was refused', () => {
    const body = app();
    expect(body).toMatch(/stopped sharing, or the grant was removed/);
    expect(body).toMatch(/read her your sync id/i);
  });
});
// src/ui/app.js has DOM side effects at import time, so every other test in
// this file reads it as TEXT — which means nothing in the suite ever asked
// the JS engine whether it is valid JavaScript. A duplicate `const`
// introduced during a fix round would have shipped green. `node --check`
// parses without executing, which is exactly what is needed here.
describe('every module is valid JavaScript', () => {
  // Walked rather than listed: a directory added later (src/importers was
  // missed by the first version of this test, which named three directories
  // and called itself "every module") must be covered without anyone
  // remembering to come back here.
  const root = fileURLToPath(new URL('..', import.meta.url));
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
  const modules = walk(join(root, 'src'));

  it('parses, including the one no test can import', () => {
    expect(modules.some(f => f.endsWith(`${sep}ui${sep}app.js`))).toBe(true);
    expect(modules.some(f => f.includes(`${sep}importers${sep}`))).toBe(true);
    for (const file of modules) {
      // fileURLToPath, not URL.pathname: a repo checked out under a path
      // with a space would otherwise arrive percent-encoded.
      const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      expect(result.status, `${file}: ${result.stderr}`).toBe(0);
    }
  });
});

// The findings of the final whole-branch review. Each of these pins a
// behaviour that a one-token edit could remove with the rest of the suite
// still green — including the import never parsing its file, and both of his
// month arrows going dead.
describe('the final review findings', () => {
  it('refuses to leave for Settings while a day editor is open', () => {
    // goToToday and the calendar cells both refuse while `editing !== null`.
    // go-settings did not, and Settings clears #day-detail — which takes the
    // form with it while `editing` stays set, after which every date tap
    // writes its refusal into an element that is no longer there and she
    // cannot select any day at all.
    const text = app();
    const match = text.match(/el\('go-settings'\)\.addEventListener\('click', \(\) => \{([\s\S]*?)\n\}\);/);
    expect(match, 'go-settings handler').not.toBeNull();
    const handler = match[1];
    expect(handler).toMatch(/editing !== null/);
    expect(handler).toMatch(/edit-error/);
    // The refusal has to come before the navigation, or the draft is gone
    // either way.
    expect(handler.indexOf('editing !== null')).toBeLessThan(handler.indexOf("screen('settings')"));
  });

  it('classifies each imported file by its content, not its extension', () => {
    const body = functionBody(app(), 'importMore');
    expect(body, 'importMore').not.toBeNull();
    expect(body).toMatch(/classifyRestoreFile\(text\)/);
    // The extension routing is gone: a Clue export named Clue.JSON went to
    // the legacy parser, and her own plaintext export went to the Clue
    // parser, which takes records and not text.
    expect(body).not.toMatch(/endsWith\('\.json'\)/);
    // An encrypted backup is not something to merge into the open document.
    expect(body).toMatch(/'backup'/);
    // And her own plaintext export is read by the document parser.
    expect(body).toMatch(/parseDocument\(documentText\)/);
  });

  it('parses the Clue export before handing it to the importer', () => {
    // M6, and Finding A's own bug: assigning the file's TEXT made
    // parseClueMeasurements spread it into single characters — one "line
    // could not be read" per character on a small file, and a RangeError
    // reported as "Those files could not be read." on a real one.
    const body = functionBody(app(), 'importMore');
    expect(body).toMatch(/JSON\.parse\(text\)/);
    expect(body).toMatch(/Array\.isArray\(parsed\)/);
    expect(body).toMatch(/clueRecords = parsed;/);
    expect(body).toMatch(/clueJson: clueRecords/);
    // Never the raw string again.
    expect(body).not.toMatch(/clueJson = text|clueJson: text/);
  });

  it('leaves her birth control history alone on a re-import and validates before writing', () => {
    const body = functionBody(app(), 'importMore');
    // An export carries every episode as still open and the merge lets the
    // incoming side win a tie on startedOn, so merging produced two open
    // episodes and every prediction followed the method she had ended.
    expect(body).toMatch(/birthControl: openDoc\.birthControl \?\? \[\]/);
    expect(body).toMatch(/validateEpisode\(/);
    // The validated document, not the raw merge, is what gets written.
    expect(body).toMatch(/saveSettingsDoc\(kept,/);
    const validateAt = body.indexOf('validateEpisode(');
    const writeAt = body.indexOf('await saveSettingsDoc(');
    expect(validateAt).toBeGreaterThan(-1);
    expect(writeAt).toBeGreaterThan(validateAt);
    // And she is told, when the file carried episodes at all.
    expect(body).toMatch(/Your birth control history was left as it is/);
  });

  it('describes a conflict in days, without claiming the imported version won', () => {
    const body = functionBody(app(), 'importMore');
    // The wording and the counting rule live in merge.js, where
    // tests/merge.test.js executes them over real conflicts.
    expect(body).toMatch(/describeConflicts\(conflicts\)/);
    expect(body).not.toMatch(/entries differed|the imported version was kept|check your birth control dates/);
  });

  it('refuses a second settings write while one is still in flight', () => {
    // M1, Task 5's C4. Without this guard two writes compute from the same
    // openDoc and the second silently reverts the first.
    const body = functionBody(app(), 'saveSettingsDoc');
    expect(body, 'saveSettingsDoc').not.toBeNull();
    expect(body).toMatch(/if \(saveInFlight\)/);
    expect(body).toMatch(/Still saving/);
    const guardAt = body.indexOf('if (saveInFlight)');
    const claimAt = body.indexOf('saveInFlight = true');
    expect(guardAt).toBeGreaterThan(-1);
    expect(claimAt).toBeGreaterThan(guardAt);
    // The guard refuses rather than falling through to the write.
    expect(body.slice(guardAt, claimAt)).toMatch(/return false;/);
  });

  it('rechecks the session epoch after the settings write resolves', () => {
    // M2. A lock arriving mid-write must not revive the document afterwards:
    // without the recheck, openDoc is adopted and a push is scheduled for a
    // vault that has just been locked, and the helper reports success.
    const body = functionBody(app(), 'saveSettingsDoc');
    expect(body).toMatch(/sessionEpoch !== epoch\) return false;/);
    const epochAt = body.indexOf('const epoch = sessionEpoch');
    const awaitAt = body.indexOf('await writePromise');
    const recheckAt = body.indexOf('sessionEpoch !== epoch');
    const adoptAt = body.indexOf('openDoc = next');
    expect(epochAt).toBeGreaterThan(-1);
    expect(awaitAt).toBeGreaterThan(epochAt);
    expect(recheckAt).toBeGreaterThan(awaitAt);
    expect(adoptAt).toBeGreaterThan(recheckAt);
  });

  it('waits for an in-flight write before computing a share write', () => {
    // M3, Task 5's NEW-1. The old assertion only required the identifier
    // `pendingSave` to appear, which the assignment two lines down satisfies.
    const helper = functionBody(app(), 'persistShareDoc');
    expect(helper, 'persistShareDoc').not.toBeNull();
    expect(helper).toMatch(/await pendingSave\?\.catch\(/);
    const waitAt = helper.indexOf('await pendingSave?.catch(');
    const mutateAt = helper.indexOf('mutate(openDoc)');
    expect(waitAt).toBeGreaterThan(-1);
    expect(mutateAt).toBeGreaterThan(waitAt);
  });

  it('steps his month by the delta he asked for', () => {
    // M7, and the reported bug 0344803 exists to fix: with the delta
    // ignored, both of his arrows do nothing and he is stuck on this month.
    const body = functionBody(app(), 'stepViewerMonth');
    expect(body, 'stepViewerMonth').not.toBeNull();
    expect(body).toMatch(/shiftMonth\(viewerMonth, delta\)/);
    expect(body).not.toMatch(/shiftMonth\(viewerMonth, 0\)/);
  });

  it('seeds his month from today only when he has none, never on a refresh', () => {
    // M10: an unconditional reset yanks him back to this month every time he
    // taps Refresh, which is the guarantee the comment above it states.
    const body = functionBody(app(), 'paintViewer');
    expect(body, 'paintViewer').not.toBeNull();
    expect(body).toMatch(/if \(viewerMonth === null\) viewerMonth = monthOf\(localToday\(\)\);/);
    // No bare `viewerMonth = monthOf(localToday());` statement of its own.
    expect(body).not.toMatch(/\n\s+viewerMonth = monthOf\(localToday\(\)\);/);
    // Still re-clamped every paint — a month in range can fall out of it
    // when she narrows the scope.
    expect(body).toMatch(/viewerMonth = clampMonth\(viewerMonth, monthRange\(doc, localToday\(\)\)\)/);
  });

  it('keeps the no-upload note to the downloads, and warns beside the import', () => {
    // Finding E: every settings write ends in schedulePush(), so the import
    // input sends a fresh encrypted copy when sharing is on — and it sat
    // under "Nothing is uploaded."
    const text = html();
    expect(text).not.toContain('Nothing is uploaded');
    expect(text).toMatch(/These downloads are produced on this device and are not\s+uploaded anywhere\./);
    const importAt = text.indexOf('id="settings-import"');
    const warnAt = text.indexOf('Importing changes your log');
    expect(warnAt).toBeGreaterThan(-1);
    expect(importAt).toBeGreaterThan(-1);
    // The warning is next to the control it describes, inside the same card.
    expect(Math.abs(importAt - warnAt)).toBeLessThan(400);
    expect(text).toMatch(/updated encrypted copy to your partner/);
  });
});
// `node --check` parses src/ui/app.js but cannot see an identifier that is
// used and never imported — that is a runtime ReferenceError, and because
// every other test here reads this file as TEXT, nothing caught it. One
// slipped in during a fix round: describeMerge was called and not imported,
// which would have thrown the moment she pressed Import.
// Spec §10.2 lists a sync status line as an item on the summary card. Moving
// the share card into Settings took the only sync status the home screen had
// two taps away, so a push that never landed became invisible from the screen
// she opens first — and she would believe her partner has data he does not.
describe('the home screen says whether her partner has her data', () => {
  it('has a place for it on the summary card', () => {
    expect(html()).toContain('id="home-sync"');
    const appHtml = html();
    const appStart = appHtml.indexOf('<main id="app"');
    const appEnd = appHtml.indexOf('<main', appStart + 5);
    const home = appHtml.slice(appStart, appEnd === -1 ? undefined : appEnd);
    expect(home, 'home-sync must be on the home screen').toContain('id="home-sync"');
  });

  it('fills it from the same tested describePush the share card uses', () => {
    const text = app();
    // Chain, not location: paint delegates to the helper, and the helper is
    // what must reach the tested renderer. Both repaint sites call it.
    expect(functionBody(text, 'paint')).toMatch(/drawHomeSync\(\)/);
    expect(functionBody(text, 'saveDay')).toMatch(/drawHomeSync\(\)/);
    const helper = functionBody(text, 'drawHomeSync');
    expect(helper, 'drawHomeSync').not.toBeNull();
    expect(helper).toMatch(/home-sync/);
    expect(helper).toMatch(/describePush\(/);
  });

  it('says nothing at all when sharing is off', () => {
    // The line must not appear for someone not sharing: an empty status is
    // noise on the one card she takes to a doctor.
    const helper = functionBody(app(), 'drawHomeSync');
    expect(helper).toMatch(/key === null/);
    expect(helper).toMatch(/shareState\(/);
  });
});

describe('app.js imports everything it calls', () => {
  const moduleFor = (spec) => {
    const rel = spec.replace(/^\.\//, 'ui/').replace(/^\.\.\//, '');
    return readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
  };

  it('names every helper it uses from its own modules', () => {
    const text = app();
    const imports = [...text.matchAll(/import\s*\{([^}]+)\}\s*from\s*'(\.[^']+)'/g)];
    expect(imports.length).toBeGreaterThan(5);

    const imported = new Set();
    const specs = [];
    for (const [, list, spec] of imports) {
      specs.push(spec);
      for (const name of list.split(',').map(part => part.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
        imported.add(name);
      }
    }

    // Anything app.js declares itself is fine, imported or not.
    const declared = new Set(
      [...text.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1])
        .concat([...text.matchAll(/(?:^|\n)\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1])),
    );

    const missing = [];
    for (const spec of specs) {
      for (const [, name] of moduleFor(spec).matchAll(/export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)/g)) {
        if (imported.has(name) || declared.has(name)) continue;
        // Called, or referenced as a value, somewhere in app.js.
        if (new RegExp(`\\b${name}\\s*\\(`).test(text)) missing.push(`${name} (from ${spec})`);
      }
    }
    expect(missing, 'used in app.js but not imported').toEqual([]);
  });
});
