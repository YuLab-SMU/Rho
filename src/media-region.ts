export type Region = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
const clamp = (v: number) => Math.max(0, Math.min(1, v));

// Retain the exact edges of a dragged box. Give a click or line enough area
// for a visible pin without spilling past a page boundary.
export function dragRegion(a: Point, b: Point): Region {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  const w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
  const point = w < .015 && h < .015;
  const width = point ? .06 : Math.max(.01, w), height = point ? .06 : Math.max(.01, h);
  return { x: Math.min(1 - width, clamp(x + (w - width) / 2)), y: Math.min(1 - height, clamp(y + (h - height) / 2)), width, height };
}

// A media anchor is in the unit square of the whole resource. A multi-page
// PDF partitions that square into one equal-height band per recorded page.
export function resourceRegion(box: Region, page: number, count: number): Region {
  return { ...box, y: (page - 1 + box.y) / count, height: box.height / count };
}

export function pageRegion(box: Region, count: number) {
  const offset = box.y * count;
  const index = Math.min(count - 1, Math.floor(offset + 1e-9));
  return { page: index + 1, region: { ...box, y: clamp(offset - index), height: clamp(box.height * count) } };
}
