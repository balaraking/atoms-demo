export interface RectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface FloatingPosition {
  left: number;
  top: number;
}

const EDGE_MARGIN = 12;

/**
 * 计算侧边栏悬停预览卡的视口安全坐标：紧贴侧边栏右侧弹出，
 * 顶部与悬停行对齐，必要时向上回弹避免裁切出屏幕底部。
 */
export function computePreviewPosition(
  rowRect: RectLike,
  sidebarRight: number,
  viewport: ViewportSize,
  cardSize: { width: number; height: number } = { width: 336, height: 266 },
  gap = 10,
): FloatingPosition {
  const maxLeft = Math.max(EDGE_MARGIN, viewport.width - cardSize.width - EDGE_MARGIN);
  const left = Math.min(Math.max(EDGE_MARGIN, Math.round(sidebarRight + gap)), maxLeft);
  const maxTop = Math.max(EDGE_MARGIN, viewport.height - cardSize.height - EDGE_MARGIN);
  const top = Math.min(Math.max(EDGE_MARGIN, Math.round(rowRect.top - 6)), maxTop);
  return { left, top };
}

/**
 * 计算侧边栏「···」操作菜单的视口安全坐标：紧贴触发按钮下方，
 * 底部空间不足时自动向上翻转，确保所有菜单项完整可见。
 */
export function computeMenuPosition(
  triggerRect: RectLike,
  viewport: ViewportSize,
  menuSize: { width: number; height: number } = { width: 184, height: 214 },
  gap = 6,
): FloatingPosition {
  const maxLeft = Math.max(EDGE_MARGIN, viewport.width - menuSize.width - EDGE_MARGIN);
  // 与参考图一致：菜单左缘略微对齐三点按钮左侧，顺滑向右展开
  const rawLeft = Math.round(triggerRect.left);
  const left = Math.min(Math.max(EDGE_MARGIN, rawLeft), maxLeft);

  const spaceBelow = viewport.height - triggerRect.bottom - EDGE_MARGIN;
  let top: number;
  if (spaceBelow >= menuSize.height + gap) {
    top = Math.round(triggerRect.bottom + gap);
  } else {
    top = Math.round(triggerRect.top - menuSize.height - gap);
  }
  const maxTop = Math.max(EDGE_MARGIN, viewport.height - menuSize.height - EDGE_MARGIN);
  top = Math.min(Math.max(EDGE_MARGIN, top), maxTop);
  return { left, top };
}
