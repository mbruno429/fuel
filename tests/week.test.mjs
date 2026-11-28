// Run with:  npm test   (or: node --test)
//
// Shakes counted into the plan, what you ask for in one week (meals you want,
// meals to leave out, meals eaten out), and evening a week out.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  KCAL_FLOOR,
  MAX_SHIFT,
  addDays,
  buildRemindersICS,
  cleanWeek,
  fitsLikes,
  isShake,
  mondayOf,
  outMeal,
  MAX_LIKED_REPEATS,
  placeWant,
  planForDate,
  proteinsOf,
  planVersion,
  remindersSignature,
  setPlanContext,
  shakeIn,
  shakesPerDay,
  theShake,
  vegetablesOf,
  weekBudgets,
  weekPlan,
  weekSignatures,
  weekWishes,
} from '../js/core.js';
import { shakeCounts } from '../js/grocery.js';
import { BASE_MEALS, applyMealChanges, mealById, mealsForSlot } from '../js/meals.js';

const MON = '2026-11-30'; // a Monday of week B: tuna sandwich, teriyaki; Tuesday has tacos
const NEXT = '2026-12-07';
const day = (n) => addDays(MON, n);

/** Run a test body with shakes and week plans in force, and always clear them again. */
function withPlan(context, fn) {
  setPlanContext(context);
  try {
    return fn();
  } finally {
    setPlanContext();
    applyMealChanges();
  }
}

const slotOf = (plan, slot) => plan.slots.find((s) => s.slot === slot);
const shakeSlots = (plan) => plan.slots.filter((s) => shakeIn(s.meal)).map((s) => s.slot);

test('the built-in shakes are label numbers, and can be set from your own label', () => {
  const shakes = BASE_MEALS.filter((meal) => meal.slot === 'shake');
  assert.equal(shakes.length, 2);
  for (const shake of shakes) {
    assert.ok(shake.numbersOnly && shake.items.length === 0);
    assert.ok(shake.kcal >= 160 && shake.kcal <= 180, 'the Equate and SlimFast shakes that were asked for');
    assert.ok(shake.protein >= 20);
  }
  try {
    applyMealChanges({ edits: { 'k-protein': { name: 'My shake', facts: { kcal: 165, protein: 32, carbs: 4, fat: 2, fiber: 0 } } } });
    const mine = mealById('k-protein');
    assert.deepEqual([mine.name, mine.kcal, mine.protein, mine.carbs, mine.fat, mine.origin], ['My shake', 165, 32, 4, 2, 'changed']);
    assert.ok(mine.numbersOnly && isShake(mine));
    // Numbers that make no sense leave the built-in ones in place and say so.
    const { problems } = applyMealChanges({ edits: { 'k-protein': { facts: { kcal: -5 } } } });
    assert.equal(mealById('k-protein').kcal, 160);
    assert.equal(problems.length, 1);
  } finally {
    applyMealChanges();
  }
});

test('with no shakes and nothing asked for, the plan is the menu as before', () => {
  assert.equal(shakesPerDay(), 0);
  const plan = planForDate(MON, 1800);
  assert.deepEqual(plan.slots.map((s) => s.slot), ['breakfast', 'lunch', 'snack', 'dinner']);
  assert.deepEqual(shakeSlots(plan), []);
  assert.equal(plan.shakes, 0);
  assert.deepEqual(plan.slots.map((s) => s.kind), ['menu', 'menu', 'snack', 'menu']);
  // Shakes can be set without being switched on.
  withPlan({ shakes: { perDay: 0, id: 'k-meal' } }, () => {
    assert.deepEqual(planForDate(MON, 1800), plan);
  });
});

test('the first shake replaces the snack, the second breakfast, the third lunch; dinner stays a meal', () => {
  const expected = { 1: ['snack'], 2: ['breakfast', 'snack'], 3: ['breakfast', 'lunch', 'snack'] };
  for (const perDay of [1, 2, 3]) {
    withPlan({ shakes: { perDay, id: 'k-protein' } }, () => {
      assert.equal(shakesPerDay(), perDay);
      for (let i = 0; i < 14; i += 1) {
        const plan = planForDate(day(i), 1800);
        assert.deepEqual(shakeSlots(plan), expected[perDay], `${perDay} a day, day ${i}`);
        assert.equal(plan.shakes, perDay);
        assert.ok(!isShake(slotOf(plan, 'dinner').meal));
      }
    });
  }
  // More than three is held at three, and nonsense is none.
  withPlan({ shakes: { perDay: 9, id: 'k-protein' } }, () => assert.equal(shakesPerDay(), 3));
  withPlan({ shakes: { perDay: 2.5, id: 'k-protein' } }, () => assert.equal(shakesPerDay(), 0));
});

test('the chosen shake is the one used, and an unknown choice falls back to the first', () => {
  withPlan({ shakes: { perDay: 2, id: 'k-meal' } }, () => {
    assert.equal(theShake().id, 'k-meal');
    assert.equal(slotOf(planForDate(MON, 1800), 'breakfast').meal.id, 'k-meal');
  });
  // Until one is chosen, it is the SlimFast chocolate shake.
  withPlan({ shakes: { perDay: 2, id: null } }, () => assert.equal(theShake().id, 'k-meal'));
  withPlan({ shakes: { perDay: 2, id: 'b-oats' } }, () => assert.equal(theShake().id, 'k-meal'));
  withPlan({ shakes: { perDay: 2, id: 'gone' } }, () => assert.equal(theShake().id, 'k-meal'));
});

test('a day with shakes still comes to its target: food fills what the shakes leave', () => {
  for (const perDay of [2, 3]) {
    withPlan({ shakes: { perDay, id: 'k-protein' } }, () => {
      for (const target of [1500, 1650, 1800, 2000, 2200]) {
        for (let i = 0; i < 14; i += 1) {
          const plan = planForDate(day(i), target);
          assert.ok(plan.kcal >= target - 95 && plan.kcal <= target + 55, `${perDay} shakes at ${target}, day ${i}: ${plan.kcal}`);
          assert.ok(plan.kcal >= KCAL_FLOOR - 55, 'never far under the floor');
          assert.equal(plan.kcal, plan.slots.reduce((sum, s) => sum + (s.meal ? s.meal.kcal : 0), 0));
        }
      }
    });
  }
});

