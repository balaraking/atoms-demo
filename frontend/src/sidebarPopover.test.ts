import { describe, expect, it } from "vitest";

import { computeMenuPosition, computePreviewPosition } from "./sidebarPopover";

describe("sidebarPopover positioning", () => {
  it("anchors hover preview cleanly to the right of sidebar near hovered row", () => {
    const pos = computePreviewPosition(
      { top: 240, bottom: 274, left: 12, right: 232, width: 220, height: 34 },
      244,
      { width: 1440, height: 900 },
    );
    expect(pos.left).toBe(254);
    expect(pos.top).toBe(234);
  });

  it("clamps hover preview upward when row is near the bottom of viewport", () => {
    const pos = computePreviewPosition(
      { top: 820, bottom: 854, left: 12, right: 232, width: 220, height: 34 },
      244,
      { width: 1440, height: 900 },
      { width: 336, height: 266 },
    );
    expect(pos.top).toBe(900 - 266 - 12);
    expect(pos.left).toBe(254);
  });

  it("places context menu directly below trigger button when space permits", () => {
    const pos = computeMenuPosition(
      { top: 300, bottom: 328, left: 204, right: 232, width: 28, height: 28 },
      { width: 1440, height: 900 },
    );
    expect(pos.left).toBe(204);
    expect(pos.top).toBe(334);
  });

  it("flips context menu upward when trigger button is near bottom edge", () => {
    const pos = computeMenuPosition(
      { top: 840, bottom: 868, left: 204, right: 232, width: 28, height: 28 },
      { width: 1440, height: 900 },
      { width: 184, height: 214 },
    );
    expect(pos.top).toBe(840 - 214 - 6);
    expect(pos.left).toBe(204);
  });

  it("clamps context menu left edge inside narrow mobile viewports", () => {
    const pos = computeMenuPosition(
      { top: 200, bottom: 228, left: 260, right: 288, width: 28, height: 28 },
      { width: 390, height: 844 },
      { width: 184, height: 214 },
    );
    expect(pos.left).toBe(390 - 184 - 12);
  });
});
