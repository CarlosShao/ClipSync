<!-- Adapted from vue-bits Backgrounds/Aurora (MIT + Commons Clause).
     本地库：D:\work\AI\component library\vue-bits\src\content\Backgrounds\Aurora\Aurora.vue
     改造（SPEC §6.5 / T5 工单）：
       ① 接项目 fx/useReducedMotion：开启时不创建 WebGL、不启动 rAF，渲染静态渐变 CSS 层；运行中切到减少动画立即销毁 WebGL；
       ② 性能：document.visibilitychange + IntersectionObserver 双重门控（不可见/离开视口即停帧），恢复时不跳时间；
          颜色 uniform 只在 props.colorStops 变化时重算（上游每帧 new 3 个 Color，已消除）；
       ③ 卸载清理 rAF / resize / visibilitychange / IntersectionObserver / canvas，并主动 loseContext() 释放 WebGL context；
       ④ WebGL 创建失败自动降级为静态渐变背景，不抛运行时异常。 -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Mesh, Program, Renderer, Triangle } from 'ogl'
import { useReducedMotion } from './useReducedMotion'
import { parseColorStop } from './aurora-color'

const VERT = `#version 300 es
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}
`

const FRAG = `#version 300 es
precision highp float;

uniform float uTime;
uniform float uAmplitude;
uniform vec3 uColorStops[3];
uniform vec2 uResolution;
uniform float uBlend;

out vec4 fragColor;

vec3 permute(vec3 x) {
  return mod(((x * 34.0) + 1.0) * x, 289.0);
}

float snoise(vec2 v){
  const vec4 C = vec4(
      0.211324865405187, 0.366025403784439,
      -0.577350269189626, 0.024390243902439
  );
  vec2 i  = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);

  vec3 p = permute(
      permute(i.y + vec3(0.0, i1.y, 1.0))
    + i.x + vec3(0.0, i1.x, 1.0)
  );

  vec3 m = max(
      0.5 - vec3(
          dot(x0, x0),
          dot(x12.xy, x12.xy),
          dot(x12.zw, x12.zw)
      ),
      0.0
  );
  m = m * m;
  m = m * m;

  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);

  vec3 g;
  g.x  = a0.x  * x0.x  + h.x  * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

struct ColorStop {
  vec3 color;
  float position;
};

#define COLOR_RAMP(colors, factor, finalColor) {              \\
  int index = 0;                                            \\
  for (int i = 0; i < 2; i++) {                               \\
     ColorStop currentColor = colors[i];                    \\
     bool isInBetween = currentColor.position <= factor;    \\
     index = int(mix(float(index), float(i), float(isInBetween))); \\
  }                                                         \\
  ColorStop currentColor = colors[index];                   \\
  ColorStop nextColor = colors[index + 1];                  \\
  float range = nextColor.position - currentColor.position; \\
  float lerpFactor = (factor - currentColor.position) / range; \\
  finalColor = mix(currentColor.color, nextColor.color, lerpFactor); \\
}

void main() {
  vec2 uv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
  ColorStop colors[3];
  colors[0] = ColorStop(uColorStops[0], 0.0);
  colors[1] = ColorStop(uColorStops[1], 0.5);
  colors[2] = ColorStop(uColorStops[2], 1.0);

  vec3 rampColor;
  COLOR_RAMP(colors, uv.x, rampColor);

  float height = snoise(vec2(uv.x * 2.0 + uTime * 0.1, uTime * 0.25)) * 0.5 * uAmplitude;
  height = exp(height);
  height = (uv.y * 2.0 - height + 0.2);
  float intensity = 0.6 * height;

  float midPoint = 0.20;
  float auroraAlpha = smoothstep(midPoint - uBlend * 0.5, midPoint + uBlend * 0.5, intensity);
  vec3 auroraColor = intensity * rampColor;
  fragColor = vec4(auroraColor * auroraAlpha, auroraAlpha);
}
`

const DEFAULT_STOPS = ['#3A6BE0', '#7C6FE8', '#38BDF8']

const props = withDefaults(
  defineProps<{
    colorStops?: string[]
    amplitude?: number
    blend?: number
    speed?: number
  }>(),
  {
    colorStops: () => ['#3A6BE0', '#7C6FE8', '#38BDF8'],
    amplitude: 1.0,
    blend: 0.55,
    speed: 0.65,
  },
)

const ctnDom = ref<HTMLDivElement | null>(null)
const reduced = useReducedMotion()
const webglActive = ref(false)

const staticGradient = computed(() => {
  const [c0, c1, c2] = props.colorStops?.length >= 3 ? props.colorStops : DEFAULT_STOPS
  return `radial-gradient(ellipse 90% 70% at 20% 20%, ${c0}88 0%, transparent 70%), radial-gradient(ellipse 80% 65% at 80% 35%, ${c1}77 0%, transparent 72%), radial-gradient(ellipse 85% 60% at 50% 95%, ${c2}66 0%, transparent 75%)`
})