test('the food beside a shake is never another whey shake, and no snack comes up twice in a day', () => {
  withPlan({ shakes: { perDay: 3, id: 'k-protein' } }, () => {
    for (const target of [1800, 2200, 2600]) {
      for (let i = 0; i < 14; i += 1) {
        const plan = planForDate(day(i), target);
        const foods = plan.slots.flatMap((s) => {
          if (!s.meal) return [];
          if (s.meal.parts) return [s.meal.parts[1]];
          return s.slot === 'morningSnack' || s.slot === 'snack' ? (isShake(s.meal) ? [] : [s.meal]) : [];
        });
        for (const food of foods) assert.ok(!food.items.some(([name]) => name === 'whey'), `${food.id} is a whey shake`);
        assert.equal(new Set(foods.map((food) => food.id)).size, foods.length);
      }
    }
  });
});

test('a shake with food is one meal: the numbers add up and the food is what gets bought', () => {
  withPlan({ shakes: { perDay: 3, id: 'k-protein' } }, () => {
    const plan = planForDate(MON, 1800);
    const lunch = slotOf(plan, 'lunch').meal;
    assert.ok(lunch.parts, 'at 1,800 kcal three shakes leave room for food at lunch');
    const [shake, food] = lunch.parts;
    assert.equal(shake.id, 'k-protein');
    assert.equal(lunch.id, `k-protein+${food.id}`);
    assert.equal(lunch.name, `${shake.name} + ${food.name}`);
    for (const key of ['kcal', 'protein', 'carbs', 'fat', 'fiber']) assert.equal(lunch[key], shake[key] + food[key]);
    assert.equal(lunch.items, food.items);
    assert.equal(shakeIn(lunch), shake);
    assert.equal(shakeIn(food), null);
    // A morning snack comes before food beside a shake.
    assert.ok(slotOf(plan, 'morningSnack').meal && !slotOf(plan, 'breakfast').meal.parts);
    assert.deepEqual(shakeCounts(plan.slots.filter((s) => s.meal)), [{ name: 'Protein shake (Equate)', count: 3 }]);
  });
});

test('a swap can put a shake in for one meal, or a meal in for a shake', () => {
  // A shake at lunch on a day with none: the rest of the day is sized around it.
  const swapped = planForDate(MON, 1800, { lunch: 'k-meal' });
  assert.equal(shakeIn(slotOf(swapped, 'lunch').meal).id, 'k-meal');
  assert.ok(slotOf(swapped, 'lunch').swapped);
  assert.ok(Math.abs(swapped.kcal - 1800) <= 60);
  assert.equal(planForDate(MON, 1800, { snack: 'k-protein' }).slots.filter((s) => shakeIn(s.meal)).length, 1);
  // A dinner is not a lunch, with or without shakes.
  assert.equal(slotOf(planForDate(MON, 1800, { lunch: 'd-tacos' }), 'lunch').meal.id, 'l-tuna');

  withPlan({ shakes: { perDay: 2, id: 'k-protein' } }, () => {
    const real = planForDate(MON, 1800, { breakfast: 'b-oats' });
    assert.equal(slotOf(real, 'breakfast').meal.id, 'b-oats');
    assert.ok(slotOf(real, 'breakfast').swapped);
    assert.deepEqual(shakeSlots(real), ['snack']);
    assert.ok(Math.abs(real.kcal - 1800) <= 60);
    // Skipping the snack shake leaves the slot empty and says it was changed.
    const none = planForDate(MON, 1800, { snack: 'none' });
    assert.equal(slotOf(none, 'snack').meal, null);
    assert.ok(slotOf(none, 'snack').swapped);
    // A food snack in its place is kept, and the rest of the day is sized around it.
    const food = planForDate(MON, 1800, { snack: 's-eggs' });
    assert.equal(slotOf(food, 'snack').meal.id, 's-eggs');
    assert.ok(Math.abs(food.kcal - 1800) <= 60);
    // Skipping the morning snack keeps its row, so it can be put back.
    const noMorning = planForDate(MON, 1800, { morningSnack: 'none' });
    assert.equal(slotOf(noMorning, 'morningSnack').meal, null);
    assert.equal(slotOf(noMorning, 'morningSnack').swapped, true);
    assert.ok(Math.abs(noMorning.kcal - 1800) <= 60, 'the food moves to go with a shake instead');
  });
});

test('a week\'s wishes are checked on the way in', () => {
  assert.equal(cleanWeek(null), null);
  assert.equal(cleanWeek({}), null);
  assert.equal(cleanWeek({ shakes: [null, null, null, null, null, null, null], want: [], skip: [], out: [] }), null);
  assert.equal(cleanWeek({ shakes: [1, 2, 3] }), null, 'seven days or nothing');
  const week = cleanWeek({
    shakes: [0, 3, 4, -1, 'two', null, 2],
    want: [{ id: 'd-tacos', day: 1 }, { id: 'd-tacos', day: 1 }, { id: 'd-cod', day: 7 }, { id: 5, day: 0 }, null],
    skip: ['l-wrap', 'l-wrap', 9],
    out: [{ day: 4, slot: 'dinner', kcal: 1299.6 }, { day: 4, slot: 'dinner', kcal: 900 }, { day: 2, slot: 'snack', kcal: 500 }, { day: 2, slot: 'lunch', kcal: 150 }, { day: 2, slot: 'lunch', kcal: 3001 }],
  });
  assert.deepEqual(week, {
    shakes: [0, 3, null, null, null, null, 2],
    want: [{ id: 'd-tacos', day: 1 }],
    skip: ['l-wrap'],
    out: [{ day: 4, slot: 'dinner', kcal: 1300 }],
  });
  // Weeks are kept by their Monday; anything else is dropped.
  withPlan({ weeks: { [MON]: week, '2026-12-01': week, nonsense: week, [NEXT]: {} } }, () => {
    assert.deepEqual(weekWishes(MON), week);
    assert.equal(weekWishes('2026-12-01'), null);
    assert.equal(weekWishes(NEXT), null);
  });
  assert.equal(mondayOf('2026-12-06'), MON);
  assert.equal(mondayOf(MON), MON);
});

