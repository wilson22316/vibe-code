<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { createGallery } from '../gallery/scene.js'
import { KITS, loadColors } from '../menu/teamColors.js'
import { FIXED_CAMERA, LEVELS, SHOT_CLOCK, WIN_SCORE, createDuel } from './duel.js'
import { FORMATS, createTeamMatch } from './team.js'
import { createPracticeControls } from './practice.js'
import { createTutorial } from './tutorial.js'
import { createDrill } from './drills.js'
import { loadRecords, recordGame, saveLevel } from './records.js'
import { play as playSound, unlock as unlockSound } from './sound.js'

// 練習模式：夜晚半場，操控和 1 對 1 相同（見 practice.js），鏡頭、體力也一樣（PRACTICE_RULES），只是沒有對手、不計分。Esc 暫停。
// mode 是 'duel' 時是 1 對 1：操控相同，場上多一個 AI 對手，輪流進攻、計分（見 duel.js）。
// 'team' 是半場 3 對 3、'full' 是全場 5 對 5（都在 team.js，賽制見它的 FORMATS）。
// 'tutorial'、'teamTutorial' 是教學模式的基本操作、團隊攻防兩課：一步一步的說明卡（見 tutorial.js）；團隊攻防用 team.js 的 2 對 2。
const props = defineProps({ mode: { type: String, default: 'practice' } })
const emit = defineEmits(['exit', 'switch']) // switch：換到別的畫面（教學完成後去下一課）
const lessonName = { tutorial: 'basic', teamTutorial: 'team' }[props.mode] ?? null // 教學的哪一課
// 練習項目（見 drills.js）：'spotShooting' 定點投籃、'layupDrill' 上籃練習；'practice' 是自由投籃
const drillKind = { spotShooting: 'spot', layupDrill: 'layup' }[props.mode] ?? null
const PRACTICE_ITEMS = [
  { mode: 'practice', label: '自由投籃' },
  { mode: 'spotShooting', label: '定點投籃' },
  { mode: 'layupDrill', label: '上籃練習' },
]

const stage = ref(null)
const status = ref('載入中…')
const paused = ref(false)
const showHint = ref(!lessonName) // 左上角的操作說明，按 R 切換（教學模式的說明卡已有要按的鍵，預設不顯示）
const charge = ref(null) // 蓄力中：{ power, ideal, perfect, good }（0～1）
const stats = ref({ shots: 0, makes: 0 })
const toast = ref(null) // { message, made }
const grade = ref(null) // 放開空白鍵時的判定：perfect、good、miss
let toastTimer = 0
let gradeTimer = 0
let court = null
const GRADE_LABELS = { perfect: 'PERFECT', good: 'GOOD', miss: 'MISS', late: 'LATE', layup: 'LAYUP', dunk: 'DUNK!' }

function showToast(message, made) {
  toast.value = { message, made }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = null), 1800)
}

// ===== 演出可以調整的參數 =====
// 慢動作：[播放速度, 持續幾秒（實際時間）]；震動：鏡頭晃動的幅度（公尺），每秒衰減到 e^-SHAKE_DECAY
const SLOW = { dunk: [0.35, 0.7], block: [0.3, 0.5], final: [0.25, 1.6] }
const SHAKE = { dunk: 0.22, block: 0.16, final: 0.3 }
const SHAKE_DECAY = 7
// 絕殺重播：最後一球進了、慢動作結束後，換個角度重播最後 seconds 秒（遊戲時間），播放速度 speed。
// 鏡頭在「得分的人 → 籃框」這條線的側面，同時拍到兩邊：離這條線至少 side m（線越長離越遠，乘 spread），
// 高 height m，看向線中點、高 look m 的地方。按空白鍵或 Enter 跳過
const REPLAY = { seconds: 3.2, speed: 0.55, side: 5, spread: 1.1, height: 2.6, look: 1.9 }
const FENCE_X = 9.5 // 重播鏡頭左右最遠到哪（再遠就在圍欄外了）
// ==============================

// 畫面中央的大字（GAME POINT、ON FIRE 等），過一下自己消失
const banner = ref(null)
let bannerTimer = 0
function showBanner(text, kind = '') {
  banner.value = { text, kind }
  clearTimeout(bannerTimer)
  bannerTimer = setTimeout(() => (banner.value = null), 1400)
}

// 慢動作和鏡頭震動（在 onFrame 裡套用）
let slowScale = 1
let slowLeft = 0
let hitStopLeft = 0
let shake = 0
function moment(kind) {
  ;[slowScale, slowLeft] = SLOW[kind]
  if (kind === 'block') hitStopLeft = 0.055
  shake = Math.max(shake, SHAKE[kind])
}

