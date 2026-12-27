import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  driveOfPath,
  findDisconnectedFolder,
  formatDisconnectedFolder,
  parseDisconnectedFolder,
} from "./disconnectedFolder.ts";

it.each([
  ["/Volumes/My Disk/fox/caches", "My Disk"],
  ["/run/media/me/Disk/fox", "Disk"],
  ["/media/me/Disk", "Disk"],
  ["D:\\fox", "D:"],
  ["/Users/me/code", undefined],
])("reads the drive of %s", (path, name) => {
  expect(driveOfPath(path)?.name).toBe(name);
});

it.each([
  { folder: "/Volumes/My Disk/fox", drive: "My Disk" },
  { folder: "/data/fox", drive: null },
])("reads back what the server printed about $folder", (missing) => {
  expect(
    parseDisconnectedFolder(`Starting\n${formatDisconnectedFolder(missing)}\n    at run\n`),
  ).toEqual(missing);
});

it.layer(NodeServices.layer)("findDisconnectedFolder", (it) => {
  it.effect("tells a link that leads nowhere from a folder that was never made", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const target = path.join(root, "disk/caches");
      const link = path.join(root, "caches");
      yield* fs.symlink(target, link);
      yield* fs.symlink("/Volumes/No Such Disk/fox", path.join(root, "tools"));

      expect(yield* findDisconnectedFolder(path.join(root, "never"))).toBeUndefined();
      expect(yield* findDisconnectedFolder(link)).toEqual({ folder: target, drive: null });
      expect(yield* findDisconnectedFolder(path.join(link, "a/b"))).toEqual({
        folder: target,
        drive: null,
      });
      expect(yield* findDisconnectedFolder(path.join(root, "tools"))).toEqual({
        folder: "/Volumes/No Such Disk/fox",
        drive: "No Such Disk",
      });
      // A folder on the drive itself, without a link; the nearest missing folder is named.
      expect(yield* findDisconnectedFolder("/Volumes/No Such Disk/code")).toEqual({
        folder: "/Volumes/No Such Disk/code",
        drive: "No Such Disk",
      });

      yield* fs.makeDirectory(target, { recursive: true });
      expect(yield* findDisconnectedFolder(link)).toBeUndefined();
    }),
  );
});