test('a meal eaten out is an estimate with a guess at the protein', () => {
  const out = outMeal('dinner', 1300.4);
  assert.deepEqual([out.name, out.kcal, out.protein, out.numbersOnly, out.out, out.items.length], ['Eating out', 1300, 50, true, true, 0]);
  assert.equal(shakeIn(out), null);
});

test('a meal you want goes on its day, a meal out wins over it, and neither is turned into a shake', () => {
  const wishes = {
    want: [{ id: 'd-salmon', day: 0 }, { id: 'b-burrito', day: 2 }, { id: 'd-cod', day: 4 }],
    out: [{ day: 4, slot: 'dinner', kcal: 1300 }, { day: 3, slot: 'breakfast', kcal: 700 }],
  };
  withPlan({ shakes: { perDay: 2, id: 'k-protein' }, weeks: { [MON]: wishes } }, () => {
    const week = weekPlan(MON);
    assert.ok(week.planned);
    assert.deepEqual([week.days[0].cells.dinner.kind, week.days[0].cells.dinner.meal.id], ['want', 'd-salmon']);
    assert.equal(slotOf(planForDate(day(0), 1800), 'dinner').meal.id, 'd-salmon');
    // Wednesday's breakfast is the burrito, so the second shake moves to lunch.
    const wed = planForDate(day(2), 1800);
    assert.equal(slotOf(wed, 'breakfast').meal.id, 'b-burrito');
    assert.deepEqual(shakeSlots(wed), ['lunch', 'snack']);
    assert.equal(week.days[2].shakes, 2);
    // Thursday's breakfast is out, and so is Friday's dinner, whatever was wanted there.
    const thu = planForDate(day(3), 1800);
    assert.ok(slotOf(thu, 'breakfast').meal.out);
    assert.deepEqual(shakeSlots(thu), ['lunch', 'snack']);
    const fri = planForDate(day(4), 1800);
    assert.deepEqual([slotOf(fri, 'dinner').meal.out, slotOf(fri, 'dinner').meal.kcal, slotOf(fri, 'dinner').kind], [true, 1300, 'out']);
    // The week before and the week after are untouched.
    assert.ok(!weekPlan(NEXT).planned);
    assert.equal(slotOf(planForDate(day(7), 1800), 'dinner').kind, 'menu');
    // base = true is the menu and the usual shakes, without the week's wishes.
    assert.equal(slotOf(planForDate(day(0), 1800, {}, undefined, { base: true }), 'dinner').meal.id, 'd-teriyaki');
    assert.deepEqual(shakeSlots(planForDate(day(2), 1800, {}, undefined, { base: true })), ['breakfast', 'snack']);
  });
  // With three shakes and lunch eaten out, there are only two places left for a shake.
  withPlan({ shakes: { perDay: 3, id: 'k-protein' }, weeks: { [MON]: { out: [{ day: 0, slot: 'lunch', kcal: 800 }] } } }, () => {
    assert.equal(weekPlan(MON).days[0].shakes, 2);
    assert.deepEqual(shakeSlots(planForDate(MON, 1800)), ['breakfast', 'snack']);
  });
});

test('shakes can differ by day within a week', () => {
  withPlan({ shakes: { perDay: 2, id: 'k-protein' }, weeks: { [MON]: { shakes: [null, 3, 0, 1, null, null, null] } } }, () => {
    assert.deepEqual(weekPlan(MON).days.map((d) => d.shakes), [2, 3, 0, 1, 2, 2, 2]);
    assert.deepEqual(shakeSlots(planForDate(day(2), 1800)), []);
    assert.deepEqual(shakeSlots(planForDate(day(3), 1800)), ['snack']);
    assert.deepEqual(weekPlan(MON, { base: true }).days.map((d) => d.shakes), [2, 2, 2, 2, 2, 2, 2]);
  });
});

test('a meal left out is replaced by one of the same kind that is used least that week', () => {
  // Week B lunches: tuna, quinoa, chili, taco salad, greek, bowl, wrap. Dinners include tacos on Tuesday.
  withPlan({ weeks: { [MON]: { skip: ['l-tuna', 'd-tacos'] } } }, () => {
    const { days } = weekPlan(MON);
    const monday = days[0].cells.lunch;
    assert.equal(monday.kind, 'instead');
    assert.equal(monday.instead.id, 'l-tuna');
    assert.notEqual(monday.meal.id, 'l-tuna');
    assert.equal(monday.meal.slot, 'lunch');
    const tuesday = days[1].cells.dinner;
    assert.deepEqual([tuesday.kind, tuesday.instead.id, tuesday.meal.slot], ['instead', 'd-tacos', 'dinner']);
    // 13 dinners, 7 nights: the stand-in is one that is not on the menu that week at all.
    const others = days.filter((d, i) => i !== 1).map((d) => d.cells.dinner.meal.id);
    assert.ok(!others.includes(tuesday.meal.id));
    assert.ok(!days.some((d) => ['l-tuna', 'd-tacos'].includes(d.cells.lunch.meal.id) || d.cells.dinner.meal.id === 'd-tacos'));
    // The same wishes always give the same week.
    setPlanContext({ weeks: { [MON]: { skip: ['l-tuna', 'd-tacos'] } } });
    assert.deepEqual(weekPlan(MON).days.map((d) => d.cells.dinner.meal.id), days.map((d) => d.cells.dinner.meal.id));
  });
  // Every lunch left out: there is nothing to put in its place, so the menu's stays.
  withPlan({ weeks: { [MON]: { skip: mealsForSlot('lunch').map((meal) => meal.id) } } }, () => {
    assert.deepEqual(weekPlan(MON).days[0].cells.lunch, weekPlan(MON, { base: true }).days[0].cells.lunch);
  });
});

