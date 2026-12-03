// 練習項目：定點投籃（spot）、上籃練習（layup），都是倒數 COUNTDOWN 秒後限時 TIME_LIMIT 秒。
// 每一球判定後隔 NEXT_WAIT 秒，球自動回到手上、角色站到下一個位置（不用走去撿）。
//   定點投籃：三分線外 5 個點（左底角 → 左 45 度 → 弧頂 → 右 45 度 → 右底角）各 BALLS 球，每點最後一球 MONEY_BALL 分、其他 1 分；
//     站在原地不能移動（practice.js 的 rules.anchored）。25 球投完或時間到就結束
//   上籃練習：左右 45 度的起跑點輪流，跑向籃框按空白鍵上籃，算進幾球；跳投不算。
//     練習場沒有防守者，切入一定灌籃、灌籃一定進，所以這個項目不灌籃（rules.dunkOpen）
// 時間到時已經出手、還在空中的那一球照算。最佳紀錄存在 records.js 的 recordDrill。
// 畫面（說明卡、倒數、結果）在 PracticeView.vue；這裡只管規則、計分、把球交回手上。
import * as THREE from 'three'
import { COURT } from './court.js'
import { NIGHT_BASKET_Z } from '../gallery/scene.js'
import { loadDrillBest, recordDrill } from './records.js'

// ===== 可以調整的參數 =====
const COUNTDOWN = 3
const TIME_LIMIT = 60
const NEXT_WAIT = 0.4 // 判定後隔幾秒把球交回手上
const BALLS = 5 // 定點投籃每個點幾球
const MONEY_BALL = 2 // 每個點最後一球的分數
const SPOT_OUT = 0.4 // 定點投籃站在三分線外多遠
const LAYUP_START = 5.5 // 上籃練習的起跑點離籃框多遠（在切入範圍內，一起跑按空白鍵就會上籃）
// 定點投籃的鏡頭：每換一個點，注視點移到角色和籃框的中間，鏡頭往角色那側轉 CAMERA_TURN 倍的角度（全轉的話底角會跑到圍欄外）
const CAMERA_TURN = 0.4
// ==============================

const R = COURT.THREE_RADIUS + SPOT_OUT
const W = R * Math.SQRT1_2
// 定點投籃的 5 個點（x, z）：籃框在 (0, NIGHT_BASKET_Z)，球場在 +Z 那側；底角在三分線兩側的直線外
const SPOTS = [
  [-(COURT.THREE_SIDE + SPOT_OUT), NIGHT_BASKET_Z + 0.7],
  [-W, NIGHT_BASKET_Z + W],
  [0, NIGHT_BASKET_Z + R],
  [W, NIGHT_BASKET_Z + W],
  [COURT.THREE_SIDE + SPOT_OUT, NIGHT_BASKET_Z + 0.7],
]
const L = LAYUP_START * Math.SQRT1_2
const LAYUP_SPOTS = [
  [-L, NIGHT_BASKET_Z + L],
  [L, NIGHT_BASKET_Z + L],
]

export const DRILLS = {
  spot: { title: '定點投籃', rules: '三分線外 5 個點各 5 球，每點最後一球 2 分，限時 60 秒' },
  layup: { title: '上籃練習', rules: '左右輪流朝籃框跑（左邊按 ↑→、右邊按 ↑←）再點空白鍵上籃，限時 60 秒' },
}

