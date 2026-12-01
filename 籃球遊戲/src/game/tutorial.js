// 教學模式：在練習模式的半場上一步一步教操作（移動 → 突破 → 跳投 → 投進 → 上籃 → 灌籃）。
// 每一步有標題、說明、要做幾次（count）；做到了打勾、停一下（DONE_PAUSE）再進下一步，全部做完顯示完成畫面。
// 畫面（說明卡、完成畫面）在 PracticeView.vue；這裡只管步驟、完成條件和移動那一步地上的標記。
import * as THREE from 'three'
import { NIGHT_BASKET_Z } from '../gallery/scene.js'

// ===== 可以調整的參數 =====
const DONE_PAUSE = 1.2 // 完成一步後停幾秒（顯示打勾）才換下一步
// 移動那一步依序要走到的標記（籃框在 z = NIGHT_BASKET_Z；起點在三分線弧頂內側 z = NIGHT_BASKET_Z + 6.5）
const MARKS = [
  [-4, NIGHT_BASKET_Z + 3],
  [4, NIGHT_BASKET_Z + 3],
  [0, NIGHT_BASKET_Z + 8],
]
const MARK_RADIUS = 0.5
const MARK_REACH = 0.6 // 角色離標記中心多近（水平）就算走到
const MARK_COLOR = 0xf2c14e
// ==============================

// keys：說明卡上顯示的按鍵
export const STEPS = [
  {
    key: 'move',
    title: '移動與運球',
    text: '用方向鍵走到地上發光的圓圈。拿著球移動時會自動運球。',
    keys: ['↑', '↓', '←', '→'],
    count: MARKS.length,
  },
  {
    key: 'burst',
    title: '突破',
    text: '按著方向鍵的同時按 A，往那個方向爆發加速。突破會用掉體力（左下角），用過要等 2 秒才能再用。',
    keys: ['方向鍵', 'A'],
    count: 1,
  },
  {
    key: 'charge',
    title: '跳投力道',
    text: '按下空白鍵起跳，按住時力道往上加，在亮框（GOOD）或中間的白色區（PERFECT）放開出手。',
    keys: ['空白鍵'],
    count: 1,
  },
  {
    key: 'score',
    title: '跳投得分',
    text: '球投出去後要自己走過去撿回來。用跳投投進 2 球。',
    keys: ['空白鍵'],
    count: 2,
  },
  {
    key: 'layup',
    title: '上籃',
    text: '離籃框 6 公尺內，朝籃框跑的時候點一下空白鍵，會自動跑到籃下上籃。上籃進 1 球。',
    keys: ['方向鍵', '空白鍵'],
    count: 1,
  },
  {
    key: 'dunk',
    title: '灌籃',
    text: '一樣朝籃框跑、點一下空白鍵；旁邊沒有防守者時會灌籃（比賽中防守者貼近、或離籃框太近就改成上籃）。灌進 1 球。',
    keys: ['方向鍵', '空白鍵'],
    count: 1,
  },
]

// baseRules：練習模式的規則（鏡頭、體力），教學模式沿用，只加上「上籃那一步不灌籃」。
// onChange(view) 步驟或進度變了就呼叫：view 是 { index, total, title, text, keys, progress, count, done }，
// 全部做完是 { finished: true }，按了「繼續自由練習」之後是 null
export function createTutorial({ baseRules = {}, onChange = () => {} } = {}) {
  let index = 0
  let progress = 0
  let passed = 0 // 完成這一步後還要停幾秒
  let finished = false
  let free = false // 教學做完、選了繼續自由練習
  let mark = null
  let clock = 0

  const step = () => STEPS[index]
  const rules = {
    ...baseRules,
    // 練習場上沒有防守者，切入一定灌籃；上籃那一步改成上籃
    dunkOpen: () => free || finished || step().key !== 'layup',
  }

  function view() {
    if (free) return null
    if (finished) return { finished: true, total: STEPS.length }
    const s = step()
    return { index, total: STEPS.length, title: s.title, text: s.text, keys: s.keys, progress, count: s.count, done: passed > 0 }
  }

  const notify = () => onChange(view())

  function begin(i) {
    index = i
    progress = 0
    passed = 0
    finished = i >= STEPS.length
    placeMark()
    notify()
  }

  // 做到一次；做滿了就打勾，DONE_PAUSE 秒後換下一步
  function advance() {
    if (free || finished || passed > 0) return
    progress = Math.min(step().count, progress + 1)
    if (progress >= step().count) passed = DONE_PAUSE
    placeMark()
    notify()
  }

  // 移動那一步：標記放在下一個要走到的位置；其他步驟藏起來
  function placeMark() {
    if (!mark) return
    const at = !free && !finished && passed <= 0 && step().key === 'move' ? MARKS[progress] : null
    mark.visible = Boolean(at)
    if (at) mark.position.set(at[0], 0.02, at[1])
  }

  function start(court) {
    const material = new THREE.MeshBasicMaterial({ color: MARK_COLOR, transparent: true, opacity: 0.85, depthWrite: false })
    const fill = new THREE.MeshBasicMaterial({ color: MARK_COLOR, transparent: true, opacity: 0.25, depthWrite: false })
    mark = new THREE.Group()
    const ring = new THREE.Mesh(new THREE.RingGeometry(MARK_RADIUS * 0.8, MARK_RADIUS, 48), material)
    const disc = new THREE.Mesh(new THREE.CircleGeometry(MARK_RADIUS * 0.8, 48), fill)
    for (const m of [ring, disc]) {
      m.rotation.x = -Math.PI / 2
      mark.add(m)
    }
    court.scene.add(mark)
    begin(0)
  }

  // 每格：完成後的停頓、移動和突破的完成條件、標記一縮一放
  function update(delta, state) {
    clock += delta
    if (mark?.visible) mark.scale.setScalar(1 + 0.08 * Math.sin(clock * 5))
    if (free || finished) return
    if (passed > 0) {
      passed -= delta
      if (passed <= 0) begin(index + 1)
      return
    }
    const key = step().key
    if (key === 'move') {
      const [x, z] = MARKS[progress]
      if (Math.hypot(state.position.x - x, state.position.z - z) < MARK_REACH) advance()
    } else if (key === 'burst' && state.bursting) advance()
  }

  return {
    rules,
    start,
    update,
    // 出手時的判定（practice.js 的 onShot）
    shot(grade) {
      if (!free && !finished && step().key === 'charge' && (grade === 'perfect' || grade === 'good')) advance()
    },
    // 每球的結果（practice.js 的 onResult）
    result({ made, kind }) {
      if (free || finished || !made) return
      const key = step().key
      if ((key === 'score' && kind === 'jump') || (key === 'layup' && kind === 'Layup') || (key === 'dunk' && kind === 'Dunk')) advance()
    },
    // 跳過這一步（Enter）
    skip() {
      if (free || finished || passed > 0) return
      progress = step().count
      passed = DONE_PAUSE
      placeMark()
      notify()
    },
    restart() {
      free = false
      begin(0)
    },
    // 教學做完後繼續在場上自由練習
    dismiss() {
      free = true
      placeMark()
      notify()
    },
  }
}
