import { expect, it } from "vite-plus/test";

import english from "./translations/en.json";

const catalogs = import.meta.glob<Record<string, unknown>>("./translations/*.json", {
  eager: true,
  import: "default",
});

// The other app, its published numbers, and names that other programs show.
const NAMES_THE_OTHER_APP = [
  "GitHub and Google sign-in would open T3 Code",
  "of people in T3 Code.",
  "The ranking only compares what people spent in T3 Code.",
  "Everyone in T3 Code",
  "Disconnect T3 Code in ChatGPT's settings too.",
  'Revoke \\"T3 Code · …\\"',
  "T3 Code SnapShots",
  "The T3 Code GNOME extension",
];
const allowed = new Set(
  Object.entries(english).flatMap(([key, text]) =>
    NAMES_THE_OTHER_APP.some((name) => JSON.stringify(text).includes(name)) ? [key] : [],
  ),
);

it.each(Object.keys(catalogs))("%s calls this app Fox", (file) => {
  const left = Object.entries(catalogs[file]!).filter(
    ([key, text]) => !allowed.has(key) && /T3(?![ -]Chat|CODE_HOME)/.test(JSON.stringify(text)),
  );
  expect(left).toEqual([]);
});
