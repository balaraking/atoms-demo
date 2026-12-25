export type BreakoutStatus = "playing" | "paused" | "won" | "lost";

export interface CharBoxInput {
  char: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AvatarTarget {
  id: number;
  x: number;
  y: number;
  radius: number;
  alive: boolean;
  color: string;
}

export interface CharTarget {
  id: number;
  char: string;
  x: number;
  y: number;
  width: number;
  height: number;
  alive: boolean;
}

export interface BallTrailPoint {
  x: number;
  y: number;
}

export interface BallState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  speed: number;
  trail: BallTrailPoint[];
}

export interface PaddleState {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
  life: number;
  maxLife: number;
}

export interface BreakoutEvent {
  kind: "paddle" | "wall" | "avatar" | "char" | "miss" | "win" | "lose";
  targetId?: number;
}

export interface BreakoutState {
  width: number;
  height: number;
  status: BreakoutStatus;
  score: number;
  totalTargets: number;
  lives: number;
  maxLives: number;
  paddle: PaddleState;
  ball: BallState;
  avatars: AvatarTarget[];
  chars: CharTarget[];
  particles: Particle[];
  relaunchTimer: number;
}

export interface BreakoutInitConfig {
  width: number;
  height: number;
  paddleY: number;
  charBoxes: CharBoxInput[];
  avatarCount?: number;
  avatarCenters?: Array<{ x: number; y: number; radius?: number }>;
  ballSpeed?: number;
  maxLives?: number;
}

const AVATAR_COLORS = [
  "#FB923C",
  "#FACC15",
  "#D6B59C",
  "#F472B6",
  "#818CF8",
  "#38BDF8",
  "#4ADE80",
  "#A855F7",
];

// 8 位智能体在游戏开始后展开的波浪形天空位置（归一化到画布宽/上区高度）
const AVATAR_SKY_LAYOUT: Array<[number, number]> = [
  [0.1, 0.27],
  [0.23, 0.43],
  [0.33, 0.22],
  [0.44, 0.48],
  [0.57, 0.28],
  [0.66, 0.41],
  [0.79, 0.25],
  [0.89, 0.49],
];

const DEFAULT_BALL_SPEED = 470;
const MAX_BALL_SPEED = 640;
const TRAIL_LENGTH = 15;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function spawnParticles(
  particles: Particle[],
  x: number,
  y: number,
  color: string,
  count: number,
): void {
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + (i % 3) * 0.21;
    const spd = 90 + (i % 4) * 52;
    particles.push({
      x,
      y,
      vx: Math.cos(angle) * spd,
      vy: Math.sin(angle) * spd - 25,
      radius: 2.8 + (i % 3) * 1.4,
      color,
      life: 0.48,
      maxLife: 0.48,
    });
  }
}

export function computeAvatarSkyTargets(
  width: number,
  topBandHeight: number,
  count = 8,
): AvatarTarget[] {
  const radius = width < 640 ? 20 : 27;
  const usableTop = Math.max(66, Math.min(topBandHeight, 260));
  const list: AvatarTarget[] = [];
  for (let i = 0; i < count; i++) {
    const [nx, ny] = AVATAR_SKY_LAYOUT[i % AVATAR_SKY_LAYOUT.length];
    const x = clamp(width * nx, radius + 16, width - radius - 16);
    const y = clamp(48 + usableTop * ny, radius + 52, topBandHeight - radius - 10);
    list.push({
      id: i,
      x,
      y,
      radius,
      alive: true,
      color: AVATAR_COLORS[i % AVATAR_COLORS.length],
    });
  }
  return list;
}

