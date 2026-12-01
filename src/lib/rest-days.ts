import { addDaysStr, weekdayIndex } from './date-utils';
import { readShabbatTimes } from './shabbat-times';
import type { StoredShabbatTimes } from './shabbat-view';

/**
 * Rest days (Shabbat and Yom Tov) between two days, inclusive, from the stored
 * famcal stretches: for each stretch every day after its eve through its last
 * day. Days after `through` (the last eve the fetch covered), or every day when
 * nothing is stored, fall back to "a Saturday is a rest day". Pure.
 */
export function restDaysFrom(times: StoredShabbatTimes | null, from: string, to: string): Set<string> {
  const rest = new Set<string>();
  for (let day = from; day <= to; day = addDaysStr(day, 1)) {
    const known = times !== null && day <= times.through;
    const inBlock = times?.blocks.some((b) => day > b.eve && day <= b.last) ?? false;
    if (inBlock || (!known && weekdayIndex(day) === 6)) rest.add(day);
  }
  return rest;
}

/** The bakery's rest days between two days, inclusive; warns when it falls back to Saturdays because nothing is stored. */
export async function restDays(groupId: number, from: string, to: string): Promise<Set<string>> {
  const times = await readShabbatTimes(groupId);
  if (!times) console.warn(`[rest-days] group ${groupId}: no stored famcal times; only Saturdays count as rest days`);
  return restDaysFrom(times, from, to);
}

/** No mixing on the eve of a rest day: a mixing day is allowed when the next day is not a rest day. */
export function mixingDayAllowed(day: string, rest: Set<string>): boolean {
  return !rest.has(addDaysStr(day, 1));
}

/** Which answers may be given today: לישה היום (mix) and אפייה היום (its mixing day was yesterday). */
export function mixingAnswersToday(today: string, rest: Set<string>): { mix: boolean; bake: boolean } {
  return { mix: mixingDayAllowed(today, rest), bake: mixingDayAllowed(addDaysStr(today, -1), rest) };
}
