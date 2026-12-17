import type { InundationHourlyStat, InundationProbePack } from './types';

/** 只显示已经到达的小时末快照，避免混入未来的湿区。兼容旧的零起点清单。 */
export function inundFrameIndex(frames: InundationHourlyStat[] | undefined, hour: number): number {
  if (!frames?.length || hour < frames[0].hour) return -1;
  let i = Math.min(frames.length - 1, Math.floor(hour - frames[0].hour));
  while (i > 0 && frames[i].hour > hour) i--;
  return i;
}

export function probeSeries(pack: InundationProbePack, lon: number, lat: number) {
  const [west, south, east, north] = pack.bbox;
  if (lon < west || lon >= east || lat <= south || lat > north) return;
  const y = (deg: number) => pack.projection === 'mercator' ? Math.asinh(Math.tan(deg * Math.PI / 180)) : deg;
  const col = Math.floor((lon - west) / (east - west) * pack.cols);
  const row = Math.floor((y(north) - y(lat)) / (y(north) - y(south)) * pack.rows);
  const pixel = row * pack.cols + col;
  const id = pack.pixelCells ? pack.pixelCells[pixel] : pixel;
  return id == null ? undefined : pack.cells[id];
}
