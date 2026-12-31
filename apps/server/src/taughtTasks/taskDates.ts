import type { TaskField } from "@t3tools/contracts/taughtTasks";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MONTH = `(?:${MONTHS.join("|")})`;

export interface Day {
  readonly year: number;
  /** 1 to 12. */
  readonly month: number;
  readonly day: number;
}

type Read = (parts: ReadonlyArray<string>) => Day;
const monthOf = (name: string | undefined) => MONTHS.indexOf(name ?? "") + 1;

/** Longer forms first, so that a day is not read as its month. */
const FORMS: ReadonlyArray<readonly [format: string, pattern: string, read: Read]> = [
  ["yyyy-MM-dd", "(\\d{4})-(\\d{2})-(\\d{2})", ([y, m, d]) => day(y, m, d)],
  ["yyyyMMdd", "(20\\d{2})(\\d{2})(\\d{2})", ([y, m, d]) => day(y, m, d)],
  ["dd.MM.yyyy", "(\\d{2})\\.(\\d{2})\\.(\\d{4})", ([d, m, y]) => day(y, m, d)],
  ["MM/dd/yyyy", "(\\d{2})/(\\d{2})/(\\d{4})", ([m, d, y]) => day(y, m, d)],
  ["dd/MM/yyyy", "(\\d{2})/(\\d{2})/(\\d{4})", ([d, m, y]) => day(y, m, d)],
  ["M/d/yyyy", "(\\d{1,2})/(\\d{1,2})/(\\d{4})", ([m, d, y]) => day(y, m, d)],
  ["MMMM d, yyyy", `(${MONTH}) (\\d{1,2}), (\\d{4})`, ([m, d, y]) => day(y, monthOf(m), d)],
  ["d MMMM yyyy", `(\\d{1,2}) (${MONTH}) (\\d{4})`, ([d, m, y]) => day(y, monthOf(m), d)],
  ["MMMM yyyy", `(${MONTH}) (\\d{4})`, ([m, y]) => day(y, monthOf(m), 1)],
  ["yyyy-MM", "(\\d{4})-(\\d{2})", ([y, m]) => day(y, m, 1)],
];

const day = (y: unknown, m: unknown, d: unknown): Day => ({
  year: Number(y),
  month: Number(m),
  day: Number(d),
});

const lastDay = ({ year, month }: Day) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const isDay = (value: Day) =>
  value.year >= 1970 &&
  value.year < 2200 &&
  value.month >= 1 &&
  value.month <= 12 &&
  value.day >= 1 &&
  value.day <= lastDay(value);

const count = (value: Day) => Math.round(Date.UTC(value.year, value.month - 1, value.day) / 864e5);
const months = (value: Day) => value.year * 12 + value.month - 1;
const hasDay = (format: string) => /d/u.test(format);

const write = (format: string, value: Day) =>
  format.replaceAll(/yyyy|MMMM|MM|M|dd|d/gu, (part) => {
    if (part === "yyyy") return String(value.year).padStart(4, "0");
    if (part === "MMMM") return MONTHS[value.month - 1] ?? "";
    const number = String(part.startsWith("M") ? value.month : value.day);
    return part.length === 2 ? number.padStart(2, "0") : number;
  });

type When = NonNullable<TaskField["date"]>;

/** How far a date is from the day of the recording. Absent when nothing links the two. */
const relate = (value: Day, today: Day): Pick<When, "from" | "shift"> | undefined => {
  const apart = months(value) - months(today);
  if (value.day === 1 && today.day !== 1 && Math.abs(apart) <= 2)
    return { from: "month-start", shift: apart };
  if (value.day === lastDay(value) && today.day !== lastDay(today) && Math.abs(apart) <= 2)
    return { from: "month-end", shift: apart };
  const days = count(value) - count(today);
  return Math.abs(days) <= 31 ? { from: "today", shift: days } : undefined;
};

export interface FoundDate {
  readonly text: string;
  readonly at: number;
  readonly date?: When;
}

export const findDate = (text: string, today: Day): FoundDate | undefined => {
  for (const [format, pattern, read] of FORMS) {
    const match = new RegExp(`(?<![\\d\\p{L}])${pattern}(?![\\d\\p{L}])`, "u").exec(text);
    if (match === null) continue;
    const value = read(match.slice(1));
    if (!isDay(value)) continue;
    const found = { text: match[0], at: match.index };
    if (!hasDay(format)) {
      const shift = months(value) - months(today);
      return Math.abs(shift) <= 12
        ? { ...found, date: { format, from: "month-start", shift } }
        : found;
    }
    // 03/04 reads both ways. The one near the recording is meant.
    const other = format === "MM/dd/yyyy" ? { ...value, day: value.month, month: value.day } : value;
    const swapped =
      isDay(other) && Math.abs(count(other) - count(today)) < Math.abs(count(value) - count(today));
    const near = relate(swapped ? other : value, today);
    return near === undefined
      ? found
      : { ...found, date: { format: swapped ? "dd/MM/yyyy" : format, ...near } };
  }
  return undefined;
};

export const dateFor = ({ format, from, shift }: When, today: Day) => {
  if (from === "today") {
    const moved = new Date((count(today) + shift) * 864e5);
    return write(
      format,
      day(moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate()),
    );
  }
  const month = months(today) + shift;
  const start = { year: Math.floor(month / 12), month: (month % 12) + 1, day: 1 };
  return write(format, from === "month-start" ? start : { ...start, day: lastDay(start) });
};
