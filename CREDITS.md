# 素材来源

游戏里用到的外部素材都可以免费使用，下面列出来源和许可。

| 用在哪 | 素材 | 作者 | 许可 | 改动 |
| --- | --- | --- | --- | --- |
| 牌面图案（`src/ui/tiles/`） | [riichi-mahjong-tiles](https://github.com/FluffyStuff/riichi-mahjong-tiles) | FluffyStuff | 公共领域（CC0 1.0） | 压缩了 SVG；白板原图是空白的，改成代码画的蓝框 |
| 环境光和背景（`public/media/hdri/`） | [Wooden Lounge](https://polyhaven.com/a/wooden_lounge) | Greg Zaal | [CC0 1.0](https://polyhaven.com/license) | 无 |
| 桌布（`public/media/textures/felt_*`） | [Scuba Suede](https://polyhaven.com/a/scuba_suede) | colormass、Rico Cilliers | [CC0 1.0](https://polyhaven.com/license) | 颜色染成墨绿 |
| 桌框木纹（`public/media/textures/wood_*`） | [Lacquered Cherry Wood](https://polyhaven.com/a/lacquered_cherry_wood) | Jenelle van Heerden、Rico Cilliers | [CC0 1.0](https://polyhaven.com/license) | 无 |
| 喊字（吃、碰、杠、胡）的毛笔字（`public/media/fonts/`） | [Ma Shan Zheng（马善政毛笔楷书）](https://github.com/googlefonts/mashanzheng) | The Ma Shan Zheng Project Authors | [SIL Open Font License 1.1](public/media/fonts/OFL-MaShanZheng.txt) | 只截取了用到的字 |

用到的开源库（都是 MIT 许可）：[three.js](https://github.com/mrdoob/three.js)（3D 渲染）、[three.quarks](https://github.com/Alchemist0823/three.quarks)（粒子特效）、[cannon-es](https://github.com/pmndrs/cannon-es)（骰子物理）。

音效是用 Web Audio 现场合成的；牌的模型、骰子、中控台、各种光效的贴图是代码画的。