export function createBreakoutState(config: BreakoutInitConfig): BreakoutState {
  const width = Math.max(320, config.width);
  const height = Math.max(360, config.height);
  const paddleWidth = clamp(Math.round(width * 0.12), 94, 134);
  const paddleHeight = 10;
  const paddleX = Math.round((width - paddleWidth) / 2);
  const paddleY = clamp(config.paddleY, 220, height - 36);
  const maxLives = config.maxLives ?? 3;
  const speed = config.ballSpeed ?? DEFAULT_BALL_SPEED;

  const minCharY =
    config.charBoxes.length > 0
      ? Math.min(...config.charBoxes.map((c) => c.y))
      : Math.max(180, paddleY - 120);

  const avatars: AvatarTarget[] = config.avatarCenters
    ? config.avatarCenters.map((c, idx) => ({
        id: idx,
        x: c.x,
        y: c.y,
        radius: c.radius ?? 26,
        alive: true,
        color: AVATAR_COLORS[idx % AVATAR_COLORS.length],
      }))
    : computeAvatarSkyTargets(width, Math.max(170, minCharY - 14), config.avatarCount ?? 8);

  const chars: CharTarget[] = config.charBoxes.map((box, idx) => ({
    id: idx,
    char: box.char,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    alive: true,
  }));

  const launchAngle = -Math.PI / 2 + 0.34; // 向右上方偏一点角度发射
  const ballRadius = 8.5;

  return {
    width,
    height,
    status: "playing",
    score: 0,
    totalTargets: avatars.length + chars.length,
    lives: maxLives,
    maxLives,
    paddle: {
      x: paddleX,
      y: paddleY,
      width: paddleWidth,
      height: paddleHeight,
    },
    ball: {
      x: paddleX + paddleWidth / 2,
      y: paddleY - ballRadius - 4,
      vx: Math.cos(launchAngle) * speed,
      vy: Math.sin(launchAngle) * speed,
      radius: ballRadius,
      speed,
      trail: [],
    },
    avatars,
    chars,
    particles: [],
    relaunchTimer: 0,
  };
}

export function movePaddleTo(state: BreakoutState, centerX: number): void {
  const pad = 12;
  state.paddle.x = clamp(
    centerX - state.paddle.width / 2,
    pad,
    Math.max(pad, state.width - state.paddle.width - pad),
  );
  if (state.relaunchTimer > 0) {
    state.ball.x = state.paddle.x + state.paddle.width / 2;
    state.ball.y = state.paddle.y - state.ball.radius - 4;
  }
}

export function shiftPaddle(state: BreakoutState, deltaX: number): void {
  movePaddleTo(state, state.paddle.x + state.paddle.width / 2 + deltaX);
}

