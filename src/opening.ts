import type { Game } from './engine/game';

export type Opening = 'full' | 'quick' | 'resume';

export function singleOpening(resume: boolean, quick: boolean): Opening {
  return resume ? 'resume' : quick ? 'quick' : 'full';
}

// 在第一帧之前记录本局，避免开场中途刷新或首张牌未打出时重放。
export function roomOpening(storage: Pick<Storage,'getItem'|'setItem'>, id: string, g: Game): Opening {
  const key = 'jian-intro:' + id;
  const round = String(g.handNo);
  if (storage.getItem(key) === round) return 'resume';
  storage.setItem(key, round);
  return g.phase === 'turn' && !g.discards && !g.anyCall ? 'full' : 'resume';
}

export async function playOpening(view: {
  intro(g: Game, quick: boolean): Promise<void>;
  resumeHand(g: Game): Promise<void>;
}, g: Game, opening: Opening) {
  if (opening === 'resume') return view.resumeHand(g);
  return view.intro(g, opening === 'quick');
}