test('placing a wanted meal: where the menu has it, else the first free day, a meal before a shake', () => {
  assert.equal(placeWant(MON, 'd-tacos', 0), 1, 'tacos are already on Tuesday');
  assert.equal(placeWant(MON, 'd-tacos', 2), 2, 'unless Tuesday is behind us');
  assert.equal(placeWant(MON, 'd-salmon', 0), 0);
  assert.equal(placeWant(MON, 'd-salmon', 5), 5);
  assert.equal(placeWant(MON, 's-eggs', 0), null, 'snacks are picked to fit, not placed');
  assert.equal(placeWant(MON, 'nope', 0), null);
  withPlan({ weeks: { [MON]: { want: [{ id: 'd-salmon', day: 0 }], out: [{ day: 1, slot: 'dinner', kcal: 900 }] } } }, () => {
    assert.equal(placeWant(MON, 'd-cod', 0), 2, 'Wednesday already has cod');
    assert.equal(placeWant(MON, 'd-steak', 0), 2, 'Monday is taken and Tuesday is out');
    assert.equal(placeWant(MON, 'l-chili', 0), 2);
    assert.equal(placeWant(MON, 'l-wrap', 0), 6, 'the wrap is on Sunday');
  });
  // A day with something already asked for comes after a day with nothing.
  withPlan({ weeks: { [MON]: { want: [{ id: 'l-chili', day: 0 }] } } }, () => {
    assert.equal(placeWant(MON, 'd-salmon', 0), 1);
  });
  // Every dinner taken: no room.
  const full = { want: mealsForSlot('dinner').slice(0, 7).map((meal, i) => ({ id: meal.id, day: i })) };
  withPlan({ weeks: { [MON]: full } }, () => assert.equal(placeWant(MON, 'd-fajitas', 0), null));
  // With a shake at every breakfast but Saturday's, a wanted breakfast goes to Saturday.
  withPlan({ shakes: { perDay: 2, id: 'k-protein' }, weeks: { [MON]: { shakes: [null, null, null, null, null, 1, null] } } }, () => {
    assert.equal(placeWant(MON, 'b-oats', 0), 5);
    assert.equal(placeWant(MON, 'b-oats', 6), 6, 'or takes a shake\'s place when no meal is left');
  });
});

test('meals are known by their protein and vegetables', () => {
  assert.deepEqual(proteinsOf(mealById('d-salmon')), ['fish']);
  assert.deepEqual(proteinsOf(mealById('d-beefbroc')), ['beef']);
  assert.deepEqual(proteinsOf(mealById('l-wrap')), ['turkey']);
  assert.deepEqual(vegetablesOf(mealById('l-quinoa')).sort(), ['broccoli', 'peppers', 'zucchini']);
  assert.deepEqual(vegetablesOf(mealById('l-chili')).sort(), ['onions', 'peppers', 'tomatoes'], 'canned and fresh tomatoes are one pick');
  assert.ok(fitsLikes(mealById('d-salmon'), { proteins: ['fish'], veg: [] }));
  assert.ok(!fitsLikes(mealById('d-salmon'), { proteins: ['beef'], veg: [] }));
  assert.ok(!fitsLikes(mealById('d-salmon'), { proteins: ['fish'], veg: ['asparagus'] }));
  assert.ok(fitsLikes(mealById('d-cod'), { proteins: [], veg: ['asparagus'] }));
  assert.ok(fitsLikes(mealById('d-cod'), null));
  // Every lunch and dinner has one of the proteins you can pick.
  for (const slot of ['lunch', 'dinner']) for (const meal of mealsForSlot(slot)) assert.equal(proteinsOf(meal).length, 1, meal.id);
});

test('picks are checked on the way in', () => {
  assert.deepEqual(cleanWeek({ likes: { proteins: ['fish', 'fish', 'tofu', 3], veg: ['broccoli', 'kale'] } }).likes, { proteins: ['fish'], veg: ['broccoli'] });
  assert.equal(cleanWeek({ likes: { proteins: [], veg: [] } }), null, 'nothing picked is nothing asked for');
  assert.equal(cleanWeek({ likes: 'fish' }), null);
});

const dinners = (week) => week.days.map((d) => d.cells.dinner.meal.id);
const lunches = (week) => week.days.map((d) => d.cells.lunch.meal.id);
const uses = (ids) => ids.reduce((m, id) => m.set(id, (m.get(id) || 0) + 1), new Map());

test('the proteins you pick fill the week, a meal at most twice, never the same two days running', () => {
  for (const proteins of [['fish'], ['beef'], ['chicken'], ['fish', 'beef'], ['chicken', 'fish', 'beef'], ['turkey']]) {
    for (const monday of [MON, NEXT]) {
      withPlan({ weeks: { [monday]: { likes: { proteins, veg: [] } } } }, () => {
        const week = weekPlan(monday);
        const base = weekPlan(monday, { base: true });
        week.days.forEach((day, d) => {
          for (const slot of ['lunch', 'dinner']) {
            const cell = day.cells[slot];
            const before = base.days[d].cells[slot].meal;
            if (cell.kind === 'pick') {
              assert.ok(fitsLikes(cell.meal, { proteins, veg: [] }), `${monday} ${d} ${slot}: ${cell.meal.id} is not ${proteins}`);
              assert.equal(cell.instead.id, before.id);
              assert.notEqual(cell.meal.id, before.id);
            } else {
              assert.equal(cell.meal.id, before.id, 'anything not picked is the menu');
            }
          }
          assert.deepEqual(day.cells.breakfast, base.days[d].cells.breakfast, 'breakfasts stay');
        });
        // Picked meals: at most twice, and not two days running when the menu did not already do that.
        for (const slot of ['lunch', 'dinner']) {
          const cells = week.days.map((d) => d.cells[slot]);
          const ids = cells.map((c) => c.meal.id);
          cells.forEach((cell, d) => {
            if (cell.kind !== 'pick') return;
            assert.ok(uses(ids).get(cell.meal.id) <= MAX_LIKED_REPEATS, `${cell.meal.id} more than twice`);
          });
          assert.ok(Math.max(...uses(ids).values()) <= MAX_LIKED_REPEATS, `${proteins} ${slot}: a meal more than twice in ${ids}`);
          const runs = ids.filter((id, i) => i > 0 && id === ids[i - 1] && (cells[i].kind === 'pick' || cells[i - 1].kind === 'pick')).length;
          assert.ok(runs <= 1, `${proteins} ${slot}: ${ids}`);
        }
        // Every dinner fits when there are enough fitting dinners to go round.
        const fitting = mealsForSlot('dinner').filter((meal) => fitsLikes(meal, { proteins, veg: [] })).length;
        const fits = week.days.filter((d) => fitsLikes(d.cells.dinner.meal, { proteins, veg: [] })).length;
        assert.ok(fits >= Math.min(7, fitting * MAX_LIKED_REPEATS) - 0, `${proteins}: ${fits} of 7 dinners fit with ${fitting} to choose from`);
      });
    }
  }
});

