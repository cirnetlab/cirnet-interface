<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { WebGLRenderer } from 'three'
import { observeElementSize } from '../../../composables/workbench/frameTasks'
import { createSceneManager } from '../../../three/scene/SceneManager'
import type { DesignEdit, NativeAssembly } from './nativeDesign'

const props = defineProps<{ design: NativeAssembly; disabled: boolean }>()
const emit = defineEmits<{ edit: [edit: DesignEdit] }>()
const canvas = ref<HTMLCanvasElement>()
const selected = ref('')
const placement = computed(() => props.design.placements.find(item => item.id === selected.value))
const graphicsError = ref('')
let scene: ReturnType<typeof createSceneManager> | undefined
let observer: ReturnType<typeof observeElementSize> | undefined
let framed = false
let press: [number, number] | undefined

function render() {
  scene?.showAssemblyPlacements(props.design.placements, selected.value)
}

onMounted(() => {
  if (!canvas.value) return
  try {
    const renderer = new WebGLRenderer({ canvas: canvas.value, antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    scene = createSceneManager({ renderer, canvas: canvas.value })
    render()
    observer = observeElementSize(canvas.value, (width, height) => {
      scene?.resize(width, height)
      if (!framed && width && height) framed = scene?.fitCircuit() ?? false
    })
  } catch {
    graphicsError.value = 'The 3D viewport requires WebGL. Use the placement list to select an instance.'
  }
})
watch([() => props.design, selected], render)
onUnmounted(() => {
  observer?.disconnect()
  scene?.dispose()
})

function pick(event: PointerEvent) {
  const origin = press
  press = undefined
  if (!origin || props.disabled || Math.hypot(event.clientX - origin[0], event.clientY - origin[1]) > 4) return
  const bounds = canvas.value?.getBoundingClientRect()
  if (!bounds) return
  const hit = scene?.pickAssemblyPlacement(event.clientX - bounds.left, event.clientY - bounds.top)
  if (hit) selected.value = hit
}

function move(axis: number, amount: number) {
  if (props.disabled || !placement.value?.movable) return
  const delta_mm: [number, number, number] = [0, 0, 0]
  delta_mm[axis] = amount
  emit('edit', { kind: 'move_instance', instance: placement.value.id, delta_mm })
}
</script>

<template>
  <section aria-label="Native 3D assembly">
    <canvas ref="canvas" aria-label="Assembly placement origins"
      @pointerdown="press = $event.button === 0 ? [$event.clientX, $event.clientY] : undefined"
      @pointerup="pick" @pointercancel="press = undefined" />
    <p v-if="graphicsError">{{ graphicsError }}</p>
    <label>Assembly placement
      <select v-model="selected" aria-label="Assembly placement" :disabled="disabled">
        <option value="">Select an instance</option>
        <option v-for="item in design.placements" :key="item.id" :value="item.id">{{ item.name }} ({{ item.id }})</option>
      </select>
    </label>
    <p v-if="placement">Position (mm) {{ placement.position.join(', ') }}</p>
    <p v-if="placement && !placement.movable">This placement has authored dependencies that constrain its position.</p>
    <fieldset :disabled="disabled || !placement?.movable">
      <legend>Translate by 1 mm</legend>
      <template v-for="(axis, index) in ['X', 'Y', 'Z']" :key="axis">
        <button type="button" @click="move(index, -1)">−{{ axis }}</button>
        <button type="button" @click="move(index, 1)">+{{ axis }}</button>
      </template>
    </fieldset>
  </section>
</template>

<style scoped>
canvas { display: block; width: 100%; height: 220px; touch-action: none; }
</style>