let rafId = 0
let renderer: Renderer | null = null
let program: Program | null = null
let geometry: Triangle | null = null
let mesh: Mesh | null = null
let observer: IntersectionObserver | null = null
let inViewport = true
let elapsed = 0
let lastTs = 0
let running = false
let disposed = false

function normalizedStops(): [number, number, number][] {
  const list = props.colorStops?.length >= 3 ? props.colorStops : DEFAULT_STOPS
  return [0, 1, 2].map((i) => parseColorStop(list[i])) as [number, number, number][]
}

function canRun(): boolean {
  return !disposed && !reduced.value && !document.hidden && inViewport && !!renderer
}

function stopLoop() {
  running = false
  if (rafId) cancelAnimationFrame(rafId)
  rafId = 0
  lastTs = 0
}

function tick(ts: number) {
  if (!running || !renderer || !program || !mesh) return
  if (!canRun()) {
    stopLoop()
    return
  }
  const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016
  lastTs = ts
  elapsed += dt * props.speed
  program.uniforms.uTime.value = elapsed
  program.uniforms.uAmplitude.value = props.amplitude
  program.uniforms.uBlend.value = props.blend
  renderer.render({ scene: mesh })
  rafId = requestAnimationFrame(tick)
}

function syncLoop() {
  if (canRun() && !running) {
    running = true
    lastTs = 0
    rafId = requestAnimationFrame(tick)
  } else if (!canRun() && running) {
    stopLoop()
  }
}

function resize() {
  const ctn = ctnDom.value
  if (!ctn || !renderer || !program) return
  const w = Math.max(1, ctn.offsetWidth)
  const h = Math.max(1, ctn.offsetHeight)
  renderer.setSize(w, h)
  program.uniforms.uResolution.value = [w, h]
  if (!running && renderer && mesh) renderer.render({ scene: mesh })
}

function destroyWebGL() {
  stopLoop()
  webglActive.value = false
  if (renderer) {
    const canvas = renderer.gl.canvas as HTMLCanvasElement
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas)
    renderer.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  mesh = null
  program = null
  geometry = null
  renderer = null
}

function initWebGL() {
  const ctn = ctnDom.value
  if (!ctn || renderer || reduced.value || disposed) return
  try {
    const r = new Renderer({ alpha: true, premultipliedAlpha: true, antialias: false, dpr: 1 })
    renderer = r
    const gl = r.gl
    gl.clearColor(0, 0, 0, 0)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    geometry = new Triangle(gl)
    if (geometry.attributes.uv) delete geometry.attributes.uv
    program = new Program(gl, {
      vertex: VERT,
      fragment: FRAG,
      uniforms: {
        uTime: { value: 0 },
        uAmplitude: { value: props.amplitude },
        uColorStops: { value: normalizedStops() },
        uResolution: { value: [Math.max(1, ctn.offsetWidth), Math.max(1, ctn.offsetHeight)] },
        uBlend: { value: props.blend },
      },
    })
    mesh = new Mesh(gl, { geometry, program })
    ctn.appendChild(gl.canvas)
    webglActive.value = true
    resize()
    syncLoop()
  } catch {
    destroyWebGL()
  }
}

function onVisibilityChange() {
  syncLoop()
}

watch(reduced, (isReduced) => {
  if (isReduced) destroyWebGL()
  else initWebGL()
})
watch(
  () => props.colorStops,
  () => {
    if (program) program.uniforms.uColorStops.value = normalizedStops()
  },
  { deep: true },
)

onMounted(() => {
  if (typeof IntersectionObserver !== 'undefined' && ctnDom.value) {
    observer = new IntersectionObserver(
      (entries) => {
        inViewport = entries[0]?.isIntersecting ?? true
        syncLoop()
      },
      { threshold: 0.01 },
    )
    observer.observe(ctnDom.value)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('resize', resize, { passive: true })
  if (!reduced.value) initWebGL()
})

onUnmounted(() => {
  disposed = true
  stopLoop()
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('resize', resize)
  observer?.disconnect()
  observer = null
  destroyWebGL()
})
</script>

<template>
  <div ref="ctnDom" class="aurora-container" aria-hidden="true">
    <div class="aurora-static" :class="{ 'is-visible': reduced || !webglActive }" :style="{ backgroundImage: staticGradient }" />
  </div>
</template>

<style scoped>
.aurora-container {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #0d1526;
}
.aurora-container :deep(canvas) {
  position: absolute;
  inset: 0;
  display: block;
  width: 100% !important;
  height: 100% !important;
}
.aurora-static {
  position: absolute;
  inset: 0;
  opacity: 0;
  transition: opacity 400ms ease;
  pointer-events: none;
}
.aurora-static.is-visible {
  opacity: 1;
}
</style>