// 1 對 1：分數、球權、著火、難度、結果
const match = ref({ you: 0, foe: 0, offense: 'you', fire: { you: false, foe: false } })
const winner = ref(null) // 'you' 或 'foe'（結果畫面跳出來時才設）
const level = ref(lessonName === 'team' ? 'easy' : null) // 選好難度才開始；null 時顯示難度選單（教學固定簡單）
const format = FORMATS[props.mode] ?? null // 3 對 3、5 對 5 的賽制（團隊攻防教學也是）
const versus = props.mode === 'duel' || Boolean(format) // 對戰模式（1 對 1、3 對 3、5 對 5）和團隊攻防教學
const full = Boolean(format?.full) // 全場 5 對 5：計時制，沒有賽末點和絕殺重播
const LOCK_KEY = 'basketball.team.lock'
const playerLock = ref(localStorage.getItem(LOCK_KEY) !== '0') // 預設只操作一人；關掉則恢復傳球/防守自動切換全隊
function togglePlayerLock() {
  playerLock.value = !playerLock.value
  localStorage.setItem(LOCK_KEY, playerLock.value ? '1' : '0')
  duel?.setPlayerLock?.(playerLock.value)
}
const NAMES = format ? ['我隊', '對手'] : ['你', '對手']
const records = ref(loadRecords(props.mode))
const summary = ref(null) // 賽後數據：{ stats, seconds, grade, records }
const shotClock = ref(SHOT_CLOCK)
const stamina = ref(1)
const tired = ref(false)
let ended = false // 最後一球進了（結果畫面還沒跳出來）
let endWinner = null
let skipReplay = false // 這場結束時不重播（全場是時間到結束，不是絕殺）
// 重播：tape 是最近幾秒每一格的紀錄（{ t 遊戲時間, you, foe }），replay 是正在重播的進度
let tape = []
let gameTime = 0
let replay = null // { t 播到的遊戲時間, i 目前在 replayTape 的第幾格, end 重播完要回到的樣子 }
let replayTape = [] // 正在重播的紀錄（1 對 1、3 對 3 是最後幾秒的 tape；5 對 5 是最後一個進球的 lastGoal.tape）
// 5 對 5 是時間到結束，最後一刻不一定有進球：每次投進（罰球不算）後再記 GOAL_AFTER 秒，把那段 tape 存成 lastGoal，比賽結束時重播它
const GOAL_AFTER = 0.8
let goalCapture = null // { at 記到第幾秒, from 出手的位置, rim 進的那個籃框 }
let lastGoal = null // { tape, from, rim }
// 5 對 5 的中場休息：{ score, stats }（上半場的比分和數據），按「開始下半場」才繼續
const halftime = ref(null)
const replaying = ref(false)
// 計分板最下面那行：要清球時提醒，不然顯示賽末點或獲勝分數（5 對 5 是第幾節，罰球時是第幾球）
const boardNote = computed(() => {
  const ft = match.value.ft
  if (full && ft) return `罰球 ${Math.min(ft.done + 1, ft.total)}/${ft.total}`
  if (full) return match.value.quarter > format.quarters ? '延長賽' : `第 ${match.value.quarter ?? 1} 節`
  if (match.value.clear) return match.value.offense === 'you' ? '帶出三分線！' : '對手清球中'
  return gamePoint.value ? 'GAME POINT' : `先得 ${WIN_SCORE} 分`
})
const gamePoint = computed(() => !full && !winner.value && Math.max(match.value.you, match.value.foe) >= WIN_SCORE - 1)

// 評價：贏多少、命中率多高
function gradeGame(won, stats, margin) {
  const rate = stats.you.shots ? stats.you.makes / stats.you.shots : 0
  if (!won) return margin >= -3 ? 'C' : 'D'
  if (margin >= 6 && rate >= 0.6) return 'S'
  return margin >= 3 ? 'A' : 'B'
}

// 1 對 1 用 duel.js、3 對 3 和 5 對 5 用 team.js，兩個的介面相同（下面都叫 duel）
const createMatch = format
  ? (options) => createTeamMatch({ ...options, format, playerLock: lessonName ? true : playerLock.value }) // 教學只操作自己
  : createDuel
const duel = versus
  ? createMatch({
        onSound: playSound,
        onScore(value) {
          const wasPoint = gamePoint.value
          match.value = value
          if (gamePoint.value && !wasPoint) showBanner('GAME POINT', 'point')
        },
        onMessage: (message) => showToast(message, false),
        onLesson: (kind) => tutorial?.event(kind),
        onMoment(kind) {
          if (kind === 'block') {
            moment('block')
            showBanner('BLOCK!')
          } else if (kind === 'fire') showBanner('ON FIRE!', 'fire')
          else if (kind === 'timeout') showBanner('TIME OUT')
        },
        onHalftime(value) {
          saveGoal() // 第 2 節壓哨球：休息前先存起來（下半場開球會把人擺回去）
          halftime.value = value
        },
        onEnd(who, stats, options = {}) {
          ended = true
          skipReplay = options.replay === false // 5 對 5 在慢動作結束時才決定（見 frame：壓哨球要等它記完）
          moment('final')
          showBanner(who === 'you' ? 'YOU WIN!' : 'GAME OVER', who === 'you' ? 'fire' : '')
          const won = who === 'you'
          summary.value = {
            stats: JSON.parse(JSON.stringify(stats)),
            seconds: elapsed.value,
            grade: gradeGame(won, stats, match.value.you - match.value.foe),
            records: recordGame(won, elapsed.value, props.mode),
          }
          records.value = loadRecords(props.mode)
          endWinner = who // 慢動作結束後開始重播，重播完才跳出結果（見 frame）
        },
      })
    : null

// 練習模式沒有對手，但鏡頭、體力和 1 對 1 一樣（固定鏡頭、突破和跳會耗體力），手感才不會兩邊不同
const PRACTICE_RULES = { fixedCamera: FIXED_CAMERA, stamina: true }

// 教學模式：lesson 是說明卡要顯示的內容（見 tutorial.js 的 onChange）
const lesson = ref(null)
const tutorial = lessonName
  ? createTutorial({ lesson: lessonName, match: duel, baseRules: duel?.rules ?? PRACTICE_RULES, onChange: (v) => (lesson.value = v) })
  : null
if (lessonName === 'team') duel.setLevel('easy')

// 練習項目：drillView 是說明卡和結果要顯示的內容（見 drills.js 的 onChange）
const drillView = ref(null)
const drill = drillKind
  ? createDrill({ kind: drillKind, baseRules: PRACTICE_RULES, onChange: (v) => (drillView.value = v), onMessage: (m) => showToast(m, false) })
  : null

function restartTutorial() {
  if (duel) duel.restart()
  else controls.reset()
  tutorial.restart()
}

const controls = createPracticeControls({
  rules: tutorial?.rules ?? duel?.rules ?? drill?.rules ?? PRACTICE_RULES,
  onSound: playSound,
  onCharge(value) {
    charge.value = value
  },
  onShot(value, kind) {
    tutorial?.shot(value, kind)
    grade.value = value
    clearTimeout(gradeTimer)
    gradeTimer = setTimeout(() => (grade.value = null), 1200)
  },
  onResult(result) {
    const { made, message, shots, makes } = result
    stats.value = { shots, makes }
    const points = duel?.result(result)
    showToast(points ? `${message} +${points}` : message, made)
    if (full && points && result.kind !== 'set') {
      goalCapture = { at: gameTime + GOAL_AFTER, from: { x: result.spot.x, z: result.spot.z }, rim: { x: controls.rim.x, z: controls.rim.z } }
    }
    tutorial?.result(result)
    drill?.result(result)
    if (made && result.kind === 'Dunk' && !ended) moment('dunk')
  },
})

