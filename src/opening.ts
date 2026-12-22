import type { Game } from './engine/game';

export type OpeningChoice = 'full' | 'quick';
export type Opening = OpeningChoice | 'resume' | 'instant';
type Choose = () => Promise<OpeningChoice>;

// 先让玩家决定，再创建并保存这一局。停在选择页刷新不会凭空多出未完牌局。
export async function singleOpening(resume: boolean, auto: boolean, choose: Choose, skip = false): Promise<Opening> {
  if (resume) return 'resume';
  if (skip) return 'instant';
  return auto ? 'full' : choose();
}

// 好友房各自选择。选好才记为已看过，演出中断或重连时不重新掷骰。
export async function roomOpening(storage: Pick<Storage,'getItem'|'setItem'>, id: string, g: Game,
  choose: Choose): Promise<Opening> {
  const key = 'jian-intro:' + id;
  const round = String(g.handNo);
  if (storage.getItem(key) === round) return 'resume';
  const opening = g.phase === 'turn' && !g.discards && !g.anyCall ? await choose() : 'resume';
  storage.setItem(key, round);
  return opening;
}

export async function playOpening(view: {
  intro(g: Game, quick: boolean, instant?: boolean): Promise<void>;
  resumeHand(g: Game): Promise<void>;
}, g: Game, opening: Opening) {
  if (opening === 'resume') return view.resumeHand(g);
  return view.intro(g, opening === 'quick', opening === 'instant');
}
