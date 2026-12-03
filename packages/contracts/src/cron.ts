/**
 * Cron expressions in Cloudflare's dialect, as Workflow `schedules` and Cron Triggers use them.
 *
 * An expression has five fields: minute, hour, day of month, month and day of week. The
 * resolution is one minute and the zone is UTC. Weekdays are numbered 1 to 7 from Sunday, so
 * `1-5` is Sunday to Thursday, unlike Vixie cron. This follows celld's reading of the dialect,
 * which refuses the forms Cloudflare accepts with surprising results: a descending range such as
 * `SAT-SUN` and a `*` inside a list. See
 * https://developers.cloudflare.com/workers/configuration/cron-triggers/#supported-cron-expressions
 */

type Field = { name: string; min: number; max: number; names: readonly string[] };

const minuteField: Field = { name: "minute", min: 0, max: 59, names: [] };

const hourField: Field = { name: "hour", min: 0, max: 23, names: [] };

const dayOfMonthField: Field = { name: "day of month", min: 1, max: 31, names: [] };

const monthField: Field = {
  name: "month",
  min: 1,
  max: 12,
  names: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"],
};

const dayOfWeekField: Field = {
  name: "day of week",
  min: 1,
  max: 7,
  names: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"],
};

// `L` and `W` name a day that depends on the month, so they cannot be expanded into a set.
type DayOfMonth =
  | { kind: "all" }
  | { kind: "days"; days: ReadonlySet<number> }
  | { kind: "last"; offset: number; weekday: boolean }
  | { kind: "closestWeekday"; day: number };

// Weekdays count from Sunday at 0, whatever number or name selected them.
type DayOfWeek =
  | { kind: "all" }
  | { kind: "days"; days: ReadonlySet<number> }
  | { kind: "last"; weekday: number }
  | { kind: "nth"; weekday: number; nth: number };

export type Cron = {
  minute: ReadonlySet<number>;
  hour: ReadonlySet<number>;
  month: ReadonlySet<number>;
  dayOfMonth: DayOfMonth;
  dayOfWeek: DayOfWeek;
};

export class CronError extends Error {}

const digits = (text: string) => (/^\d+$/.test(text) ? Number(text) : null);

const value = (text: string, field: Field) => {
  const named = field.names.indexOf(text.toLowerCase());

  if (named >= 0) return field.min + named;
  const number = digits(text);

  if (number === null) throw new CronError(`${field.name} field has an unreadable value "${text}"`);

  if (number < field.min || number > field.max)
    throw new CronError(`${field.name} field has ${number} outside ${field.min}-${field.max}`);

  return number;
};

const item = (text: string, field: Field, values: Set<number>) => {
  const [range = "", stepText, extra] = text.split("/");

  if (extra !== undefined) throw new CronError(`${field.name} field has an unreadable step`);
  const step = stepText === undefined ? 1 : digits(stepText);

  if (step === null || step < 1 || step > field.max - field.min)
    throw new CronError(`${field.name} field has a step outside 1-${field.max - field.min}`);

  let first = field.min;
  let last = field.max;

  if (range !== "*") {
    const [from = "", to, rest] = range.split("-");

    if (rest !== undefined) throw new CronError(`${field.name} field has an unreadable range`);
    first = value(from, field);
    // A value with a step runs to the end of the field, so `30/15` is 30 and 45.
    last = to === undefined ? (step === 1 ? first : field.max) : value(to, field);
  }

  if (first > last)
    throw new CronError(`${field.name} field has a descending range "${text}"; list the values`);

  for (let current = first; current <= last; current += step) values.add(current);
};

const field = (text: string, field: Field) => {
  if (text === "") throw new CronError(`${field.name} field is empty`);
  const items = text.split(",");
  const values = new Set<number>();

  for (const entry of items) {
    if (items.length > 1 && entry === "*")
      throw new CronError(`${field.name} field has a "*" inside a list; write "*" alone`);
    item(entry, field, values);
  }

  return values;
};

const dayOfMonth = (text: string): DayOfMonth => {
  if (text === "*") return { kind: "all" };

  if (text.startsWith("L")) {
    const weekday = text.endsWith("W") && text.length > 1;
    const rest = text.slice(1, weekday ? -1 : undefined);

    if (rest === "") return { kind: "last", offset: 0, weekday };
    const offset = rest.startsWith("-") ? digits(rest.slice(1)) : null;

    if (offset === null || offset < 1 || offset > 30)
      throw new CronError(`day of month field has an "L" offset outside 1-30 in "${text}"`);

    return { kind: "last", offset, weekday };
  }

  if (text.endsWith("W"))
    return { kind: "closestWeekday", day: value(text.slice(0, -1), dayOfMonthField) };

  return { kind: "days", days: field(text, dayOfMonthField) };
};