test('fish only: two salmon and two cod nights, tuna at most twice at lunch, and the rest as planned', () => {
  withPlan({ weeks: { [MON]: { likes: { proteins: ['fish'], veg: [] } } } }, () => {
    const week = weekPlan(MON);
    const d = uses(dinners(week));
    assert.equal(d.get('d-salmon'), 2);
    assert.equal(d.get('d-cod'), 2);
    assert.ok(uses(lunches(week)).get('l-tuna') <= 2);
    // No dinner two nights running.
    dinners(week).forEach((id, i, all) => assert.ok(i === 0 || id !== all[i - 1], `${id} two nights running: ${all}`));
  });
});

test('with vegetables picked, a menu meal kept late in the week still counts toward twice', () => {
  for (const monday of [MON, NEXT]) {
    withPlan({ weeks: { [monday]: { likes: { proteins: ['beef'], veg: ['broccoli'] } } } }, () => {
      assert.ok(Math.max(...uses(dinners(weekPlan(monday))).values()) <= MAX_LIKED_REPEATS, dinners(weekPlan(monday)).join(' '));
    });
  }
});

test('vegetables decide among the meals of your protein, and only vegetables can be picked too', () => {
  withPlan({ weeks: { [MON]: { likes: { proteins: ['beef'], veg: ['broccoli'] } } } }, () => {
    const d = dinners(weekPlan(MON));
    assert.equal(uses(d).get('d-beefbroc'), 2, 'beef and broccoli first, but only twice');
    assert.ok(d.filter((id) => ['d-burger', 'd-steak', 'd-beefbroc'].includes(id)).length >= 6, 'then the other beef dinners');
    assert.deepEqual(lunches(weekPlan(MON)), lunches(weekPlan(MON, { base: true })), 'no lunch has beef, so lunches stay');
  });
  withPlan({ weeks: { [MON]: { likes: { proteins: [], veg: ['asparagus'] } } } }, () => {
    const week = weekPlan(MON);
    assert.equal(uses(dinners(week)).get('d-cod'), 2, 'the one dinner with asparagus, twice');
    // Dinners without asparagus stay as the menu has them: no other dinner is better.
    week.days.forEach((day, i) => {
      if (day.cells.dinner.meal.id !== 'd-cod') assert.equal(day.cells.dinner.meal.id, weekPlan(MON, { base: true }).days[i].cells.dinner.meal.id);
    });
  });
});

test('picks leave meals you asked for, meals out, shakes and left-out meals alone', () => {
  const wishes = {
    likes: { proteins: ['fish'], veg: [] },
    want: [{ id: 'd-tacos', day: 1 }],
    out: [{ day: 4, slot: 'dinner', kcal: 1300 }],
    skip: ['d-salmon'],
  };
  withPlan({ shakes: { perDay: 3, id: 'k-meal' }, weeks: { [MON]: wishes } }, () => {
    const week = weekPlan(MON);
    assert.equal(week.days[1].cells.dinner.meal.id, 'd-tacos');
    assert.equal(week.days[4].cells.dinner.kind, 'out');
    assert.ok(!dinners(week).includes('d-salmon'), 'salmon is left out, so cod is the only fish dinner');
    assert.equal(uses(dinners(week)).get('d-cod'), 2);
    assert.ok(week.days.every((d) => d.cells.lunch.kind === 'shake'), 'three shakes a day: lunch is a shake, not tuna');
  });
});

test('picks share the week among the proteins, keep what you asked for, and leave breakfast alone', () => {
  for (const monday of [MON, NEXT]) {
    withPlan({ weeks: { [monday]: { likes: { proteins: ['chicken', 'fish', 'beef'], veg: [] } } } }, () => {
      const counts = { chicken: 0, fish: 0, beef: 0 };
      for (const id of dinners(weekPlan(monday))) counts[proteinsOf(mealById(id))[0]] += 1;
      assert.ok(Object.values(counts).every((n) => n >= 2), `${monday}: ${JSON.stringify(counts)}`);
    });
    withPlan({ weeks: { [monday]: { likes: { proteins: ['fish'], veg: [] }, want: [{ id: 'd-tacos', day: 2 }] } } }, () => {
      assert.equal(weekPlan(monday).days[2].cells.dinner.meal.id, 'd-tacos', 'a turkey dinner you asked for stays');
    });
    withPlan({ weeks: { [monday]: { likes: { proteins: [], veg: ['peppers', 'greens', 'tomatoes'] } } } }, () => {
      const week = weekPlan(monday);
      const base = weekPlan(monday, { base: true });
      week.days.forEach((day, i) => assert.equal(day.cells.breakfast.meal.id, base.days[i].cells.breakfast.meal.id));
    });
  }
});

