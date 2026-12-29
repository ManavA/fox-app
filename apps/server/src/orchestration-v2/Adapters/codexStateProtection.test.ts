import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { codexStateProtection } from "./codexStateProtection.ts";

const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "fox-state-" }));
  const baseDir = `${home}/.fox`;
  const stateDir = `${baseDir}/userdata`;
  for (const name of ["secrets", "attachments", "device/bin", "device/targets", "new-in-2030"]) {
    yield* fs.makeDirectory(`${stateDir}/${name}`, { recursive: true });
  }
  yield* fs.writeFileString(`${stateDir}/settings.json`, "{}");
  yield* fs.makeDirectory(`${baseDir}/worktrees/repo/one`, { recursive: true });
  yield* fs.makeDirectory(`${home}/project`);
  return { fs, home, baseDir, stateDir };
});

it.layer(NodeServices.layer)("Fox's own files and a limited Codex agent", (it) => {
  it.effect("are read-only, and hidden where an agent has no use for them", () =>
    Effect.gen(function* () {
      const { baseDir, stateDir } = yield* makeHome;
      const { config } = yield* codexStateProtection({ baseDir, stateDir });
      const { extends: parent, filesystem } = config["permissions.fox-workspace"];
      assert.strictEqual(parent, ":workspace");
      assert.strictEqual(filesystem[baseDir], "read");
      for (const name of [
        "secrets",
        "settings.json",
        "device/targets",
        "new-in-2030",
        // Not there yet.
        "statev2.sqlite",
        "statev2.sqlite-wal",
        "terminal-host",
      ]) {
        assert.strictEqual(filesystem[`${stateDir}/${name}`], "deny", name);
      }
      for (const name of ["attachments", "device", "device/bin"]) {
        assert.notProperty(filesystem, `${stateDir}/${name}`);
      }
      const readOnly = config["permissions.fox-read-only"];
      assert.deepEqual(readOnly, { extends: ":read-only", filesystem });
    }).pipe(Effect.scoped),
  );

  it.effect("hide only the login of a Codex home that Fox keeps there", () =>
    Effect.gen(function* () {
      const { fs, baseDir, stateDir } = yield* makeHome;
      const codexHome = `${stateDir}/providers/codex/work/shadow`;
      yield* fs.makeDirectory(`${codexHome}/skills`, { recursive: true });
      yield* fs.writeFileString(`${codexHome}/auth.json`, "{}");
      yield* fs.makeDirectory(`${stateDir}/providers/codex/other/shadow`, { recursive: true });
      const { config } = yield* codexStateProtection({ baseDir, stateDir, codexHome });
      const { filesystem } = config["permissions.fox-workspace"];
      assert.strictEqual(filesystem[`${codexHome}/auth.json`], "deny");
      assert.strictEqual(filesystem[`${stateDir}/providers/codex/other`], "deny");
      assert.notProperty(filesystem, `${codexHome}/skills`);
      assert.notProperty(filesystem, `${stateDir}/providers`);
    }).pipe(Effect.scoped),
  );

  it.effect("allow writing beside them and in the agent's own worktree", () =>
    Effect.gen(function* () {
      const { fs, home, baseDir, stateDir } = yield* makeHome;
      const { canWriteIn } = yield* codexStateProtection({ baseDir, stateDir });
      yield* fs.symlink(baseDir, `${home}/project/link`);
      const expected: ReadonlyArray<readonly [string, boolean]> = [
        [`${home}/project`, true],
        [home, true],
        [`${baseDir}/worktrees/repo/one`, true],
        [`${baseDir}/scratch/chat`, true],
        // Codex could rename a folder on the way to the state folder.
        [home.slice(0, home.lastIndexOf("/")), false],
        ["/", false],
        [baseDir, false],
        [`${baseDir}/worktrees`, false],
        [stateDir, false],
        [`${stateDir}/secrets`, false],
        [`${home}/project/link`, false],
      ];
      for (const [folder, allowed] of expected) {
        assert.strictEqual(yield* canWriteIn([folder], true), allowed, folder);
      }
      assert.isFalse(yield* canWriteIn([`${home}/project`, baseDir], true));
      // An older Codex.
      assert.isFalse(yield* canWriteIn([home], false));
      assert.isTrue(yield* canWriteIn([`${home}/project`], false));
      assert.isTrue(yield* canWriteIn([`${baseDir}/worktrees/repo/one`], false));
    }).pipe(Effect.scoped),
  );

  it.effect("cannot be protected behind a link that the agent can replace", () =>
    Effect.gen(function* () {
      const { fs, home, baseDir } = yield* makeHome;
      yield* fs.makeDirectory(`${home}/user`);
      yield* fs.symlink(baseDir, `${home}/user/.fox`);
      const linked = `${home}/user/.fox`;
      const { canWriteIn, config } = yield* codexStateProtection({
        baseDir: linked,
        stateDir: `${linked}/userdata`,
      });
      assert.isFalse(yield* canWriteIn([`${home}/user`], true));
      assert.isTrue(yield* canWriteIn([`${home}/project`], true));
      // A link above the project is out of the agent's reach, as where /home is one.
      yield* fs.symlink(home, `${home}/project/way`);
      const above = yield* codexStateProtection({
        baseDir: `${home}/project/way/.fox`,
        stateDir: `${home}/project/way/.fox/userdata`,
      });
      assert.isTrue(yield* above.canWriteIn([`${baseDir}/worktrees/repo/one`], true));
      assert.isFalse(yield* above.canWriteIn([`${home}/project`], true));
      const { filesystem } = config["permissions.fox-workspace"];
      assert.strictEqual(filesystem[baseDir], "read");
      assert.strictEqual(filesystem[`${baseDir}/userdata/secrets`], "deny");
    }).pipe(Effect.scoped),
  );
});