// kind：'spot' 或 'layup'。baseRules：練習模式的規則（鏡頭、體力），定點投籃再加上 anchored、上籃練習加上不灌籃。
// onChange(view) 狀態變了就呼叫：view 是 { kind, title, rules, phase, count, time, score, makes, shots, spot, ball, best, result }，
//   phase 是 countdown（倒數中）、play、buzzer（時間到、等空中那一球）、over（結束，result 是 { best, newBest }）
// onMessage(text) 要顯示的短訊息
export function createDrill({ kind, baseRules = {}, onChange = () => {}, onMessage = () => {} }) {
  // 定點投籃的鏡頭用自己的一份（練習模式的固定鏡頭是共用的，不能改到它）
  const camera = baseRules.fixedCamera && { position: baseRules.fixedCamera.position.clone(), target: baseRules.fixedCamera.target.clone(), yaw: 0 }
  const rules = kind === 'spot' ? { ...baseRules, anchored: true, fixedCamera: camera } : { ...baseRules, dunkOpen: () => false }
  let controls = null
  let phase = 'countdown'
  let count = COUNTDOWN
  let time = TIME_LIMIT
  let score = 0
  let makes = 0
  let shots = 0
  let index = 0 // 定點投籃第幾球（0～24）；上籃練習第幾次（換邊用）
  let next = 0 // 還要等幾秒才把球交回手上（0 是不用等）
  let ending = false // 定點投籃最後一球判定完，等 NEXT_WAIT 秒就結束
  let result = null
  let shown = '' // 上次通知畫面時的時間（只有顯示的數字變了才通知）

  function view() {
    return {
      kind,
      title: DRILLS[kind].title,
      rules: DRILLS[kind].rules,
      phase,
      count: Math.ceil(count),
      time: Math.max(0, time).toFixed(1),
      score,
      makes,
      shots,
      spot: Math.min(SPOTS.length, Math.floor(index / BALLS) + 1),
      ball: index % BALLS, // 這個點已經投了幾球
      best: loadDrillBest(kind),
      result,
    }
  }
  const notify = () => onChange(view())

  // 站到這一球的位置，球回到手上
  function place() {
    const at = kind === 'spot' ? SPOTS[Math.floor(index / BALLS)] : LAYUP_SPOTS[index % LAYUP_SPOTS.length]
    if (kind === 'spot' && camera) {
      camera.target.set(at[0] / 2, camera.target.y, (at[1] + NIGHT_BASKET_Z) / 2)
      camera.yaw = Math.atan2(at[0], at[1] - NIGHT_BASKET_Z) * CAMERA_TURN
    }
    controls.reset({ ball: true, position: new THREE.Vector3(at[0], 0, at[1]) })
  }

  function begin() {
    phase = 'countdown'
    count = COUNTDOWN
    time = TIME_LIMIT
    score = makes = shots = index = 0
    next = 0
    ending = false
    result = null
    place()
    notify()
  }

  function end() {
    phase = 'over'
    result = recordDrill(kind, score)
    notify()
  }

  function update(delta, state) {
    delta = Math.max(0, Math.min(delta, 0.1)) // 同 practice.js：分頁切回來的第一格可能隔很久；第一格也可能是負的
    if (phase === 'countdown') {
      const before = Math.ceil(count)
      count -= delta
      if (count <= 0) {
        phase = 'play'
        onMessage('開始！')
        notify()
      } else if (Math.ceil(count) !== before) notify()
      return
    }
    if (phase === 'over') return
    if (next > 0) {
      next -= delta
      if (next <= 0) {
        if (ending) return end()
        if (phase === 'buzzer') return end()
        place()
      }
    }
    if (phase === 'play') {
      time -= delta
      if (time <= 0) {
        time = 0
        // 已經出手、還在空中的那一球照算，等它判定完才結束
        if (state.ball && !state.ball.judged && state.ball.by === state.id) phase = 'buzzer'
        else return end()
      }
    }
    const text = Math.max(0, time).toFixed(1)
    if (text !== shown) {
      shown = text
      notify()
    }
  }

  // 每一球的結果（practice.js 的 onResult）
  function onResult({ made, kind: shot }) {
    if (phase !== 'play' && phase !== 'buzzer') return
    if (kind === 'spot') {
      const points = index % BALLS === BALLS - 1 ? MONEY_BALL : 1
      shots++
      if (made) {
        makes++
        score += points
      }
      index++
      if (index >= SPOTS.length * BALLS) ending = true
    } else if (shot === 'Layup' || shot === 'Dunk') {
      shots++
      if (made) makes++
      score = makes
      index++
    } else onMessage('要上籃才算')
    next = NEXT_WAIT
    notify()
  }

  return {
    rules,
    start(playerControls) {
      controls = playerControls
      begin()
    },
    update,
    result: onResult,
    restart: begin,
    // 倒數中、結束時角色不能動
    frozen: () => phase === 'countdown' || phase === 'over',
  }
}