test('picks change the week\'s reminders and are part of the week plan', () => {
  const before = weekSignatures({ kcalTarget: 1800, today: MON })[MON];
  withPlan({ weeks: { [MON]: { likes: { proteins: ['fish'], veg: [] } } } }, () => {
    assert.notEqual(weekSignatures({ kcalTarget: 1800, today: MON })[MON], before);
    assert.ok(weekPlan(MON).planned);
    assert.equal(planForDate(MON, 1800).slots.find((s) => s.slot === 'dinner').kind, 'pick');
  });
});

test('a week with nothing over is left alone', () => {
  const budgets = weekBudgets(MON, () => 1800);
  assert.deepEqual(budgets.days.map((d) => [d.budget, d.delta, d.over]), Array(7).fill([1800, 0, 0]));
  assert.deepEqual([budgets.cut, budgets.plannedOver, budgets.uncovered, budgets.logged], [0, 0, 0, 0]);
  assert.equal(budgets.days[0].date, MON);
});

test('a meal out that runs over comes off the other days, a little each', () => {
  withPlan({ shakes: { perDay: 2, id: 'k-protein' }, weeks: { [MON]: { out: [{ day: 4, slot: 'dinner', kcal: 1300 }] } } }, () => {
    const budgets = weekBudgets(MON, () => 1800);
    const friday = budgets.days[4];
    assert.equal(friday.fixed, 160 + 160 + mealById('l-greek').kcal + 1300, 'two shakes, the lunch and the dinner out');
    assert.ok(friday.over > 300 && friday.over === friday.fixed - 1800);
    assert.equal(friday.budget, friday.fixed);
    assert.equal(friday.delta, 0);
    const others = budgets.days.filter((d, i) => i !== 4);
    assert.ok(others.every((d) => d.delta < 0 && d.delta >= -MAX_SHIFT && d.delta % 10 === 0));
    assert.ok(Math.max(...others.map((d) => d.delta)) - Math.min(...others.map((d) => d.delta)) <= 10, 'shared evenly');
    const made = -others.reduce((sum, d) => sum + d.delta, 0);
    assert.equal(made, Math.floor(friday.over / 10) * 10);
    assert.equal(budgets.uncovered, 0);
    assert.equal(budgets.plannedOver, friday.over);
    // The week as planned comes to about seven usual days.
    const total = budgets.days.reduce((sum, d) => sum + planForDate(d.date, d.budget).kcal, 0);
    assert.ok(Math.abs(total - 7 * 1800) <= 250, `week total ${total}`);
    // Friday has no room for a snack, the other days only a smaller one.
    assert.equal(slotOf(planForDate(friday.date, friday.budget), 'morningSnack'), undefined);
  });
});

test('no day is lowered under the floor, or by more than the limit', () => {
  withPlan({ weeks: { [MON]: { out: [{ day: 4, slot: 'dinner', kcal: 3000 }, { day: 5, slot: 'dinner', kcal: 3000 }] } } }, () => {
    const budgets = weekBudgets(MON, () => 1800);
    const open = budgets.days.filter((d) => d.over === 0);
    assert.equal(open.length, 5);
    assert.ok(open.every((d) => d.delta === -MAX_SHIFT));
    assert.ok(budgets.uncovered > 0);
    assert.equal(Math.floor(budgets.cut / 10) * 10 - budgets.uncovered, 5 * MAX_SHIFT);
    // At 1,600 a day there are at most 100 kcal above the floor to give, and less
    // on a day whose three meals alone come to more than the floor.
    const tight = weekBudgets(MON, () => 1600);
    const left = tight.days.filter((d) => d.over === 0);
    assert.ok(left.every((d) => d.delta < 0 && d.budget >= KCAL_FLOOR && d.budget >= Math.floor(d.fixed / 10) * 10));
    assert.ok(left.some((d) => d.budget === KCAL_FLOOR));
    // At the floor nothing is taken at all, and meals a little past it are not a day that runs over.
    const floor = weekBudgets(MON, () => KCAL_FLOOR);
    assert.ok(floor.days.every((d) => d.delta === 0 && d.budget >= KCAL_FLOOR));
    assert.equal(floor.days.filter((d) => d.over > 0).length, 2);
    assert.deepEqual([weekBudgets(NEXT, () => KCAL_FLOOR).plannedOver, weekBudgets(NEXT, () => KCAL_FLOOR).cut], [0, 0]);
  });
});

test('days already eaten over come off the days left; days under never add to them', () => {
  const thursday = day(3);
  // Monday 300 over and Tuesday 100 over, Wednesday not logged.
  const over = weekBudgets(MON, () => 1800, { today: thursday, eaten: { [day(0)]: 2100, [day(1)]: 1900 } });
  assert.deepEqual([over.pastNet, over.logged, over.cut], [400, 2, 400]);
  assert.deepEqual(over.days.map((d) => d.delta), [0, 0, 0, -100, -100, -100, -100]);
  assert.deepEqual(over.days.map((d) => d.past), [true, true, true, false, false, false, false]);
  assert.equal(over.days[0].budget, 1800, 'a day behind us keeps its own target');
  // Under on the days so far: nothing is added back.
  const under = weekBudgets(MON, () => 1800, { today: thursday, eaten: { [day(0)]: 1500, [day(1)]: 1700 } });
  assert.deepEqual([under.pastNet, under.cut], [-400, 0]);
  assert.ok(under.days.every((d) => d.delta === 0 && d.budget === 1800));
  // A day over and a day under by the same amount cancel.
  const even = weekBudgets(MON, () => 1800, { today: thursday, eaten: { [day(0)]: 2000, [day(1)]: 1600 } });
  assert.equal(even.cut, 0);
  // Food logged today or later is not counted yet.
  const today = weekBudgets(MON, () => 1800, { today: thursday, eaten: { [thursday]: 5000, [day(5)]: 5000 } });
  assert.deepEqual([today.logged, today.cut], [0, 0]);
  // A big overshoot is held to the limit a day, and the rest is reported.
  const big = weekBudgets(MON, () => 1800, { today: day(5), eaten: { [day(0)]: 3000 } });
  assert.deepEqual(big.days.slice(5).map((d) => d.delta), [-MAX_SHIFT, -MAX_SHIFT]);
  assert.equal(big.uncovered, 1200 - 2 * MAX_SHIFT);
});

