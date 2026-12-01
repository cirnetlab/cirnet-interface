<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { createMemoryImage, formatHexBytes, parseHexBytes, parseMemoryImage } from '../../../domain/document/memoryImage'
import type { DesignEdit, NativeSchematic } from './nativeDesign'

const props = defineProps<{ design: NativeSchematic; disabled: boolean }>()
const emit = defineEmits<{ edit: [edit: DesignEdit] }>()
const instance = ref(''), slot = ref('memory'), hex = ref(''), error = ref('')
const slots = computed(() => props.design.memory_slots?.filter(item => item.instance === instance.value) ?? [])
const stored = computed(() => slots.value.find(item => item.slot === slot.value.trim()))
const writable = computed(() => !!instance.value && !!slot.value.trim() && stored.value?.editable !== false && !props.disabled)
let selectionVersion = 0

watch([instance, slot, stored, () => props.design], () => {
  selectionVersion++
  hex.value = stored.value?.bytes ? formatHexBytes(stored.value.bytes) : ''
  error.value = ''
}, { flush: 'sync' })
onBeforeUnmount(() => { selectionVersion++ })

function apply(bytes: number[]) {
  if (!writable.value) return
  selectionVersion++
  error.value = ''
  emit('edit', { kind: 'set_memory_bytes', instance: instance.value, slot: slot.value.trim(), bytes })
}

function applyHex() {
  try { apply(parseHexBytes(hex.value).data) }
  catch (reason) { error.value = reason instanceof Error ? reason.message : 'Invalid memory image.' }
}

async function load(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !writable.value) return
  const selected = ++selectionVersion
  try {
    if (file.size > 4096) throw new Error('Memory image file is too large.')
    const text = await file.text()
    if (selected === selectionVersion) apply(parseMemoryImage(text).data)
  } catch (reason) {
    if (selected === selectionVersion) error.value = reason instanceof Error ? reason.message : 'Cannot open memory image.'
  }
}

function save() {
  const data = stored.value?.bytes
  if (!data) return
  const image = { version: '1.0', word_bits: 8, depth: data.length, data }
  const url = URL.createObjectURL(new Blob([JSON.stringify(image, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = instance.value + '-' + slot.value.trim() + '-memory.json'
  document.body.append(link)
  try { link.click() } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 0) }
}
</script>

<template>
  <details>
    <summary>Memory initialization</summary>
    <fieldset :disabled="disabled">
      <legend>Native byte image</legend>
      <label>Memory instance
        <select v-model="instance" aria-label="Memory instance">
          <option value="">Select an instance</option>
          <option v-for="item in design.memory_instances" :key="item.id" :value="item.id">{{ item.reference }}</option>
        </select>
      </label>
      <template v-if="instance">
        <label>Stored memory slot
          <select :value="stored?.slot ?? ''" aria-label="Stored memory slot"
            @change="slot = ($event.target as HTMLSelectElement).value || 'memory'">
            <option value="">New slot</option>
            <option v-for="item in slots" :key="item.slot" :value="item.slot">{{ item.slot }}</option>
          </select>
        </label>
        <label>Memory slot ID <input v-model="slot" maxlength="128"></label>
        <p v-if="stored && !stored.editable">This slot uses a pinned asset, a different word size or more than 256 bytes.</p>
        <template v-else>
          <label>Hex bytes (1–256)
            <textarea v-model="hex" :disabled="!writable" rows="3" maxlength="767" spellcheck="false" />
          </label>
          <button v-if="!stored?.bytes" type="button" :disabled="!writable" @click="apply(createMemoryImage().data)">Initialize 32 zero bytes</button>
          <button type="button" :disabled="!writable || !hex.trim()" @click="applyHex">Apply hex bytes</button>
          <label>Load memory image
            <input type="file" :disabled="!writable" accept=".json,application/json" @change="load">
          </label>
          <button type="button" :disabled="!stored?.bytes" @click="save">Save memory image</button>
        </template>
      </template>
    </fieldset>
    <p v-if="error" role="alert">{{ error }}</p>
  </details>
</template>
