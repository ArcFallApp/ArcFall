/**
 * One calendar table: what the app wears on a given (local) day. Every decoration reads this and
 * nothing else decides by date. Special days live in TABLE keyed "MM-DD"; any other day wears its
 * season. Pure: no clock, no settings — `useDayDecor` adds those.
 */

export type Season = "winter" | "spring" | "summer" | "autumn";
export type DayId = "oct29" | "apr23" | "may19" | "aug30" | "mar18" | "nov10"
  | "sep26" | "dec15" | "mar21" | "hidrellez" | "newYear";
export type GreetIcon = "moonStar" | "ribbon" | "gokturk" | "tulip" | "rose" | "spark";
export type GreetTone = "warm" | "muted" | "grey";
export type SparkTone = "firuze" | "gold" | "redWhite" | "plain";
export interface DecorText { key: string; values?: { n?: number; y?: number; date?: [day: number, month: number, year: number] } }
export interface DayDecor {
  season: Season;
  day: DayId | null;
  line: { colors: string[]; flowing: boolean; thick: boolean };
  greeting: { text: DecorText; icon: GreetIcon | null; tone: GreetTone } | null;
  bubble: { name: DecorText; sub: DecorText } | null;
  beamMs: number | null;
  heroFilter: string | null;
  noSnow: boolean;
  /** Snow, the snowman and the winter snow on Türük and the URL bar: winter days that are not "no snow". */
  snow: boolean;
  sparkTone: SparkTone;
  opening: "oct29" | "apr23" | null;
  /** New Year's days: the year Türük's bubble sums up (31 Dec → this one, 1 Jan → the one just gone). */
  summaryYear: number | null;
  /** New Year's days: the snowman's one message. */
  snowman: DecorText | null;
}

const A = "var(--accent)";
const RW = ["#e30a17", "#ffffff", "#e30a17", "#ffffff", "#e30a17"];
const GOLD = [A, "#d9a441", A, "#d9a441", A];
const NOV10_GREY = ["#3a3a3a", "#5a5a5a", "#3a3a3a"];
const NEVRUZ = ["#d9483b", "#e0a43a", "#7fb07a", "#e0a43a", "#d9483b"];
const HIDRELLEZ = ["#c9566f", "#7fb07a", "#c9566f", "#7fb07a", "#c9566f"];
const NEW_YEAR = ["#e0b85a", "#f4efe4", "#e0b85a", "#f4efe4", "#e0b85a"];

const SEASON_LINE: Record<Season, string[]> = {
  winter: [A, "#d6eef2", "#3d7fe0", "#d6eef2", A],
  spring: [A, "#86cf8e", A, "#e3a3b8", A],
  summer: [A, "#f2c14e", A, "#f2c14e", A],
  autumn: [A, "#d98a4a", "#b8553a", "#d98a4a", A]
};

/** sub: "since" = counted from that year; "own" = decor.<day>.sub with no values; "nov10"/"newYear" special. */
type Sub = { since: number } | "own" | "nov10" | "newYear";
interface Row {
  day: DayId;
  colors: string[];
  flowing: boolean;
  icon: GreetIcon;
  tone: GreetTone;
  sub: Sub;
  beamMs: number | null;
  spark: SparkTone;
  noSnow?: boolean;
  heroFilter?: string;
  opening?: "oct29" | "apr23";
}

