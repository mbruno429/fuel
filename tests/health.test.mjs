// Run with:  npm test   (or: node --test)
//
// Activity from Apple Health, passed in by an iPhone Shortcut: reading what it
// sends, your usual Move calories, and what a day's activity adds to its target.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ACTIVITY_MAX_BONUS,
  activityBonus,
  addDays,
  cleanActivity,
  readActivityText,
  usualActive,
  weekBudgets,
} from '../js/core.js';

const TODAY = '2026-11-30';

/** n days of activity ending the day before `end`, all at `active`. */
function history(end, n, active) {
  const out = {};
  for (let i = 1; i <= n; i += 1) out[addDays(end, -i)] = { active, steps: 8000 };
  return out;
}

test('what the Shortcut sends is read, units, commas and all', () => {
  assert.deepEqual(readActivityText('d=2026-11-30&active=612.4 kcal&steps=9,876&exercise=34 min', TODAY), {
    date: '2026-11-30',
    activity: { active: 612, steps: 9876, exercise: 34 },
  });
  // A whole Fuel link works too, and no date means today.
  assert.deepEqual(readActivityText('https://mbruno429.github.io/fuel/#/health?active=500&steps=7000', TODAY), {
    date: TODAY,
    activity: { active: 500, steps: 7000 },
  });
  assert.deepEqual(readActivityText('#/health?d=2026-11-29&exercise=45', TODAY).activity, { exercise: 45 });
  // Yesterday is fine; a future day is not.
  assert.equal(readActivityText('d=2026-11-29&active=500', TODAY).date, '2026-11-29');
  assert.equal(readActivityText('d=2026-12-01&active=500', TODAY), null);
  // Not activity at all, or numbers that make no sense.
  for (const junk of ['', 'hello', 'Buy milk', 'd=2026-11-30', 'active=abc', 'active=-50', 'active=99999', 'd=nope&active=500', null, 42]) {
    assert.equal(readActivityText(junk, TODAY), null, String(junk));
  }
  // One good number among bad ones is kept.
  assert.deepEqual(readActivityText('active=600&steps=-4&exercise=lots', TODAY).activity, { active: 600 });
});

test('a day\'s activity is checked field by field', () => {
  assert.deepEqual(cleanActivity({ active: 612.6, steps: '9876', exercise: 30, extra: 1 }), { active: 613, steps: 9876, exercise: 30 });
  assert.equal(cleanActivity({ active: 6000 }), null);
  assert.equal(cleanActivity({}), null);
  assert.equal(cleanActivity(null), null);
  assert.deepEqual(cleanActivity({ active: 0 }), { active: 0 }, 'a day with no Move calories is still a day');
});

test('your usual: the profile average if set, otherwise the middle of the last two weeks once there are 7 days', () => {
  assert.equal(usualActive({}, TODAY), null);
  assert.equal(usualActive(history(TODAY, 6, 500), TODAY), null, 'six days is not enough');
  assert.deepEqual(usualActive(history(TODAY, 7, 500), TODAY), { kcal: 500, from: 'days', days: 7 });
  assert.deepEqual(usualActive(history(TODAY, 3, 500), TODAY, 650), { kcal: 650, from: 'settings', days: 0 });
  // The middle value, so one huge day does not move it.
  const days = { ...history(TODAY, 7, 500), [addDays(TODAY, -3)]: { active: 2000 } };
  assert.equal(usualActive(days, TODAY).kcal, 500);
  // An even count takes the halfway point of the middle two.
  const even = { ...history(TODAY, 4, 400), ...Object.fromEntries([5, 6, 7, 8].map((i) => [addDays(TODAY, -i), { active: 600 }])) };
  assert.equal(usualActive(even, TODAY).kcal, 500);
  // The day itself and days older than two weeks do not count; days without Move calories are skipped.
  const old = { ...history(addDays(TODAY, -14), 10, 900), [TODAY]: { active: 900 }, [addDays(TODAY, -1)]: { steps: 5000 } };
  assert.equal(usualActive(old, TODAY), null);
});