// 對手的球衣：和玩家不同的一套（同主畫面的客隊配色）
function foeColors() {
  return loadColors().shirt === KITS[4].shirt ? KITS[1] : KITS[4]
}

// 選難度後開始（一開始，以及結果畫面的「再來一場」）
function startGame(name) {
  level.value = name
  saveLevel(name, props.mode)
  duel.setLevel(name)
  winner.value = null
  summary.value = null
  ended = false
  endWinner = null
  replay = null
  replaying.value = false
  tape = []
  goalCapture = null
  lastGoal = null
  halftime.value = null
  elapsed.value = 0
  duel.restart()
}

const playAgain = () => startGame(level.value)
const seconds = (s) => `${Math.floor(s / 60)}:${pad(Math.floor(s) % 60)}`
const rate = (s) => (s.shots ? `${Math.round((s.makes / s.shots) * 100)}%` : '—')

// 計分板的時間：這場比賽打了多久（1 對 1 沒有比賽時間限制，所以是往上數）
// 全場 5 對 5 是計時制：顯示這一節還剩多久
const elapsed = ref(0)
const periodLeft = ref(format?.quarterSeconds ?? 0)
const pad = (n) => String(n).padStart(2, '0')
const clockText = computed(() => {
  const t = full ? periodLeft.value : elapsed.value
  return `${pad(Math.floor(t / 60) % 100)}:${pad(Math.floor(t) % 60)}`
})

const percent = (x) => `${(x * 100).toFixed(1)}%`
// 判定區（以理想力道為中心、左右各 half 寬）在蓄力條上的位置
const zone = (ideal, half) => ({ left: percent(ideal - half), width: percent(half * 2) })

function setPaused(value) {
  paused.value = value
  court?.setSpeed(value ? 0 : 1)
}

// 記下這一格（重播用），只留最近 REPLAY.seconds 秒
function record(step) {
  gameTime += step
  tape.push({ t: gameTime, you: controls.snapshot(), foe: duel.snapshot() })
  while (tape[0].t < gameTime - REPLAY.seconds) tape.shift()
  if (goalCapture && gameTime >= goalCapture.at) saveGoal()
}

// 把還在記的那一球存成 lastGoal（記滿 GOAL_AFTER 秒，或比賽、上半場在記完前就結束了：壓哨球）
function saveGoal() {
  if (!goalCapture) return
  lastGoal = { tape: tape.slice(), from: goalCapture.from, rim: goalCapture.rim }
  goalCapture = null
}

function startReplay() {
  // 鏡頭：從得分的人（重播開始時的位置，5 對 5 是最後一個進球出手的位置）到籃框的線，往側面退開
  replayTape = full ? lastGoal.tape : tape
  const rim = full ? lastGoal.rim : controls.rim
  const from = full ? lastGoal.from : tape[0][endWinner]
  const dx = rim.x - from.x
  const dz = rim.z - from.z
  const length = Math.hypot(dx, dz) || 1
  const midX = (from.x + rim.x) / 2
  const midZ = (from.z + rim.z) / 2
  const away = Math.max(REPLAY.side, length * REPLAY.spread)
  const sign = midX > 2 ? -1 : 1 // 人在右邊就從左邊拍，鏡頭才不會跑到圍欄外
  // 線的垂直方向是 (dz, -dx)；挑 x 分量和 sign 同號的那一邊
  const flip = Math.sign(dz * sign) || 1
  const camera = [
    Math.max(-FENCE_X, Math.min(FENCE_X, midX + ((dz * flip) / length) * away)),
    REPLAY.height,
    midZ + ((-dx * flip) / length) * away,
  ]
  // 重播完回到現在的樣子（5 對 5 重播的是之前的進球，不是最後一刻）
  const end = { you: controls.snapshot(), foe: duel.snapshot() }
  replay = { t: replayTape[0].t, i: 0, camera, look: [midX, REPLAY.look, midZ], end }
  duel.revealAll?.() // 全場鏡頭靠近時藏起來的籃架、圍欄先全部顯示
  replaying.value = true
  court.setSpeed(1)
}

// 重播中的每一格：把雙方和球擺回紀錄的樣子（兩格之間內插），鏡頭換到籃框側前方
function runReplay(delta) {
  replay.t += delta * REPLAY.speed
  while (replay.i < replayTape.length - 2 && replayTape[replay.i + 1].t <= replay.t) replay.i++
  const a = replayTape[replay.i]
  const b = replayTape[replay.i + 1] ?? a
  const k = b.t > a.t ? Math.min(1, Math.max(0, (replay.t - a.t) / (b.t - a.t))) : 0
  controls.restore(a.you, b.you, k)
  duel.restore(a.foe, b.foe, k)
  controls.replayNet(delta * REPLAY.speed) // 籃網照重播的球再晃一次
  court.camera.position.set(...replay.camera)
  court.camera.lookAt(...replay.look)
  if (replay.t >= replayTape[replayTape.length - 1].t) endReplay()
}

// 重播結束（或被跳過）：回到最後一格、動作照常繼續，跳出結果
function endReplay() {
  if (!replay) return
  const last = replay.end
  controls.restore(last.you, last.you, 0, true)
  duel.restore(last.foe, last.foe, 0, true)
  replay = null
  replaying.value = false
  winner.value = endWinner
}

