export type LL = [number, number];
const R = 6371;
export function hav(a: LL, b: LL): number {
  const dLa = ((b[1] - a[1]) * Math.PI) / 180, dLo = ((b[0] - a[0]) * Math.PI) / 180;
  const la1 = (a[1] * Math.PI) / 180, la2 = (b[1] * Math.PI) / 180;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export function cumLen(path: LL[]): number[] {
  const c = [0];
  for (let i = 1; i < path.length; i++) c.push(c[i - 1] + hav(path[i - 1], path[i]));
  return c;
}
export function pointAt(path: LL[], cum: number[], km: number): LL {
  const total = cum[cum.length - 1];
  const d = Math.max(0, Math.min(total, km));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i++;
  const t = (d - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
  return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t];
}
export function nearestOnPath(path: LL[], p: LL): { km: number; idx: number } {
  const cum = cumLen(path);
  let bi = 0, bd = Infinity;
  path.forEach((q, i) => {
    const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
    if (d < bd) { bd = d; bi = i; }
  });
  return { km: cum[bi], idx: bi };
}
export const fmt = (v: number | null | undefined, d = 2): string =>
  v == null || !isFinite(v) ? "—" : v.toFixed(d);
export const fmtInt = (v: number): string => Math.round(v).toLocaleString("zh-CN");
export function hourLabel(h: number, start = "2026-08-08 00:00"): string {
  const d = new Date(start.replace(" ", "T") + ":00");
  d.setHours(d.getHours() + Math.round(h));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`;
}
export function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}