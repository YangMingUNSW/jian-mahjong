import * as THREE from 'three/webgpu';
import {
  builtinAOContext, convertToTexture, cos, dot, exp, float, Fn, If, length, Loop, metalness, mix, mrt, normalView,
  output, packNormalToRGB, pass, renderOutput, roughness, sample, screenUV, sin, smoothstep, sqrt, uniform,
  unpackRGBToNormal, vec2, vec3, vec4, velocity, fract,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';

// 后期（WebGPU 的节点后期）：
// 高画质：先画一遍不透明物体的法线、深度、运动和反射强度 → 环境光遮蔽（只压暗环境光）→ 正式画一遍
// → 屏幕空间反射 → 灯下的烟雾（体积光，四分之一分辨率画完再模糊）→ 时间抗锯齿 → 辉光 → 色调映射 → 镜头效果。
// 省电：正式画一遍（4 倍多重采样）→ 辉光 → 色调映射 → 镜头效果。
// 镜头效果：远处轻微虚化、暗角、胶片颗粒、色差，以及胡牌时的冲击波扭曲。
//
// 反射强度放在 ssr 这个输出里：x 是强度、y 是粗糙度。默认取材质的金属度和粗糙度（只有铜反射），
// 清漆的牌、亮面中控台、漆过的木框在自己的材质上用 reflective() 改。

// TSL 节点的类型声明分得太细，节点运算的帮手函数用宽松类型
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/**
 * 让材质在屏幕空间反射里按 strength 反光（0..1），roughness 越大反射越糊。
 * 普通材质也能用：渲染器把它换成节点材质时会带上这个设置。
 */
export function reflective(m: THREE.Material, strength: number, rough: number) {
  (m as THREE.NodeMaterial).mrtNode = mrt({ ssr: vec2(strength, rough) });
}

/** 体积光的物体和灯放在这一层：正式画的时候看不见，只在烟雾那一遍里画 */
export const HAZE_LAYER = 10;
/** 平时的辉光强度 */
const BLOOM = 0.36;

export class Post {
  private pipe: THREE.RenderPipeline;
  private renderer: THREE.WebGPURenderer;
  /** 高画质和省电各自要画的场景（预编译着色器用） */
  private passes: { high: THREE.PassNode[]; low: THREE.PassNode[] };
  private highNode;
  private lowNode;
  private uTime = uniform(0);
  private uTilt = uniform(0);
  private uWave = uniform(new THREE.Vector3(0.5, 0.5, -1));
  private uCA = uniform(0);
  private uVignette = uniform(0.42);
  private uBloom = uniform(BLOOM);
  private pumpT0 = -1;
  private pumpDur = 1;
  private pumpAmt = 0;
  private pumpVig = 0;
  private uGrain = uniform(0.03);
  private uRes = uniform(new THREE.Vector2(1, 1));
  private waveT0 = -1;
  private waveDur = 1;
  private caT0 = -1;
  private high = true;

  constructor(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, haze?: THREE.VolumeNodeMaterial) {
    this.renderer = renderer;
    this.pipe = new THREE.RenderPipeline(renderer);
    this.pipe.outputColorTransform = false;

    // 预先画一遍不透明的东西：法线、运动、反射强度和深度（粒子、冲击波这些透明的不画，不会挡住环境光遮蔽）
    const pre = pass(scene, camera);
    pre.transparent = false;
    pre.setMRT(mrt({ output: packNormalToRGB(normalView), velocity, ssr: vec2(metalness, roughness) }));
    pre.getTexture('output').type = THREE.UnsignedByteType;
    pre.getTexture('ssr').type = THREE.UnsignedByteType;
    const preNormal = sample(uv => unpackRGBToNormal(pre.getTextureNode('output').sample(uv)));
    const preDepth = pre.getTextureNode('depth');
    const preSsr = pre.getTextureNode('ssr');

    const occl = ao(preDepth, preNormal, camera);
    occl.resolutionScale = 0.5;
    occl.radius.value = 0.7;
    occl.distanceExponent.value = 1.4;
    occl.thickness.value = 1.2;
    occl.scale.value = 1.1;
    occl.useTemporalFiltering = true;

    // 正式画的时候也要列出输出：材质用 reflective() 加了 ssr 输出，没有列表的话会把颜色顶掉
    const main = pass(scene, camera);
    main.setMRT(mrt({ output }));
    main.contextNode = builtinAOContext(occl.getTextureNode().sample(screenUV).r);
    const color = main.getTextureNode('output');

    const refl = ssr(color, preDepth, preNormal, {
      metalnessNode: preSsr.r,
      roughnessNode: preSsr.g,
      reflectNonMetals: true,
      camera,
    });
    refl.resolutionScale = 0.5;
    refl.maxDistance.value = 6;
    refl.thickness.value = 0.08;

    let light: N = color.rgb.add(refl.rgb);
    if (haze) {
      // 烟雾被桌面、牌挡住的部分不画
      haze.depthNode = preDepth.sample(screenUV);
      const layer = new THREE.Layers();
      layer.set(HAZE_LAYER);
      const fog = pass(scene, camera, { depthBuffer: false });
      fog.setLayers(layer);
      fog.setResolutionScale(0.25);
      // 不放进预编译：预编译不按层过滤，会把整个场景按这一遍的设置编一遍（还会编错）；烟雾的材质在预热时画一帧就编好了
      light = light.add(gaussianBlur(fog, 0.8).rgb);
    }
    const lit = vec4(light, color.a);
    const aa = traa(lit, preDepth, pre.getTextureNode('velocity'), camera);
    this.highNode = this.lens(aa.add(bloom(aa, this.uBloom, 0.55, 0.96)));

    const plain = pass(scene, camera, { samples: 4 });
    plain.setMRT(mrt({ output }));
    this.lowNode = this.lens(plain.add(bloom(plain, this.uBloom, 0.55, 0.96)));
    this.pipe.outputNode = this.highNode;
    this.passes = { high: [pre, main], low: [plain] };
  }

  /** 按正式画的设置预先编译着色器（第一次用到某种材质时就不会卡） */
  async compile() {
    for (const p of this.high ? this.passes.high : this.passes.low) await p.compileAsync(this.renderer);
  }

  /** 色调映射以后的镜头效果 */
  private lens(hdr: N) {
    const tex: N = convertToTexture(renderOutput(hdr));
    const { uTime, uTilt, uWave, uCA, uVignette, uGrain, uRes } = this;
    const sample3 = (q: N, blur: N) => {
      const c = tex.sample(q).level(0).rgb.toVar();
      If(blur.greaterThanEqual(0.35), () => {
        const acc = vec3(0).toVar();
        Loop(16, ({ i }) => {
          const fi = float(i);
          const a = fi.mul(2.39996);
          const r = sqrt(fi.add(0.5)).mul(0.25);
          acc.addAssign(tex.sample(q.add(vec2(cos(a), sin(a)).mul(r).mul(blur).div(uRes))).level(0).rgb);
        });
        c.assign(acc.div(16));
      });
      return c;
    };
    return Fn(() => {
      const uv = screenUV.toVar();
      // 冲击波：一圈往外扩的折射
      If(uWave.z.greaterThanEqual(0).and(uWave.z.lessThan(1)), () => {
        const asp = vec2(uRes.x.div(uRes.y), 1);
        const d = uv.sub(uWave.xy).mul(asp);
        const dist = length(d);
        const r = uWave.z.mul(1.1);
        const x = dist.sub(r).div(0.07);
        const k = exp(x.mul(x).negate()).mul(float(1).sub(uWave.z));
        uv.subAssign(d.div(dist.max(1e-4)).div(asp).mul(k).mul(0.03));
      });
      // 画面上方是牌桌远端，轻微虚化
      const blur = uTilt.mul(float(1).sub(smoothstep(0, 0.3, uv.y))).toVar();
      const col = sample3(uv, blur).toVar();
      If(uCA.greaterThan(0.0001), () => {
        const o = uv.sub(0.5).mul(uCA);
        col.r.assign(sample3(uv.add(o), blur).r);
        col.b.assign(sample3(uv.sub(o), blur).b);
      });
      const l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col.assign(mix(col.mul(vec3(0.98, 1.0, 1.03)), col.mul(vec3(1.03, 1.0, 0.96)), smoothstep(0.15, 0.75, l)));
      const q = screenUV.sub(0.5).mul(vec2(1.0, 0.86));
      col.mulAssign(float(1).sub(uVignette.mul(smoothstep(0.28, 0.78, length(q).mul(1.2)))));
      const n = fract(sin(dot(screenUV.mul(uRes).add(fract(uTime).mul(97)), vec2(12.9898, 78.233))).mul(43758.5453));
      col.addAssign(n.sub(0.5).mul(uGrain));
      return vec4(col, 1);
    })();
  }

  setQuality(high: boolean) {
    this.high = high;
    this.pipe.outputNode = high ? this.highNode : this.lowNode;
    this.pipe.needsUpdate = true;
    this.uTilt.value = high ? 7 : 0;
    this.uGrain.value = high ? 0.028 : 0;
  }

  setSize(w: number, h: number, pr: number) {
    this.uRes.value.set(w * pr, h * pr);
    // 虚化半径按 1080p 定的，分辨率高了跟着放大
    if (this.high) this.uTilt.value = (7 * (h * pr)) / 1080;
  }

  /** 冲击波：屏幕上的位置（0..1，左上为原点） */
  wave(x: number, y: number, dur = 900) {
    this.uWave.value.set(x, y, 0);
    this.waveT0 = performance.now();
    this.waveDur = dur;
  }

  /** 色差闪一下 */
  aberrate() {
    this.caT0 = performance.now();
  }

  /** 辉光加强、四角压暗一会儿（大胡的时候），dur 毫秒后慢慢退回去 */
  pump(bloomAdd: number, vignetteAdd: number, dur: number) {
    this.pumpT0 = performance.now();
    this.pumpDur = dur;
    this.pumpAmt = bloomAdd;
    this.pumpVig = vignetteAdd;
  }

  /** 有没有正在播的后期动画 */
  get busy() {
    return this.waveT0 >= 0 || this.caT0 >= 0 || this.pumpT0 >= 0;
  }

  render(now: number) {
    this.uTime.value = (now / 1000) % 1000;
    if (this.waveT0 >= 0) {
      const k = (now - this.waveT0) / this.waveDur;
      this.uWave.value.z = k >= 1 ? -1 : k;
      if (k >= 1) this.waveT0 = -1;
    }
    let ca = 0;
    if (this.caT0 >= 0) {
      const k = (now - this.caT0) / 700;
      if (k >= 1) this.caT0 = -1;
      else ca = 0.012 * (1 - k) ** 2;
    }
    this.uCA.value = ca;
    let pb = 0;
    let pv = 0;
    if (this.pumpT0 >= 0) {
      const k = (now - this.pumpT0) / this.pumpDur;
      if (k >= 1) {
        this.pumpT0 = -1;
      } else {
        const e = Math.min(1, k * 8) * (1 - Math.max(0, (k - 0.6) / 0.4));
        pb = this.pumpAmt * e;
        pv = this.pumpVig * e;
      }
    }
    this.uBloom.value = BLOOM + pb;
    this.uVignette.value = 0.42 + pv;
    this.pipe.render();
  }
}
