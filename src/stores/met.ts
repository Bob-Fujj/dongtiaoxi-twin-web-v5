import { defineStore } from "pinia";

export const useMet = defineStore("met", {
  state: () => ({
    fh: 18,
    playing: true,
    typhoon: "baihaitun",
    layers: { cloud: true, center: true, typhoon: true },
    refs: 0,
  }),
  actions: {
    boot() {},
    mount() {
      this.refs++;
    },
    unmount() {
      this.refs = Math.max(0, this.refs - 1);
    },
  },
});
