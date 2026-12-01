<script setup lang="ts">
import NativeMemoryEditor from './NativeMemoryEditor.vue'
import { useNativeWorkbench } from '../../../composables/workbench/useNativeWorkbench'
const native = useNativeWorkbench()
</script>

<template>
  <NativeMemoryEditor v-if="native.nativeSchematic.value" :design="native.nativeSchematic.value" :disabled="false"
    @edit="native.applySchematicEdit" />
  <p v-else>Open a native schematic to edit its memory image.</p>
</template>
