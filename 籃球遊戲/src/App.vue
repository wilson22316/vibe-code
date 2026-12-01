<script setup>
import { ref } from 'vue'
import GalleryView from './gallery/GalleryView.vue'
import PracticeView from './game/PracticeView.vue'
import MenuView from './menu/MenuView.vue'

// 動作展示館是開發工具，主選單不顯示：網址加 ?gallery 才進得去
const isGallery = new URLSearchParams(window.location.search).has('gallery')
const view = ref('menu') // menu | practice、spotShooting、layupDrill（練習項目）| tutorial、teamTutorial（教學的兩課）| duel（1 對 1）| team（3 對 3）| full（5 對 5）；menu 以外都共用 PracticeView
</script>

<template>
  <GalleryView v-if="isGallery" />
  <PracticeView v-else-if="view !== 'menu'" :key="view" :mode="view" @exit="view = 'menu'" @switch="view = $event" />
  <MenuView v-else @start="view = $event" />
</template>

<style>
html,
body,
#app {
  margin: 0;
  height: 100%;
}

.stage {
  position: fixed;
  inset: 0;
  overflow: hidden;
}

.status {
  position: fixed;
  top: 16px;
  left: 16px;
  margin: 0;
  padding: 6px 12px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.85);
  color: #4a3326;
  font: 14px sans-serif;
}
</style>