test('half of a busier day\'s extra Move calories is added, in tens, up to the limit', () => {
  const base = history(TODAY, 10, 500);
  assert.deepEqual(activityBonus({}, TODAY), { bonus: 0, active: null, usual: null });
  assert.equal(activityBonus({ ...base, [TODAY]: { active: 500 } }, TODAY).bonus, 0, 'a usual day adds nothing');
  assert.equal(activityBonus({ ...base, [TODAY]: { active: 300 } }, TODAY).bonus, 0, 'a quiet day takes nothing away');
  assert.equal(activityBonus({ ...base, [TODAY]: { active: 900 } }, TODAY).bonus, 200);
  assert.equal(activityBonus({ ...base, [TODAY]: { active: 919 } }, TODAY).bonus, 200, 'rounded down to tens');
  assert.equal(activityBonus({ ...base, [TODAY]: { active: 3000 } }, TODAY).bonus, ACTIVITY_MAX_BONUS);
  // Until the usual is known, nothing is added.
  assert.deepEqual(activityBonus({ [TODAY]: { active: 900 } }, TODAY), { bonus: 0, active: 900, usual: null });
  // With the profile average, it is known from day one.
  assert.equal(activityBonus({ [TODAY]: { active: 900 } }, TODAY, 600).bonus, 150);
  // Steps alone add nothing.
  assert.equal(activityBonus({ ...base, [TODAY]: { steps: 20000 } }, TODAY).bonus, 0);
});

test('a busier day raises that day\'s budget in the week, and only that day', () => {
  const activity = { ...history('2026-11-30', 10, 500), '2026-12-02': { active: 900 } };
  const budgets = weekBudgets('2026-11-30', (date) => 1800 + activityBonus(activity, date).bonus);
  assert.deepEqual(budgets.days.map((d) => d.budget), [1800, 1800, 2000, 1800, 1800, 1800, 1800]);
  // Eating that extra on the busy day is not counted as over.
  const after = weekBudgets('2026-11-30', (date) => 1800 + activityBonus(activity, date).bonus, { today: '2026-12-03', eaten: { '2026-12-02': 2000 } });
  assert.equal(after.pastNet, 0);
  assert.equal(after.cut, 0);
});

test('activity is saved, checked on the way in, kept to the newest days, and part of a backup', async () => {
  const memory = new Map();
  globalThis.localStorage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  };
  const { normalizeState, store } = await import(`../js/store.js?health=${Date.now()}`);
  assert.deepEqual(normalizeState({}).activity, {});
  const raw = { activity: { '2026-11-30': { active: 600, at: 'x' }, '2026-11-31': { active: 1 }, '2026-13-45': { active: 1 }, nope: { active: 1 }, '2026-11-29': { active: -1 } } };
  assert.deepEqual(normalizeState(raw).activity, { '2026-11-30': { active: 600, at: 'x' } });
  const many = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [addDays(TODAY, -i), { active: 500 }]));
  const kept = Object.keys(normalizeState({ activity: many }).activity);
  assert.equal(kept.length, 120);
  assert.ok(kept.includes(TODAY) && !kept.includes(addDays(TODAY, -120)), 'the newest are kept');

  assert.equal(store.setActivity(TODAY, { active: 'nope' }), false);
  assert.equal(store.setActivity('bad', { active: 500 }), false);
  assert.equal(store.setActivity('2026-02-30', { active: 500 }), false);
  assert.equal(store.setActivity(TODAY, { active: 612, steps: 9876 }), true);
  assert.deepEqual({ ...store.state.activity[TODAY], at: undefined }, { active: 612, steps: 9876, at: undefined });
  assert.ok(store.state.activity[TODAY].at);
  // Running the Shortcut again later replaces the day.
  store.setActivity(TODAY, { active: 700 });
  assert.equal(store.state.activity[TODAY].active, 700);
  assert.equal(store.state.activity[TODAY].steps, undefined);
  const backup = store.exportJSON();
  store.clearActivity();
  assert.deepEqual(store.state.activity, {});
  assert.ok(store.importJSON(backup));
  assert.equal(store.state.activity[TODAY].active, 700);
  store.reset();
});
