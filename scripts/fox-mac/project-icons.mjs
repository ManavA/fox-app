import * as NodeFSP from "node:fs/promises";

const root = new URL("../../apps/web/node_modules/lucide-react/", import.meta.url);
const output = new URL("../../apps/mac/Sources/FoxMac/ProjectArtwork/", import.meta.url);
const { default: icons } = await import(new URL("dist/esm/dynamicIconImports.js", root));
const images = {};
for (const name of Object.keys(icons).sort()) {
  const { __iconNode } = await icons[name]();
  if (!__iconNode) continue;
  images[name] = __iconNode
    .map(([tag, props]) => {
      const attributes = Object.entries(props)
        .filter(([key]) => key !== "key")
        .map(
          ([key, value]) =>
            `${key}="${String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`,
        );
      return `<${tag} ${attributes.join(" ")}/>`;
    })
    .join("");
}
await NodeFSP.writeFile(new URL("Lucide.json", output), JSON.stringify(images) + "\n");
await NodeFSP.copyFile(new URL("LICENSE", root), new URL("Lucide-LICENSE.txt", output));