test('calories saved up early in the week pay for the meal out', () => {
  withPlan({ weeks: { [MON]: { out: [{ day: 4, slot: 'dinner', kcal: 1300 }] } } }, () => {
    const ahead = weekBudgets(MON, () => 1800);
    const over = ahead.days[4].over;
    assert.ok(over > 0);
    // By Friday, Monday to Thursday were eaten 400 under in all: more than the dinner runs over.
    const eaten = Object.fromEntries([0, 1, 2, 3].map((i) => [day(i), 1700]));
    const friday = weekBudgets(MON, () => 1800, { today: day(4), eaten });
    assert.equal(friday.pastNet, -400);
    assert.equal(friday.cut, Math.max(0, over - 400));
    // A heavier dinner swapped in on a day is counted the same way as one planned.
    const swapped = weekBudgets(NEXT, () => 1500, { swaps: { [NEXT]: { dinner: 'd-tacos' } } });
    assert.equal(swapped.days[0].fixed, planForDate(NEXT, 0, { dinner: 'd-tacos' }).kcal);
  });
});

test('reminders: a week with wishes gets its own events, and the repeating ones start after it', () => {
  const from = '2026-11-28'; // the Saturday before
  const plain = buildRemindersICS({ fromDate: from, untilDate: '2027-03-27', kcalTarget: 1800, stamp: new Date(0) });
  const wishes = { want: [{ id: 'd-salmon', day: 0 }], out: [{ day: 4, slot: 'dinner', kcal: 1300 }] };
  withPlan({ weeks: { [MON]: wishes } }, () => {
    const ics = buildRemindersICS({ fromDate: from, untilDate: '2027-03-27', kcalTarget: 1800, stamp: new Date(0) });
    const events = ics.text.replace(/\r\n /g, '').split('BEGIN:VEVENT').slice(1);
    assert.equal(events.length, ics.events);
    const single = events.filter((e) => !e.includes('RRULE'));
    const repeating = events.filter((e) => e.includes('RRULE'));
    const startOf = (e) => /DTSTART:(\d{8})T/.exec(e)[1];
    // Every day of the planned week has single events, and no repeating event starts in it.
    assert.deepEqual([...new Set(single.map(startOf))].sort(), [0, 1, 2, 3, 4, 5, 6].map((i) => day(i).replace(/-/g, '')));
    assert.ok(repeating.every((e) => startOf(e) < '20261130' || startOf(e) > '20261206'));
    assert.equal(repeating.length, plain.events, 'the menu still repeats, from after that week');
    assert.ok(repeating.some((e) => startOf(e) === '20261214'), 'Monday of that menu week next comes two weeks later');
    assert.ok(repeating.some((e) => startOf(e) === '20261128'), 'today is not in the planned week');
    assert.ok(single.some((e) => e.includes('SUMMARY:Dinner: Baked salmon') && startOf(e) === '20261130'));
    assert.ok(single.some((e) => e.includes('SUMMARY:Dinner: Eating out') && startOf(e) === '20261204' && e.includes('A meal out')));
    assert.ok(!repeating.some((e) => e.includes('Eating out')));
    assert.equal(new Set(events.map((e) => /UID:(\S+)/.exec(e)[1])).size, events.length, 'every event has its own id');
    // The file is public: it never states a target.
    assert.ok(!ics.text.includes('1800') && !ics.text.includes('1,800'));
    // Asked to leave the week plans out, it is the plain file.
    assert.equal(buildRemindersICS({ fromDate: from, untilDate: '2027-03-27', kcalTarget: 1800, stamp: new Date(0), weeks: false }).text, plain.text);
    // From the middle of the planned week, only the days left get single events.
    const mid = buildRemindersICS({ fromDate: day(3), untilDate: '2027-03-27', kcalTarget: 1800, stamp: new Date(0) });
    const starts = mid.text.split('\r\n').filter((line) => line.startsWith('DTSTART:')).map((line) => line.slice(8, 16));
    assert.equal(Math.min(...starts.map(Number)), Number(day(3).replace(/-/g, '')));
  });
  // A shake in a reminder names the shake, and a shake with food lists both.
  withPlan({ shakes: { perDay: 3, id: 'k-protein' } }, () => {
    const text = buildRemindersICS({ fromDate: from, untilDate: '2027-03-27', kcalTarget: 1800, stamp: new Date(0) }).text.replace(/\r\n /g, '');
    assert.ok(text.includes('SUMMARY:Breakfast: Protein shake'));
    assert.ok(/SUMMARY:Lunch: Protein shake \(Equate\) \+ /.test(text));
    assert.ok(text.includes('- Protein shake (Equate)\\n- '));
    assert.notEqual(text, plain.text.replace(/\r\n /g, ''));
  });
});

