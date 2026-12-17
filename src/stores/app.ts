import { defineStore } from "pinia";

export interface Toast { id: number; text: string; tone: "info" | "warn" | "ok" | "err"; }
export interface OrderRec { no: string; name: string; tm: string }
let tid = 0;
export const useApp = defineStore("app", {
  state: () => ({
    now: "",
    ready: false,
    agentOpen: false,
    basemap: "hillshade" as "hillshade" | "terrain" | "satellite" | "vector",
    toasts: [] as Toast[],
    orderCount: 1,
    orders: [] as OrderRec[],
  }),
  actions: {
    tick() {
      const d = new Date();
      const p = (n: number) => String(n).padStart(2, "0");
      this.now = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    },
    toast(text: string, tone: Toast["tone"] = "info") {
      const t = { id: ++tid, text, tone };
      this.toasts.push(t);
      setTimeout(() => { this.toasts = this.toasts.filter((x) => x.id !== t.id); }, 4200);
    },
  },
});