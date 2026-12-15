/** 各地打法不一样的规则，见 docs/rules.md 第 8 节 */
export interface RuleConfig {
  /** 没博过精时：zimo 只能自摸，none 不能胡，any 随便胡 */
  noBoJing: 'zimo' | 'none' | 'any';
  /** 胡牌分每家封顶，0 表示不封顶 */
  cap: number;
  /** 下家吃了你的精才冲关时，由你包他的冲关分 */
  baoChongGuan: boolean;
}

export const DEFAULT_CONFIG: RuleConfig = {
  noBoJing: 'zimo',
  cap: 200,
  baoChongGuan: true,
};