const dayOfWeek = (text: string): DayOfWeek => {
  if (text === "*") return { kind: "all" };

  // A bare `L` is day 7, which is Saturday in this numbering.
  if (text === "L") return { kind: "days", days: new Set([6]) };

  if (text.endsWith("L"))
    return { kind: "last", weekday: value(text.slice(0, -1), dayOfWeekField) - 1 };

  const [day, nth, extra] = text.split("#");

  if (nth !== undefined) {
    const count = digits(nth);

    if (extra !== undefined || count === null || count < 1 || count > 5)
      throw new CronError(`day of week field has a "#" count outside 1-5 in "${text}"`);

    return { kind: "nth", weekday: value(day ?? "", dayOfWeekField) - 1, nth: count };
  }

  return {
    kind: "days",
    days: new Set(Array.from(field(text, dayOfWeekField), (weekday) => weekday - 1)),
  };
};

/** Reads an expression, throwing a {@link CronError} that names the field at fault. */
export const parseCron = (expression: string): Cron => {
  const fields = expression.trim().split(/\s+/);

  if (fields.length !== 5)
    throw new CronError(
      `Expected 5 fields (minute hour day-of-month month day-of-week), found ${fields.length}`,
    );
  const [minute = "", hour = "", days = "", month = "", weekdays = ""] = fields;

  return {
    minute: field(minute, minuteField),
    hour: field(hour, hourField),
    dayOfMonth: dayOfMonth(days),
    month: field(month, monthField),
    dayOfWeek: dayOfWeek(weekdays),
  };
};

const dayMilliseconds = 86_400_000;

const minuteMilliseconds = 60_000;

const isWeekend = (weekday: number) => weekday === 0 || weekday === 6;

// Each `W` condition matches Cloudflare's: the named day moves back to Friday or forward to
// Monday, and never into another month.
const dayOfMonthMatches = (rule: DayOfMonth, day: number, weekday: number, last: number) => {
  switch (rule.kind) {
    case "all":
      return true;
    case "days":
      return rule.days.has(day);
    case "last": {
      const target = last - rule.offset;

      if (!rule.weekday) return day === target;

      if (rule.offset === 0)
        return (!isWeekend(weekday) && day === last) || (weekday === 5 && last - day < 3);

      return (
        (!isWeekend(weekday) && day === target) ||
        (weekday === 1 && day > target && day - target < 3) ||
        (weekday === 5 && day + 1 === target)
      );
    }

    case "closestWeekday":
      return (
        (!isWeekend(weekday) && day === rule.day) ||
        (weekday === 1 && day - 1 === rule.day) ||
        // The 1st is a Saturday, so the closest weekday inside the month is Monday the 3rd.
        (weekday === 1 && day === 3 && rule.day === 1) ||
        (weekday === 5 && day + 1 === rule.day) ||
        // The last day is a Sunday, so the closest weekday is the Friday two days before.
        (weekday === 5 && day + 2 === rule.day && rule.day === last)
      );
  }
};

const dayOfWeekMatches = (rule: DayOfWeek, day: number, weekday: number, last: number) => {
  switch (rule.kind) {
    case "all":
      return true;
    case "days":
      return rule.days.has(weekday);
    case "last":
      return weekday === rule.weekday && day + 7 > last;
    case "nth":
      return weekday === rule.weekday && Math.floor((day - 1) / 7) + 1 === rule.nth;
  }
};

// With both day fields restricted, a day matches either, so `0 0 1 * MON` fires on the first of
// each month and on every Monday. Only a literal `*` leaves a day field unrestricted.
const dayMatches = (cron: Cron, epochDay: number) => {
  const date = new Date(epochDay * dayMilliseconds);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;

  if (!cron.month.has(month)) return false;
  const day = date.getUTCDate();
  const weekday = date.getUTCDay();
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const byMonth = dayOfMonthMatches(cron.dayOfMonth, day, weekday, last);
  const byWeek = dayOfWeekMatches(cron.dayOfWeek, day, weekday, last);
  const monthRestricted = cron.dayOfMonth.kind !== "all";
  const weekRestricted = cron.dayOfWeek.kind !== "all";

  if (monthRestricted && weekRestricted) return byMonth || byWeek;

  return monthRestricted ? byMonth : weekRestricted ? byWeek : true;
};

// The calendar repeats every 400 years, so an expression without a match in that span never
// matches, such as `0 0 30 2 *`.
const lookaheadDays = 146_097;

/** The first occurrence strictly after `after`, in milliseconds, or null if there is none. */
export const nextCronOccurrence = (cron: Cron, after: number) => {
  const start = Math.floor(after / minuteMilliseconds) + 1;
  const firstDay = Math.floor(start / 1440);
  let from = start % 1440;

  for (let epochDay = firstDay; epochDay < firstDay + lookaheadDays; epochDay++, from = 0) {
    if (!dayMatches(cron, epochDay)) continue;

    for (let minuteOfDay = from; minuteOfDay < 1440; minuteOfDay++)
      if (cron.hour.has(Math.floor(minuteOfDay / 60)) && cron.minute.has(minuteOfDay % 60))
        return (epochDay * 1440 + minuteOfDay) * minuteMilliseconds;
  }

  return null;
};
