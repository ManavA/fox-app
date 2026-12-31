import { expect, it } from "vite-plus/test";

import { forgetComputer, tunnelFetch } from "./computerTunnel";

const settled = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });

it("deletes the keys of a removed computer and no others", async () => {
  const opening = indexedDB.open("fox-link", 1);
  opening.addEventListener("upgradeneeded", () => opening.result.createObjectStore("computers"));
  const database = await settled(opening);
  const computers = () => database.transaction("computers", "readwrite").objectStore("computers");
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
  ]);
  const removed = "0a.fox-link.invalid";
  const kept = "0b.fox-link.invalid";
  await settled(computers().put({ key, environmentId: "removed" }, removed));
  // A scan that was not finished has a key of its own.
  await settled(computers().put({ key, environmentId: "removed" }, `new ${removed}`));
  await settled(computers().put({ key, environmentId: "kept" }, kept));

  await forgetComputer("removed");

  expect(await settled(computers().getAllKeys())).toEqual([kept]);
  await expect(tunnelFetch(`https://${removed}/`)).rejects.toThrow("not paired");
  await settled(computers().clear());
  database.close();
});
