// The upstream package imports the external Wuffs dependency for these
// operations. Keep the lib build offline using macOS libz and scalar RGBA.
const std = @import("std");
const Allocator = std.mem.Allocator;
const Failure = error{ WuffsError, Overflow, OutOfMemory };

pub const zlib = struct {
    extern fn uncompress([*]u8, *usize, [*]const u8, usize) c_int;

    pub fn decode(a: Allocator, data: []const u8, limit: usize, hint: ?usize) Failure![]u8 {
        const cap = @min(limit, 16 * 1024 * 1024);
        var size: usize = @min(cap, hint orelse 65536);
        while (size > 0) {
            const buf = try a.alloc(u8, size);
            defer a.free(buf);
            var n: usize = size;
            const status = uncompress(buf.ptr, &n, data.ptr, data.len);
            if (status == 0) return a.dupe(u8, buf[0..n]);
            if (status != -5 or size == cap) return error.WuffsError;
            size = @min(cap, size * 2);
        }
        return error.Overflow;
    }
};

pub const swizzle = struct {
    fn expand(a: Allocator, data: []const u8, comptime channels: usize) Failure![]u8 {
        const count = data.len / channels;
        const out = try a.alloc(u8, count * 4);
        for (0..count) |i| {
            const p = data[i * channels ..];
            @memcpy(out[i * 4 ..][0..4], &[_]u8{
                p[0],                              if (channels == 3) p[1] else p[0],
                if (channels == 3) p[2] else p[0], if (channels == 2) p[1] else 255,
            });
        }
        return out;
    }
    pub fn rgbToRgba(a: Allocator, data: []const u8) Failure![]u8 {
        return expand(a, data, 3);
    }
    pub fn gToRgba(a: Allocator, data: []const u8) Failure![]u8 {
        return expand(a, data, 1);
    }
    pub fn gaToRgba(a: Allocator, data: []const u8) Failure![]u8 {
        return expand(a, data, 2);
    }
    pub fn rgbaSrcOver(dst: []u8, src: []const u8) void {
        for (0..src.len / 4) |i| {
            const d = dst[i * 4 ..];
            const s = src[i * 4 ..];
            const front = @as(u32, s[3]) * 255;
            const back = @as(u32, d[3]) * (255 - s[3]);
            const total = front + back;
            if (total == 0) continue;
            for (0..3) |j| d[j] = @intCast((front * s[j] + back * d[j]) / total);
            d[3] = @intCast(total / 255);
        }
    }
};
