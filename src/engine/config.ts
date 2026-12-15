/** 两种玩法：上下翻精（fanjing）和博精（bojing），见 docs/rules.md 第 1 节 */
export type Mode = 'fanjing' | 'bojing';

export const MODE_NAME: Record<Mode, string> = { fanjing: '上下翻精', bojing: '博精' };

/** 各地打法不一样的规则，见 docs/rules.md 第 8 节 */
export interface RuleConfig {
  mode: Mode;
  /** 博精玩法里没博过精时：zimo 只能自摸，none 不能胡，any 随便胡 */
  noBoJing: 'zimo' | 'none' | 'any';
  /** 胡牌分每家封顶，0 表示不封顶 */
  cap: number;
  /** 下家吃了你的精才冲关时，由你包他的冲关分 */
  baoChongGuan: boolean;
}

export const DEFAULT_CONFIG: RuleConfig = {
  mode: 'bojing',
  noBoJing: 'zimo',
  cap: 200,
  baoChongGuan: true,
};
