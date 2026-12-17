# 素材来源

游戏里用到的外部素材都可以免费使用，下面列出来源和许可。

| 用在哪 | 素材 | 作者 | 许可 | 改动 |
| --- | --- | --- | --- | --- |
| 牌面图案（`src/ui/tiles/`） | [riichi-mahjong-tiles](https://github.com/FluffyStuff/riichi-mahjong-tiles) | FluffyStuff | 公共领域（CC0 1.0） | 压缩了 SVG；白板原图是空白的，改成代码画的蓝框 |
| 环境光和背景（`public/media/hdri/`） | [Wooden Lounge](https://polyhaven.com/a/wooden_lounge) | Greg Zaal | [CC0 1.0](https://polyhaven.com/license) | 无 |
| 桌布（`public/media/textures/felt_*`） | [Scuba Suede](https://polyhaven.com/a/scuba_suede) | colormass、Rico Cilliers | [CC0 1.0](https://polyhaven.com/license) | 颜色染成墨绿 |
| 桌框木纹（`public/media/textures/wood_*`） | [Lacquered Cherry Wood](https://polyhaven.com/a/lacquered_cherry_wood) | Jenelle van Heerden、Rico Cilliers | [CC0 1.0](https://polyhaven.com/license) | 无 |
| 房间里的官帽椅（`public/media/models/chinese_armchair.glb`） | [Chinese Armchair](https://polyhaven.com/a/chinese_armchair) | Kirill Sannikov | [CC0 1.0](https://polyhaven.com/license) | 贴图转成 WebP、网格压缩 |
| 房间里的博古柜（`public/media/models/chinese_cabinet.glb`） | [Chinese Cabinet](https://polyhaven.com/a/chinese_cabinet) | Kirill Sannikov | [CC0 1.0](https://polyhaven.com/license) | 贴图转成 WebP、网格压缩 |
| 房间里的屏风（`public/media/models/chinese_screen_panels.glb`） | [Chinese Screen Panels](https://polyhaven.com/a/chinese_screen_panels) | Kirill Sannikov | [CC0 1.0](https://polyhaven.com/license) | 贴图转成 WebP、网格压缩 |
| 房间里的条案（`public/media/models/chinese_console_table.glb`） | [Chinese Console Table](https://polyhaven.com/a/chinese_console_table) | Kirill Sannikov | [CC0 1.0](https://polyhaven.com/license) | 贴图转成 WebP、网格压缩 |
| 房间里的茶具（`public/media/models/tea_set_01.glb`） | [Tea Set 01](https://polyhaven.com/a/tea_set_01) | James Ray Cock、Rico Cilliers、Jurita Burger | [CC0 1.0](https://polyhaven.com/license) | 贴图转成 WebP、网格压缩 |
| 房间里的花瓶（`public/media/models/ceramic_vase_01.glb`） | [Ceramic Vase 01](https://polyhaven.com/a/ceramic_vase_01) | James Ray Cock | [CC0 1.0](https://polyhaven.com/license) | 贴图转成 WebP、网格压缩 |
| 房间里的绿植（`public/media/models/potted_plant_02.glb`） | [Potted Plant 02](https://polyhaven.com/a/potted_plant_02) | Rico Cilliers | [CC0 1.0](https://polyhaven.com/license) | 贴图转成 WebP、网格压缩 |
| 地板（`public/media/textures/floor_*`） | [Herringbone Parquet](https://polyhaven.com/a/herringbone_parquet) | Jenelle van Heerden、Sergej Majboroda | [CC0 1.0](https://polyhaven.com/license) | 转成 WebP，颜色压暗 |
| 墙（`public/media/textures/wall_*`） | [Plastered Wall 04](https://polyhaven.com/a/plastered_wall_04) | Rob Tuytel | [CC0 1.0](https://polyhaven.com/license) | 转成 WebP，染成暖色 |
| 喊字、牌型大字、印章的毛笔字（`public/media/fonts/`） | [莫大毛筆字體（Bakudai）](https://github.com/max32002/bakudaifont)，基于书法家青柳衡山的[衡山毛筆フォント](https://opentype.jp/kouzanmouhitufont.htm) | Chun yu Yao（Max）、青柳衡山 | [SIL Open Font License 1.1](public/media/fonts/OFL-Bakudai.txt) | 只截取了粗体里用到的字；原字体保留了 Bakudai 这个名字，截取后的版本改名为 JM Brush |

用到的开源库（都是 MIT 许可）：[three.js](https://github.com/mrdoob/three.js)（3D 渲染）、[three.quarks](https://github.com/Alchemist0823/three.quarks)（粒子特效）、[cannon-es](https://github.com/pmndrs/cannon-es)（骰子物理）。

牌的模型、骰子、中控台、各种光效的贴图是代码画的。

## 牌桌实录

`public/audio/table-v5.wav` 由下列 Freesound 录音的公开预览裁剪、滤波、淡化和合并生成。四份原作均采用 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。

- [tiles fall on corkboard](https://freesound.org/people/Detective_Lemons/sounds/785585/) · Detective_Lemons
- [clack.wav](https://freesound.org/people/schizoid2k/sounds/107360/) · schizoid2k
- [domino_shuffle.mp3](https://freesound.org/people/UnycodeAdmin/sounds/705351/) · UnycodeAdmin
- [Dice Rolling on Table](https://freesound.org/people/Flem0527/sounds/629982/) · Flem0527

胡牌独立收尾 `public/audio/hu.wav` 取自 s-light 的 [singing bowl - single strike 1](https://freesound.org/people/s-light/sounds/411484/)（[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)），保留软槌击钵的原音高，裁剪、滤波并缩短尾音。
