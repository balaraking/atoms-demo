import { onBeforeUnmount, ref, watch, type Ref } from "vue";

import { useAguiStore } from "../stores/agui";

const FILES_DEBOUNCE_MS = 500;
const RUN_END_DELAY_MS = 300;

/**
 * 预览刷新信号：`reloadTick` 每加一，预览 iframe 就应该重新加载。
 * - 智能体写文件（filesChanged 非空）：防抖后刷新
 * - 一轮运行结束：稍等片刻再刷新
 * - 手动刷新（previewNonce 或外部传入的 manualTick）：立即刷新
 */
export function usePreviewReload(
  manualTick?: Ref<number | undefined>,
): { reloadTick: Ref<number> } {
  const agui = useAguiStore();
  const reloadTick = ref(0);

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let endTimer: ReturnType<typeof setTimeout> | null = null;

  function reload() {
    reloadTick.value++;
  }

  watch(
    () => agui.filesChanged,
    (changed) => {
      if (changed.length === 0) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(reload, FILES_DEBOUNCE_MS);
    },
  );

  watch(
    () => agui.runActive,
    (active, was) => {
      if (was && !active) {
        if (debounceTimer) clearTimeout(debounceTimer);
        endTimer = setTimeout(reload, RUN_END_DELAY_MS);
      }
    },
  );

  watch(
    () => [agui.previewNonce, manualTick?.value],
    () => reload(),
  );

  onBeforeUnmount(() => {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (endTimer) clearTimeout(endTimer);
  });

  return { reloadTick };
}
