import { createRouter, createWebHashHistory } from "vue-router";

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/", component: () => import("../views/Cockpit.vue") },
    { path: "/workspace", component: () => import("../views/DispatchWorkspace.vue") },
    { path: "/agent", redirect: "/workspace" },
    { path: "/cockpit", redirect: "/" },
  ],
});