const TABLE: Record<string, Row> = {
  "10-29": { day: "oct29", colors: RW, flowing: true, icon: "moonStar", tone: "warm", sub: { since: 1923 }, beamMs: 2600, spark: "redWhite", noSnow: true, opening: "oct29" },
  "04-23": { day: "apr23", colors: RW, flowing: true, icon: "moonStar", tone: "warm", sub: { since: 1920 }, beamMs: 2600, spark: "redWhite", opening: "apr23" },
  "05-19": { day: "may19", colors: RW, flowing: true, icon: "moonStar", tone: "warm", sub: { since: 1919 }, beamMs: 2600, spark: "redWhite" },
  "08-30": { day: "aug30", colors: RW, flowing: true, icon: "moonStar", tone: "warm", sub: { since: 1922 }, beamMs: 2600, spark: "redWhite" },
  "03-18": { day: "mar18", colors: RW, flowing: false, icon: "moonStar", tone: "muted", sub: { since: 1915 }, beamMs: 4200, spark: "plain" },
  "11-10": { day: "nov10", colors: NOV10_GREY, flowing: false, icon: "ribbon", tone: "grey", sub: "nov10", beamMs: null, spark: "plain", noSnow: true, heroFilter: "grayscale(1) brightness(2.1) contrast(1.1)" },
  "09-26": { day: "sep26", colors: GOLD, flowing: true, icon: "gokturk", tone: "warm", sub: { since: 1932 }, beamMs: 2600, spark: "firuze" },
  "12-15": { day: "dec15", colors: GOLD, flowing: true, icon: "gokturk", tone: "warm", sub: { since: 1893 }, beamMs: 2600, spark: "firuze" },
  "03-21": { day: "mar21", colors: NEVRUZ, flowing: true, icon: "tulip", tone: "warm", sub: "own", beamMs: 2600, spark: "firuze" },
  "05-05": { day: "hidrellez", colors: HIDRELLEZ, flowing: true, icon: "rose", tone: "warm", sub: "own", beamMs: 2600, spark: "firuze" },
  "05-06": { day: "hidrellez", colors: HIDRELLEZ, flowing: true, icon: "rose", tone: "warm", sub: "own", beamMs: 2600, spark: "firuze" },
  "12-31": { day: "newYear", colors: NEW_YEAR, flowing: true, icon: "spark", tone: "warm", sub: "newYear", beamMs: 2600, spark: "gold" },
  "01-01": { day: "newYear", colors: NEW_YEAR, flowing: true, icon: "spark", tone: "warm", sub: "newYear", beamMs: 2600, spark: "gold" }
};

export function seasonOf(month: number): Season {
  if (month === 12 || month <= 2) return "winter";
  if (month <= 5) return "spring";
  if (month <= 8) return "summer";
  return "autumn";
}

const pad = (n: number) => String(n).padStart(2, "0");

/** An ordinary day of the date's season, whatever the table says (also "special days" off). */
export function seasonDecor(date: Date): DayDecor {
  const season = seasonOf(date.getMonth() + 1);
  return {
    season,
    day: null,
    line: { colors: SEASON_LINE[season], flowing: true, thick: false },
    greeting: null,
    bubble: null,
    beamMs: null,
    heroFilter: null,
    noSnow: false,
    snow: season === "winter",
    sparkTone: "firuze",
    opening: null,
    summaryYear: null,
    snowman: null
  };
}

export function dayDecor(date: Date): DayDecor {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const dom = date.getDate();
  const season = seasonOf(month);
  const row = TABLE[`${pad(month)}-${pad(dom)}`];

  if (!row) return seasonDecor(date);

  const nextYear = month === 12 ? year + 1 : year;
  const greetText: DecorText = row.sub === "newYear"
    ? { key: `decor.${row.day}.greet`, values: { y: nextYear } }
    : { key: `decor.${row.day}.greet` };
  let sub: DecorText;
  if (row.sub === "own") sub = { key: `decor.${row.day}.sub` };
  else if (row.sub === "nov10") sub = { key: "decor.nov10.sub", values: { n: year - 1938 } };
  else if (row.sub === "newYear") sub = { key: "decor.newYear.sub", values: { y: nextYear } };
  else sub = { key: "decor.sub.since", values: { date: [dom, month, row.sub.since], n: year - row.sub.since } };

  return {
    season,
    day: row.day,
    line: { colors: row.colors, flowing: row.flowing, thick: true },
    greeting: { text: greetText, icon: row.icon, tone: row.tone },
    bubble: { name: { key: `decor.${row.day}.name` }, sub },
    beamMs: row.beamMs,
    heroFilter: row.heroFilter ?? null,
    noSnow: row.noSnow ?? false,
    snow: season === "winter" && !row.noSnow,
    sparkTone: row.spark,
    opening: row.opening ?? null,
    summaryYear: row.day === "newYear" ? (month === 12 ? year : year - 1) : null,
    snowman: row.day === "newYear" ? { key: "decor.newYear.snowman", values: { y: nextYear } } : null
  };
}