// 每一格：算慢動作的速度、更新玩家和對手、套用鏡頭震動、把進攻時間和體力更新到畫面
function frame(delta) {
  if (replay) {
    if (!paused.value) runReplay(delta)
    return
  }
  // 練習項目的倒數、計時（倒數中不能動，但時間要走）
  if (drill && !paused.value && !status.value) drill.update(delta, controls.state())
  // 暫停中、還沒選難度、教學完成畫面，或練習項目倒數中、結束時
  const waiting =
    paused.value || (duel && !level.value) || Boolean(lesson.value?.finished) || Boolean(drill?.frozen()) || Boolean(halftime.value)
  let scale = 1
  if (hitStopLeft > 0 && !waiting) {
    hitStopLeft -= delta
    scale = 0
  } else if (slowLeft > 0 && !waiting) {
    slowLeft -= delta
    scale = slowScale
  }
  if (!paused.value) court.setSpeed(scale)
  const step = delta * scale
  controls.update(step, waiting)
  duel?.update(step, waiting)
  if (shake > 0.002) {
    const p = court.camera.position
    p.x += (Math.random() - 0.5) * shake
    p.y += (Math.random() - 0.5) * shake
    shake *= Math.exp(-SHAKE_DECAY * delta)
  }
  if (waiting) return
  const state = controls.state()
  if (Math.abs(state.stamina - stamina.value) > 0.01) stamina.value = state.stamina
  if (state.tired !== tired.value) tired.value = state.tired
  tutorial?.update(step, state)
  if (!duel) return
  if (!winner.value) record(step)
  if (endWinner && !winner.value && slowLeft <= 0) {
    // 5 對 5：有進過球就重播最後一個進球（壓哨球記到慢動作結束為止）
    if (full) {
      saveGoal()
      skipReplay = !lastGoal
    }
    if (skipReplay) winner.value = endWinner
    else startReplay()
    return
  }
  if (!ended) elapsed.value += Math.min(step, 0.1)
  const left = Math.ceil(duel.shotClock())
  if (left !== shotClock.value) shotClock.value = left
  if (full) {
    const period = Math.ceil(duel.gameClock())
    if (period !== periodLeft.value) periodLeft.value = period
  }
}

function onKey(event) {
  unlockSound() // 瀏覽器要等按過鍵才准發聲
  if (event.code === 'KeyR' && !event.repeat) showHint.value = !showHint.value
  if (replay) {
    if (event.code === 'Space' || event.code === 'Enter') endReplay()
    return
  }
  if (event.code === 'KeyV' && !event.repeat && !status.value && !paused.value && !(duel && !level.value)) {
    showToast(`視角：${controls.nextView()}`, false)
  }
  if (event.key === 'Escape' && !lesson.value?.finished && drillView.value?.phase !== 'over' && !halftime.value) setPaused(!paused.value)
  // 5 對 5：T 喊暫停
  if (event.code === 'KeyT' && !event.repeat && full && level.value && !paused.value && !winner.value && !halftime.value && !status.value) duel.timeout('you')
  if (event.code === 'Enter' && tutorial && !paused.value) tutorial.skip() // 教學：跳過這一步
}

onMounted(() => {
  court = createGallery(stage.value, {
    interactive: false,
    setting: 'night-court',
    fullCourt: full,
    clip: 'Dribble',
    onFrame: frame,
  })
  court.setTeamColors(loadColors())
  court.ready.then(
    () => {
      status.value = ''
      controls.start(court)
      duel?.start(court, controls, foeColors(), loadColors())
      drill?.start(controls)
      tutorial?.start(court)
    },
    (err) => {
      status.value = `模型載入失敗：${err.message ?? err}`
      console.error(err)
    },
  )
  window.addEventListener('keydown', onKey)
})

onBeforeUnmount(() => {
  clearTimeout(toastTimer)
  clearTimeout(gradeTimer)
  clearTimeout(bannerTimer)
  window.removeEventListener('keydown', onKey)
  controls.stop()
  court?.dispose()
})
</script>

