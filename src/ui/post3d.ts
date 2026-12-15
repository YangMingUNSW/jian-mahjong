import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

// 后期：环境光遮蔽（牌缝、牌脚的接触阴影）→ 辉光 → 色调映射 → 最后一道镜头效果：
// 远处轻微虚化、暗角、胶片颗粒、色差，以及胡牌时的冲击波扭曲。

const FINAL = {
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uTime: { value: 0 },
    uTilt: { value: 0 },
    uWave: { value: new THREE.Vector3(0.5, 0.5, -1) },
    uCA: { value: 0 },
    uVignette: { value: 0.42 },
    uGrain: { value: 0.03 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uRes;
    uniform float uTime;
    uniform float uTilt;
    uniform vec3 uWave;
    uniform float uCA;
    uniform float uVignette;
    uniform float uGrain;
    varying vec2 vUv;

    vec3 sample3(vec2 uv, float blur) {
      vec3 c = textureLod(tDiffuse, uv, 0.0).rgb;
      if (blur >= 0.35) {
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 16; i++) {
          float a = float(i) * 2.39996;
          float r = sqrt(float(i) + 0.5) * 0.25;
          acc += textureLod(tDiffuse, uv + vec2(cos(a), sin(a)) * r * blur / uRes, 0.0).rgb;
        }
        c = acc / 16.0;
      }
      return c;
    }

    void main() {
      vec2 uv = vUv;
      if (uWave.z >= 0.0 && uWave.z < 1.0) {
        vec2 asp = vec2(uRes.x / uRes.y, 1.0);
        vec2 d = (uv - uWave.xy) * asp;
        float dist = length(d);
        float r = uWave.z * 1.1;
        float k = exp(-pow((dist - r) / 0.07, 2.0)) * (1.0 - uWave.z);
        uv -= d / max(dist, 1e-4) / asp * k * 0.03;
      }
      float blur = uTilt * smoothstep(0.7, 1.0, uv.y);
      vec3 col = sample3(uv, blur);
      if (uCA > 0.0001) {
        vec2 o = (uv - 0.5) * uCA;
        col.r = sample3(uv + o, blur).r;
        col.b = sample3(uv - o, blur).b;
      }
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col * vec3(0.98, 1.0, 1.03), col * vec3(1.03, 1.0, 0.96), smoothstep(0.15, 0.75, l));
      vec2 q = (vUv - 0.5) * vec2(1.0, 0.86);
      col *= 1.0 - uVignette * smoothstep(0.28, 0.78, length(q) * 1.2);
      float n = fract(sin(dot(vUv * uRes + fract(uTime) * 97.0, vec2(12.9898, 78.233))) * 43758.5453);
      col += (n - 0.5) * uGrain;
      gl_FragColor = vec4(col, 1.0);
    }`,
};

/** 不画东西，只切换某个物体显不显示（算环境光遮蔽时先把粒子藏起来） */
class TogglePass extends Pass {
  constructor(private obj: THREE.Object3D, private on: boolean) {
    super();
    this.needsSwap = false;
  }

  render() {
    this.obj.visible = this.on;
  }
}

export class Post {
  readonly composer: EffectComposer;
  private gtao: GTAOPass;
  private hideFx: TogglePass;
  private showFx: TogglePass;
  private final: ShaderPass;
  private waveT0 = -1;
  private waveDur = 1;
  private caT0 = -1;
  private high = true;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, fxRoot: THREE.Object3D) {
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    const c = new EffectComposer(renderer, rt);
    c.addPass(new RenderPass(scene, camera));
    this.hideFx = new TogglePass(fxRoot, false);
    this.gtao = new GTAOPass(scene, camera, 1, 1);
    this.gtao.updateGtaoMaterial({ radius: 0.7, distanceExponent: 1.4, thickness: 1.2, scale: 1.1, samples: 16 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 16 });
    this.gtao.blendIntensity = 0.85;
    this.showFx = new TogglePass(fxRoot, true);
    c.addPass(this.hideFx);
    c.addPass(this.gtao);
    c.addPass(this.showFx);
    c.addPass(new UnrealBloomPass(new THREE.Vector2(512, 512), 0.36, 0.55, 0.96));
    c.addPass(new OutputPass());
    this.final = new ShaderPass(FINAL);
    c.addPass(this.final);
    this.composer = c;
  }

  setQuality(high: boolean) {
    this.high = high;
    this.gtao.enabled = high;
    this.hideFx.enabled = high;
    this.showFx.enabled = high;
    this.final.uniforms.uTilt.value = high ? 7 : 0;
    this.final.uniforms.uGrain.value = high ? 0.028 : 0;
  }

  setSize(w: number, h: number, pr: number) {
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.final.uniforms.uRes.value.set(w * pr, h * pr);
    // 虚化半径按 1080p 定的，分辨率高了跟着放大
    if (this.high) this.final.uniforms.uTilt.value = 7 * (h * pr) / 1080;
  }

  /** 冲击波：屏幕上的位置（0..1，左下为原点） */
  wave(x: number, y: number, dur = 900) {
    this.final.uniforms.uWave.value.set(x, y, 0);
    this.waveT0 = performance.now();
    this.waveDur = dur;
  }

  /** 色差闪一下 */
  aberrate() {
    this.caT0 = performance.now();
  }

  /** 有没有正在播的后期动画 */
  get busy() {
    return this.waveT0 >= 0 || this.caT0 >= 0;
  }

  render(dt: number, now: number) {
    const u = this.final.uniforms;
    u.uTime.value = (now / 1000) % 1000;
    if (this.waveT0 >= 0) {
      const k = (now - this.waveT0) / this.waveDur;
      u.uWave.value.z = k >= 1 ? -1 : k;
      if (k >= 1) this.waveT0 = -1;
    }
    let ca = 0;
    if (this.caT0 >= 0) {
      const k = (now - this.caT0) / 700;
      if (k >= 1) this.caT0 = -1;
      else ca = 0.012 * (1 - k) ** 2;
    }
    u.uCA.value = ca;
    this.composer.render(dt);
  }
}
