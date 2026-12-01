// Pure logic: dates, calorie targets, the daily plan, weight pace, and the
// calendar file. No DOM and no storage in here, so it runs the same in the
// browser, in Node (tools/) and in tests.

import { CONFIG } from './config.js';
import { PROTEINS, VEGETABLES } from './foods.js';
import { MAIN_SLOTS, MEALS, ROTATION, SHAKE_SLOT, ingredientText, mealById, mealsForSlot, mealsVersion } from './meals.js';

// ---------------------------------------------------------------- dates
// Dates are 'YYYY-MM-DD' strings in the user's local calendar. Arithmetic is
// done on whole-day numbers so daylight-saving changes cannot shift a day.

const DAY_MS = 86400000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDate(str) {
  const m = DATE_RE.exec(String(str));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

export function dayNumber(str) {
  const m = DATE_RE.exec(String(str));
  if (!m) throw new Error(`Not a date: ${str}`);
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

export function dateFromDayNumber(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

export function todayStr(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(str, n) {
  return dateFromDayNumber(dayNumber(str) + n);
}

/** Days from a to b (positive when b is later). */
export function diffDays(a, b) {
  return dayNumber(b) - dayNumber(a);
}

/** Monday = 0 ... Sunday = 6. */
export function weekdayIndex(str) {
  return (((dayNumber(str) + 3) % 7) + 7) % 7;
}

/** Position in the two-week rotation, 0-13. Mondays are 0 and 7. */
export function rotationIndex(str) {
  const n = dayNumber(str);
  const week = Math.floor((n - 4) / 7); // day 4 (1970-01-05) was a Monday
  const parity = ((week % 2) + 2) % 2;
  return parity * 7 + weekdayIndex(str);
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAYS_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'Wed, Nov 25' (or 'Wednesday, Nov 25' with long = true). */
export function formatDay(str, { long = false, year = false } = {}) {
  const [y, m, d] = str.split('-').map(Number);
  const names = long ? WEEKDAYS_LONG : WEEKDAYS;
  return `${names[weekdayIndex(str)]}, ${MONTHS[m - 1]} ${d}${year ? `, ${y}` : ''}`;
}

export function monthName(monthIndex) {
  return MONTHS[monthIndex];
}

/** '07:30' -> '7:30 AM' */
export function formatTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h < 12 ? 'AM' : 'PM';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function minutesOfDay(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function formatNumber(n) {
  return Math.round(n).toLocaleString('en-US');
}

export function roundTo(n, step) {
  return Math.round(n / step) * step;
}

// ---------------------------------------------------------------- targets

export const KCAL_FLOOR = 1500; // never plan below this
export const MAX_DEFICIT = 1100; // kcal a day, a little over 2 lb a week
export const KCAL_PER_LB = 3500;
const DEFAULT_ACTIVITY_FACTOR = 1.55; // "moderately active" when no watch average is given
const PROTEIN_G_PER_GOAL_LB = 0.726; // 1.6 g per kg of goal weight

/**
 * Work out the daily calorie and protein targets.
 * input: { bmr, weight, goalWeight, targetDate, activeKcal? }
 */
export function computeTargets(input, today) {
  const bmr = Number(input.bmr);
  const weight = Number(input.weight);
  const goal = Number(input.goalWeight);
  const active = Number(input.activeKcal) > 0 ? Number(input.activeKcal) : 0;
  const daysLeft = Math.max(1, diffDays(today, input.targetDate));
  const toLose = Math.max(0, weight - goal);
  const requiredDeficit = (toLose * KCAL_PER_LB) / daysLeft;
  const deficit = Math.min(requiredDeficit, MAX_DEFICIT);

  // Daily burn = resting (BMR) + activity + digesting food (about 10% of intake).
  // With a watch average we add those up. Without one we assume a moderately
  // active day, BMR x 1.55, which already includes all three.
  const rawKcal = active ? (bmr + active - deficit) / 0.9 : bmr * DEFAULT_ACTIVITY_FACTOR - deficit;
  const kcal = Math.max(KCAL_FLOOR, roundTo(rawKcal, 50));
  const burn = active ? bmr + active + 0.1 * kcal : bmr * DEFAULT_ACTIVITY_FACTOR;
  const actualDeficit = Math.max(0, burn - kcal);

  let limitedBy = null;
  if (roundTo(rawKcal, 50) < KCAL_FLOOR) limitedBy = 'floor';
  else if (requiredDeficit > MAX_DEFICIT) limitedBy = 'pace';

  return {
    kcal,
    protein: roundTo(goal * PROTEIN_G_PER_GOAL_LB, 5),
    burn: Math.round(burn),
    deficit: Math.round(actualDeficit),
    requiredDeficit: Math.round(requiredDeficit),
    lbPerWeek: (actualDeficit * 7) / KCAL_PER_LB,
    projectedLoss: (actualDeficit * daysLeft) / KCAL_PER_LB,
    toLose,
    daysLeft,
    usedWatchAverage: Boolean(active),
    limitedBy,
  };
}

// ---------------------------------------------------------------- activity from Apple Health
// An iPhone Shortcut reads the day's Move calories (active energy), steps and
// exercise minutes from Health and hands them to Fuel. A day with more Move
// calories than usual gets half the extra added to its target: watch
// estimates run high, so only half is eaten back.

export const ACTIVITY_SHARE = 0.5;
export const ACTIVITY_MAX_BONUS = 500; // the most a day's target goes up
export const ACTIVITY_WINDOW = 14; // days looked back on for your usual
export const ACTIVITY_MIN_DAYS = 7; // days needed before your usual is known
export const ACTIVITY_KEEP = 120; // days of activity kept

const LIMITS = { active: [0, 5000], steps: [0, 100000], exercise: [0, 1000] };

/** One day's activity with anything missing or out of range left out, or null if nothing is left. */
export function cleanActivity(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const day = {};
  for (const [key, [low, high]] of Object.entries(LIMITS)) {
    const value = Math.round(Number(raw[key]));
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '' && Number.isFinite(value) && value >= low && value <= high) day[key] = value;
  }
  return Object.keys(day).length ? day : null;
}

/**
 * Read what the Shortcut sends: a Fuel link or just its part after "?", like
 * "d=2026-11-30&active=612.4 kcal&steps=9,876&exercise=34 min". Numbers may
 * carry units and thousands commas. No date means today.
 * Returns { date, activity } or null.
 */
export function readActivityText(text, today) {
  if (typeof text !== 'string') return null;
  const at = text.indexOf('?');
  const query = (at >= 0 ? text.slice(at + 1) : text).trim().replace(/^#/, '');
  if (!/(^|&)(active|steps|exercise)=/.test(query)) return null;
  const params = new URLSearchParams(query);
  const number = (key) => {
    const raw = params.get(key);
    if (raw === null) return undefined;
    const match = raw.replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    return match ? Number(match[0]) : undefined;
  };
  const date = params.get('d') || params.get('date') || today;
  if (!isValidDate(date) || date > today) return null;
  const activity = cleanActivity({ active: number('active'), steps: number('steps'), exercise: number('exercise') });
  return activity ? { date, activity } : null;
}

/**
 * Your usual Move calories on a date: the average you entered in Settings, or
 * else the middle value of the days you have from the two weeks before it,
 * once there are at least 7. Returns { kcal, from: 'settings' | 'days', days } or null.
 */
export function usualActive(activity, date, settingsKcal = null) {
  if (Number(settingsKcal) > 0) return { kcal: Math.round(Number(settingsKcal)), from: 'settings', days: 0 };
  const values = [];
  for (let i = 1; i <= ACTIVITY_WINDOW; i += 1) {
    const day = activity[addDays(date, -i)];
    if (day && day.active !== undefined) values.push(day.active);
  }
  if (values.length < ACTIVITY_MIN_DAYS) return null;
  values.sort((a, b) => a - b);
  const mid = values.length / 2;
  const median = values.length % 2 ? values[Math.floor(mid)] : (values[mid - 1] + values[mid]) / 2;
  return { kcal: Math.round(median), from: 'days', days: values.length };
}

/**
 * What a day's activity adds to its target.
 * Returns { bonus, active, usual } (usual is null until it is known).
 * A day below your usual adds nothing and takes nothing away.
 */
export function activityBonus(activity, date, settingsKcal = null) {
  const day = activity && activity[date];
  if (!day || day.active === undefined) return { bonus: 0, active: null, usual: null };
  const usual = usualActive(activity, date, settingsKcal);
  if (!usual) return { bonus: 0, active: day.active, usual: null };
  const extra = Math.max(0, day.active - usual.kcal);
  const bonus = Math.min(ACTIVITY_MAX_BONUS, Math.floor((extra * ACTIVITY_SHARE) / 10) * 10);
  return { bonus, active: day.active, usual };
}

/**
 * The targets that applied on a given date. A change of target takes effect
 * from the day it was made, so earlier days keep being judged by the target
 * they were eaten under.
 */
export function targetFor(settings, dateStr) {
  const history = settings.targets && settings.targets.length
    ? settings.targets
    : [{ from: settings.startDate, kcal: settings.kcalTarget, protein: settings.proteinTarget }];
  let chosen = history[0];
  for (const entry of history) if (entry.from <= dateStr) chosen = entry;
  return { kcal: chosen.kcal, protein: chosen.protein };
}

/** A copy of the settings with new targets taking effect today. */
export function withTargets(settings, kcal, protein, today) {
  const history = settings.targets && settings.targets.length
    ? settings.targets.map((entry) => ({ ...entry }))
    : [{ from: settings.startDate, kcal: settings.kcalTarget, protein: settings.proteinTarget }];
  const last = history[history.length - 1];
  if (last.kcal !== kcal || last.protein !== protein) {
    if (last.from >= today) history[history.length - 1] = { from: last.from, kcal, protein };
    else history.push({ from: today, kcal, protein });
  }
  return {
    ...settings,
    kcalTarget: kcal,
    proteinTarget: protein,
    targets: history,
    targetChangedOn: kcal !== settings.kcalTarget ? today : settings.targetChangedOn || null,
  };
}

// ---------------------------------------------------------------- daily plan

export const SLOT_LABELS = {
  breakfast: 'Breakfast',
  morningSnack: 'Morning snack',
  lunch: 'Lunch',
  snack: 'Snack',
  dinner: 'Dinner',
};
const SNACK_SLOTS = ['snack', 'morningSnack'];

// ---------------------------------------------------------------- meal times
// The times in js/config.js until changed in the app. setMealTimes() takes
// the saved ones; anything missing or malformed keeps the configured time.

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
let currentTimes = { ...CONFIG.mealTimes };

export function isValidTime(value) {
  return typeof value === 'string' && TIME_RE.test(value);
}

/** Use these meal times from now on. Returns the times now in use. */
export function setMealTimes(times = {}) {
  const next = {};
  for (const slot of Object.keys(SLOT_LABELS)) {
    next[slot] = times && isValidTime(times[slot]) ? times[slot] : CONFIG.mealTimes[slot];
  }
  currentTimes = next;
  return { ...currentTimes };
}

export function getMealTimes() {
  return { ...currentTimes };
}

/** Slots in the order they happen during the day. */
export function orderedSlots(mealTimes = currentTimes) {
  return Object.keys(SLOT_LABELS).sort((a, b) => minutesOfDay(mealTimes[a]) - minutesOfDay(mealTimes[b]));
}

export function isSnackSlot(slot) {
  return SNACK_SLOTS.includes(slot);
}

/** Which library slot a plan slot draws its meals from. */
export function librarySlot(slot) {
  return isSnackSlot(slot) ? 'snack' : slot;
}

// The snacks the plan may pick by itself, worked out again whenever the meals change.
let autoSnacks = { version: -1, list: [] };
function snacksToPick() {
  if (autoSnacks.version !== mealsVersion()) {
    autoSnacks = { version: mealsVersion(), list: MEALS.filter((meal) => meal.slot === 'snack' && !meal.manualOnly) };
  }
  return autoSnacks.list;
}
const SNACK_OVER = 25; // a snack may run this far past its budget
export const TWO_SNACK_BUDGET = 460; // above this the leftover is split over two snacks

/**
 * Choose a snack that fills a calorie budget. Stays within 25 kcal above it,
 * prefers ones close to it, and rotates through the fitting options so the
 * same snack does not come up every day.
 * exclude: an id, or a list of ids, to leave out.
 * beside a shake (`withShake`): no snack that is itself a whey shake, and up
 * to 40 kcal over, so a small gap is still filled.
 * close: pick for closeness to the budget rather than for variety.
 */
export function pickSnack(budget, rotation, exclude = null, { withShake = false, close = false } = {}) {
  const left = Array.isArray(exclude) ? exclude : [exclude];
  const over = withShake ? SHAKE_DAY_OVER : SNACK_OVER;
  const pool = snacksToPick().filter((s) => !left.includes(s.id) && !(withShake && s.items.some(([food]) => food === 'whey')));
  const pickFrom = (options) => options[((rotation % options.length) + options.length) % options.length];
  if (close) {
    // The nearest to the budget, taking turns among those within 20 kcal of the nearest.
    const near = pool.filter((s) => s.kcal <= budget + over);
    if (!near.length) {
      // Nothing is small enough. Take the smallest if that misses by less than leaving the gap would.
      const smallest = pool.reduce((least, s) => (!least || s.kcal < least.kcal ? s : least), null);
      return smallest && smallest.kcal - budget < budget ? smallest : null;
    }
    const best = Math.min(...near.map((s) => Math.abs(s.kcal - budget)));
    return pickFrom(near.filter((s) => Math.abs(s.kcal - budget) <= best + 20));
  }
  const fits = (low) => pool.filter((s) => s.kcal <= budget + over && s.kcal >= budget - low);
  let options = fits(50);
  if (options.length < 3) options = fits(90);
  if (options.length < 2) options = fits(130);
  if (!options.length) {
    const under = pool.filter((s) => s.kcal <= budget + over);
    if (!under.length) return null;
    const best = Math.max(...under.map((s) => s.kcal));
    options = under.filter((s) => s.kcal === best);
  }
  return pickFrom(options);
}

// ---------------------------------------------------------------- shakes and week plans
// Two things laid over the two-week menu, both set in the app:
//   shakes: { perDay: 0-3, id }    how many shakes a day, and which one
//   weeks:  { [monday]: wishes }   what you asked for in one particular week
// wishes: {
//   shakes: [7 x (0-3 | null)]     shakes on each day, Monday first; null is the usual number
//   want:   [{ id, day }]          a meal you want, and the day (0-6) it goes on
//   skip:   [id]                   meals to leave out that week
//   out:    [{ day, slot, kcal }]  meals eaten out, with a calorie estimate
// }

export const MAX_SHAKES = 3;
export const SHAKE_ORDER = ['snack', 'breakfast', 'lunch']; // what the first, second and third shake of a day replace
export const OUT_KCAL_MIN = 200;
export const OUT_KCAL_MAX = 3000;
const SHAKE_DAY_OVER = 40;
const SPOT_SIZE = TWO_SNACK_BUDGET; // on a shake day, one food spot for every 460 kcal to fill
const STILL_SHORT = 90; // and one more when the day is still this far under
const WANT_LIMIT = 21;
const SKIP_LIMIT = 40;

let planContext = { shakes: { perDay: 0, id: null }, weeks: {} };
let contextVersion = 0;
let weekMemo = { version: '', weeks: new Map() };

/** The Monday of the week a date is in. */
export function mondayOf(dateStr) {
  return addDays(dateStr, -weekdayIndex(dateStr));
}

const isDayIndex = (d) => Number.isInteger(d) && d >= 0 && d <= 6;

// ---- proteins and vegetables

const PROTEIN_OF = new Map(Object.entries(PROTEINS).flatMap(([key, { foods }]) => foods.map((food) => [food, key])));
const VEGETABLE_OF = new Map(Object.entries(VEGETABLES).flatMap(([key, { foods }]) => foods.map((food) => [food, key])));
export const LIKE_SLOTS = ['lunch', 'dinner']; // breakfasts are eggs and yogurt, so they are left as they are
export const MAX_LIKED_REPEATS = 2; // a meal swapped in for what you feel like comes up at most twice a week

/** The proteins in a meal, as keys of PROTEINS. */
export function proteinsOf(meal) {
  return [...new Set(meal.items.map(([food]) => PROTEIN_OF.get(food)).filter(Boolean))];
}

/** The vegetables in a meal, as keys of VEGETABLES. */
export function vegetablesOf(meal) {
  return [...new Set(meal.items.map(([food]) => VEGETABLE_OF.get(food)).filter(Boolean))];
}

/** Whether a meal is one of the proteins asked for (any, when none are) and has a vegetable asked for (any, when none are). */
export function fitsLikes(meal, likes) {
  if (!likes) return true;
  const proteinOk = !likes.proteins.length || proteinsOf(meal).some((p) => likes.proteins.includes(p));
  const vegOk = !likes.veg.length || vegetablesOf(meal).some((v) => likes.veg.includes(v));
  return proteinOk && vegOk;
}

/** A week's wishes with anything malformed left out, or null when nothing is asked for. */
export function cleanWeek(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const week = { shakes: null, want: [], skip: [], out: [] };
  if (Array.isArray(raw.shakes) && raw.shakes.length === 7) {
    const counts = raw.shakes.map((n) => (Number.isInteger(n) && n >= 0 && n <= MAX_SHAKES ? n : null));
    if (counts.some((n) => n !== null)) week.shakes = counts;
  }
  const seen = new Set();
  for (const want of Array.isArray(raw.want) ? raw.want : []) {
    if (!want || typeof want.id !== 'string' || !isDayIndex(want.day)) continue;
    const key = `want:${want.id}:${want.day}`;
    if (seen.has(key) || week.want.length >= WANT_LIMIT) continue;
    seen.add(key);
    week.want.push({ id: want.id, day: want.day });
  }
  for (const id of Array.isArray(raw.skip) ? raw.skip : []) {
    if (typeof id !== 'string' || seen.has(`skip:${id}`) || week.skip.length >= SKIP_LIMIT) continue;
    seen.add(`skip:${id}`);
    week.skip.push(id);
  }
  for (const out of Array.isArray(raw.out) ? raw.out : []) {
    if (!out || !isDayIndex(out.day) || !MAIN_SLOTS.includes(out.slot)) continue;
    const kcal = Math.round(Number(out.kcal));
    const key = `out:${out.day}:${out.slot}`;
    if (!(kcal >= OUT_KCAL_MIN && kcal <= OUT_KCAL_MAX) || seen.has(key)) continue;
    seen.add(key);
    week.out.push({ day: out.day, slot: out.slot, kcal });
  }
  if (raw.likes && typeof raw.likes === 'object') {
    const pick = (list, known) => [...new Set((Array.isArray(list) ? list : []).filter((key) => typeof key === 'string' && Object.hasOwn(known, key)))];
    const likes = { proteins: pick(raw.likes.proteins, PROTEINS), veg: pick(raw.likes.veg, VEGETABLES) };
    if (likes.proteins.length || likes.veg.length) week.likes = likes;
  }
  return week.shakes || week.want.length || week.skip.length || week.out.length || week.likes ? week : null;
}

/** Use these shakes and week plans from now on. */
export function setPlanContext({ shakes = null, weeks = null } = {}) {
  const perDay = shakes && Number.isInteger(shakes.perDay) ? Math.min(MAX_SHAKES, Math.max(0, shakes.perDay)) : 0;
  const next = {};
  if (weeks && typeof weeks === 'object') {
    for (const [monday, raw] of Object.entries(weeks)) {
      if (!isValidDate(monday) || weekdayIndex(monday) !== 0) continue;
      const week = cleanWeek(raw);
      if (week) next[monday] = week;
    }
  }
  planContext = { shakes: { perDay, id: shakes && typeof shakes.id === 'string' ? shakes.id : null }, weeks: next };
  contextVersion += 1;
}

/** Changes whenever the meals, the shakes or a week plan change, so other modules know when to look again. */
export function planVersion() {
  return `${mealsVersion()}.${contextVersion}`;
}

/** What was asked for in the week starting on this Monday, or null. */
export function weekWishes(monday) {
  return planContext.weeks[monday] || null;
}

export function isShake(meal) {
  return Boolean(meal) && meal.slot === SHAKE_SLOT;
}

/** The shake the plan uses: the chosen one, or else the first in the list. */
export function theShake() {
  const chosen = planContext.shakes.id ? mealById(planContext.shakes.id) : null;
  return isShake(chosen) ? chosen : MEALS.find(isShake) || null;
}

/** How many shakes a usual day has. */
export function shakesPerDay() {
  return theShake() ? planContext.shakes.perDay : 0;
}

/** A meal eaten out: a calorie estimate and nothing else. Protein is guessed at 15% of the calories. */
export function outMeal(slot, kcal) {
  const amount = Math.round(kcal);
  return Object.freeze({
    id: `out-${slot}-${amount}`,
    slot,
    name: 'Eating out',
    mins: null,
    items: Object.freeze([]),
    method: '',
    kcal: amount,
    protein: roundTo((amount * 0.15) / 4, 5),
    carbs: 0,
    fat: 0,
    fiber: 0,
    numbersOnly: true,
    out: true,
    origin: 'week',
  });
}

/** A shake and the food that goes with it, as one meal. */
function withSide(shake, side) {
  const sum = (key) => shake[key] + side[key];
  return Object.freeze({
    id: `${shake.id}+${side.id}`,
    slot: SHAKE_SLOT,
    name: `${shake.name} + ${side.name}`,
    mins: side.mins || null,
    items: side.items,
    method: side.method,
    kcal: sum('kcal'),
    protein: sum('protein'),
    carbs: sum('carbs'),
    fat: sum('fat'),
    fiber: sum('fiber'),
    numbersOnly: false,
    origin: shake.origin,
    parts: Object.freeze([shake, side]),
  });
}

/** The shake in a planned meal: the meal itself, or the shake half of a shake with food. */
export function shakeIn(meal) {
  if (!isShake(meal)) return null;
  return meal.parts ? meal.parts[0] : meal;
}

function resolveWeek(monday, wishes) {
  const shake = theShake();
  const usual = shake ? planContext.shakes.perDay : 0;
  const days = [];
  for (let d = 0; d < 7; d += 1) {
    const date = addDays(monday, d);
    const menu = ROTATION[rotationIndex(date)];
    const cells = {};
    for (const slot of MAIN_SLOTS) cells[slot] = { kind: 'menu', meal: mealById(menu[slot]) };
    days.push({ date, shakes: 0, snackShake: null, cells });
  }
  if (wishes) {
    for (const { day, slot, kcal } of wishes.out) days[day].cells[slot] = { kind: 'out', meal: outMeal(slot, kcal) };
    for (const { id, day } of wishes.want) {
      const meal = mealById(id);
      if (!meal || !MAIN_SLOTS.includes(meal.slot) || days[day].cells[meal.slot].kind === 'out') continue;
      days[day].cells[meal.slot] = { kind: 'want', meal };
    }
  }
  days.forEach((day, d) => {
    const asked = wishes && wishes.shakes && wishes.shakes[d] !== null ? wishes.shakes[d] : usual;
    const count = shake ? asked : 0;
    // A meal you asked for, or one eaten out, is never turned into a shake: the shake moves on to the next meal.
    for (const slot of SHAKE_ORDER) {
      if (day.shakes >= count) break;
      if (slot === 'snack') day.snackShake = shake;
      else if (day.cells[slot].kind === 'menu') day.cells[slot] = { kind: 'shake', meal: shake, instead: day.cells[slot].meal };
      else continue;
      day.shakes += 1;
    }
  });
  if (wishes && wishes.skip.length) {
    const skip = new Set(wishes.skip);
    const uses = new Map();
    for (const day of days) {
      for (const slot of MAIN_SLOTS) {
        const { kind, meal } = day.cells[slot];
        if ((kind === 'menu' && !skip.has(meal.id)) || kind === 'want') uses.set(meal.id, (uses.get(meal.id) || 0) + 1);
      }
    }
    for (const day of days) {
      for (const slot of MAIN_SLOTS) {
        const cell = day.cells[slot];
        if (cell.kind !== 'menu' || !skip.has(cell.meal.id)) continue;
        const options = mealsForSlot(slot).filter((meal) => !skip.has(meal.id));
        if (!options.length) continue; // every meal of this kind is skipped, so the menu's stays
        // Take the one used least that week; among equals, start from a different one each day.
        const start = rotationIndex(day.date) % options.length;
        let best = null;
        options.forEach((meal, i) => {
          const rank = (uses.get(meal.id) || 0) * options.length + ((i - start + options.length) % options.length);
          if (!best || rank < best.rank) best = { meal, rank };
        });
        uses.set(best.meal.id, (uses.get(best.meal.id) || 0) + 1);
        day.cells[slot] = { kind: 'instead', meal: best.meal, instead: cell.meal };
      }
    }
  }
  if (wishes && wishes.likes) pickLiked(days, wishes);
  return { monday, planned: Boolean(wishes), days };
}

/**
 * Lunches and dinners from the menu that are not what you feel like this
 * week are swapped for ones that are. A meal you asked for, a meal out and a
 * shake are left alone. Among the meals of a protein you picked, used fewer
 * than twice that week, it takes, in order: one with more of the vegetables
 * you picked, one of the protein used least so far, not the same as the day
 * before or after, the meal used least, and then the next one along from a
 * point that moves with the day. When none is left (no lunch has beef, say), the menu's
 * meal stays.
 */
function pickLiked(days, wishes) {
  const { likes } = wishes;
  const skip = new Set(wishes.skip);
  const uses = new Map();
  const proteinUses = new Map();
  const add = (map, key, n) => map.set(key, (map.get(key) || 0) + n);
  // Proteins are shared out among the dinners, and separately among the lunches.
  const count = (meal, n = 1) => {
    add(uses, meal.id, n);
    for (const p of proteinsOf(meal)) add(proteinUses, `${meal.slot}:${p}`, n);
  };
  // Every meal the week holds counts from the start, so a meal kept later in
  // the week is not picked twice before it as well.
  const open = [];
  for (const day of days) {
    for (const slot of LIKE_SLOTS) {
      const cell = day.cells[slot];
      if (cell.kind === 'shake' || cell.kind === 'out') continue;
      count(cell.meal);
      if ((cell.kind === 'menu' || cell.kind === 'instead') && !fitsLikes(cell.meal, likes)) open.push({ day, slot });
    }
  }
  const vegScore = (meal) => vegetablesOf(meal).filter((v) => likes.veg.includes(v)).length;
  const proteinScore = (meal) => {
    const mine = proteinsOf(meal).filter((p) => !likes.proteins.length || likes.proteins.includes(p));
    return mine.length ? Math.min(...mine.map((p) => proteinUses.get(`${meal.slot}:${p}`) || 0)) : 0;
  };
  const proteinOk = (meal) => fitsLikes(meal, { ...likes, veg: [] });
  for (const { day, slot } of open) {
    const cell = day.cells[slot];
    const options = mealsForSlot(slot).filter((meal) => !skip.has(meal.id) && proteinOk(meal) && (uses.get(meal.id) || 0) < MAX_LIKED_REPEATS);
    const index = days.indexOf(day);
    const nextDoor = [index - 1, index + 1].filter((i) => i >= 0 && i < days.length).map((i) => days[i].cells[slot].meal.id);
    const start = rotationIndex(day.date) % Math.max(1, options.length);
    const rank = (meal, i) => [
      -Math.min(vegScore(meal), 2),
      proteinScore(meal),
      nextDoor.includes(meal.id) ? 1 : 0,
      uses.get(meal.id) || 0,
      (i - start + options.length) % options.length,
    ];
    let best = null;
    options.forEach((meal, i) => {
      const r = rank(meal, i);
      if (!best || compare(r, best.r) < 0) best = { meal, r };
    });
    // Keep the menu's meal when nothing fits, or when it is already the right
    // protein and nothing that fits has more of the vegetables you picked.
    const current = cell.meal;
    const keep = !best || best.meal.id === current.id
      || (proteinOk(current) && !skip.has(current.id) && vegScore(best.meal) <= vegScore(current) && (uses.get(current.id) || 0) <= MAX_LIKED_REPEATS);
    if (keep) continue;
    count(current, -1);
    count(best.meal);
    day.cells[slot] = { kind: 'pick', meal: best.meal, instead: cell.instead || cell.meal };
  }
  for (const slot of LIKE_SLOTS) {
    spreadOut(days, slot);
    // Moved back onto the day the menu had it: then it is the menu's meal again.
    for (const day of days) {
      const cell = day.cells[slot];
      if (cell.kind === 'pick' && cell.meal.id === cell.instead.id) day.cells[slot] = { kind: 'menu', meal: cell.meal };
    }
  }
}

/**
 * Picking day by day cannot see ahead, so the same meal can land on two days
 * in a row. Swap the meals of two picked days whenever that leaves fewer such
 * pairs, until no swap helps. The same meals are planned, only on other days.
 */
function spreadOut(days, slot) {
  const ids = () => days.map((day) => day.cells[slot].meal.id);
  const pairs = (list) => list.reduce((n, id, i) => n + (i > 0 && id === list[i - 1] ? 1 : 0), 0);
  const picked = days.map((day, i) => (day.cells[slot].kind === 'pick' ? i : -1)).filter((i) => i >= 0);
  for (let improved = true; improved;) {
    improved = false;
    const now = pairs(ids());
    if (!now) return;
    for (const [n, i] of picked.entries()) {
      for (const j of picked.slice(n + 1)) {
        const a = days[i].cells[slot];
        const b = days[j].cells[slot];
        if (a.meal.id === b.meal.id) continue;
        [a.meal, b.meal] = [b.meal, a.meal];
        if (pairs(ids()) < now) {
          improved = true;
          break;
        }
        [a.meal, b.meal] = [b.meal, a.meal];
      }
      if (improved) break;
    }
  }
}

const compare = (a, b) => {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

/**
 * One week, Monday to Sunday, with the shakes and that week's wishes laid
 * over the menu. base = true leaves the week's wishes out.
 * Returns { monday, planned, days: [{ date, shakes, snackShake, cells }] }.
 * cells: { breakfast, lunch, dinner }, each { kind, meal, instead? } with kind
 * 'menu' | 'shake' | 'want' | 'out' | 'instead' (stands in for a skipped meal)
 * | 'pick' (swapped in to fit the proteins and vegetables you feel like).
 */
export function weekPlan(monday, { base = false } = {}) {
  const version = planVersion();
  if (weekMemo.version !== version) weekMemo = { version, weeks: new Map() };
  const key = `${monday}${base ? ':base' : ''}`;
  if (!weekMemo.weeks.has(key)) weekMemo.weeks.set(key, resolveWeek(monday, base ? null : planContext.weeks[monday] || null));
  return weekMemo.weeks.get(key);
}

/**
 * The day (0-6) to put a wanted meal on, or null if the week has no room.
 * It stays where the menu already has it; otherwise it takes the earliest day
 * from `fromDay` on whose meal is still the menu's, preferring days with
 * nothing else asked for, and a real meal over a shake.
 */
export function placeWant(monday, mealId, fromDay = 0) {
  const meal = mealById(mealId);
  if (!meal || !MAIN_SLOTS.includes(meal.slot)) return null;
  const wishes = planContext.weeks[monday] || { want: [] };
  const { days } = weekPlan(monday);
  let best = null;
  days.forEach((day, d) => {
    if (d < fromDay) return;
    const cell = day.cells[meal.slot];
    if (cell.kind === 'out' || cell.kind === 'want') return;
    const already = cell.kind !== 'shake' && cell.meal.id === meal.id ? 0 : 1;
    const asked = wishes.want.filter((want) => want.day === d).length;
    const rank = already * 1000 + (cell.kind === 'shake' ? 100 : 0) + asked * 10 + d;
    if (best === null || rank < best.rank) best = { day: d, rank };
  });
  return best ? best.day : null;
}

/** Fill a calorie gap with up to one snack per spot. Returns { [spot]: snack }. */
function fillSpots(gap, spots, rotation) {
  const picks = {};
  const used = [];
  let left = gap;
  let count = Math.min(spots.length, Math.max(1, Math.ceil(gap / SPOT_SIZE)));
  for (let i = 0; i < count; i += 1) {
    const last = i === count - 1;
    const budget = last ? left : Math.round(left / (count - i));
    // The last one has to land the day on its target, so it is picked for closeness.
    const pick = pickSnack(budget, rotation + 3 * i, used, { withShake: true, close: last });
    if (!pick) break;
    picks[spots[i]] = pick;
    used.push(pick.id);
    left -= pick.kcal;
    // Still well short after the last one, and a spot to spare: use it too.
    if (last && left > STILL_SHORT && count < spots.length) count += 1;
  }
  return picks;
}

/**
 * The plan for one date.
 * swaps: { [slot]: mealId } and, for the two snack slots, 'none' to skip it.
 * The three meals follow the menu, with the week's wishes and the shakes laid
 * over it; snacks fill what the meals leave over. On a day with a shake, the
 * shakes are lighter than what they replace, so the gap goes to a snack and
 * then to food alongside a shake.
 * base = true leaves the week's wishes out (the reminders that repeat use it).
 */
export function planForDate(dateStr, kcalTarget, swaps = {}, mealTimes = currentTimes, { base = false } = {}) {
  const rotation = rotationIndex(dateStr);
  const day = weekPlan(mondayOf(dateStr), { base }).days[weekdayIndex(dateStr)];
  const chosen = {};
  const swapped = {};
  for (const slot of MAIN_SLOTS) {
    const planned = day.cells[slot].meal;
    const override = swaps[slot] ? mealById(swaps[slot]) : null;
    const valid = Boolean(override) && (override.slot === slot || isShake(override));
    chosen[slot] = valid ? override : planned;
    swapped[slot] = valid && override.id !== planned.id;
  }
  const snackSwap = (slot, planned) => {
    if (swaps[slot] === 'none') return { meal: null, swapped: planned !== null };
    const override = swaps[slot] ? mealById(swaps[slot]) : null;
    const valid = Boolean(override) && (override.slot === 'snack' || isShake(override));
    return { meal: valid ? override : planned, swapped: valid && (!planned || override.id !== planned.id) };
  };

  const shakeDay = Boolean(day.snackShake) || MAIN_SLOTS.some((slot) => isShake(chosen[slot])) || SNACK_SLOTS.some((slot) => isShake(mealById(swaps[slot])));
  const auto = { snack: null, morningSnack: null };
  let snackBudget;
  if (!shakeDay) {
    const mealsKcal = MAIN_SLOTS.reduce((sum, slot) => sum + chosen[slot].kcal, 0);
    snackBudget = kcalTarget - mealsKcal;
    if (snackBudget > TWO_SNACK_BUDGET) {
      auto.snack = pickSnack(Math.round(snackBudget * 0.55), rotation);
      auto.morningSnack = pickSnack(snackBudget - (auto.snack ? auto.snack.kcal : 0), rotation + 3, auto.snack && auto.snack.id);
    } else {
      auto.snack = pickSnack(snackBudget, rotation);
    }
    for (const slot of SNACK_SLOTS) {
      const { meal, swapped: changed } = snackSwap(slot, auto[slot]);
      chosen[slot] = meal;
      swapped[slot] = changed;
    }
  } else {
    // Settle the shakes first, then spread what is left of the day over the
    // free snack times and, after those, food alongside a shake.
    const settled = {};
    for (const slot of SNACK_SLOTS) {
      const planned = slot === 'snack' ? day.snackShake : null;
      const pick = snackSwap(slot, planned);
      if (planned || isShake(pick.meal) || swaps[slot] === 'none' || pick.swapped) settled[slot] = pick;
    }
    const fixed = MAIN_SLOTS.reduce((sum, slot) => sum + chosen[slot].kcal, 0)
      + Object.values(settled).reduce((sum, pick) => sum + (pick.meal ? pick.meal.kcal : 0), 0);
    snackBudget = kcalTarget - fixed;
    const spots = SNACK_SLOTS.filter((slot) => !settled[slot]);
    for (const slot of ['lunch', 'breakfast']) if (isShake(chosen[slot])) spots.push(`with:${slot}`);
    if (settled.snack && isShake(settled.snack.meal)) spots.push('with:snack');
    const picks = fillSpots(snackBudget, spots, rotation);
    for (const slot of SNACK_SLOTS) {
      if (settled[slot]) {
        chosen[slot] = settled[slot].meal;
        swapped[slot] = settled[slot].swapped || swaps[slot] === 'none';
      } else {
        auto[slot] = picks[slot] || null;
        chosen[slot] = auto[slot];
        swapped[slot] = false;
      }
    }
    for (const slot of ['lunch', 'breakfast', 'snack']) {
      if (picks[`with:${slot}`]) chosen[slot] = withSide(chosen[slot], picks[`with:${slot}`]);
    }
  }

  // The morning snack only appears on days that have one (or had one skipped).
  const slots = orderedSlots(mealTimes)
    .filter((slot) => slot !== 'morningSnack' || chosen.morningSnack || auto.morningSnack || swaps.morningSnack === 'none')
    .map((slot) => ({
      slot,
      label: SLOT_LABELS[slot],
      time: mealTimes[slot],
      meal: chosen[slot],
      swapped: swapped[slot],
      kind: day.cells[slot] ? day.cells[slot].kind : slot === 'snack' && day.snackShake ? 'shake' : 'snack',
    }));
  const totals = { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
  for (const { meal } of slots) {
    if (!meal) continue;
    for (const key of Object.keys(totals)) totals[key] += meal[key];
  }
  return { date: dateStr, rotation, slots, snackBudget, shakes: day.shakes, ...totals };
}

// ---------------------------------------------------------------- evening out a week
// A week is judged as a whole. A dinner out that runs over, or days already
// eaten over, come off the days still ahead, a little each, never below the
// floor. Eating under never raises a later day.

export const MAX_SHIFT = 250; // the most a day is lowered by
const OVER_MIN = 50; // a day counts as running over from this many kcal past its target

/**
 * The calorie budget of each day of a week.
 *   kcalFor(date): the usual target that day
 *   today:  days before it are behind us; null plans the whole week ahead
 *   eaten:  { [date]: kcal logged } for the days behind us
 * Returns { monday, days: [{ date, target, budget, delta, fixed, over, past }],
 *           pastNet, logged, plannedOver, cut, uncovered }.
 */
export function weekBudgets(monday, kcalFor, { today = null, eaten = {}, swaps = {}, base = false } = {}) {
  const days = [];
  for (let d = 0; d < 7; d += 1) {
    const date = addDays(monday, d);
    const target = kcalFor(date);
    // Planned with nothing to spare, a day comes to its meals, shakes and meals out alone.
    const fixed = planForDate(date, 0, swaps[date] || {}, currentTimes, { base }).kcal;
    // A few calories past the target is the ordinary give of a day, not a day that runs over.
    const over = fixed - target >= OVER_MIN ? fixed - target : 0;
    days.push({ date, target, fixed, past: today !== null && date < today, over, delta: 0, budget: target });
  }
  let pastNet = 0;
  let logged = 0;
  for (const day of days) {
    if (!day.past || eaten[day.date] === undefined) continue;
    pastNet += eaten[day.date] - day.target;
    logged += 1;
  }
  const ahead = days.filter((day) => !day.past);
  const plannedOver = ahead.reduce((sum, day) => sum + day.over, 0);
  const cut = Math.max(0, Math.round(plannedOver + pastNet));
  // A day that runs over has no room to give: its meals alone are past its target.
  let open = ahead
    .map((day) => ({ day, room: Math.floor(Math.min(MAX_SHIFT, Math.max(0, day.target - Math.max(day.fixed, KCAL_FLOOR))) / 10) * 10 }))
    .filter((entry) => entry.room > 0);
  let left = Math.floor(cut / 10) * 10;
  while (left > 0 && open.length) {
    const share = Math.max(10, Math.floor(left / open.length / 10) * 10);
    for (const entry of open) {
      const take = Math.min(share, entry.room, left);
      entry.day.delta -= take;
      entry.room -= take;
      left -= take;
      if (left <= 0) break;
    }
    open = open.filter((entry) => entry.room > 0);
  }
  for (const day of days) {
    if (day.over > 0) day.budget = day.fixed;
    else day.budget = day.target + day.delta;
  }
  return { monday, days, pastNet: Math.round(pastNet), logged, plannedOver, cut, uncovered: left };
}

/** Sum the calories and protein of a list of log entries. */
export function sumEntries(entries) {
  let kcal = 0;
  let protein = 0;
  for (const e of entries) {
    kcal += Number(e.kcal) || 0;
    protein += Number(e.protein) || 0;
  }
  return { kcal: Math.round(kcal), protein: Math.round(protein) };
}

// ---------------------------------------------------------------- weight

/** Where the straight-line plan puts your weight on a date. */
export function planWeightOn(dateStr, settings) {
  const total = diffDays(settings.startDate, settings.targetDate);
  if (total <= 0) return settings.goalWeight;
  const done = Math.min(Math.max(diffDays(settings.startDate, dateStr), 0), total);
  return settings.startWeight + ((settings.goalWeight - settings.startWeight) * done) / total;
}

/** Least-squares slope through weigh-ins, as pounds LOST per week. */
export function lossPerWeek(points) {
  if (points.length < 2) return null;
  const xs = points.map((p) => dayNumber(p.date));
  const ys = points.map((p) => p.lb);
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  if (den === 0) return null;
  return (-num / den) * 7;
}

const MIN_CHECK_SPAN_DAYS = 14;
const TREND_WINDOW_DAYS = 28;
const EARLY_WEEKS_DAYS = 21; // water weight makes the first weeks look fast

/**
 * Compare the weigh-in trend with the pace the goal needs and suggest a
 * calorie change when they are far apart.
 * Returns { status, rate?, needed?, suggestedKcal?, projectedDate?, daysUntilCheck? }
 * status: 'no-data' | 'reached' | 'early' | 'on-track' | 'slow' | 'floor' | 'fast'
 */
export function paceCheck(weights, settings) {
  const sorted = [...weights].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!sorted.length) return { status: 'no-data' };
  const latest = sorted[sorted.length - 1];
  if (latest.lb <= settings.goalWeight) return { status: 'reached', latest };

  const since = settings.targetChangedOn && settings.targetChangedOn > settings.startDate
    ? settings.targetChangedOn
    : settings.startDate;
  const trendStart = addDays(latest.date, -TREND_WINDOW_DAYS);
  const windowStart = since > trendStart ? since : trendStart;
  const points = sorted.filter((w) => w.date >= windowStart);
  const span = points.length >= 2 ? diffDays(points[0].date, latest.date) : 0;
  if (points.length < 3 || span < MIN_CHECK_SPAN_DAYS) {
    const first = points.length ? points[0].date : latest.date;
    return {
      status: 'early',
      latest,
      daysUntilCheck: Math.max(1, MIN_CHECK_SPAN_DAYS - diffDays(first, latest.date)),
      weighIns: points.length,
    };
  }

  const rate = lossPerWeek(points);
  const daysLeft = Math.max(1, diffDays(latest.date, settings.targetDate));
  const needed = ((latest.lb - settings.goalWeight) / daysLeft) * 7;
  const maxSafe = latest.lb * 0.01; // 1% of body weight a week
  const result = { latest, rate, needed, weighIns: points.length };
  if (rate > 0.05) {
    const weeks = (latest.lb - settings.goalWeight) / rate;
    result.projectedDate = addDays(latest.date, Math.ceil(weeks * 7));
  }
  const step = (gap) => Math.min(250, Math.max(100, roundTo(Math.abs(gap) * 500, 50)));
  const inEarlyWeeks = diffDays(settings.startDate, latest.date) < EARLY_WEEKS_DAYS;

  if (rate > Math.max(maxSafe, needed + 0.5) && !inEarlyWeeks) {
    const target = Math.min(needed, maxSafe);
    return { ...result, status: 'fast', suggestedKcal: settings.kcalTarget + step(rate - target) };
  }
  if (rate < needed - 0.35) {
    if (settings.kcalTarget <= KCAL_FLOOR) return { ...result, status: 'floor' };
    const cappedNeed = Math.min(needed, maxSafe);
    const suggestedKcal = Math.max(KCAL_FLOOR, settings.kcalTarget - step(cappedNeed - rate));
    return { ...result, status: 'slow', suggestedKcal };
  }
  return { ...result, status: 'on-track' };
}

// ---------------------------------------------------------------- calendar file (.ics)

const CRLF = '\r\n';
const encoder = new TextEncoder();

function icsEscape(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/** Fold a content line so no line is longer than 75 bytes (RFC 5545 3.1). */
function icsFold(line) {
  const out = [];
  let current = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    if (bytes + size > limit) {
      out.push(current);
      current = ' ';
      bytes = 1;
      limit = 75;
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.join(CRLF);
}

function icsDate(dateStr) {
  return dateStr.replace(/-/g, '');
}

function icsUtcStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function reminderText(meal) {
  const lines = [`About ${formatNumber(meal.kcal)} kcal and ${meal.protein} g protein.`];
  if (meal.out) {
    lines.push('', 'A meal out, so the calories are an estimate.');
  } else {
    const items = [...(meal.parts ? [`- ${meal.parts[0].name}`] : []), ...meal.items.map((item) => `- ${ingredientText(item)}`)];
    if (items.length) lines.push('', ...items);
    if (meal.method) lines.push('', meal.method);
  }
  lines.push('', `Log it in ${CONFIG.appName} after you eat.`);
  return lines.join('\n');
}

/** The lines of one reminder. With `repeatUntil` it repeats every two weeks until that date. */
function eventLines({ uid, date, slot, dtstamp, repeatUntil = null }) {
  const summary = `${slot.label}: ${slot.meal.name}`;
  return [
    'BEGIN:VEVENT',
    `UID:${uid}@fuel-meal-plan`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART:${icsDate(date)}T${slot.time.replace(':', '')}00`,
    'DURATION:PT15M',
    ...(repeatUntil ? [`RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=${icsDate(repeatUntil)}T235959`] : []),
    `SUMMARY:${icsEscape(summary)}`,
    `DESCRIPTION:${icsEscape(reminderText(slot.meal))}`,
    'TRANSP:TRANSPARENT',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${icsEscape(summary)}`,
    'TRIGGER:PT0S',
    'END:VALARM',
    'END:VEVENT',
  ];
}

/**
 * The reminders of a week that has wishes: one for each meal of each day,
 * none of them repeating. Returns [{ date, lines }], Monday first.
 */
function weekEvents(monday, kcalTarget, mealTimes, dtstamp) {
  const out = [];
  for (const day of weekBudgets(monday, () => kcalTarget).days) {
    const lines = [];
    for (const slot of planForDate(day.date, day.budget, {}, mealTimes).slots) {
      if (slot.meal) lines.push(...eventLines({ uid: `fuel-${icsDate(day.date)}-${slot.slot}`, date: day.date, slot, dtstamp }));
    }
    out.push({ date: day.date, lines });
  }
  return out;
}

/**
 * Build a calendar file of meal reminders, each with an alert at the meal time.
 * The two-week menu repeats, so it is one repeating event per meal per menu
 * day. A week with wishes of its own (this week or next) gets single events
 * for its days instead, and the repeating ones start after it.
 * Times are "floating" (no time zone), so 12:00 means noon wherever you are.
 */
// The file is public on the site, so it names meals and times but never the
// calorie target or anything else about the person it was made for.
export function buildRemindersICS({
  fromDate,
  untilDate = CONFIG.reminders.until,
  kcalTarget = CONFIG.reminders.planKcal,
  mealTimes = currentTimes,
  stamp = new Date(),
  weeks = true,
} = {}) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${CONFIG.appName}//Meal reminders//EN`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Meal plan',
    `X-WR-CALDESC:${icsEscape(`Meal reminders from ${CONFIG.appName}.`)}`,
  ];
  const dtstamp = icsUtcStamp(stamp);
  const startRotation = rotationIndex(fromDate);
  let events = 0;

  const single = new Set(); // the dates covered by single events
  if (weeks) {
    const first = mondayOf(fromDate);
    for (const monday of [first, addDays(first, 7)]) {
      if (!planContext.weeks[monday]) continue;
      for (const day of weekEvents(monday, kcalTarget, mealTimes, dtstamp)) {
        if (day.date < fromDate || day.date > untilDate) continue;
        single.add(day.date);
        lines.push(...day.lines);
        events += day.lines.filter((line) => line === 'BEGIN:VEVENT').length;
      }
    }
  }

  for (let i = 0; i < ROTATION.length; i += 1) {
    const offset = (((i - startRotation) % ROTATION.length) + ROTATION.length) % ROTATION.length;
    let date = addDays(fromDate, offset);
    if (single.has(date)) date = addDays(date, ROTATION.length);
    if (date > untilDate) continue;
    const plan = planForDate(date, kcalTarget, {}, mealTimes, { base: true });
    for (const slot of plan.slots) {
      if (!slot.meal) continue;
      lines.push(...eventLines({ uid: `fuel-${String(i).padStart(2, '0')}-${slot.slot}`, date, slot, dtstamp, repeatUntil: untilDate }));
      events += 1;
    }
  }
  lines.push('END:VCALENDAR');
  return { text: lines.map(icsFold).join(CRLF) + CRLF, events };
}

/** A short fingerprint of a text (FNV-1a, 32 bits), as 8 hex digits. */
export function fingerprint(textValue) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < textValue.length; i += 1) {
    hash ^= textValue.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

// Any Monday of a week A: the reminders for rotation day i fall on SIGNATURE_DAY + i.
const SIGNATURE_DAY = '2026-01-05';

/**
 * What the reminders would say, as a fingerprint that does not depend on the
 * day they are made. Two plans with the same fingerprint give the same
 * reminders, so the app can tell when the file on the site is out of date.
 */
export function remindersSignature({ kcalTarget, mealTimes = currentTimes, untilDate }) {
  const { text: body } = buildRemindersICS({
    fromDate: SIGNATURE_DAY,
    untilDate: '2099-12-31',
    kcalTarget,
    mealTimes,
    stamp: new Date(0),
    weeks: false,
  });
  return `${fingerprint(body)}-${untilDate}`;
}

/**
 * The same for the two weeks that can have wishes of their own, this one and
 * the next: { [monday]: fingerprint }, with '0' for a week that has none.
 * A week keeps its fingerprint as its days go by.
 */
export function weekSignatures({ kcalTarget, mealTimes = currentTimes, today }) {
  const first = mondayOf(today);
  const out = {};
  for (const monday of [first, addDays(first, 7)]) {
    out[monday] = planContext.weeks[monday]
      ? fingerprint(weekEvents(monday, kcalTarget, mealTimes, icsUtcStamp(new Date(0))).flatMap((day) => day.lines).join('\n'))
      : '0';
  }
  return out;
}
