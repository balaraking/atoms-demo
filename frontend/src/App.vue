<script setup lang="ts">
import { onMounted } from "vue";
import { RouterView } from "vue-router";

import { useByokStore } from "./stores/byok";

const byok = useByokStore();
onMounted(() => {
  void byok.loadEnvConfig();
});
</script>

<template>
  <div class="min-h-screen bg-[#FAFAFA] text-[#171717]">
    <RouterView />
  </div>
</template>
