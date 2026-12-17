/** 牌的动作与声音共用这些时间，单位毫秒。 */
export const DISCARD_MS = 340;
export const CONTACT_MS = 268;
export const DRAW_MS = 300;
export const DRAW_DELAY_MS = 110;
export const MELD_MS = 280;
export const HU_HIT_MS = 260;

/** 方位按自己、右、对面、左排列。保留双耳都能听清的中间声像。 */
export const SEAT_PAN = [0, 0.52, 0, -0.52];

/** 出牌先抬过牌墙，再翻平落桌。最后一小段绕牌边回弹，不能再继续向前滑。 */
export function discardMotion(k: number) {
  const ms = k * DISCARD_MS;
  const u = Math.min(1, ms / CONTACT_MS);
  const bounce = Math.max(0, (ms - CONTACT_MS) / (DISCARD_MS - CONTACT_MS));
  return {
    travel: u * u * (3 - 2 * u),
    turn: u * (2 - u),
    lift: 4 * u * (1 - u),
    rock: 0.055 * 4 * bounce * (1 - bounce),
    landed: ms >= CONTACT_MS,
  };
}
