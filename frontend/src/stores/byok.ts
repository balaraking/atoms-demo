import { defineStore } from "pinia";

import {
  clearByok,
  extractApiHost,
  maskApiKey,
  readByok,
  saveByok,
  type ByokConfig,
} from "../byok";

export const useByokStore = defineStore("byok", {
  state: () => ({
    config: readByok() as ByokConfig | undefined,
    modalOpen: false,
  }),
  getters: {
    configured: (state) => Boolean(state.config?.base_url && state.config?.token),
    hostLabel: (state) => (state.config?.base_url ? extractApiHost(state.config.base_url) : ""),
    maskedKey: (state) => (state.config?.token ? maskApiKey(state.config.token) : ""),
  },
  actions: {
    refresh() {
      this.config = readByok();
    },
    openModal() {
      this.refresh();
      this.modalOpen = true;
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