<template>
  <div ref="stage" class="stage"></div>
  <p v-if="status" class="status">{{ status }}</p>

  <!-- 對戰的計分板：仿室內 LED 計分板（隊名、分數、球權箭頭、時間、進攻時間；5 對 5 最下面那行是第幾節，
       分數下面是這節的團隊犯規，滿了〔再犯就罰球〕變紅）；暫停還沒做 -->
  <div v-if="duel && !lessonName" class="board" :class="{ point: gamePoint }" aria-hidden="true">
    <div class="side">
      <span class="name" :class="{ fire: match.fire.you }">{{ NAMES[0] }}</span>
      <span class="led score" data-ghost="88">{{ match.you }}</span>
      <span v-if="full" class="fouls" :class="{ bonus: (match.fouls?.you ?? 0) >= format.foulBonus }">
        犯規 <b class="led" data-ghost="8">{{ match.fouls?.you ?? 0 }}</b>
      </span>
      <span v-if="full" class="fouls">暫停 <b class="led" data-ghost="8">{{ match.timeouts?.you ?? 0 }}</b></span>
    </div>
    <div class="middle">
      <span class="arrow" :class="match.offense">
        <i class="left">◀</i><i class="right">▶</i>
      </span>
      <span class="led clock" data-ghost="88:88">{{ clockText }}</span>
      <span class="led shot" :class="{ low: shotClock <= 3 }" data-ghost="88">{{ shotClock }}</span>
      <span class="goal" :class="{ clear: match.clear }">{{ boardNote }}</span>
    </div>
    <div class="side">
      <span class="name" :class="{ fire: match.fire.foe }">{{ NAMES[1] }}</span>
      <span class="led score" data-ghost="88">{{ match.foe }}</span>
      <span v-if="full" class="fouls" :class="{ bonus: (match.fouls?.foe ?? 0) >= format.foulBonus }">
        犯規 <b class="led" data-ghost="8">{{ match.fouls?.foe ?? 0 }}</b>
      </span>
      <span v-if="full" class="fouls">暫停 <b class="led" data-ghost="8">{{ match.timeouts?.foe ?? 0 }}</b></span>
    </div>
  </div>
  <div v-else-if="!drill" class="stats">
    <span>投籃 <b>{{ stats.shots }}</b></span>
    <span>命中 <b>{{ stats.makes }}</b></span>
    <span>命中率 <b>{{ stats.shots ? `${Math.round((stats.makes / stats.shots) * 100)}%` : '—' }}</b></span>
  </div>

  <p v-if="toast" class="toast" :class="{ made: toast.made }">{{ toast.message }}</p>

  <!-- 教學的說明卡：第幾步、標題、說明、要按的鍵、進度；做到了打勾，Enter 跳過這一步 -->
  <section v-if="lesson && !lesson.finished && !status" class="lesson" :class="{ done: lesson.done }" aria-live="polite">
    <header>
      <span class="step">STEP {{ lesson.index + 1 }}/{{ lesson.total }}</span>
      <h2>{{ lesson.title }}<span v-if="lesson.done" class="check">✓</span></h2>
    </header>
    <p>{{ lesson.text }}</p>
    <footer>
      <span><kbd v-for="k in lesson.keys" :key="k">{{ k }}</kbd></span>
      <b v-if="lesson.count > 1" class="count">{{ lesson.progress }}/{{ lesson.count }}</b>
      <small><kbd>Enter</kbd> 跳過</small>
    </footer>
  </section>

  <!-- 蓄力條：顏色從綠到紅；亮框是 GOOD 區、中間的白色小區間是 PERFECT -->
  <div v-if="charge" class="meter" aria-hidden="true">
    <div class="fill" :style="{ clipPath: `inset(0 ${percent(1 - charge.power)} 0 0)` }"></div>
    <template v-if="charge.ideal !== null">
      <div class="zone good" :style="zone(charge.ideal, charge.good)"></div>
      <div class="zone perfect" :style="zone(charge.ideal, charge.perfect)"></div>
    </template>
  </div>
  <p v-if="grade" class="grade" :class="grade">{{ GRADE_LABELS[grade] }}</p>

  <!-- 操作說明：左上角、一個按鍵一列，按 R 顯示或隱藏（載入中的訊息也在左上角，那時先不顯示） -->
  <div v-if="showHint && !status" class="hint" aria-hidden="true">
    <span><kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> 移動</span>
    <span><kbd>A</kbd> 突破（加方向鍵）</span>
    <span><kbd>空白鍵</kbd> 按下起跳、按住加力道、放開出手</span>
    <span><kbd>空白鍵</kbd> 衝向籃框時上籃或灌籃（起跳時再按一下）</span>
    <span><kbd>空白鍵</kbd> 沒球時跳起來搶籃板<template v-if="duel">、封蓋</template></span>
    <span v-if="duel"><kbd>A</kbd> 防守時按住自動跟防</span>
    <span v-if="duel"><kbd>D</kbd> 抄球（防守時）</span>
    <span v-if="format"><kbd>F</kbd> 傳球（持球時，方向鍵選隊友）／要球（沒球時）</span>
    <span v-if="full"><kbd>T</kbd> 喊暫停（死球或我隊持球時）</span>
    <span><kbd>左鍵拖曳</kbd> 旋轉視角・<kbd>滾輪</kbd> 縮放</span>
    <span><kbd>V</kbd> 切換視角</span>
    <span><kbd>Esc</kbd> 暫停</span>
    <span><kbd>R</kbd> 顯示／隱藏操作說明</span>
  </div>

  <p v-if="banner" class="banner" :class="banner.kind">{{ banner.text }}</p>
  <p v-if="drillView?.phase === 'countdown' && !status" class="banner">{{ drillView.count }}</p>

  <!-- 練習項目的說明卡：項目、剩餘時間、分數；定點投籃另外顯示第幾個點、這個點投了幾球（★ 是 2 分球） -->
  <section v-if="drillView && drillView.phase !== 'over' && !status" class="lesson drill" aria-live="polite">
    <header>
      <h2>{{ drillView.title }}</h2>
      <b class="clock" :class="{ low: Number(drillView.time) <= 10 }">{{ drillView.time }}</b>
    </header>
    <p>{{ drillView.rules }}</p>
    <footer>
      <template v-if="drillView.kind === 'spot'">
        <span>第 {{ drillView.spot }}/5 點</span>
        <span class="balls"><i v-for="n in 5" :key="n" :class="{ used: n <= drillView.ball }">{{ n === 5 ? '★' : '●' }}</i></span>
        <b class="count">{{ drillView.score }} 分</b>
      </template>
      <b v-else class="count">進球 {{ drillView.makes }}</b>
      <small>最佳 {{ drillView.best }}</small>
    </footer>
  </section>
  <p v-if="replaying" class="replay">● REPLAY<small>空白鍵跳過</small></p>

  <!-- 體力條：突破、跳、抄球、切入會用掉，太低時變紅（跑不快、投不準、不能突破） -->
  <div v-if="!status && (!duel || level)" class="stamina" :class="{ tired }" aria-hidden="true">
    <span>體力</span>
    <div class="bar"><div class="fill" :style="{ width: percent(stamina) }"></div></div>
  </div>

  <!-- 開始前選難度 -->
  <div v-if="duel && !level && !status" class="pause">
    <section class="panel">
      <h2>選擇難度</h2>
      <button v-for="(spec, name) in LEVELS" :key="name" type="button" class="item" @click="startGame(name)">
        {{ spec.label }}<small v-if="name === records.level">上次選的</small>
      </button>
      <div v-if="format && !lessonName" class="item switcher">
        <span>操控模式</span>
        <div class="switch-ctrl">
          <button type="button" class="arrow-btn" aria-label="上一個操控模式" @click="togglePlayerLock">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M10 3.5L5.5 8 10 12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <span class="choice">{{ playerLock ? '只操作自己' : '切換操控全隊' }}</span>
          <button type="button" class="arrow-btn" aria-label="下一個操控模式" @click="togglePlayerLock">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </div>
      <p v-if="full" class="summary">全場・{{ format.quarters }} 節、每節 {{ seconds(format.quarterSeconds) }}・2 分／3 分・{{ format.shotClock }} 秒進攻時間</p>
      <p class="summary">目前 {{ records.streak }} 連勝・最高 {{ records.best }} 連勝<template v-if="records.fastest !== null && !full">・最快 {{ seconds(records.fastest) }} 獲勝</template></p>
      <button type="button" class="item" @click="emit('exit')">回主畫面</button>
    </section>
  </div>

  <!-- 比賽結果：比分、評價、雙方數據、紀錄 -->
  <div v-else-if="winner && summary" class="pause">
    <section class="panel">
      <h2>{{ winner === 'you' ? '獲勝！' : '落敗…' }}<b class="rank" :class="summary.grade">{{ summary.grade }}</b></h2>
      <p class="summary">{{ NAMES[0] }} {{ match.you }} : {{ match.foe }} {{ NAMES[1] }}・{{ LEVELS[level].label }}・{{ seconds(summary.seconds) }}</p>
      <table class="numbers">
        <thead><tr><th></th><th>{{ NAMES[0] }}</th><th>{{ NAMES[1] }}</th></tr></thead>
        <tbody>
          <tr><th>投籃</th><td>{{ summary.stats.you.makes }}/{{ summary.stats.you.shots }}</td><td>{{ summary.stats.foe.makes }}/{{ summary.stats.foe.shots }}</td></tr>
          <tr><th>命中率</th><td>{{ rate(summary.stats.you) }}</td><td>{{ rate(summary.stats.foe) }}</td></tr>
          <tr><th>{{ full ? '三分球' : '三分線外' }}</th><td>{{ summary.stats.you.twos }}</td><td>{{ summary.stats.foe.twos }}</td></tr>
          <tr><th>籃板</th><td>{{ summary.stats.you.rebounds }}</td><td>{{ summary.stats.foe.rebounds }}</td></tr>
          <tr><th>抄截</th><td>{{ summary.stats.you.steals }}</td><td>{{ summary.stats.foe.steals }}</td></tr>
          <tr><th>火鍋</th><td>{{ summary.stats.you.blocks }}</td><td>—</td></tr>
        </tbody>
      </table>
      <p class="summary">
        {{ summary.records.streak }} 連勝（最高 {{ summary.records.best }}）
        <b v-if="summary.records.newBest" class="new">新紀錄！</b>
        <b v-if="summary.records.newFastest && !full" class="new">最快獲勝！</b>
      </p>
      <button type="button" class="item" @click="playAgain">再來一場</button>
      <button type="button" class="item" @click="level = null">換難度</button>
      <button type="button" class="item" @click="emit('exit')">回主畫面</button>
    </section>
  </div>
  <!-- 教學完成 -->
  <!-- 練習項目結束 -->
  <!-- 5 對 5 中場休息：上半場比分和數據 -->
  <div v-else-if="halftime" class="pause">
    <section class="panel">
      <h2>中場休息</h2>
      <p class="summary">{{ NAMES[0] }} {{ halftime.score.you }} : {{ halftime.score.foe }} {{ NAMES[1] }}・下半場兩隊換邊</p>
      <table class="numbers">
        <thead><tr><th></th><th>{{ NAMES[0] }}</th><th>{{ NAMES[1] }}</th></tr></thead>
        <tbody>
          <tr><th>投籃</th><td>{{ halftime.stats.you.makes }}/{{ halftime.stats.you.shots }}</td><td>{{ halftime.stats.foe.makes }}/{{ halftime.stats.foe.shots }}</td></tr>
          <tr><th>命中率</th><td>{{ rate(halftime.stats.you) }}</td><td>{{ rate(halftime.stats.foe) }}</td></tr>
          <tr><th>三分球</th><td>{{ halftime.stats.you.twos }}</td><td>{{ halftime.stats.foe.twos }}</td></tr>
          <tr><th>籃板</th><td>{{ halftime.stats.you.rebounds }}</td><td>{{ halftime.stats.foe.rebounds }}</td></tr>
          <tr><th>抄截</th><td>{{ halftime.stats.you.steals }}</td><td>{{ halftime.stats.foe.steals }}</td></tr>
          <tr><th>火鍋</th><td>{{ halftime.stats.you.blocks }}</td><td>—</td></tr>
        </tbody>
      </table>
      <button type="button" class="item" @click="halftime = null">開始下半場</button>
    </section>
  </div>
  <div v-else-if="drillView?.phase === 'over'" class="pause">
    <section class="panel">
      <h2>{{ drillView.title }}結束</h2>
      <p class="summary">
        <template v-if="drillView.kind === 'spot'">得分 {{ drillView.score }}・</template>進球 {{ drillView.makes }}/{{ drillView.shots }}・命中率
        {{ drillView.shots ? `${Math.round((drillView.makes / drillView.shots) * 100)}%` : '—' }}
      </p>
      <p class="summary">
        最佳紀錄 {{ drillView.result.best }}{{ drillView.kind === 'spot' ? ' 分' : ' 球' }}
        <b v-if="drillView.result.newBest" class="new">新紀錄！</b>
      </p>
      <button type="button" class="item" @click="drill.restart()">再來一次</button>
      <button v-for="item in PRACTICE_ITEMS.filter((i) => i.mode !== props.mode)" :key="item.mode" type="button" class="item" @click="emit('switch', item.mode)">
        換{{ item.label }}
      </button>
      <button type="button" class="item" @click="emit('exit')">回主畫面</button>
    </section>
  </div>
  <div v-else-if="lesson?.finished" class="pause">
    <section class="panel">
      <h2>教學完成！</h2>
      <p class="summary">
        {{ lesson.total }} 個步驟都完成了，<template v-if="lesson.lesson === 'basic'">下一課教傳球和防守。</template
        ><template v-else>可以到「開始遊戲」挑戰 3 對 3 了。</template>
      </p>
      <button v-if="lesson.lesson === 'basic'" type="button" class="item" @click="emit('switch', 'teamTutorial')">下一課：團隊攻防</button>
      <button type="button" class="item" @click="tutorial.dismiss()">繼續自由練習</button>
      <button type="button" class="item" @click="restartTutorial">重新開始教學</button>
      <button type="button" class="item" @click="emit('exit')">回主畫面</button>
    </section>
  </div>
  <div v-else-if="paused" class="pause">
    <section class="panel">
      <h2>暫停</h2>
      <button type="button" class="item" @click="setPaused(false)">{{ duel && !lessonName ? '繼續比賽' : '繼續練習' }}</button>
      <div v-if="format && !lessonName" class="item switcher">
        <span>操控模式</span>
        <div class="switch-ctrl">
          <button type="button" class="arrow-btn" aria-label="上一個操控模式" @click="togglePlayerLock">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M10 3.5L5.5 8 10 12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <span class="choice">{{ playerLock ? '只操作自己' : '切換操控全隊' }}</span>
          <button type="button" class="arrow-btn" aria-label="下一個操控模式" @click="togglePlayerLock">
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </div>
      <button type="button" class="item" @click="emit('exit')">回主畫面</button>
    </section>
  </div>
