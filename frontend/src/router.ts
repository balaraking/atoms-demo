import { createRouter, createWebHashHistory } from "vue-router";

import Home from "./views/Home.vue";
import SlidesWorkbench from "./views/SlidesWorkbench.vue";
import Workbench from "./views/Workbench.vue";

export const router = createRouter({
  // hash 路由：FastAPI 静态托管无需 SPA fallback 配置
  history: createWebHashHistory(),
  routes: [
    { path: "/", name: "home", component: Home },
    { path: "/slides", name: "slides-home", component: Home },
    { path: "/games", name: "games-home", component: Home },
    { path: "/discover/:id", name: "discover-detail", component: Home },
    { path: "/w/:pid", name: "workbench", component: Workbench, props: true },
    { path: "/s/:pid", name: "slides", component: SlidesWorkbench, props: true },
  ],
});
