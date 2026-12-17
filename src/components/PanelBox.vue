<template>
  <section class="panel">
    <div class="panel-h">
      <span class="bar"></span>
      <h3>{{ title }}</h3>
      <slot name="extra"></slot>
      <span v-if="en" class="lab">{{ en }}</span>
    </div>
    <div class="panel-b" :style="bodyStyle"><slot /></div>
  </section>
</template>
<script setup lang="ts">
defineProps<{ title: string; en?: string; bodyStyle?: string }>();
</script>
