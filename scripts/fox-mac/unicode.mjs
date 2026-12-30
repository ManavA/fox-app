// Generate VT properties without fetching uucode. Classify continuations
// with the pinned web VT's public width API, including emoji variation bases.
import * as NodeFS from "node:fs";
const wasm = new URL("../../packages/terminal-ghostty/src/vendor/ghostty-vt.wasm", import.meta.url);
const {
  instance: { exports: vt },
} = await WebAssembly.instantiate(NodeFS.readFileSync(wasm));
const p = vt.ghostty_wasm_alloc(16);
const pair = new Uint32Array(vt.memory.buffer, p, 2);
const result = new Uint8Array(vt.memory.buffer, p + 8, 1);
function joins(a, b) {
  pair[0] = a;
  pair[1] = b;
  return vt.ghostty_unicode_grapheme_width(p, 2, p + 8) === 2;
}
const classes = {
  other: 65,
  extend: 0x301,
  zwj: 0x200d,
  extended_pictographic: 0x1f600,
  modifier_base: 0x1f44b,
  emoji_modifier: 0x1f3fb,
  regional: 0x1f1e6,
  prepend: 0x600,
  l: 0x1100,
  v: 0x1160,
  t: 0x11a8,
  lv: 0xac00,
  lvt: 0xac01,
};
function group(cp) {
  if (cp === classes.zwj) return "zwj";
  if (cp >= 0x1f3fb && cp <= 0x1f3ff) return "emoji_modifier";
  if (joins(65, cp)) return "extend";
  if (joins(cp, 65)) return "prepend";
  if (joins(cp, classes.emoji_modifier)) return "modifier_base";
  if (/\p{Extended_Pictographic}/u.test(String.fromCodePoint(cp))) return "extended_pictographic";
  if (joins(cp, classes.regional)) return "regional";
  if (cp >= 0xac00 && cp <= 0xd7a3) return (cp - 0xac00) % 28 ? "lvt" : "lv";
  for (const k of ["l", "v", "t"]) if (joins(cp, classes[k]) && joins(classes[k], cp)) return k;
  return "other";
}
const props = Buffer.alloc(2 * 0x110000);
const names = Object.keys(classes);
for (let cp = 0; cp <= 0x10ffff; cp++) {
  const width = vt.ghostty_unicode_codepoint_width(cp);
  const zero = joins(classes.prepend, cp) && result[0] < 2;
  const vs = joins(cp, width === 2 ? 0xfe0e : 0xfe0f) && result[0] !== width;
  props.writeUInt16LE(width | (zero << 2) | (names.indexOf(group(cp)) << 3) | (vs << 8), cp * 2);
}
NodeFS.writeFileSync("src/unicode/props.bin", props);
NodeFS.writeFileSync(
  "src/unicode/props_table.zig",
  `
const Properties = @import("props.zig").Properties;
pub const table = struct {
    pub inline fn get(cp: u21) Properties {
        if (cp > 0x10ffff) return .{ .width = 1 };
        const data = @embedFile("props.bin");
        const offset = @as(usize, cp) * 2;
        return @bitCast(@as(u16, data[offset]) | (@as(u16, data[offset+1]) << 8));
    }
};
`,
);
NodeFS.writeFileSync(
  "unicode.zig",
  `
pub const types = struct {
    pub const GraphemeBreakNoControl = enum(u5) { ${names.join(", ")} };
};
pub const grapheme = struct {
    const G = types.GraphemeBreakNoControl;
    pub const BreakState = enum(u3) {
        default, paired, pict, joined,
        pub const table_len = 4;
        pub fn fromTableIndex(i: usize) BreakState { return @enumFromInt(i); }
    };
    fn pict(g: G) bool { return g == .extended_pictographic or g == .modifier_base; }
    pub fn computeGraphemeBreakNoControl(a: G, b: G, s: *BreakState) bool {
        const pairs = [_]u32{ ${Object.values(classes)
          .map((a) => Object.values(classes).reduce((mask, b, i) => mask | (joins(a, b) << i), 0))
          .join(", ")} };
        const prev = s.*;
        s.* = .default;
        if (a == .regional and b == .regional) {
            if (prev == .paired) return true;
            s.* = .paired;
        }
        if (pict(a) or prev == .pict) {
            if (b == .extend or b == .emoji_modifier) s.* = .pict;
            if (b == .zwj) s.* = .joined;
        }
        if (prev == .joined and pict(b)) return false;
        return pairs[@intFromEnum(a)] & (@as(u32,1) << @intFromEnum(b)) == 0;
    }
};
`,
);
