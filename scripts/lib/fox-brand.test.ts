import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { brandFoxDirectory, brandFoxText } from "./fox-brand.ts";

it.each([
  ["Open T3 Code using the pairing URL.", "Open Fox using the pairing URL."],
  ["T3 Code's tools", "Fox's tools"],
  ["Ein anderer T3-Code-Server", "Ein anderer Fox-Server"],
  [
    "T3 Code sends data to T3 Tools, the makers of T3 Code.",
    "Fox sends data to T3 Tools, the makers of T3 Code.",
  ],
  ["T3 Code (Alpha)", "T3 Code (Alpha)"],
  ["/Applications/T3 Code.app", "/Applications/T3 Code.app"],
  ["T3 Code/0.200.0", "T3 Code/0.200.0"],
  ["T3-Code-0.1.17-x64.AppImage", "T3-Code-0.1.17-x64.AppImage"],
])("%s", (text, branded) => {
  assert.equal(brandFoxText(text), branded);
});

it.layer(NodeServices.layer)("brandFoxDirectory", (it) => {
  it.effect("keeps the theme and group labels in a branded web chunk", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const chunk = path.join(directory, "themes.js");
      const names = 'const t={id:"fox-t3-code",label:"T3 Code"},g={fox:"Fox","t3-code":"T3 Code"};';
      yield* fs.writeFileString(chunk, `${names}const help="Open T3 Code";`);

      assert.equal(yield* brandFoxDirectory(directory), 1);
      assert.equal(yield* fs.readFileString(chunk), `${names}const help="Open Fox";`);
    }),
  );

  it.effect("brands built text and keeps license notices", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const main = path.join(directory, "assets/main.js");
      const licenses = path.join(directory, "third-party-licenses.json");
      yield* fs.makeDirectory(path.join(directory, "assets"));
      yield* fs.writeFileString(main, "T3 Code");
      yield* fs.writeFileString(licenses, "T3 Code");

      assert.equal(yield* brandFoxDirectory(directory), 1);
      assert.equal(yield* fs.readFileString(main), "Fox");
      assert.equal(yield* fs.readFileString(licenses), "T3 Code");
    }),
  );
});
