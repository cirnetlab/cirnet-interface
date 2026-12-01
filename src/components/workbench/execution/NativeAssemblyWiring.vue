<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { CircuitGraphV13 } from '@cirnet/contracts/dto'
import type { NativePhysicalEndpoint } from './nativeDesign'

const props = defineProps<{ schematics: { id: string; title: string | null }[]; graph?: CircuitGraphV13; disabled: boolean }>()
const emit = defineEmits<{
  read: [schematic: string]
  add: [schematic: string, start: NativePhysicalEndpoint, end: NativePhysicalEndpoint]
  remove: [link: string]
}>()
const schematic = ref(''), start = ref(''), end = ref(''), link = ref('')
watch([schematic, () => props.graph], () => { start.value = end.value = link.value = '' })
const links = computed(() => {
  const graph = props.graph
  if (graph?.provenance.kind !== 'native' || graph.provenance.schematic_id !== schematic.value) return []
  return [
    ...(graph.physical?.links ?? []),
    ...(graph.physical?.jumpers ?? []).map(wire => ({
      id: wire.id,
      start: { kind: 'contact' as const, ...wire.start },
      end: { kind: 'contact' as const, ...wire.end },
    })),
  ]
})
const endpoints = computed(() => {
  const graph = props.graph
  if (!graph?.physical || graph.provenance.kind !== 'native' || graph.provenance.schematic_id !== schematic.value) return []
  const parts = new Map(graph.instances.map(instance => [instance.id, instance]))
  const options: { endpoint: NativePhysicalEndpoint; label: string }[] = []
  for (const placement of graph.physical.instances) {
    const component = parts.get(placement.schematic_instance ?? '')
    for (const { id: port } of component?.ports ?? []) {
      options.push({ endpoint: { kind: 'port', instance: placement.id, port }, label: placement.id + ' · ' + port })
    }
  }
  for (const board of graph.physical.boards) {
    for (const contact of board.contacts) {
      options.push({ endpoint: { kind: 'contact', board: board.instance, contact: contact.id }, label: board.instance + ' · ' + contact.id })
    }
  }
  return options
})
const selectedStart = computed(() => endpoints.value[Number(start.value)]?.endpoint)
const selectedEnd = computed(() => endpoints.value[Number(end.value)]?.endpoint)
const canAdd = computed(() => !!start.value && !!end.value && start.value !== end.value)
function add() {
  if (canAdd.value && selectedStart.value && selectedEnd.value && !props.disabled) {
    emit('add', schematic.value, selectedStart.value, selectedEnd.value)
  }
}
</script>

<template>
  <details>
    <summary>Assembly wiring</summary>
    <fieldset :disabled="disabled">
      <legend>Native wiring endpoints</legend>
      <label>Wiring schematic
        <select v-model="schematic" aria-label="Wiring schematic">
          <option value="">Select a schematic</option>
          <option v-for="item in schematics" :key="item.id" :value="item.id">{{ item.title || item.id }}</option>
        </select>
      </label>
      <button type="button" :disabled="!schematic" @click="emit('read', schematic)">Read assembly endpoints</button>
      <template v-if="endpoints.length">
        <label>Wire start
          <select v-model="start" aria-label="Wire start">
            <option value="">Select an endpoint</option>
            <option v-for="(item, index) in endpoints" :key="index" :value="String(index)">{{ item.label }}</option>
          </select>
        </label>
        <label>Wire end
          <select v-model="end" aria-label="Wire end">
            <option value="">Select an endpoint</option>
            <option v-for="(item, index) in endpoints" :key="index" :value="String(index)">{{ item.label }}</option>
          </select>
        </label>
        <button type="button" :disabled="!canAdd" @click="add">Connect assembly endpoints</button>
      </template>
      <template v-if="links.length">
        <label>Existing physical link
          <select v-model="link" aria-label="Existing physical link">
            <option value="">Select a link</option>
            <option v-for="wire in links" :key="wire.id" :value="wire.id">
              {{ wire.start.kind === 'port' ? wire.start.instance + ' · ' + wire.start.port : wire.start.board + ' · ' + wire.start.contact }}
              → {{ wire.end.kind === 'port' ? wire.end.instance + ' · ' + wire.end.port : wire.end.board + ' · ' + wire.end.contact }}
            </option>
          </select>
        </label>
        <button type="button" :disabled="!link" @click="emit('remove', link)">Delete physical link</button>
      </template>
    </fieldset>
  </details>
</template>