test('the reminders know when a week\'s wishes changed, and only then', () => {
  const sign = (today) => weekSignatures({ kcalTarget: 1800, today });
  assert.deepEqual(sign('2026-11-28'), { '2026-11-23': '0', [MON]: '0' });
  const base = remindersSignature({ kcalTarget: 1800, untilDate: '2027-03-27' });
  const before = planVersion();
  withPlan({ weeks: { [MON]: { want: [{ id: 'd-salmon', day: 0 }] } } }, () => {
    assert.notEqual(planVersion(), before);
    const marks = sign('2026-11-28');
    assert.equal(marks['2026-11-23'], '0');
    assert.match(marks[MON], /^[0-9a-f]{8}$/);
    // The same all week, whichever day it is worked out on.
    assert.equal(sign(MON)[MON], marks[MON]);
    assert.equal(sign(day(6))[MON], marks[MON]);
    assert.deepEqual(Object.keys(sign(day(6))), [MON, NEXT]);
    // The repeating reminders do not change with a week's wishes.
    assert.equal(remindersSignature({ kcalTarget: 1800, untilDate: '2027-03-27' }), base);
    setPlanContext({ weeks: { [MON]: { want: [{ id: 'd-salmon', day: 1 }] } } });
    assert.notEqual(sign(MON)[MON], marks[MON]);
  });
  // Not even with wishes for the very week the fingerprint is worked out on.
  withPlan({ weeks: { '2026-01-05': { want: [{ id: 'd-salmon', day: 0 }] } } }, () => {
    assert.equal(remindersSignature({ kcalTarget: 1800, untilDate: '2027-03-27' }), base);
  });
  // Shakes every day change the repeating reminders themselves.
  withPlan({ shakes: { perDay: 2, id: 'k-protein' } }, () => {
    assert.notEqual(remindersSignature({ kcalTarget: 1800, untilDate: '2027-03-27' }), base);
    assert.deepEqual(sign(MON), { [MON]: '0', [NEXT]: '0' });
  });
  assert.equal(remindersSignature({ kcalTarget: 1800, untilDate: '2027-03-27' }), base);
});

test('shakes and week plans are saved, checked on the way in, and cleaned up when a meal is deleted', async () => {
  const memory = new Map();
  globalThis.localStorage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  };
  const { normalizeState, store } = await import(`../js/store.js?week=${Date.now()}`);

  const fresh = normalizeState({});
  assert.deepEqual(fresh.custom.shakes, { perDay: 0, id: null });
  assert.deepEqual(fresh.custom.weeks, {});

  const junk = normalizeState({
    custom: {
      shakes: { perDay: 7, id: 'b-oats' },
      weeks: {
        [MON]: { want: [{ id: 'd-tacos', day: 1 }, { id: 'my-ghost', day: 2 }], skip: ['l-wrap', 'gone'], out: [{ day: 4, slot: 'dinner', kcal: 900 }] },
        '2026-12-01': { skip: ['l-wrap'] },
        [NEXT]: { want: [{ id: 'my-ghost', day: 0 }] },
      },
    },
    reminders: { published: { at: '2026-11-27T08:00:00.000Z', signature: 'abc-2027-03-25', weeks: { [MON]: 'e593857b', '2026-12-01': 'x', [NEXT]: 5 } } },
  });
  assert.deepEqual(junk.custom.shakes, { perDay: 0, id: null }, 'seven a day is not a setting, and oats are not a shake');
  assert.deepEqual(junk.custom.weeks, { [MON]: { shakes: null, want: [{ id: 'd-tacos', day: 1 }], skip: ['l-wrap'], out: [{ day: 4, slot: 'dinner', kcal: 900 }] } });
  assert.deepEqual(junk.reminders.published.weeks, { [MON]: 'e593857b' });
  assert.deepEqual(normalizeState({ reminders: { published: { at: 'x', signature: 'y' } } }).reminders.published.weeks, {});
  // Only the twelve newest weeks are kept.
  const many = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [addDays(MON, 7 * i), { skip: ['l-wrap'] }]));
  assert.deepEqual(Object.keys(normalizeState({ custom: { weeks: many } }).custom.weeks).sort(), Object.keys(many).sort().slice(3));

  store.setShakes({ perDay: 2 });
  store.setShakes({ id: 'k-meal' });
  assert.deepEqual(store.state.custom.shakes, { perDay: 2, id: 'k-meal' });
  store.setShakes({ perDay: 4 });
  assert.equal(store.state.custom.shakes.perDay, 0, 'out of range goes back to none');
  store.setShakes({ perDay: 3 });

  // A shake of your own can be the shake, and a meal of your own can be wanted.
  const shake = store.addMeal({ slot: 'shake', name: 'Vanilla RTD', facts: { kcal: 160, protein: 30 } });
  const dinner = store.addMeal({ slot: 'dinner', name: 'Brisket', facts: { kcal: 700, protein: 50 } });
  assert.deepEqual([shake, dinner], ['my-vanilla-rtd', 'my-brisket']);
  store.setShakes({ id: shake });
  store.setWeek(MON, { want: [{ id: dinner, day: 5 }, { id: 'd-cod', day: 2 }], skip: [dinner], shakes: [null, 3, null, null, null, null, null] });
  assert.deepEqual(store.state.custom.weeks[MON].want, [{ id: dinner, day: 5 }, { id: 'd-cod', day: 2 }]);
  assert.ok(memory.get('fuel:v1').includes('"weeks"'));
  // A backup carries them and restores them.
  const backup = store.exportJSON();
  store.deleteMeal(dinner);
  assert.deepEqual(store.state.custom.weeks[MON], { shakes: [null, 3, null, null, null, null, null], want: [{ id: 'd-cod', day: 2 }], skip: [], out: [] });
  store.deleteMeal(shake);
  assert.deepEqual(store.state.custom.shakes, { perDay: 3, id: null });
  assert.ok(store.importJSON(backup));
  assert.equal(store.state.custom.shakes.id, shake);
  assert.equal(store.state.custom.weeks[MON].want.length, 2);
  // Clearing a week, and a week with nothing left in it, both remove it.
  store.setWeek(MON, null);
  assert.deepEqual(store.state.custom.weeks, {});
  store.setWeek(NEXT, { want: [], skip: [], out: [], shakes: null });
  assert.deepEqual(store.state.custom.weeks, {});
  // A built-in shake's label numbers are saved as a change, and can be put back.
  assert.equal(store.saveMeal('k-protein', { name: 'Protein shake (Equate)', facts: { kcal: 165, protein: 32, carbs: 4, fat: 2, fiber: 0 } }), 'k-protein');
  assert.deepEqual(store.state.custom.meals.edits['k-protein'].facts, { kcal: 165, protein: 32, carbs: 4, fat: 2, fiber: 0 });
  store.resetMeal('k-protein');
  assert.deepEqual(store.state.custom.meals.edits, {});
  store.reset();
});
