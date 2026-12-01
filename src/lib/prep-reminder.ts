import { addDaysStr } from './date-utils';

/**
 * Whether the prep reminder cron sends on this run. The schedule fires at 06:00
 * and 20:00 Israel time every day; only the runs that fit the bakery's rest days
 * send (Shabbat and Yom Tov alike, from `restDays`): the morning run when today
 * is not a rest day, and the evening run on the evening the rest ends (today is
 * a rest day, tomorrow is not). `hour` is the Israel hour (israelHour).
 */
export function prepSlotSends(today: string, hour: number, rest: Set<string>): boolean {
  return hour < 12 ? !rest.has(today) : rest.has(today) && !rest.has(addDaysStr(today, 1));
}
