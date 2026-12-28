import { nativeImage } from "electron";

const fox = [
  "................",
  ".#............#.",
  ".##..........##.",
  ".###........###.",
  ".####......####.",
  ".#####....#####.",
  "..############..",
  "..############..",
  ".##############.",
  "..###..##..###..",
  "...##########...",
  "....########....",
  ".....######.....",
  "......####......",
  ".......##.......",
  "................",
];

const digits = [
  ["111", "101", "101", "101", "111"],
  ["010", "110", "010", "010", "111"],
  ["111", "001", "111", "100", "111"],
  ["111", "001", "111", "001", "111"],
  ["101", "101", "111", "001", "001"],
  ["111", "100", "111", "001", "111"],
  ["111", "100", "111", "101", "111"],
  ["111", "001", "010", "010", "010"],
  ["111", "101", "111", "101", "111"],
  ["111", "101", "111", "001", "111"],
  ["000", "010", "111", "010", "000"],
];

export function attentionTrayImage(template: boolean, count = 0) {
  const label = count > 99 ? "99+" : count > 0 ? String(count) : "";
  const width = 16 + label.length * 4;
  const image = nativeImage.createEmpty();
  for (const scale of [1, 2]) {
    const bitmap = Buffer.alloc(width * 16 * scale ** 2 * 4);
    const pixel = (x: number, y: number, shade: number) => {
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const offset = ((y * scale + dy) * width * scale + x * scale + dx) * 4;
          bitmap.fill(shade, offset, offset + 3);
          bitmap[offset + 3] = 255;
        }
      }
    };
    for (const [y, row] of fox.entries()) {
      for (const [x, bit] of Array.from(row).entries()) {
        if (bit === "#") pixel(x, y, template ? 0 : 190);
      }
    }
    for (const [index, character] of Array.from(label).entries()) {
      const digit = digits[character === "+" ? 10 : Number(character)] ?? [];
      for (const [y, row] of digit.entries()) {
        for (const [x, bit] of Array.from(row).entries()) {
          if (bit === "1") pixel(16 + index * 4 + x, 6 + y, 190);
        }
      }
    }
    image.addRepresentation({
      scaleFactor: scale,
      width: width * scale,
      height: 16 * scale,
      buffer: bitmap,
    });
  }
  image.setTemplateImage(template);
  return image;
}
