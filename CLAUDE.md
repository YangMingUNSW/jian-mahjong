# 开发约定

小型自用网页游戏，也能打包成桌面程序。保持简单：不用前端框架、不做后端。电脑和手机（横屏）上都要好玩：电脑上画质往高里做；手机上默认省电画质，界面放大到手指好点。

## 技术栈

- Vite + TypeScript，Vitest 测试。
- 牌桌用 Three.js 的 WebGPU 渲染器画成 3D（不支持 WebGPU 的浏览器自动退回 WebGL 2），材质和后期用节点（TSL）写：
  - HDR 环境光、吊灯和阴影；PBR 材质（绒布、清漆木框、黄铜）；牌是整块圆角模型，每张有自己的色差和磨损；
  - 牌桌摆在一间中式房间里（Poly Haven 的家具模型），吊灯光里有一层淡淡的烟（体积光）；
  - 后期：环境光遮蔽、屏幕空间反射、时间抗锯齿、辉光、调色和镜头效果。
- 特效用 three.quarks 粒子（火花、余烬、灰尘、星光、浮尘、梅花、鞭炮纸屑、烟花、金雨），加上桌面冲击波、光柱、光点、光束、闪电和会照亮周围的点光源。
- 胡牌演出按牌型难度和分数分四档，德国、精钓、七星十三烂这些名堂各有自己的一段；冲关、霸王精按分数分档。吃碰不放特效，杠放一点。
- 骰子用 cannon-es 做物理模拟：先在后台算完整个过程，再把朝上的面换成引擎摇出的点数播放。
- 名牌、按钮、弹窗是盖在上面的网页元素，动画用 Web Animations API；喊字、牌型大字和印章用毛笔字体，写繁体。
  - 网页层按 1280 × 720 设计，屏幕比 16:9 宽时舞台跟着变宽；手机横屏是紧凑模式（舞台高 500，字和按钮相对放大，自己的手牌也放大），竖屏提示横过来。
  - 打牌时只留必要的界面（名牌、精、按钮、听牌）；操作提示只在刚打开时的头两手出现，选精、过胡这类提醒照旧。
- 音效用 Web Audio 合成（锣、鼓、镲、木鱼、古筝、鞭炮）；牌面刻字的法线贴图、粒子和光效的贴图用 canvas 现画。

## 外部素材

- 可以用免费许可的外部素材（CC0、OFL、MIT 之类），放在 `public/media/`（牌面 SVG 在 `src/ui/tiles/`）。
- 每加一个素材，在 `CREDITS.md` 里写上来源、作者、许可和改动。

## 目录

```
docs/          规则和算分，以这里为准
src/engine/    规则引擎：纯逻辑，不碰 DOM
src/ai/        电脑对手
src/ui/        网页界面（view.ts）、牌面 SVG、音效（sound.ts）
               ceremony.ts 胡牌和精分结算的演出（网页层）；huStyle.ts 胡牌演出怎么分档
               3D：table3d.ts 牌桌和牌的动画；scene3d.ts 灯光、灯下的烟、牌桌、中控台；room3d.ts 房间和家具；tiles3d.ts 牌的模型和材质
               textures3d.ts 代码画的贴图；dice3d.ts 物理骰子；post3d.ts 后期；vfx3d.ts 粒子和光效
               tiles/ 牌面 SVG（外部素材）
public/media/  环境光 HDR、贴图、家具模型、字体（外部素材，来源见 CREDITS.md）
desktop/       桌面版：Electron 外壳（main.cjs），把打包好的 dist/ 装进去；依赖单独装在这里
tests/         测试
```

## 规矩

1. 规则和算分以 `docs/rules.md`、`docs/scoring.md`（吉安麻将，上下翻精）和 `docs/bojing.md`（博精玩法）为准。改规则先改文档，再改代码。
2. `docs/scoring.md`、`docs/bojing.md` 里的每个算分例子都有对应的测试，改算分时一起改。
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
npm run desktop       # 桌面版（先 npm install --prefix desktop）
npm run desktop:dist  # 桌面版安装包，放在 desktop/release/
```
