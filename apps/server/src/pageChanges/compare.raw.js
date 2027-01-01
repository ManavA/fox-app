globalThis.__comparePictures = async ({ before, after, beforeMask, afterMask, scale }) => {
  const TILE = 8 * scale;
  const MAX_REGIONS = 12;
  const read = async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }), {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
    });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    const { width, height } = bitmap;
    return {
      width,
      height,
      pixels: new Uint32Array(context.getImageData(0, 0, width, height).data.buffer),
    };
  };
  const [left, right] = await Promise.all([read(before), read(after)]);
  const grown = right.height - left.height;
  const cover = (image, rects, down) => {
    for (const rect of rects) {
      const top = Math.max(0, Math.floor(rect.y * scale + down));
      const bottom = Math.min(image.height, Math.ceil((rect.y + rect.height) * scale + down));
      const start = Math.max(0, Math.floor(rect.x * scale));
      const end = Math.min(image.width, Math.ceil((rect.x + rect.width) * scale));
      for (let y = top; y < bottom; y++)
        image.pixels.fill(0, y * image.width + start, y * image.width + end);
    }
  };
  for (const image of [left, right]) {
    cover(image, beforeMask, 0);
    cover(image, afterMask, 0);
  }
  if (grown !== 0) {
    cover(left, afterMask, -grown);
    cover(right, beforeMask, grown);
  }

  const width = Math.max(left.width, right.width);
  const shared = Math.min(left.width, right.width);
  const rowDifference = (leftRow, rightRow) => {
    let count = width - shared;
    let a = leftRow * left.width;
    let b = rightRow * right.width;
    for (let x = 0; x < shared; x++) if (left.pixels[a++] !== right.pixels[b++]) count++;
    return count;
  };

  // A page that grew or shrank is compared above the cut row for row and below it shifted, so
  // one inserted row does not mark everything under it.
  const rows = Math.min(left.height, right.height);
  let cut = rows;
  if (grown !== 0) {
    let cost = 0;
    const shifted = new Float64Array(rows);
    for (let y = 0; y < rows; y++) {
      shifted[y] = grown > 0 ? rowDifference(y, y + grown) : rowDifference(y - grown, y);
      cost += shifted[y];
    }
    let least = cost;
    cut = 0;
    for (let y = 0; y < rows; y++) {
      cost += rowDifference(y, y) - shifted[y];
      if (cost < least) {
        least = cost;
        cut = y + 1;
      }
    }
  }

  const columns = Math.ceil(width / TILE);
  const lines = Math.ceil(rows / TILE) + 1;
  const tiles = new Uint8Array(columns * lines);
  for (let y = 0; y < rows; y++) {
    const leftRow = y >= cut && grown < 0 ? y - grown : y;
    const rightRow = y >= cut && grown > 0 ? y + grown : y;
    const line = Math.floor(y / TILE) * columns;
    const a = leftRow * left.width;
    const b = rightRow * right.width;
    for (let x = 0; x < width; x++) {
      if (x >= shared || left.pixels[a + x] !== right.pixels[b + x]) {
        tiles[line + Math.floor(x / TILE)] = 1;
      }
    }
  }

  const group = (gap) => {
    const seen = new Uint8Array(tiles.length);
    const boxes = [];
    for (let start = 0; start < tiles.length; start++) {
      if (tiles[start] === 0 || seen[start] === 1) continue;
      const box = { x0: columns, y0: lines, x1: 0, y1: 0 };
      const open = [start];
      seen[start] = 1;
      while (open.length > 0) {
        const tile = open.pop();
        const x = tile % columns;
        const y = (tile - x) / columns;
        box.x0 = Math.min(box.x0, x);
        box.y0 = Math.min(box.y0, y);
        box.x1 = Math.max(box.x1, x + 1);
        box.y1 = Math.max(box.y1, y + 1);
        for (let ny = Math.max(0, y - gap); ny <= Math.min(lines - 1, y + gap); ny++) {
          for (let nx = Math.max(0, x - gap); nx <= Math.min(columns - 1, x + gap); nx++) {
            const next = ny * columns + nx;
            if (tiles[next] === 1 && seen[next] === 0) {
              seen[next] = 1;
              open.push(next);
            }
          }
        }
      }
      boxes.push(box);
    }
    return boxes;
  };
  let gap = 2;
  let boxes = group(gap);
  while (boxes.length > MAX_REGIONS && gap < 64) boxes = group((gap *= 2));

  const rect = (x, y, w, h) => ({
    x: x / scale,
    y: y / scale,
    width: w / scale,
    height: h / scale,
  });
  const regions = boxes.map((box) => {
    const x = box.x0 * TILE;
    const y = box.y0 * TILE;
    const w = Math.min(width, box.x1 * TILE) - x;
    const h = Math.min(rows, box.y1 * TILE) - y;
    const below = y >= cut;
    return {
      before: rect(x, below && grown < 0 ? y - grown : y, w, h),
      after: rect(x, below && grown > 0 ? y + grown : y, w, h),
    };
  });
  if (grown !== 0) {
    const image = grown > 0 ? right : left;
    const height = Math.abs(grown);
    let from = image.width;
    let to = 0;
    for (let y = cut; y < cut + height; y++) {
      const row = y * image.width;
      const plain = image.pixels[row];
      for (let x = 1; x < image.width; x++) {
        if (image.pixels[row + x] === plain) continue;
        if (x < from) from = x;
        if (x + 1 > to) to = x + 1;
      }
    }
    if (from >= to) {
      from = 0;
      to = image.width;
    }
    const band = rect(from, cut, to - from, height);
    regions.push(grown > 0 ? { before: null, after: band } : { before: band, after: null });
  }
  return regions.sort((a, b) => (a.after ?? a.before).y - (b.after ?? b.before).y);
};
