/**
 * 幻灯片页面（预览 iframe 内由预览服务注入的桥接脚本）与外层之间的消息协议。
 *
 * 页面 → 外层：{ source: "atoms-slides", type: "state", current, total, titles }
 * 外层 → 页面：{ source: "atoms-slides", type: "goTo", page }
 *
 * 页面内容由智能体生成，属于不可信数据：这里做来源校验、范围裁剪与长度限制。
 */

export interface SlidesState {
  current: number;
  total: number;
  titles: string[];
}

const SOURCE = "atoms-slides";
const MAX_TITLE_CHARS = 80;

/** 解析一条状态消息；来源、类型或总页数不合法时返回 null。 */
export function parseSlidesState(data: unknown): SlidesState | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.source !== SOURCE || d.type !== "state") return null;
  const total = d.total;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 1) return null;

  const rawCurrent = Number(d.current);
  const current = Number.isFinite(rawCurrent) ? Math.trunc(rawCurrent) : 1;
  const titles = Array.isArray(d.titles) ? d.titles : [];
  return {
    current: Math.min(Math.max(current, 1), total),
    total,
    titles: Array.from({ length: total }, (_, i) => {
      const t = titles[i];
      return typeof t === "string" ? t.slice(0, MAX_TITLE_CHARS) : "";
    }),
  };
}

/** 只接受 event.source 等于指定 iframe 窗口的状态消息（缩略图、其他窗口的消息一律忽略）。 */
export function parseFrameState(event: MessageEvent, frameWindow: Window | null): SlidesState | null {
  if (!frameWindow || event.source !== frameWindow) return null;
  return parseSlidesState(event.data);
}

export function goToMessage(page: number): { source: typeof SOURCE; type: "goTo"; page: number } {
  return { source: SOURCE, type: "goTo", page };
}

/** 预览（重新）加载后应该显示的页：翻过页停在用户看的那一页，否则跟到最新一页。 */
export function wantedPage(userNavigated: boolean, current: number, total: number): number {
  return userNavigated ? Math.min(Math.max(current, 1), total) : total;
}
