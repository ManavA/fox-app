// oxlint-disable effecttsgo/node-builtin-import -- the test reads the catalogs as files.
import * as NodeFS from "node:fs";

import { expect, it } from "vite-plus/test";

const translations = new URL("./translations/", import.meta.url);
const oldName = /T3[ -](?!Tools)|T3(?= ?[ホ홈主])/;

it.each(NodeFS.readdirSync(translations))("%s calls the app Fox", (file) => {
  const catalog = JSON.parse(NodeFS.readFileSync(new URL(file, translations), "utf8")) as Record<
    string,
    unknown
  >;
  expect(
    Object.values(catalog)
      .map((text) => JSON.stringify(text))
      .filter((text) => oldName.test(text)),
  ).toEqual([]);
});

it("calls the app Fox on the waiting screen", () => {
  const html = NodeFS.readFileSync(new URL("../../../web/index.html", import.meta.url), "utf8");
  expect(html).toContain("Fox opens when it's done.");
  expect(html).not.toMatch(/T3 Code/);
});
