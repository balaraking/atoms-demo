import { describe, expect, it } from "vitest";

import { createBreakoutState, movePaddleTo, stepBreakout } from "./breakout";
import { filterGameExamples, GAME_AVATARS, GAME_EXAMPLES } from "./examples";

const SAMPLE_CHARS = "你想创建什么游戏?".split("").map((char, idx) => ({
  char,
  x: 240 + idx * 42,
  y: 260,
  width: 38,
  height: 44,
}));

describe("Breakout mini-game physics engine", () => {
  it("初始化包含 8 个头像目标 + 9 个汉字目标，总分上限 17，生命值 3", () => {
    const state = createBreakoutState({
      width: 960,
      height: 520,
      paddleY: 360,
      charBoxes: SAMPLE_CHARS,
    });
    expect(state.avatars).toHaveLength(8);
    expect(state.chars).toHaveLength(9);
    expect(state.totalTargets).toBe(17);
    expect(state.lives).toBe(3);
    expect(state.status).toBe("playing");
  });

  it("小球击中标题汉字时消除该字、反弹并加 1 分", () => {
    const state = createBreakoutState({
      width: 960,
      height: 520,
      paddleY: 360,
      charBoxes: SAMPLE_CHARS,
    });
    const target = state.chars[4]; // "什"
    state.ball.x = target.x + target.width / 2;
    state.ball.y = target.y + target.height + state.ball.radius - 1;
    state.ball.vx = 0;
    state.ball.vy = -420;

    const events = stepBreakout(state, 0.016);
    expect(target.alive).toBe(false);
    expect(state.score).toBe(1);
    expect(state.ball.vy).toBeGreaterThan(0);
    expect(events.some((e) => e.kind === "char" && e.targetId === 4)).toBe(true);
  });

  it("小球击中圆形智能体头像时消除头像、弹性反射并加 1 分", () => {
    const state = createBreakoutState({
      width: 960,
      height: 520,
      paddleY: 360,
      charBoxes: SAMPLE_CHARS,
      avatarCenters: [{ x: 400, y: 150, radius: 26 }],
    });
    state.ball.x = 400;
    state.ball.y = 150 + 26 + state.ball.radius - 1;
    state.ball.vx = 0;
    state.ball.vy = -450;

    const events = stepBreakout(state, 0.016);
    expect(state.avatars[0].alive).toBe(false);
    expect(state.score).toBe(1);
    expect(state.ball.vy).toBeGreaterThan(0);
    expect(events.some((e) => e.kind === "avatar" && e.targetId === 0)).toBe(true);
  });

  it("挡板按左右偏离中心反射小球，并限制在画布边界内", () => {
    const state = createBreakoutState({
      width: 960,
      height: 520,
      paddleY: 360,
      charBoxes: SAMPLE_CHARS,
    });
    movePaddleTo(state, -50);
    expect(state.paddle.x).toBe(12);

    movePaddleTo(state, 500);
    // 命中挡板右侧边缘应向右上方反弹
    state.ball.x = state.paddle.x + state.paddle.width - 8;
    state.ball.y = state.paddle.y - state.ball.radius + 1;
    state.ball.vx = 0;
    state.ball.vy = 450;

    const events = stepBreakout(state, 0.016);
    expect(events.some((e) => e.kind === "paddle")).toBe(true);
    expect(state.ball.vy).toBeLessThan(0);
    expect(state.ball.vx).toBeGreaterThan(0);
  });

  it("落空扣减生命并在归零后进入 lost 状态；全部消除进入 won 状态", () => {
    const state = createBreakoutState({
      width: 960,
      height: 520,
      paddleY: 360,
      charBoxes: [{ char: "游", x: 400, y: 200, width: 40, height: 40 }],
      avatarCenters: [],
      maxLives: 1,
    });
    // 先测扣血结束
    state.ball.x = 100;
    state.ball.y = state.paddle.y + 80;
    state.ball.vy = 300;
    const loseEv = stepBreakout(state, 0.016);
    expect(state.lives).toBe(0);
    expect(state.status).toBe("lost");
    expect(loseEv.some((e) => e.kind === "lose")).toBe(true);

    // 再测最后一个目标消除直接通关
    const winState = createBreakoutState({
      width: 960,
      height: 520,
      paddleY: 360,
      charBoxes: [{ char: "游", x: 400, y: 200, width: 40, height: 40 }],
      avatarCenters: [],
    });
    winState.ball.x = 420;
    winState.ball.y = 240 + winState.ball.radius - 1;
    winState.ball.vx = 0;
    winState.ball.vy = -400;
    const winEv = stepBreakout(winState, 0.016);
    expect(winState.status).toBe("won");
    expect(winState.score).toBe(1);
    expect(winEv.some((e) => e.kind === "win")).toBe(true);
  });
});

describe("Game examples & avatars", () => {
  it("包含 8 个独立智能体头像与可按分类筛选的游戏示例", () => {
    expect(GAME_AVATARS).toHaveLength(8);
    expect(GAME_EXAMPLES).toHaveLength(8);
    expect(filterGameExamples("全部")).toHaveLength(8);
    expect(filterGameExamples("竞速").every((g) => g.category === "竞速")).toBe(true);
    expect(filterGameExamples("解谜与卡牌").length).toBeGreaterThanOrEqual(2);
  });
});
