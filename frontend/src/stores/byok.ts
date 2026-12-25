import { defineStore } from "pinia";

import { getHealth } from "../api";
import {
  clearByok,
  extractApiHost,
  maskApiKey,
  readByok,
  saveByok,
  type ByokConfig,
} from "../byok";
import type { EnvGatewayConfig } from "../types";

export const useByokStore = defineStore("byok", {
  state: () => ({
    config: readByok() as ByokConfig | undefined,
    envConfig: null as EnvGatewayConfig | null,
    envLoaded: false,
    modalOpen: false,
  }),
  getters: {
    configured: (state) => Boolean(state.config?.base_url && state.config?.token),
    envConfigured: (state) =>
      Boolean(state.envConfig?.base_url && state.envConfig?.api_key_configured),
    envHasKey: (state) => Boolean(state.envConfig?.api_key_configured),
    effectiveHostLabel: (state) => {
      if (state.config?.base_url) return extractApiHost(state.config.base_url);
      if (state.envConfig?.base_url) return extractApiHost(state.envConfig.base_url);
      return "";
    },
    hostLabel: (state) => (state.config?.base_url ? extractApiHost(state.config.base_url) : ""),
    maskedKey: (state) => (state.config?.token ? maskApiKey(state.config.token) : ""),
  },
  actions: {
    refresh() {
      this.config = readByok();
    },
    setEnvConfig(cfg: EnvGatewayConfig | null) {
      this.envConfig = cfg;
      this.envLoaded = true;
    },
    async loadEnvConfig(force = false) {
      if (this.envLoaded && !force) return;
      try {
        const health = await getHealth();
        this.envConfig = health.env_config ?? null;
      } catch {
        // 离线或独立预览模式保持现有状态
      } finally {
        this.envLoaded = true;
      }
    },
    openModal() {
      this.refresh();
      this.modalOpen = true;
      void this.loadEnvConfig();
    },
    closeModal() {
      this.modalOpen = false;
    },
    save(cfg: ByokConfig) {
      saveByok(cfg);
      this.config = cfg;
      this.modalOpen = false;
    },
    clear() {
      clearByok();
      this.config = undefined;
    },
  },
});