function stepPhysicsSub(state: BreakoutState, dt: number, events: BreakoutEvent[]): void {
  const { ball, paddle } = state;

  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt;

  // 左右墙壁反弹
  if (ball.x - ball.radius <= 0) {
    ball.x = ball.radius;
    ball.vx = Math.abs(ball.vx);
    events.push({ kind: "wall" });
  } else if (ball.x + ball.radius >= state.width) {
    ball.x = state.width - ball.radius;
    ball.vx = -Math.abs(ball.vx);
    events.push({ kind: "wall" });
  }

  // 顶部墙壁反弹
  if (ball.y - ball.radius <= 44) {
    ball.y = 44 + ball.radius;
    ball.vy = Math.abs(ball.vy);
    events.push({ kind: "wall" });
  }

  // 挡板反弹（按落点偏离中心比例决定反射角）
  if (
    ball.vy > 0 &&
    ball.y + ball.radius >= paddle.y &&
    ball.y - ball.radius <= paddle.y + paddle.height + 6 &&
    ball.x + ball.radius >= paddle.x - 4 &&
    ball.x - ball.radius <= paddle.x + paddle.width + 4
  ) {
    const hitOffset = clamp(
      (ball.x - (paddle.x + paddle.width / 2)) / (paddle.width / 2),
      -0.95,
      0.95,
    );
    const maxAngle = (58 * Math.PI) / 180;
    const angle = hitOffset * maxAngle;
    ball.speed = Math.min(MAX_BALL_SPEED, ball.speed + 6);
    ball.vx = Math.sin(angle) * ball.speed;
    ball.vy = -Math.cos(angle) * ball.speed;
    ball.y = paddle.y - ball.radius - 0.5;
    spawnParticles(state.particles, ball.x, paddle.y, "#60A5FA", 5);
    events.push({ kind: "paddle" });
  }

  // 1. 检测与圆形智能体头像目标碰撞
  for (const av of state.avatars) {
    if (!av.alive) continue;
    const dx = ball.x - av.x;
    const dy = ball.y - av.y;
    const minDist = ball.radius + av.radius;
    if (dx * dx + dy * dy <= minDist * minDist) {
      av.alive = false;
      state.score += 1;
      const dist = Math.hypot(dx, dy) || 1;
      const nx = dx / dist;
      const ny = dy / dist;
      const dot = ball.vx * nx + ball.vy * ny;
      if (dot < 0) {
        ball.vx -= 2 * dot * nx;
        ball.vy -= 2 * dot * ny;
      }
      // 保持恒定速率且避免水平死循环
      const curSpd = Math.hypot(ball.vx, ball.vy) || ball.speed;
      ball.vx = (ball.vx / curSpd) * ball.speed;
      ball.vy = (ball.vy / curSpd) * ball.speed;
      if (Math.abs(ball.vy) < ball.speed * 0.22) {
        ball.vy = (ball.vy >= 0 ? 1 : -1) * ball.speed * 0.35;
      }
      ball.x = av.x + nx * (minDist + 1);
      ball.y = av.y + ny * (minDist + 1);
      spawnParticles(state.particles, av.x, av.y, av.color, 12);
      events.push({ kind: "avatar", targetId: av.id });
      break;
    }
  }

  // 2. 检测与标题汉字方块碰撞（消除对应字符）
  for (const ch of state.chars) {
    if (!ch.alive) continue;
    const nearestX = clamp(ball.x, ch.x, ch.x + ch.width);
    const nearestY = clamp(ball.y, ch.y, ch.y + ch.height);
    const dx = ball.x - nearestX;
    const dy = ball.y - nearestY;
    if (dx * dx + dy * dy <= ball.radius * ball.radius) {
      ch.alive = false;
      state.score += 1;
      const overlapX = Math.min(
        Math.abs(ball.x + ball.radius - ch.x),
        Math.abs(ch.x + ch.width - (ball.x - ball.radius)),
      );
      const overlapY = Math.min(
        Math.abs(ball.y + ball.radius - ch.y),
        Math.abs(ch.y + ch.height - (ball.y - ball.radius)),
      );
      if (overlapX < overlapY) {
        ball.vx = -ball.vx;
      } else {
        ball.vy = -ball.vy;
      }
      spawnParticles(
        state.particles,
        ch.x + ch.width / 2,
        ch.y + ch.height / 2,
        "#3B82F6",
        10,
      );
      events.push({ kind: "char", targetId: ch.id });
      break;
    }
  }

  // 通关检测
  if (state.totalTargets > 0 && state.score >= state.totalTargets) {
    state.status = "won";
    spawnParticles(state.particles, state.width / 2, state.paddle.y - 80, "#F472B6", 18);
    spawnParticles(state.particles, state.width / 2, state.paddle.y - 80, "#38BDF8", 18);
    events.push({ kind: "win" });
    return;
  }

  // 落空扣血检测
  if (ball.y - ball.radius > paddle.y + 52) {
    state.lives = Math.max(0, state.lives - 1);
    ball.trail = [];
    if (state.lives <= 0) {
      state.status = "lost";
      events.push({ kind: "lose" });
    } else {
      state.relaunchTimer = 0.55;
      const angle = -Math.PI / 2 + (state.lives % 2 === 0 ? -0.32 : 0.32);
      ball.x = paddle.x + paddle.width / 2;
      ball.y = paddle.y - ball.radius - 4;
      ball.vx = Math.cos(angle) * ball.speed;
      ball.vy = Math.sin(angle) * ball.speed;
      events.push({ kind: "miss" });
    }
  }
}

export function stepBreakout(state: BreakoutState, rawDt: number): BreakoutEvent[] {
  const events: BreakoutEvent[] = [];
  const dt = clamp(rawDt, 0, 0.04);

  // 更新粒子动画（即使通关/暂停前的残留也可淡出）
  for (let i = state.particles.length - 1; i >= 0; i--) {
    const p = state.particles[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += 260 * dt;
    p.life -= dt;
    if (p.life <= 0) {
      state.particles.splice(i, 1);
    }
  }

  if (state.status !== "playing") {
    return events;
  }

  if (state.relaunchTimer > 0) {
    state.relaunchTimer = Math.max(0, state.relaunchTimer - dt);
    state.ball.x = state.paddle.x + state.paddle.width / 2;
    state.ball.y = state.paddle.y - state.ball.radius - 4;
    return events;
  }

  // 记录彗星拖尾
  state.ball.trail.unshift({ x: state.ball.x, y: state.ball.y });
  if (state.ball.trail.length > TRAIL_LENGTH) {
    state.ball.trail.length = TRAIL_LENGTH;
  }

  // 2 次子步防高速穿透
  const subSteps = 2;
  const subDt = dt / subSteps;
  for (let s = 0; s < subSteps; s++) {
    stepPhysicsSub(state, subDt, events);
    if (state.status !== "playing" || state.relaunchTimer > 0) break;
  }

  return events;
}