</template>

<style scoped>
.hint {
  position: fixed;
  top: 16px;
  left: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 6px;
  background: rgba(21, 27, 58, 0.7);
  color: #fcf9f2;
  font: 13px sans-serif;
  pointer-events: none;
}

.stats {
  position: fixed;
  top: 16px;
  right: 16px;
  display: flex;
  gap: 16px;
  padding: 8px 14px;
  border-radius: 6px;
  background: rgba(21, 27, 58, 0.72);
  color: #fcf9f2;
  font: 14px sans-serif;
}

/* LED 計分板：深色面板、紅底隊名、琥珀色分數、紅色時間；每組數字後面有一層暗的 8 當作沒亮的燈 */
.board {
  position: fixed;
  top: 12px;
  right: 16px; /* 放右上角：放正中間會擋到籃板和飛向籃框的球 */
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 10px 14px;
  border: 3px solid #0b0b0d;
  border-radius: 6px;
  background: #2a2a2e;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.5);
  pointer-events: none;
}

.board .side,
.board .middle {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.board .name {
  min-width: 84px;
  padding: 2px 8px;
  border: 1px solid #5a1a12;
  background: #3a0f0a;
  color: #ff5a36;
  font: bold 16px sans-serif;
  letter-spacing: 2px;
  text-align: center;
  text-shadow: 0 0 6px rgba(255, 90, 54, 0.8);
}

.board .led {
  position: relative;
  padding: 2px 8px;
  border: 1px solid #000;
  background: #111;
  font-family: Consolas, 'Courier New', monospace;
  font-weight: bold;
  line-height: 1;
  text-align: right;
}

/* 沒亮的燈：同一個位置疊一層暗色的 8，亮的數字蓋在上面 */
.board .led::before {
  content: attr(data-ghost);
  position: absolute;
  right: 8px;
  opacity: 0.12;
}

.board .score {
  min-width: 2ch;
  color: #ffb62e;
  font-size: 44px;
  text-shadow: 0 0 8px rgba(255, 170, 40, 0.85);
}

.board .clock {
  color: #ff3b30;
  font-size: 30px;
  text-shadow: 0 0 8px rgba(255, 59, 48, 0.85);
}

.board .arrow {
  display: flex;
  gap: 10px;
  font-size: 18px;
  line-height: 1;
}

.board .arrow i {
  color: #4a4032;
  font-style: normal;
}

.board .arrow.you .left,
.board .arrow.foe .right {
  color: #ffb62e;
  text-shadow: 0 0 8px rgba(255, 170, 40, 0.9);
}

.board .goal {
  color: #b9b4a8;
  font: 11px sans-serif;
}

/* 團隊犯規（5 對 5）：琥珀色，滿了（再犯就罰球）變紅 */
.board .fouls {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #b9b4a8;
  font: 11px sans-serif;
}

.board .fouls .led {
  padding: 1px 5px;
  color: #ffb62e;
  font-size: 16px;
  text-shadow: 0 0 6px rgba(255, 170, 40, 0.85);
}

.board .fouls .led::before {
  right: 5px;
}

.board .fouls.bonus .led {
  color: #ff3b30;
  text-shadow: 0 0 6px rgba(255, 59, 48, 0.9);
}

/* 進攻時間：琥珀色，剩 3 秒變紅 */
.board .shot {
  color: #ffb62e;
  font-size: 24px;
  text-shadow: 0 0 8px rgba(255, 170, 40, 0.85);
}

.board .shot.low {
  color: #ff3b30;
  text-shadow: 0 0 8px rgba(255, 59, 48, 0.9);
}

/* 賽末點：外框閃爍 */
.board.point {
  animation: point-flash 0.8s steps(2, jump-none) infinite;
}

.board.point .goal {
  color: #ff5a36;
  font-weight: bold;
}

@keyframes point-flash {
  from {
    border-color: #0b0b0d;
  }
  to {
    border-color: #ff5a36;
  }
}

/* 著火：隊名變成亮橘色 */
.board .name.fire {
  border-color: #ff9a1f;
  background: #5a2a05;
  color: #ffd98a;
  text-shadow: 0 0 10px #ff7a1a;
}

.board .name.fire::after {
  content: ' 🔥';
}

.banner {
  position: fixed;
  top: 26%;
  left: 50%;
  margin: 0;
  color: #fcf9f2;
  font: italic 900 64px sans-serif;
  letter-spacing: 2px;
  text-shadow: 4px 4px 0 #2b201b;
  transform: translateX(-50%);
  animation: banner-in 0.25s ease-out;
  pointer-events: none;
  white-space: nowrap;
}

.replay {
  position: fixed;
  top: 20px;
  left: 50%;
  margin: 0;
  padding: 6px 16px;
  border-radius: 4px;
  background: #c8321e;
  color: #fcf9f2;
  font: italic 900 22px sans-serif;
  letter-spacing: 2px;
  transform: translateX(-50%);
}

.replay small {
  margin-left: 12px;
  font: normal 12px sans-serif;
  letter-spacing: 0;
  opacity: 0.85;
}

.board .goal.clear {
  color: #ffb62e;
  font-weight: bold;
}

.banner.fire {
  color: #ffb62e;
  text-shadow: 4px 4px 0 #8a2a05;
}

.banner.point {
  color: #ff5a36;
}

@keyframes banner-in {
  from {
    opacity: 0;
    transform: translateX(-50%) scale(1.6);
  }
}

.stamina {
  position: fixed;
  left: 16px;
  bottom: 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  background: rgba(21, 27, 58, 0.7);
  color: #fcf9f2;
  font: 13px sans-serif;
}

.stamina .bar {
  width: 160px;
  height: 10px;
  border-radius: 5px;
  background: rgba(252, 249, 242, 0.2);
  overflow: hidden;
}

.stamina .fill {
  height: 100%;
  background: #4cc46a;
}

.stamina.tired .fill {
  background: #e04a3a;
}

.rank {
  float: right;
  color: #ffd98a;
  font: italic 900 30px sans-serif;
  line-height: 1;
}

.rank.C,
.rank.D {
  color: #c9c3d9;
}

.numbers {
  border-collapse: collapse;
  font-size: 14px;
}

.numbers th,
.numbers td {
  padding: 3px 14px 3px 0;
  text-align: right;
}

.numbers tbody th {
  color: #c9c3d9;
  font-weight: normal;
  text-align: left;
}

.new {
  margin-left: 6px;
  color: #ffd98a;
}

.item small {
  float: right;
  font-weight: normal;
  opacity: 0.7;
}

.stats b {
  margin-left: 4px;
  color: #ffd98a;
  font-size: 18px;
}

.toast {
  position: fixed;
  bottom: 140px;
  left: 50%;
  margin: 0;
  padding: 10px 22px;
  border-radius: 6px;
  background: rgba(21, 27, 58, 0.85);
  color: #fcf9f2;
  font: bold 22px sans-serif;
  transform: translateX(-50%);
}

.toast.made {
  background: #e0733f;
}

.meter {
  position: fixed;
  left: 50%;
  bottom: 72px;
  width: min(360px, 70vw);
  height: 16px;
  border: 2px solid #fcf9f2;
  border-radius: 4px;
  background: rgba(21, 27, 58, 0.72);
  transform: translateX(-50%);
}

.meter {
  overflow: hidden;
}

.meter .fill {
  height: 100%;
  background: linear-gradient(90deg, #4cc46a, #f2d64b 50%, #e04a3a);
}

.meter .zone {
  position: absolute;
  top: 0;
  bottom: 0;
}

.meter .good {
  border: 2px solid #fcf9f2;
  background: rgba(252, 249, 242, 0.25);
  box-sizing: border-box;
}

.meter .perfect {
  background: #fcf9f2;
}

.grade {
  position: fixed;
  left: 50%;
  bottom: 96px;
  margin: 0;
  color: #fcf9f2;
  font: italic bold 26px sans-serif;
  text-shadow: 2px 2px 0 #2b201b;
  transform: translateX(-50%);
}

.grade.perfect {
  color: #ffd98a;
}

.grade.miss,
.grade.late {
  color: #c9c3d9;
}

kbd {
  display: inline-block;
  min-width: 1.4em;
  margin-right: 3px;
  padding: 1px 4px;
  border-radius: 4px;
  background: #fcf9f2;
  color: #2b201b;
  font: bold 12px sans-serif;
  text-align: center;
}

/* 教學的說明卡：放上方中間，做到了變橘色 */
.lesson {
  position: fixed;
  top: 12px;
  left: 50%;
  width: min(440px, calc(100vw - 32px));
  box-sizing: border-box;
  padding: 10px 16px 12px;
  border-left: 4px solid #e0733f;
  border-radius: 6px;
  background: rgba(21, 27, 58, 0.85);
  color: #fcf9f2;
  font-family: sans-serif;
  transform: translateX(-50%);
  transition: background 0.2s;
}

.lesson.done {
  background: rgba(224, 115, 63, 0.92);
}

.lesson header {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.lesson .step {
  color: #f2c14e;
  font: bold 12px sans-serif;
  letter-spacing: 0.08em;
}

.lesson.done .step {
  color: #fcf9f2;
}

.lesson h2 {
  margin: 0;
  font-size: 18px;
}

.lesson .check {
  margin-left: 8px;
}

.lesson p {
  margin: 6px 0 8px;
  font-size: 14px;
  line-height: 1.5;
}

.lesson footer {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
}

.lesson .count {
  font-size: 15px;
}

.lesson small {
  margin-left: auto;
  color: #c9c3d9;
}

.lesson.done small {
  color: #fcf9f2;
}

/* 練習項目的說明卡：右上角是剩餘時間，最後 10 秒變紅 */
.drill header {
  justify-content: space-between;
}

.drill .clock {
  font: bold 22px monospace;
  color: #f2c14e;
}

.drill .clock.low {
  color: #ff6b5b;
}

.drill .balls i {
  margin-right: 2px;
  font-style: normal;
  color: #f2c14e;
}

.drill .balls i.used {
  color: #5d6280;
}

.pause {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(21, 27, 58, 0.55);
}

.panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 240px;
  padding: 20px 24px;
  border-radius: 8px;
  background: rgba(21, 27, 58, 0.9);
  color: #fcf9f2;
  font-family: sans-serif;
}

h2 {
  margin: 0 0 6px;
  font-size: 20px;
}

.summary {
  margin: 0 0 6px;
  font-size: 15px;
}

.item {
  padding: 10px 14px;
  border: 0;
  border-radius: 4px;
  background: #fcf9f2;
  color: #2b201b;
  font: bold 16px sans-serif;
  text-align: left;
  cursor: pointer;
}

.item:hover,
.item:focus-visible {
  background: #e0733f;
  color: #fcf9f2;
}

.switcher {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  cursor: default;
}

.switcher:hover {
  background: #fcf9f2;
  color: #2b201b;
}

.switch-ctrl {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.switch-ctrl .choice {
  min-width: 6.5em;
  font-size: 14px;
  font-weight: 600;
  text-align: center;
  opacity: 0.85;
}

.arrow-btn {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: rgba(43, 32, 27, 0.1);
  color: #2b201b;
  cursor: pointer;
}

.arrow-btn:hover,
.arrow-btn:focus-visible {
  background: #e0733f;
  color: #fcf9f2;
}
</style>
