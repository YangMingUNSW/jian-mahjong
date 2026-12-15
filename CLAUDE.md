# 开发约定

小型自用网页游戏，保持简单：不用前端框架、不做后端。

## 技术栈

- Vite + TypeScript，Vitest 测试。
- 牌桌用 Three.js 画成 3D（灯光、阴影、辉光、粒子）；名牌、按钮、弹窗是盖在上面的网页元素，动画用 Web Animations API。
- 牌面是代码画的 SVG，音效用 Web Audio 合成，不引入外部素材。

## 目录

```
docs/          规则和算分，以这里为准
src/engine/    规则引擎：纯逻辑，不碰 DOM
src/ai/        电脑对手
src/ui/        3D 牌桌（table3d.ts、fx3d.ts）、网页界面（view.ts）、牌面、音效
tests/         测试
```

## 规矩

1. 规则和算分以 `docs/rules.md`、`docs/scoring.md` 为准。改规则先改文档，再改代码。
2. `docs/scoring.md` 里的每个算分例子都有对应的测试，改算分时一起改。
3. 各地打法不一样的规则放进 `src/engine/config.ts` 做开关，不写死。
4. 引擎通过事件告诉画面发生了什么，画面不直接改引擎的状态。

## 分支和提交

- `main` 只放能玩的版本；新功能在 `feature/*` 分支上做，试玩没问题再合并。
- 提交信息用中文，一句话说清改了什么。
- 提交前跑 `npm test` 和 `npm run build`。

## 命令

```bash
npm install
npm run dev     # 本地试玩
npm test        # 测试
npm run build   # 打包到 dist/
```
