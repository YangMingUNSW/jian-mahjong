// 训练和游戏共用同一份推理代码。公开牌序由 Game 在结算动作时更新。
export * from '../src/ai/adaptive';
export { observe } from '../src/engine/publicHistory';
