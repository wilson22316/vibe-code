// 練習模式、1 對 1、3 對 3 的玩家操控：方向鍵移動（衝刺速度）、按 A 突破、按下空白鍵起跳、按住時力道上升、放開出手（衝向籃框時上籃、灌籃），投完空手跑過去撿球；
// 沒持球時空白鍵是跳起來（搶籃板、封蓋）、D 是抄球（對戰模式才有）、F 是傳球（3 對 3）。依移動狀態切換動作，鏡頭在角色背後跟拍、朝向籃框。
// 操控的是一個「角色」（scene.js 的 mainActor／addCharacter），3 對 3 會用 bind 換到別的角色身上。
// 移動方向以鏡頭為準：↑ 是往籃框的方向，← → 繞著籃框橫移，↓ 往鏡頭走。
// 角色只往自己面向的方向前進（速度照各動作的 MOVE_SPEEDS，腳才不會打滑），轉向時邊走邊轉。
import * as THREE from 'three'
import { COURT } from './court.js'
import { BALL_RADIUS, createBallPhysics } from './ballPhysics.js'
import { attachFire, createFireGlow } from './fire.js'
import { createImpactEffects } from './impact.js'
import { FAR_BASKET_Z, MOVE_SPEEDS, NIGHT_BASKET_Z } from '../gallery/scene.js'

// ===== 可以調整的參數 =====
// 衝刺速度倍數：1 是動作原本的 2.843 m/s。推動速度和動作播放速度一起乘上這個倍數，腳才不會打滑
// （倍數太大時跑步動作會變得很急促）。
export const SPRINT_SPEED_SCALE = 1.5
// 突破（按 A）：轉向方向鍵的方向、爆發加速 BURST_SECONDS 秒（速度和動作都是衝刺的 BURST_SCALE 倍），
// 之後 BURST_COOLDOWN 秒內不能再用
const BURST_SCALE = 1.45
const BURST_SECONDS = 0.4
const BURST_COOLDOWN = 2
// 體力（1 對 1 才有，rules.stamina）：滿的是 1。突破、跳、抄球、切入各扣一些，隨時間回復（站著回得快）。
// 低於 STAMINA_LOW 算累了：跑不快、投不準，也不能突破
const STAMINA_COST = { burst: 0.3, jump: 0.14, steal: 0.1, drive: 0.15, shot: 0.05 }
const STAMINA_REGEN = 0.09 // 每秒回復（移動中）
const STAMINA_REGEN_STAND = 0.2 // 每秒回復（站著）
const STAMINA_LOW = 0.3
const TIRED_SPEED = 0.8 // 累了的移動速度倍數
const TIRED_ERROR = 1.6 // 累了的出手誤差倍數
// 有出界規則時（rules.bounds）：角色可以踩出邊線、底線多遠（踩出去由對戰模式判出界），球滾到線外多遠才彈回來
const OUT_SLACK = 0.8
const OUT_BALL_WALL = 2.5
// 防守輔助（防守時按住 A）：近距離滑步盯防的最高速度（對齊 AI 的 1.7 倍滑步上限）；
// 離防守點超過 GUARD_RECOVER_FROM 就轉身跑步補位（GUARD_RUN_SCALE 倍 Run），進到 GUARD_RECOVER_TO 內切回滑步
const GUARD_ASSIST_SPEED = MOVE_SPEEDS.DefenseSlide * 1.7
const GUARD_RECOVER_FROM = 1.5
const GUARD_RECOVER_TO = 0.6
const GUARD_RUN_SCALE = 1.45
// 投籃：仰角（離籃框 2 m 內用 NEAR、6 m 外用 FAR，中間線性變化；近距離弧度太平的話球進框的角度太斜，
// 會一直彈框）、出手速度範圍（CLAUDE.md：4～13 m/s）、按下空白鍵後力道條從 0 加到滿的秒數
const SHOT_ANGLE_NEAR = 62
const SHOT_ANGLE_FAR = 52
const SHOT_SPEED_MIN = 4
const SHOT_SPEED_MAX = 13
const CHARGE_SECONDS = 1
// 蓄力條的判定區：以理想力道為中心，往左右各多寬（蓄力條全長是 1）。
// 能放開的時間是「寬度 × CHARGE_SECONDS」：PERFECT 0.05 約 ±40 毫秒、GOOD 0.15 約 ±120 毫秒
const PERFECT_ZONE = 0.1
const GOOD_ZONE = 0.3
// 出手的隨機誤差（標準差）：speed 是出手速度的比例、side 是左右偏差（度）。
// 越小越容易進；miss 是放在判定區外，速度還會照力道條的位置偏多或偏少
const SHOT_ERROR = {
  perfect: { speed: 0.004, side: 0.3 },
  good: { speed: 0.012, side: 1.0 },
  miss: { speed: 0.012, side: 1.0 },
}
// 移動中投籃：起跳後保留多少比例的移動速度往前飄、最多幾 m/s
const JUMP_DRIFT = 0.5
const JUMP_DRIFT_MAX = 1.8
// 切入：往籃框移動（方向差 DRIVE_ANGLE 度內）、離籃框 DRIVE_RANGE m 內按空白鍵，灌籃（太近、或 1 對 1 對手還在旁邊時改成上籃）。
// 還太遠（drivePlan 排不出路線）就繼續跑，到距離才起跳。
// ↑ 是往籃框後方的點走，靠近籃框時和「朝籃框」差很多，所以角度放寬；出手前角色會直接轉向籃框
const DRIVE_RANGE = 8
const DRIVE_ANGLE = 75
// 上籃、灌籃的力道條：切入動作開始時從 0 往上加，到出手那一格滿；在 DRIVE_IDEAL 附近（約起跳的時候）再按一下空白鍵，判定區同跳投。
// 判定的影響：上籃的隨機誤差乘上 DRIVE_GRADE_ERROR；沒按的話照 good（原本的命中率）。
// 灌籃 miss：球放在籃框前緣（往角色那側 DUNK_MISS_OFFSET m）往下塞，砸框彈出來
const DRIVE_IDEAL = 0.75
const DRIVE_GRADE_ERROR = { perfect: 0.3, good: 1, miss: 2.2 } // 物理模擬（籃框前 0.7 m 打板）：perfect 約 100%、good 約 93%、miss 約 50%
const DUNK_MISS_OFFSET = 0.28 // 物理模擬（球心在籃框上方 0.1～0.25 m）：0.2 m 還會進，0.25 m 以上一定砸框彈出
const DUNK_MISS_LIFT = 0.15 // Dunk 出手那一格球心約 2.87 m、比籃框低，miss 時抬到籃框上方這麼高
// 籃下的跳投改成打板：離籃框 BANK_RANGE m 內，而且不是從底線附近（和籃板太平行、打不到板）出手時
const BANK_RANGE = 3
const BANK_MIN_FRONT = 0.6 // 出手點要在籃框前方（往球場那側）至少這麼遠
// 球在空中的旋轉（弧度／秒）：跳投、上籃為正值後旋，灌籃為微幅前滾
const SPIN = { jump: 20, Layup: 12, Dunk: -4 }
// 上籃打板的隨機誤差（標準差，同 SHOT_ERROR）；目前約 85% 會進。灌籃一定進
export const LAYUP_ERROR = { speed: 0.05, side: 3 }
// =========================

const BASELINE_Z = NIGHT_BASKET_Z - COURT.BASKET_TO_BASELINE
const FAR_BASELINE_Z = BASELINE_Z + 2 * COURT.HALF_LENGTH // 全場（rules.fullCourt）另一端的底線
const MARGIN = 0.3 // 離邊線、底線、中線保留的距離
const START = new THREE.Vector3(0, 0, NIGHT_BASKET_Z + 6.5) // 三分線弧頂內側
// 鏡頭朝向的點：籃框正後方 6 m。直接朝籃框的話，角色走到籃框旁邊時方向一下轉很大，鏡頭會亂轉；
// 朝後方的點，籃下最多只偏四十幾度，在場上各處都看得到籃框。
const AIM = new THREE.Vector3(0, 0, NIGHT_BASKET_Z - 6)

// 動作：站著原地運球、衝刺運球、投籃（上籃、灌籃見 DRIVES）；沒有球時站著（防守時是防守站姿）、衝刺
const CLIPS = { stand: 'Dribble', sprint: 'Sprint', shoot: 'Shoot' }
const NO_BALL = { stand: 'Idle', sprint: 'Run' }
const DEFENSE_STAND = 'Defense'
// 沒持球時的動作（做完前不能操控）：
// jump 跳起來搶籃板：Rebound 第 4 格（已屈膝）到第 20 格落地，第 8～19 格在空中
// block 跳起來蓋火鍋：專用 Block 動作第 2 格到第 24 格，第 7～19 格在空中
// steal 伸手抄球：專用 Steal 動作，第 7 格手臂揮過球面時判定抄截
// pass 傳球：Pass 第 4 格（球已收到胸前）開始播，第 9 格出手，第 14 格就能動
// catch 接球緩衝：Catch 第 8～13 格把球收到胸前
const ACTS = {
  jump: { clip: 'Rebound', from: 4 / 24, to: 20 / 24, airFrom: 8 / 24, airTo: 19 / 24, air: 8 / 24 },
  block: { clip: 'Block', from: 2 / 24, to: 24 / 24, airFrom: 7 / 24, airTo: 19 / 24, air: Infinity },
  steal: { clip: 'Steal', from: 0, to: 16 / 24, hitAt: 7 / 24, air: Infinity },
  pass: { clip: 'Pass', from: 4 / 24, to: 14 / 24, air: Infinity },
  catch: { clip: 'Catch', from: 8 / 24, to: 13 / 24, air: Infinity },
}
export const PASS_WINDUP = 5 / 24
const ACT_FADE = 0.1
const AIR_PICKUP_RADIUS = 0.9 // 跳起來時抓得到球的範圍（水平）和高度
const AIR_PICKUP_HEIGHT = 3.1
const PICKUP_RADIUS = 0.7 // 球心離角色多近（水平）就撿起來
const PICKUP_HEIGHT = 1.3 // 球心低於這個高度才撿得到
const PICKUP_FADE = 0.15
const FADE = 0.25
const SHOOT_FADE = 0.15
export const SHOOT_RELEASE = 18 / 24 // CLAUDE.md：Shoot 第 18 格出手
const SHOOT_TAKEOFF = 12 / 24 // 第 12 格起跳、第 24 格落地
const SHOOT_LAND = 24 / 24
export const SHOOT_LENGTH = 36 / 24
// 一按空白鍵就從第 6 格（球收到胸前）開始播，0.25 秒後起跳。按住時力道一直上升；
// 到第 16 格（快到最高點）還按著的話動作放慢（在空中多停一下），到第 18 格（出手那一格）還沒放開就自動出手，算太晚。
// 早放開的話動作快轉，CATCH_UP 秒內到第 18 格出手
export const JUMP_START = 6 / 24
const HANG_FROM = 16 / 24
const HANG_SCALE = 0.2
const CATCH_UP = 0.1
// 定點投籃（罰球用的 SetShot，雙腳不跳）：一按空白鍵就從第 0 格開始播，第 10 格起還按著的話放慢，第 14 格出手（CLAUDE.md），
// 其他和跳投一樣（按住蓄力、放開出手）
export const SET_RELEASE = 14 / 24
export const SET_LENGTH = 30 / 24
// 投籃動作：clip、start 從第幾秒開始播、hang 還按著時從第幾秒開始放慢、release 出手、length 動作長度
const SHOTS = {
  jump: { clip: CLIPS.shoot, start: JUMP_START, hang: HANG_FROM, release: SHOOT_RELEASE, length: SHOOT_LENGTH },
  set: { clip: 'SetShot', start: 0, hang: 10 / 24, release: SET_RELEASE, length: SET_LENGTH },
}
const MOVING_SPEED = 0.4 // 按空白鍵時速度超過這個值就算移動中投籃
const STOP_EASE = 0.08 // 起跳前、落地後減速的時間常數（秒）
// 上籃、灌籃（CLAUDE.md 動作規格）：從 Sprint 接起，第 11 格前以 Sprint 速度推動（腳在地上），
// 空中速度由遊戲決定（讓出手時球剛好到目標點），落地後 4 格降到 0。
// reach：出手時球離籃框中心多遠（上籃在籃框前方打板；灌籃球在籃框正上方）
export const DRIVES = {
  Layup: { release: 17 / 24, land: 22 / 24, length: 30 / 24, reach: 0.7 },
  Dunk: { release: 25 / 24, land: 35 / 24, length: 46 / 24, reach: 0 },
}
export const DRIVE_TAKEOFF = 11 / 24
export const DRIVE_BRAKE = 4 / 24
const DRIVE_FADE = 0.12
const AIR_SPEED_MIN = 0.3 // 空中推動速度的範圍（m/s）：離籃框太近或太遠就調不到
const AIR_SPEED_MAX = 3.5
const TURN_SPEED = 10 // 每秒轉幾弧度
const SPEED_EASE = 0.15 // 速度跟上動作的時間常數（秒），和淡入淡出差不多

// 鏡頭：在角色背後（AIM → 角色的延長線上）偏上，看向角色前方
// shotLift：球在空中時看的高度往上加多少，球飛到最高點才不會跑出畫面
const CAMERA = { fov: 50, back: 4.2, height: 2.3, lookAhead: 2.0, lookHeight: 1.2, shotLift: 1.3, ease: 0.12 }
const PRACTICE_DIST = Math.hypot(CAMERA.back, CAMERA.height - CAMERA.lookHeight)
const DEFAULT_PRACTICE_PITCH = Math.atan2(CAMERA.height - CAMERA.lookHeight, CAMERA.back)
const PITCH_MIN = 0 // 最低為平視（高度不低於注視點，不會穿入地面）
const PITCH_MAX = 1.1
const VIEW_ZOOM_MIN = 0.45
const VIEW_ZOOM_MAX = 2.0
const VIEW_DRAG_SENSITIVITY = 0.006
// V 鍵循環切換的預設視角（pitch 為 null 時採用該模式原本的預設俯角）
const VIEW_PRESETS = [
  { label: '預設', yaw: 0, pitch: null, zoom: 1 },
  { label: '遠景全場', yaw: 0, pitch: 0.44, zoom: 1.45 },
  { label: '斜側轉播', yaw: -0.9, pitch: 0.28, zoom: 1.1 },
  { label: '低角度街頭', yaw: 0, pitch: 0.03, zoom: 0.88 },
  { label: '高空俯視', yaw: 0, pitch: 0.95, zoom: 1.25 },
]

const ARROWS = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }
const KEYS = new Set([...Object.keys(ARROWS), 'KeyA', 'KeyD', 'KeyF', 'Space'])

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const speedToPower = (v) => (v - SHOT_SPEED_MIN) / (SHOT_SPEED_MAX - SHOT_SPEED_MIN)
const powerToSpeed = (p) => SHOT_SPEED_MIN + p * (SHOT_SPEED_MAX - SHOT_SPEED_MIN)
// 平均 0、標準差 1 的常態分布亂數
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random())

// 力道條位置 power 相對理想力道 ideal 的判定：perfect、good、miss
// zone：判定區寬度的倍數（著火時變寬）
export function gradeShot(power, ideal, zone = 1) {
  if (ideal === null) return 'miss'
  const d = Math.abs(power - ideal)
  return d <= PERFECT_ZONE * zone ? 'perfect' : d <= GOOD_ZONE * zone ? 'good' : 'miss'
}

// 出手速度是「理想速度 × 這個比例」：判定區內只有隨機誤差；判定區外再照力道條的位置偏多或偏少
export function shotSpeedRatio(grade, power, ideal) {
  const base = grade === 'miss' && ideal !== null ? powerToSpeed(power) / powerToSpeed(ideal) : 1
  return base * (1 + gauss() * SHOT_ERROR[grade].speed)
}

// 左右偏差（弧度）
export const shotSideError = (grade) => THREE.MathUtils.degToRad(gauss() * SHOT_ERROR[grade].side)

// onCharge({ power, ideal, perfect, good }) 蓄力中每格呼叫，放開時傳 null；
// onShot(grade, kind) 出手時呼叫（perfect、good、miss、late 太晚自動出手、layup、dunk；kind 是 jump、set、Layup、Dunk，開始切入時沒有）；
// onResult({ made, message, shots, makes, spot, by }) 每球判定後呼叫（spot：出手動作開始時出手者的位置；by：出手者的 id，
//   玩家操控的角色是它的 id（主角是 'you'），1 對 1 的對手是 'foe'）；
// rules：對戰模式（duel.js）加的規則，都可以不給——
//   collide(position) 自由移動後修正角色位置（不能穿過對手）、laneOpen() 切入路線有沒有被擋住（擋住就不能上籃、灌籃）、
//   dunkOpen() 切入時能不能灌籃（不能就上籃）、contest(from) 出手時被干擾的程度（隨機誤差乘上這個倍數，1 是沒被干擾）、
//   onBurst() 玩家用了突破、steal() 玩家伸手抄球（回傳有沒有抄到）、defending() 玩家是不是防守方（站著時用防守站姿）、
//   fixedCamera 固定鏡頭 { position, target, yaw }（有給的話鏡頭不跟拍，↑ 固定是往籃框那一端；target 和 yaw 可以每格改）、
//   faceTarget() 站著不動時自動面向的位置（防守時面向對手；不用就回傳 null）、
//   guardSpot() 防守輔助要站的位置（沒持球時按住 A、不按方向鍵，角色自己滑步過去；不能用就回傳 null）、
//   canShoot() 現在能不能出手（還沒清球時不行）、onDenied() 不能出手時按了空白鍵、
//   bounds 有沒有出界規則（有的話角色可以踩出邊線和底線）、onBallOut(by, at) 球出界了（by 是出手的人、at 是出界的位置）、
//   zoneScale() 蓄力條判定區寬度的倍數（著火時變寬）、
//   stamina 有沒有體力限制、accuracy(by) 出手誤差的倍數（著火時小於 1）、onFire(by) 這個人是不是著火了（球帶火光）、
//   externalFire 著火的火焰氣場由對戰模式自己畫（3 對 3）、side(by) 出手的是 'you'、'mate' 隊友或 'foe' 對手（訊息用）、
//   pass(direction) 按了 F 要傳球（direction 是方向鍵的方向或 null；回傳 true 表示傳出去了）、
//   onRelease({ kind, spot, from }) 玩家出手的那一刻（跳投、上籃、灌籃；罰球不算。5 對 5 判投籃犯規用）、
//   canBlock() 對手剛出手的球現在能不能空中補蓋（被吹投籃犯規的那一球不行）、
//   fullCourt 全場（5 對 5）：有兩個籃框，physics.aimAt 切換現在進攻哪一個；可以跑到另一個半場、
//   anchored 站在原地不能移動、突破（練習項目的定點投籃）
// onSound(name, ...args) 要播音效（名字見 sound.js）
export function createPracticeControls({
  onCharge = () => {},
  onShot = () => {},
  onResult = () => {},
  onSound = () => {},
  rules = {},
} = {}) {
  let stage = null
  let actor = null // 操控中的角色
  let character = null // actor.root
  const physics = createBallPhysics(NIGHT_BASKET_Z, rules.fullCourt ? FAR_BASKET_Z : null)
  const held = new Set()
  let clip = null
  let speed = 0
  let cameraYaw = 0 // 鏡頭往前的方向（繞 Y 軸，0 是往 -Z）
  let baseCamYaw = 0
  let baseFixedYaw = 0
  let fixedRadius = 9.65
  let defaultPitch = DEFAULT_PRACTICE_PITCH
  let viewYaw = 0 // 玩家用滑鼠左右旋轉的視角偏移（弧度）
  let currentYawOffset = 0
  let viewPitch = DEFAULT_PRACTICE_PITCH // 玩家用滑鼠上下旋轉的俯角（弧度，0 為平視）
  let currentPitch = DEFAULT_PRACTICE_PITCH
  let viewZoom = 1 // 玩家用滾輪調整的視角距離倍數
  let currentZoom = 1
  let presetIndex = 0
  let dragging = false
  let dragX = 0
  let dragY = 0
  const cameraPos = new THREE.Vector3()
  const look = new THREE.Vector3()
  const goal = new THREE.Vector3()
  const rollAxis = new THREE.Vector3()
  let lift = 0

  // 投籃狀態：free 自由移動、drive 按了空白鍵、還在往籃框跑（到了距離就自動上籃或灌籃）、
  // shoot 跳投（按住蓄力中也是）、上籃、灌籃動作中（動作做完前不能操控）
  // act 沒持球時跳起來或伸手抄球（見 ACTS）
  let mode = 'free'
  let act = null // { kind, time }
  let burst = 0 // 突破還剩幾秒
  let burstWait = 0 // 突破的冷卻還剩幾秒
  let guardRun = false // 防守輔助是否正在遠距離跑步補位（遲滯切換，避免在門檻邊界來回跳）
  let stamina = 1
  let emote = null // 要做的情緒動作（進球後慶祝、被進球後沮喪）；投籃動作做完才開始
  let ballWasLow = false // 手上的球上一格是不是在地板附近（聽運球聲用）
  let nets = [] // 籃網（court.js；每格把場上的球交給它算晃動；全場有兩個）
  const netBall = { p: null, v: null, radius: BALL_RADIUS }
  let fireGlow = null // 著火時球上的火光（飛行中的球）
  let fireAura = null // 著火時手上的球和腳邊的火光
  let impacts = null // 蓋火鍋、抄截、接球瞬間的衝擊波特效
  let clockTime = 0 // 累計的時間（火光閃爍用）
  const zoneScale = () => rules.zoneScale?.() ?? 1
  const chargeInfo = () => ({ power, ideal: idealPower(), perfect: PERFECT_ZONE * zoneScale(), good: GOOD_ZONE * zoneScale() })
  let heard = null // 場上的球上一格的狀態（聽打框、打板、落地用）
  let chargeTime = 0
  let frozen = false // 這一格是暫停狀態（update 收到 paused）
  let power = 0
  let shotTime = 0
  let releaseLocal = null // Shoot 出手那一格球在角色座標的位置
  let setLocal = null // SetShot（罰球）出手那一格球在角色座標的位置
  const driveLocal = {} // 上籃、灌籃出手那一格球在角色座標的位置
  let shot = null // { kind: 'jump' | 'Layup' | 'Dunk', ball, from, judged, judgedAt, ... }；球撿回來之前都留著
  let hasBall = true // 動作做完後球還在場上滾的話是 false，要走過去撿
  let freeBall = null
  let shots = 0
  let makes = 0

  function onKeyDown(event) {
    if (!KEYS.has(event.code)) return
    event.preventDefault()
    if (event.repeat || frozen) return // 暫停、倒數、結算畫面時不接受操作（免得暫停中按空白鍵定力道條）
    held.add(event.code)
    if (mode === 'ft') {
      if (event.code === 'Space' && hasBall) startShot('set') // 罰球：只能按空白鍵出手
      return
    }
    // 上籃、灌籃中再按一下空白鍵：定力道條
    if (event.code === 'Space' && mode === 'shoot' && DRIVES[shot?.kind] && !shot.ball && !shot.grade && !shot.taken) {
      gradeDrive()
      return
    }
    if (mode !== 'free') return
    if (event.code === 'Space') {
      if (!hasBall) startAct(shot?.ball ? 'jump' : 'block')
      else if (rules.canShoot?.() === false) rules.onDenied?.()
      else if (driving()) {
        mode = 'drive'
        updateDrive()
      } else startShot()
    } else if (event.code === 'KeyA' && hasBall) startBurst()
    else if (event.code === 'KeyF') {
      if (hasBall && rules.pass?.(inputDirection())) {
        hasBall = false
        startAct('pass')
      } else if (!hasBall) rules.callForPass?.()
    } else if (event.code === 'KeyD' && !hasBall && rules.steal) {
      const face = rules.faceTarget?.()
      if (face) character.rotation.y = Math.atan2(face.x - character.position.x, face.z - character.position.z)
      startAct('steal')
    }
  }
  function onKeyUp(event) {
    held.delete(event.code)
    if (event.code === 'Space' && shot?.holding) letGo(false)
  }
  // 切到別的視窗時放開所有按鍵，免得角色一直走；蓄力中就直接出手、切入中就取消
  function onBlur() {
    held.clear()
    dragging = false
    if (stage?.domElement) stage.domElement.style.cursor = ''
    if (shot?.holding) letGo(false)
    if (mode === 'drive') mode = 'free'
  }

  function onPointerDown(event) {
    if (event.button !== 0) return
    dragging = true
    dragX = event.clientX
    dragY = event.clientY
    stage.domElement.style.cursor = 'grabbing'
  }

  function onPointerMove(event) {
    if (!dragging) return
    const dx = event.clientX - dragX
    const dy = event.clientY - dragY
    dragX = event.clientX
    dragY = event.clientY
    viewYaw -= dx * VIEW_DRAG_SENSITIVITY
    viewPitch = THREE.MathUtils.clamp(viewPitch + dy * VIEW_DRAG_SENSITIVITY, PITCH_MIN, PITCH_MAX)
  }

  function onPointerUp() {
    if (!dragging) return
    dragging = false
    if (stage?.domElement) stage.domElement.style.cursor = ''
  }

  function onWheel(event) {
    event.preventDefault()
    viewZoom = THREE.MathUtils.clamp(viewZoom * Math.exp(event.deltaY * 0.001), VIEW_ZOOM_MIN, VIEW_ZOOM_MAX)
  }

  function start(gallery) {
    stage = gallery
    actor = stage.mainActor()
    character = actor.root
    nets = ['Net', 'Net2'].map((name) => stage.scene.getObjectByName(name)).filter(Boolean)
    releaseLocal = stage.sampleBall(CLIPS.shoot, SHOOT_RELEASE)
    setLocal = stage.sampleBall(SHOTS.set.clip, SET_RELEASE)
    for (const [name, drive] of Object.entries(DRIVES)) driveLocal[name] = stage.sampleBall(name, drive.release)
    const ball = actor.ball
    freeBall = ball.clone()
    freeBall.visible = false
    ball.getWorldScale(freeBall.scale)
    stage.scene.add(freeBall)
    fireGlow = createFireGlow()
    freeBall.add(fireGlow)
    if (!rules.externalFire) fireAura = attachFire(ball, character) // 複製出場上的球之後才掛，免得場上的球多一團
    impacts = createImpactEffects(stage.scene)

    const fixed = rules.fixedCamera
    if (fixed) {
      const dx = fixed.position.x - fixed.target.x
      const dy = fixed.position.y - fixed.target.y
      const dz = fixed.position.z - fixed.target.z
      baseFixedYaw = Math.atan2(dx, dz)
      fixedRadius = Math.hypot(dx, dy, dz)
      defaultPitch = Math.atan2(dy, Math.hypot(dx, dz))
    } else {
      defaultPitch = DEFAULT_PRACTICE_PITCH
    }
    presetIndex = 0
    viewYaw = currentYawOffset = 0
    viewPitch = currentPitch = defaultPitch
    viewZoom = currentZoom = 1

    stage.camera.fov = CAMERA.fov
    stage.camera.updateProjectionMatrix()
    reset()
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    stage.domElement.addEventListener('pointerdown', onPointerDown)
    stage.domElement.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
  }

  // 重新開球（一開始，以及對戰模式每次換球權）：ball 手上有沒有球、position 站哪裡（預設是開球位置），面向籃框；
  // 沒球的話是防守方，背對籃框
  function reset({ ball = true, position = START } = {}) {
    if (shot?.holding || (DRIVES[shot?.kind] && !shot?.ball)) onCharge(null)
    mode = 'free'
    act = null
    shot = null
    hasBall = ball
    speed = 0
    burst = 0
    burstWait = 0
    guardRun = false
    emote = null
    freeBall.visible = false
    character.position.copy(position)
    character.rotation.y = facingRim() + (ball ? 0 : Math.PI)
    updateCamera(1)
    clip = null
    setClip(standClip(), 0)
  }

  // 換操控別的角色（3 對 3）：ball 新角色手上有沒有球；catchBall 為 true 時先播接球緩衝動作。
  // 投籃、跳躍等動作做到一半時不要換（見 busy）
  function bind(next, { ball = false, catchBall = false } = {}) {
    if (next === actor) return
    if (shot?.holding || (DRIVES[shot?.kind] && !shot?.ball)) onCharge(null)
    if (shot && !shot.ball) shot = null // 還沒出手的投籃（不會發生，保險）
    actor = next
    character = next.root
    emote = null
    speed = 0
    burst = 0
    guardRun = false
    hasBall = ball
    if (catchBall && ball) {
      mode = 'act'
      act = { kind: 'catch', time: ACTS.catch.from }
      clip = ACTS.catch.clip
      actor.play(ACTS.catch.clip, 0.08, 1, act.time)
      return
    }
    mode = 'free'
    act = null
    clip = null
    setClip(standClip(), PICKUP_FADE)
  }

  // 場上的球被別人撿走了（對戰模式的對手搶到籃板）。投籃動作做完（state().shooting 是 null）之後才能呼叫
  // 玩家自己的投籃動作還沒做完時（例如在邊線外出手、球一離手就出界），shot 還要留給動作用，只把球拿掉
  function takeBall() {
    freeBall.visible = false
    if (DRIVES[shot?.kind] && !shot.ball && !shot.grade) onCharge(null) // 切入還沒出手就被收走（節末時間到）：收掉力道條
    if (mode === 'shoot' && shot) {
      shot.ball = null
      shot.taken = true
    } else shot = null
  }

  // 手上的球被抄走了（對戰模式）。投籃動作中不會被抄
  function loseBall() {
    if (mode === 'drive') mode = 'free'
    hasBall = false
  }

  // 重播用：記下這一格角色的位置、方向、動作，和兩顆球（手上的、場上的）的狀態
  function snapshot() {
    return {
      x: character.position.x,
      z: character.position.z,
      turn: character.rotation.y,
      clip,
      time: actor.actionTime(),
      handBall: actor.ball.visible,
      ball: freeBall.visible ? freeBall.position.clone() : null,
      spin: freeBall.visible ? freeBall.quaternion.clone() : null, // 球轉到哪了，重播時才會跟著轉
    }
  }

  // 擺成 a 那一格的樣子（往下一格 b 內插 k）。resume：之後動作照常繼續播（不然停在那一格）
  function restore(a, b = a, k = 0, resume = false) {
    const same = b.clip === a.clip && b.time >= a.time
    character.position.set(a.x + (b.x - a.x) * k, 0, a.z + (b.z - a.z) * k)
    character.rotation.y = a.turn + wrapAngle(b.turn - a.turn) * k
    if (a.clip) actor.play(a.clip, 0, resume ? speedScale(a.clip) : 0, same ? a.time + (b.time - a.time) * k : a.time)
    actor.ball.visible = a.handBall
    freeBall.visible = Boolean(a.ball)
    if (a.ball) freeBall.position.copy(a.ball).lerp(b.ball ?? a.ball, k)
    if (a.spin) freeBall.quaternion.copy(a.spin).slerp(b.spin ?? a.spin, k)
  }

  // 重播用：籃網照重播中的球晃動（球的速度從這一格和上一格的位置算）。dt 是重播前進的遊戲時間
  const replayBall = { p: new THREE.Vector3(), v: new THREE.Vector3(), radius: BALL_RADIUS, seen: false }
  function replayNet(dt) {
    if (!freeBall.visible || dt <= 0) {
      replayBall.seen = false
      for (const net of nets) net.userData.step(Math.max(dt, 0), null)
      return
    }
    if (replayBall.seen) replayBall.v.copy(freeBall.position).sub(replayBall.p).divideScalar(dt)
    else replayBall.v.set(0, 0, 0)
    replayBall.p.copy(freeBall.position)
    replayBall.seen = true
    for (const net of nets) net.userData.step(dt, replayBall)
  }

  // 做一個情緒動作（Celebrate、Frustrated）：投籃、跳躍的動作做完才開始，做的時候不能操控，到下次 reset 為止
  function playEmote(name) {
    emote = name
  }

  // 罰球（5 對 5）：站上罰球線、拿好球、面向籃框，只能按空白鍵出手（定點投籃）；出手後恢復一般操控
  function freeThrow(position) {
    if (shot?.holding || (DRIVES[shot?.kind] && !shot?.ball)) onCharge(null)
    freeBall.visible = false
    shot = null
    mode = 'ft'
    act = null
    emote = null
    hasBall = true
    speed = 0
    burst = 0
    character.position.copy(position)
    character.rotation.y = facingRim()
    clip = null
    setClip('TripleThreat', PICKUP_FADE)
  }

  // 不做（或停掉）情緒動作，馬上可以操控（全場進球後不等慶祝做完就要開始界外發球）
  function endEmote() {
    emote = null
    if (mode !== 'emote') return
    mode = 'free'
    clip = null
    setClip(standClip())
  }

  // 用掉體力（沒開體力限制就不扣）
  function spend(kind) {
    if (rules.stamina) stamina = Math.max(0, stamina - STAMINA_COST[kind])
  }
  const tired = () => Boolean(rules.stamina) && stamina < STAMINA_LOW
  // 出手誤差的倍數：被干擾、累了、著火
  const shotError = (from) => (rules.contest?.(from) ?? 1) * (tired() ? TIRED_ERROR : 1) * (rules.accuracy?.(me()) ?? 1)
  const me = () => actor.id ?? 'you'

  // 玩家直接拿到球（抄到對手的球、或只在操作自己時接到隊友傳球）
  function giveBall({ catchBall = false } = {}) {
    takeBall()
    hasBall = true
    if (catchBall) {
      speed = 0
      burst = 0
      mode = 'act'
      act = { kind: 'catch', time: ACTS.catch.from, checked: true }
      clip = ACTS.catch.clip
      actor.play(ACTS.catch.clip, 0.08, 1, act.time)
    }
  }

  // AI 出手（1 對 1 的對手、3 對 3 的其他人）：球交給這裡的物理和判定，結果的 by 是出手者的 id。scored：灌籃直接算進
  function foeShot({ by = 'foe', kind, spot, from, velocity, scored = false }) {
    shot = { kind, by, spot, ball: null, from: null, judged: false, judgedAt: 0 }
    launchBall(from, velocity)
    if (scored) shot.ball.scored = true
  }

  const standClip = () => (hasBall ? CLIPS.stand : rules.defending?.() ? DEFENSE_STAND : NO_BALL.stand)

  // 突破：要按著方向鍵。馬上轉向那個方向，接下來 BURST_SECONDS 秒加速（見 move）
  function startBurst() {
    const dir = inputDirection()
    if (!dir || burstWait > 0 || tired() || rules.anchored) return
    spend('burst')
    onSound('squeak')
    burst = BURST_SECONDS
    burstWait = BURST_COOLDOWN
    character.rotation.y = Math.atan2(dir.x, dir.z)
    rules.onBurst?.()
  }

  function startAct(kind) {
    mode = 'act'
    if (STAMINA_COST[kind]) spend(kind)
    else if (kind === 'block') spend('jump')
    if (kind === 'jump' || kind === 'block') onSound('jump')
    act = { kind, time: ACTS[kind].from, checked: false }
    setClip(ACTS[kind].clip, ACT_FADE, act.time)
  }

  // 跳起來、蓋火鍋、伸手抄球、接球緩衝的動作中：帶著原本的速度滑一小段；
  // 抄球在揮過球面的第 hitAt 秒才判定；跳在空中時抓得到附近的球
  function updateAct(delta) {
    const spec = ACTS[act.kind]
    act.time += delta
    speed *= 1 - Math.min(1, delta / 0.25)
    const a = character.rotation.y
    moveBy(Math.sin(a) * speed * delta, Math.cos(a) * speed * delta)
    rules.collide?.(character.position)
    if (act.kind === 'steal' && !act.checked && act.time >= spec.hitAt) {
      act.checked = true
      const hit = rules.steal?.()
      if (hit) {
        giveBall()
        onSound('steal')
        impacts?.trigger('steal', hit.pos ?? character.position.clone().setY(0.95))
      } else {
        onSound('whiff')
      }
    }
    if (!hasBall && act.time >= spec.air) tryPickup(true)
    if (act.time >= spec.to) {
      mode = 'free'
      act = null
    }
  }

  function stop() {
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('keyup', onKeyUp)
    window.removeEventListener('blur', onBlur)
    stage?.domElement?.removeEventListener('pointerdown', onPointerDown)
    stage?.domElement?.removeEventListener('wheel', onWheel)
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerUp)
    if (stage?.domElement) stage.domElement.style.cursor = ''
    held.clear()
  }

  // 推動速度和動作播放速度的倍數（沒有球的衝刺 Run 也乘衝刺倍數）
  const speedScale = (name) =>
    name === CLIPS.sprint || name === NO_BALL.sprint ? SPRINT_SPEED_SCALE : 1

  function setClip(name, fade = FADE, startAt = 0) {
    if (clip === name) return
    clip = name
    actor.play(name, fade, speedScale(name), startAt)
  }

  // 從角色往 AIM 的水平方向角（0 是往 -Z、往 -X 為正）
  function yawToAim() {
    const p = character.position
    return Math.atan2(-(AIM.x - p.x), -(AIM.z - p.z))
  }

  // 角色面向籃框時的角度（面向 +Z 是 0）
  function facingRim() {
    const rim = physics.rim
    return Math.atan2(rim.x - character.position.x, rim.z - character.position.z)
  }

  // 方向鍵換算成世界座標的移動方向（以鏡頭為準）；沒按就回傳 null
  function inputDirection() {
    let right = 0
    let forward = 0
    for (const code of held) {
      const arrow = ARROWS[code]
      if (arrow) {
        right += arrow[0]
        forward += arrow[1]
      }
    }
    if (!right && !forward) return null
    const fx = -Math.sin(cameraYaw)
    const fz = -Math.cos(cameraYaw)
    return new THREE.Vector3(fx * forward - fz * right, 0, fz * forward + fx * right).normalize()
  }

  function turnTowards(angle, delta) {
    const diff = wrapAngle(angle - character.rotation.y)
    const turn = Math.sign(diff) * Math.min(Math.abs(diff), TURN_SPEED * delta)
    character.rotation.y = wrapAngle(character.rotation.y + turn)
  }

  // 自由移動：方向鍵用衝刺速度移動，突破中再加速（投籃動作中由 updateShot 移動）
  function move(delta) {
    if (rules.anchored) {
      speed = 0
      setClip(standClip())
      return
    }
    const dir = inputDirection()
    const spot = !hasBall && !dir && held.has('KeyA') ? rules.guardSpot?.() : null
    if (spot) {
      guardAssist(spot, delta)
      return
    }
    guardRun = false
    setClip(dir ? (hasBall ? CLIPS : NO_BALL).sprint : standClip())
    // 角色面向 +Z 時 rotation.y = 0，所以面向 (x, z) 的角度是 atan2(x, z)
    if (dir) turnTowards(Math.atan2(dir.x, dir.z), delta)
    else {
      const face = rules.faceTarget?.()
      if (face) turnTowards(Math.atan2(face.x - character.position.x, face.z - character.position.z), delta)
    }

    burst = Math.max(0, burst - delta)
    burstWait = Math.max(0, burstWait - delta)
    const boost = (burst > 0 && hasBall && dir ? BURST_SCALE : 1) * (tired() ? TIRED_SPEED : 1)
    let target = MOVE_SPEEDS[clip] ?? 0
    if (typeof target !== 'number') target = 0
    target *= speedScale(clip) * boost
    if (dir) actor.setTimeScale(speedScale(clip) * boost) // 動作跟著加快（或變慢），腳才不會打滑
    speed += (target - speed) * Math.min(1, delta / SPEED_EASE)
    if (boost > 1) speed = target
    const a = character.rotation.y
    moveBy(Math.sin(a) * speed * delta, Math.cos(a) * speed * delta)
    rules.collide?.(character.position)
  }

  // 防守輔助：離防守點還遠時先轉身跑過去補位，進到近距離才面向對手以滑步（左右）或碎步（前後）對位
  function guardAssist(spot, delta) {
    const p = character.position
    const dx = spot.x - p.x
    const dz = spot.z - p.z
    const d = Math.hypot(dx, dz)
    guardRun = d > (guardRun ? GUARD_RECOVER_TO : GUARD_RECOVER_FROM)
    if (guardRun) {
      turnTowards(Math.atan2(dx, dz), delta)
      const scale = GUARD_RUN_SCALE * (tired() ? TIRED_SPEED : 1)
      setClip(NO_BALL.sprint)
      actor.setTimeScale(scale)
      const v = MOVE_SPEEDS[NO_BALL.sprint] * scale
      speed = v
      const a = character.rotation.y
      moveBy(Math.sin(a) * v * delta, Math.cos(a) * v * delta)
      rules.collide?.(p)
      return
    }
    const face = rules.faceTarget?.() ?? spot
    turnTowards(Math.atan2(face.x - p.x, face.z - p.z), delta)
    const maxSlide = GUARD_ASSIST_SPEED * (tired() ? TIRED_SPEED : 1)
    const v = Math.min(maxSlide, d / 0.15) // 快到位時慢下來，不會來回抖
    speed = 0
    if (d > 1e-4) moveBy((dx / d) * v * delta, (dz / d) * v * delta)
    rules.collide?.(p)
    const a = character.rotation.y
    const left = d > 1e-4 ? ((dx * Math.cos(a) - dz * Math.sin(a)) / d) * v : 0 // 往角色左邊（+X）的速度
    const forward = d > 1e-4 ? ((dx * Math.sin(a) + dz * Math.cos(a)) / d) * v : 0 // 往角色前方（+Z）的速度
    if (Math.abs(left) > (clip === 'DefenseSlide' ? 0.15 : 0.35) && Math.abs(left) >= Math.abs(forward) * 0.6) {
      setClip('DefenseSlide')
      actor.setTimeScale(left / MOVE_SPEEDS.DefenseSlide)
    } else if (Math.abs(forward) > (clip === 'Jog' ? 0.18 : 0.35)) {
      setClip('Jog')
      actor.setTimeScale(forward / MOVE_SPEEDS.Jog)
    } else setClip(DEFENSE_STAND)
  }

  // 移動角色，並留在半場內（全場時是整個球場）
  function moveBy(dx, dz) {
    const p = character.position
    const slack = rules.bounds ? OUT_SLACK : -MARGIN // 有出界規則時可以踩出邊線、底線；中線那側一樣擋住
    const far = rules.fullCourt ? FAR_BASELINE_Z + slack : BASELINE_Z + COURT.HALF_LENGTH - MARGIN
    p.x = THREE.MathUtils.clamp(p.x + dx, -COURT.HALF_WIDTH - slack, COURT.HALF_WIDTH + slack)
    p.z = THREE.MathUtils.clamp(p.z + dz, BASELINE_Z - slack, far)
  }

  // 角色面向籃框時，出手那一格球的世界座標（kind：jump 跳投、set 定點投籃）
  function releasePoint(kind = 'jump') {
    const local = (kind === 'set' ? setLocal : releaseLocal).clone().applyAxisAngle(THREE.Object3D.DEFAULT_UP, facingRim())
    return local.add(character.position)
  }

  // 從 from 出手的仰角（弧度）
  function shotAngle(from) {
    const d = Math.hypot(physics.rim.x - from.x, physics.rim.z - from.z)
    const k = THREE.MathUtils.clamp((d - 2) / 4, 0, 1)
    return THREE.MathUtils.degToRad(THREE.MathUtils.lerp(SHOT_ANGLE_NEAR, SHOT_ANGLE_FAR, k))
  }

  // 從 from 跳投、力道剛好時的出手速度：籃下打板，其他直接瞄籃框（投不到回傳 null）
  function aimVelocity(from) {
    const d = Math.hypot(physics.rim.x - from.x, physics.rim.z - from.z)
    if (d < BANK_RANGE && (from.z - physics.rim.z) * physics.dir() > BANK_MIN_FRONT) {
      const bank = physics.bankShotVelocity(from)
      if (bank) return bank
    }
    const angle = shotAngle(from)
    const ideal = physics.idealSpeed(from, angle)
    return ideal === null ? null : physics.launchVelocity(from, angle, ideal)
  }

  function idealPower() {
    const from = releasePoint(shot?.kind)
    const v = physics.idealSpeed(from, shotAngle(from))
    return v === null ? null : speedToPower(v)
  }

  // 按下空白鍵：轉向籃框、馬上起跳，按住時力道從 0 往上加。移動中的話起跳後帶著一部分速度往前飄。kind 是 set 時是定點投籃（罰球）
  function startShot(kind = 'jump') {
    const heading = character.rotation.y
    const drift = kind === 'jump' && speed > MOVING_SPEED ? Math.min(speed * JUMP_DRIFT, JUMP_DRIFT_MAX) : 0
    mode = 'shoot'
    spend('shot')
    shotTime = SHOTS[kind].start
    chargeTime = 0
    power = 0
    character.rotation.y = facingRim()
    shot = {
      kind,
      by: me(),
      spot: character.position.clone(),
      holding: true,
      grade: null,
      ratio: 1,
      side: 0,
      velocity: new THREE.Vector3(Math.sin(heading) * speed, 0, Math.cos(heading) * speed),
      drift: new THREE.Vector3(Math.sin(heading) * drift, 0, Math.cos(heading) * drift),
      ball: null,
      from: null,
      judged: false,
      judgedAt: 0,
    }
    speed = 0
    setClip(SHOTS[kind].clip, SHOOT_FADE, shotTime)
    onCharge(chargeInfo())
  }

  // 按住中：力道上升；快到最高點時動作放慢（在空中多停一下），到出手那一格還按著就自動出手（太晚）
  function updateHold(delta) {
    const spec = SHOTS[shot.kind]
    chargeTime += delta
    power = Math.min(1, chargeTime / CHARGE_SECONDS)
    onCharge(chargeInfo())
    if (shotTime >= spec.release) letGo(true)
    else actor.setTimeScale(shotTime >= spec.hang ? HANG_SCALE : 1)
  }

  // 放開空白鍵（late：按太久自動出手）：這時的力道決定 perfect／good／miss；還沒到出手那一格的話動作快轉過去
  function letGo(late) {
    const ideal = idealPower()
    const grade = late ? 'miss' : gradeShot(power, ideal, zoneScale())
    shot.holding = false
    shot.grade = grade
    shot.ratio = shotSpeedRatio(grade, power, ideal)
    shot.side = shotSideError(grade)
    onCharge(null)
    onShot(late ? 'late' : grade, shot.kind)
    const rest = SHOTS[shot.kind].release - shotTime
    actor.setTimeScale(rest > 0 ? Math.max(1, rest / CATCH_UP) : 1)
  }

  // 投籃動作中的移動：起跳前減速到飄移速度、空中維持、落地後停下
  function shotMove(delta) {
    const v = shot.velocity
    if (shotTime < SHOOT_TAKEOFF) v.lerp(shot.drift, Math.min(1, delta / STOP_EASE))
    else if (shotTime >= SHOOT_LAND) v.multiplyScalar(1 - Math.min(1, delta / STOP_EASE))
    moveBy(v.x * delta, v.z * delta)
  }

  // 正在往籃框切入嗎：在移動、面向籃框（差 DRIVE_ANGLE 度內）、離籃框 DRIVE_RANGE 內
  function driving() {
    const p = character.position
    const dist = Math.hypot(physics.rim.x - p.x, physics.rim.z - p.z)
    const off = Math.abs(wrapAngle(facingRim() - character.rotation.y))
    if (speed <= MOVING_SPEED || dist > DRIVE_RANGE || off > THREE.MathUtils.degToRad(DRIVE_ANGLE)) return false
    return rules.laneOpen?.() ?? true
  }

  // 從現在的位置做上籃或灌籃的路線：出手那一格球要剛好在籃框前方 reach 的地方。
  // 回傳 { heading 角色方向, air 空中推動速度, start 從第幾秒開始播 }；還太遠回傳 'far'，太近回傳 'near'。
  // 太近時從後面的影格開始播（少跑幾步），最多跳過 8 格
  function drivePlan(name, p = character.position) {
    const drive = DRIVES[name]
    const b = driveLocal[name]
    const dx = physics.rim.x - p.x
    const dz = physics.rim.z - p.z
    const d = Math.hypot(dx, dz) - drive.reach
    if (d <= Math.abs(b.x) + 0.05) return 'near'
    const forward = Math.sqrt(d * d - b.x * b.x) // 出手時球在角色前進方向上要走到的距離
    const travel = forward - b.z // 角色要前進的距離
    const ground = MOVE_SPEEDS.Sprint
    const airTime = drive.release - DRIVE_TAKEOFF
    let start = 0
    let air = (travel - ground * DRIVE_TAKEOFF) / airTime
    if (air > AIR_SPEED_MAX) return 'far'
    if (air < AIR_SPEED_MIN) {
      air = AIR_SPEED_MIN
      start = DRIVE_TAKEOFF - (travel - air * airTime) / ground
      if (start > 8 / 24) return 'near'
    }
    return { heading: Math.atan2(dx, dz) - Math.atan2(b.x, forward), air, start }
  }

  // 切入中每格檢查：灌籃（1 對 1 對手還在旁邊時上籃），跑到距離就出手；停下或轉開了就改成跳投（空白鍵還按著的話）
  function updateDrive() {
    let name = (rules.dunkOpen?.() ?? true) ? 'Dunk' : 'Layup'
    let plan = driving() ? drivePlan(name) : 'stop'
    if (plan === 'near' && name === 'Dunk') {
      name = 'Layup'
      plan = drivePlan(name)
    }
    if (plan === 'far') return
    if (plan === 'near' || plan === 'stop') {
      if (held.has('Space')) startShot()
      else mode = 'free'
      return
    }
    mode = 'shoot'
    shotTime = plan.start
    character.rotation.y = plan.heading
    onShot(name === 'Dunk' ? 'dunk' : 'layup')
    spend('drive')
    shot = { kind: name, by: me(), spot: character.position.clone(), air: plan.air, ball: null, from: null, judged: false, judgedAt: 0, start: plan.start, grade: null }
    speed = 0
    setClip(name, DRIVE_FADE, plan.start)
  }

  // 上籃、灌籃中的移動：起跳前 Sprint 速度、空中照路線算出的速度、落地後 4 格停下
  function driveMove(delta, drive) {
    let v = MOVE_SPEEDS.Sprint
    if (shotTime >= DRIVE_TAKEOFF) v = shot.air * Math.max(0, Math.min(1, 1 - (shotTime - drive.land) / DRIVE_BRAKE))
    const a = character.rotation.y
    moveBy(Math.sin(a) * v * delta, Math.cos(a) * v * delta)
  }

  // 上籃：找打板進球的速度再加上隨機誤差；灌籃：球從籃框往下塞，直接算進
  // 上籃、灌籃的力道條：從切入動作開始到出手那一格，0 → 1
  function drivePower() {
    const drive = DRIVES[shot.kind]
    return THREE.MathUtils.clamp((shotTime - shot.start) / (drive.release - shot.start), 0, 1)
  }
  const driveCharge = () => ({ power: drivePower(), ideal: DRIVE_IDEAL, perfect: PERFECT_ZONE * zoneScale(), good: GOOD_ZONE * zoneScale() })

  function gradeDrive() {
    shot.grade = gradeShot(drivePower(), DRIVE_IDEAL, zoneScale())
    onCharge(null)
    onShot(shot.grade, shot.kind)
  }

  function releaseDrive() {
    const from = driveLocal[shot.kind].clone().applyAxisAngle(THREE.Object3D.DEFAULT_UP, character.rotation.y).add(character.position)
    if (!shot.grade) {
      shot.grade = 'good' // 沒按第二下：照原本的命中率
      onCharge(null)
    }
    const dunkMiss = shot.kind === 'Dunk' && shot.grade === 'miss'
    let v
    if (shot.kind === 'Dunk') {
      // miss：球往角色那側挪到籃框前緣，砸框彈出來
      // Dunk 出手那一格球心比籃框低，要先抬到籃框上方才砸得到框
      if (dunkMiss) {
        from.add(new THREE.Vector3(character.position.x - physics.rim.x, 0, character.position.z - physics.rim.z).setLength(DUNK_MISS_OFFSET))
        from.y = Math.max(from.y, physics.rim.y + DUNK_MISS_LIFT)
      }
      v = new THREE.Vector3(Math.sin(character.rotation.y) * 0.3, -2.5, Math.cos(character.rotation.y) * 0.3)
    } else {
      const angle = shotAngle(from)
      v = physics.bankShotVelocity(from) ?? physics.launchVelocity(from, angle, physics.idealSpeed(from, angle) ?? SHOT_SPEED_MIN)
      const k = shotError(from) * DRIVE_GRADE_ERROR[shot.grade]
      v.multiplyScalar(1 + gauss() * LAYUP_ERROR.speed * k)
      v.applyAxisAngle(THREE.Object3D.DEFAULT_UP, THREE.MathUtils.degToRad(gauss() * LAYUP_ERROR.side * k))
    }
    launchBall(from, v)
    if (shot.kind === 'Dunk' && !dunkMiss) shot.ball.scored = true
    rules.onRelease?.({ kind: shot.kind, spot: shot.spot, from })
  }

  function release() {
    const from = releasePoint(shot.kind)
    const contest = shotError(from)
    const v = aimVelocity(from) ?? physics.launchVelocity(from, shotAngle(from), SHOT_SPEED_MAX)
    v.multiplyScalar(1 + (shot.ratio - 1) * contest)
    v.applyAxisAngle(THREE.Object3D.DEFAULT_UP, shot.side * contest)
    launchBall(from, v)
    if (shot.kind === 'jump') rules.onRelease?.({ kind: shot.kind, spot: shot.spot, from })
  }

  // 球離手：換成場上的球交給物理計算
  function launchBall(from, v) {
    shot.from = from
    shot.ball = physics.launch(from, v)
    shot.spinAxis = new THREE.Vector3(v.x, 0, v.z).normalize().cross(THREE.Object3D.DEFAULT_UP)
    freeBall.position.copy(from)
    freeBall.visible = true
    fireGlow.visible = Boolean(rules.onFire?.(shot.by))
    heard = { rim: false, board: false, bounces: 0 }
    if (shot.by === me()) shots++
  }

  function judge() {
    const b = shot.ball
    shot.judged = true
    shot.judgedAt = shotTime
    if (b.scored && shot.by === me()) makes++
    if (b.scored) onSound(shot.kind === 'Dunk' ? 'dunk' : 'swish')
    const side = rules.side?.(shot.by) ?? (shot.by === me() ? 'you' : 'foe')
    let message
    if (shot.kind === 'set') message = { you: b.scored ? '罰球進了！' : '罰球沒進', mate: b.scored ? '隊友罰進！' : '隊友罰球沒進', foe: b.scored ? '對手罰進' : '對手罰球沒進' }[side]
    else if (side === 'foe') message = b.scored ? '對手進球' : '對手沒進'
    else if (side === 'mate') message = b.scored ? '隊友進球！' : '隊友沒進'
    else if (shot.kind === 'Dunk') message = b.scored ? '灌籃！' : '灌籃砸框沒進'
    else if (shot.kind === 'Layup') message = b.scored ? '上籃進球！' : '上籃沒進'
    else message = b.scored ? (b.touchedRim || b.touchedBoard ? '進球！' : '空心進球！') : physics.missReason(b, shot.from)
    onResult({ made: b.scored, message, shots, makes, spot: shot.spot, by: shot.by, kind: shot.kind })
  }

  function updateShot(delta) {
    const drive = DRIVES[shot.kind]
    if (drive) {
      shotTime += delta
      driveMove(delta, drive)
      if (!shot.ball && !shot.grade && !shot.taken) onCharge(driveCharge())
      if (!shot.ball && !shot.taken && shotTime >= drive.release) releaseDrive()
    } else {
      shotTime = actor.actionTime() // 跳投的動作會放慢或快轉，直接看動作播到哪
      if (shot.holding) updateHold(delta)
      shotMove(delta)
      if (!shot.holding && !shot.ball && !shot.taken && shotTime >= SHOTS[shot.kind].release) {
        release()
        actor.setTimeScale(1)
      }
    }
    // 動作做完就可以動了，空手去撿球
    if (shotTime >= (drive ? drive.length : SHOTS[shot.kind].length) - 1e-3) {
      mode = 'free'
      hasBall = false
      if (shot.taken) shot = null
    }
  }

  // 投出去的球：物理計算、判定，在地上滾的時候照速度轉動
  function updateLooseBall(delta) {
    const b = shot.ball
    physics.update(b, delta)
    keepInCourt(b)
    if (!shot?.ball) return
    // 空中補蓋：對方剛出手、球還在上升前段時，玩家剛好起跳在空中伸手也能把球狠狠拍飛
    if (shot.by !== me() && !shot.blocked && !shot.judged && b.age < 0.28 && b.v.y > 0 && isAirborneBlock() && rules.canBlock?.() !== false) {
      const a = character.rotation.y
      const hx = character.position.x + Math.sin(a) * 0.35
      const hz = character.position.z + Math.cos(a) * 0.35
      const hy = character.position.y + 2.25
      if (Math.hypot(b.p.x - hx, b.p.z - hz) < 1.15 && Math.abs(b.p.y - hy) < 1.15) {
        shot.blocked = true
        const swatYaw = a + (Math.random() - 0.5) * 0.7
        b.v.set(Math.sin(swatYaw) * 6.2, -1.2, Math.cos(swatYaw) * 6.2)
        shot.spinAxis.set(b.v.x, 0, b.v.z).normalize().cross(THREE.Object3D.DEFAULT_UP)
        onSound('block')
        impacts?.trigger('block', b.p)
        rules.onBlock?.(b.p)
      }
    }
    freeBall.position.copy(b.p)
    if (b.p.y <= BALL_RADIUS + 0.01) {
      const v = Math.hypot(b.v.x, b.v.z)
      if (v > 1e-3) freeBall.rotateOnWorldAxis(rollAxis.set(b.v.z / v, 0, -b.v.x / v), (v / BALL_RADIUS) * delta)
    } else {
      freeBall.rotateOnWorldAxis(shot.spinAxis, delta * (SPIN[shot.kind] ?? SPIN.jump))
    }
    // 打框、打板、落地的聲音：看物理的旗標和彈地次數有沒有變
    if (b.touchedRim && !heard.rim) onSound('rim')
    if (b.touchedBoard && !heard.board) onSound('board')
    if (b.bounces > heard.bounces) onSound('bounce', Math.max(0.3, 1 - 0.2 * b.bounces))
    heard.rim = b.touchedRim
    heard.board = b.touchedBoard
    heard.bounces = b.bounces
    const rimY = physics.rim.y
    const done = b.scored || (b.crossed && b.p.y < rimY - 0.5) || b.age > 3.5 || (b.p.y < 1 && b.v.y < 0 && b.age > 0.6)
    if (!shot.judged && done) judge()
  }

  // 球場四周當成有圍欄：球滾出撿球範圍時彈回來
  // 有出界規則時：球心過了邊線或底線就算出界（通知一次），滾到圍欄前才彈回來
  function keepInCourt(b) {
    const wall = rules.bounds ? -OUT_BALL_WALL : MARGIN
    const pastFar = rules.fullCourt && b.p.z > FAR_BASELINE_Z
    if (rules.bounds && !shot.out && (Math.abs(b.p.x) > COURT.HALF_WIDTH || b.p.z < BASELINE_Z || pastFar)) {
      shot.out = true
      rules.onBallOut?.(shot.by, b.p.clone())
      if (!shot?.ball) return // 出界後球被收走了
    }
    for (const [axis, lo, hi] of [
      ['x', -COURT.HALF_WIDTH + wall, COURT.HALF_WIDTH - wall],
      ['z', BASELINE_Z + wall, rules.fullCourt ? FAR_BASELINE_Z - wall : BASELINE_Z + COURT.HALF_LENGTH - MARGIN],
    ]) {
      if (b.p[axis] < lo || b.p[axis] > hi) {
        b.p[axis] = THREE.MathUtils.clamp(b.p[axis], lo, hi)
        b.v[axis] *= -0.5
      }
    }
  }

  // 判定完、球夠低又在角色腳邊就撿起來，接著運球。air：跳在空中，高一點、遠一點的球也抓得到（搶籃板）
  function tryPickup(air = false) {
    if (!shot?.ball) return // 沒有球在場上（還沒離手，或被對手撿走了）
    const b = shot.ball
    const p = character.position
    const reach = air ? AIR_PICKUP_RADIUS : PICKUP_RADIUS
    const height = air ? AIR_PICKUP_HEIGHT : PICKUP_HEIGHT
    if (!shot.judged || b.p.y > height || Math.hypot(b.p.x - p.x, b.p.z - p.z) > reach) return
    const catchPos = b.p.clone()
    freeBall.visible = false
    shot = null
    hasBall = true
    onSound('catch')
    impacts?.trigger('catch', catchPos)
    if (mode === 'free') startAct('catch')
  }

  // 運球聲：手上的球（動作裡的球）掉到地板附近的那一格響一聲
  const ballWorld = new THREE.Vector3()
  function listenDribble() {
    const ball = actor.ball
    const low = hasBall && ball.visible && ball.getWorldPosition(ballWorld).y < BALL_RADIUS + 0.06
    if (low && !ballWasLow) onSound('bounce', 0.7)
    ballWasLow = low
  }

  // 情緒動作：輪到它時（投籃、跳躍做完了）開始播，之後停在這個狀態
  function updateEmote() {
    if (mode === 'free' && emote) {
      mode = 'emote'
      speed = 0
      setClip(emote, FADE)
    }
  }

  // k：這一格鏡頭往目標移動的比例（1 是直接到位）
  // 鏡頭：支援滑鼠左鍵上下左右拖曳旋轉（viewYaw、viewPitch，最低為平視不穿地）、滾輪縮放（viewZoom）與 V 鍵切換視角。
  function updateCamera(k) {
    const viewEase = k >= 1 ? 1 : Math.min(1, k * 2.5)
    currentYawOffset += (viewYaw - currentYawOffset) * viewEase
    currentPitch += (viewPitch - currentPitch) * viewEase
    currentZoom += (viewZoom - currentZoom) * viewEase

    const fixed = rules.fixedCamera
    if (fixed) {
      const yaw = (fixed.yaw ?? baseFixedYaw) + currentYawOffset // 全場的鏡頭方向會變（fixed.yaw，team.js 的 panCamera）
      cameraYaw = wrapAngle(yaw)
      const dist = fixedRadius * currentZoom
      const horiz = dist * Math.cos(currentPitch)
      stage.camera.position.set(
        fixed.target.x + Math.sin(yaw) * horiz,
        fixed.target.y + dist * Math.sin(currentPitch),
        fixed.target.z + Math.cos(yaw) * horiz,
      )
      stage.camera.lookAt(fixed.target)
      return
    }
    baseCamYaw = k >= 1 ? yawToAim() : wrapAngle(baseCamYaw + wrapAngle(yawToAim() - baseCamYaw) * k)
    cameraYaw = wrapAngle(baseCamYaw + currentYawOffset)
    placeCamera(k)
  }

  function placeCamera(k) {
    const p = character.position
    const fx = -Math.sin(cameraYaw)
    const fz = -Math.cos(cameraYaw)
    const dist = PRACTICE_DIST * currentZoom
    const horiz = dist * Math.cos(currentPitch)
    const camY = CAMERA.lookHeight + dist * Math.sin(currentPitch)
    const ahead = CAMERA.lookAhead * Math.cos(currentPitch) * Math.min(1, currentZoom)
    goal.set(p.x - fx * horiz, camY, p.z - fz * horiz)
    cameraPos.lerp(goal, k)
    stage.camera.position.copy(cameraPos)
    lift += ((shot?.ball && !shot.judged ? CAMERA.shotLift : 0) - lift) * k * 0.5
    look.set(p.x + fx * ahead, CAMERA.lookHeight + lift, p.z + fz * ahead)
    stage.camera.lookAt(look)
  }

  function nextView() {
    presetIndex = (presetIndex + 1) % VIEW_PRESETS.length
    const preset = VIEW_PRESETS[presetIndex]
    currentYawOffset = wrapAngle(currentYawOffset)
    viewYaw = preset.yaw
    viewPitch = preset.pitch ?? defaultPitch
    viewZoom = preset.zoom
    return preset.label
  }

  function update(delta, paused) {
    frozen = Boolean(paused)
    if (!stage || paused) return
    delta = Math.min(delta, 0.1) // 分頁切回來時的第一格可能隔了很久
    updateEmote()
    const moving = mode !== 'free' || inputDirection()
    stamina = Math.min(1, stamina + (moving ? STAMINA_REGEN : STAMINA_REGEN_STAND) * delta)
    if (mode === 'emote') {
      // 情緒動作中不能操控
    } else if (mode === 'act') updateAct(delta)
    else if (mode !== 'shoot' && mode !== 'ft') move(delta) // 罰球時站著不動
    if (mode === 'drive') updateDrive()
    if (mode === 'shoot') updateShot(delta)
    if (shot?.ball) updateLooseBall(delta)
    // 手上的球：沒持球或已經投出去了就不顯示（例如 Idle 放在腳邊的球）；複製的角色沒有縮放軌道，持球時要自己打開
    const holding = hasBall && !(mode === 'shoot' && shot?.ball)
    if (!holding) actor.ball.visible = false
    else if (actor.manualBall) actor.ball.visible = true
    if (!hasBall && mode === 'free') tryPickup()
    listenDribble()
    // 籃網：場上有球就讓它推網子，沒有球網子自己晃到停
    if (shot?.ball) {
      netBall.p = shot.ball.p
      netBall.v = shot.ball.v
    }
    for (const net of nets) net.userData.step(delta, shot?.ball ? netBall : null)
    clockTime += delta
    fireAura?.(Boolean(rules.onFire?.(me())), clockTime)
    impacts?.update(delta, stage.camera)
    updateCamera(Math.min(1, delta / CAMERA.ease))
  }

  function isAirborneBlock() {
    if (mode !== 'act' || (act.kind !== 'block' && act.kind !== 'jump')) return false
    const spec = ACTS[act.kind]
    return act.time >= spec.airFrom && act.time <= spec.airTo
  }

  return {
    start,
    stop,
    update,
    reset,
    takeBall,
    loseBall,
    giveBall,
    foeShot,
    freeThrow,
    bind,
    impact: (kind, pos) => impacts?.trigger(kind, pos),
    // 正在做不能被打斷的動作（投籃、跳、抄球、傳球、情緒動作），這時不要換操控的角色
    busy: () => mode !== 'free',
    actor: () => actor,
    playEmote,
    endEmote,
    snapshot,
    restore,
    replayNet,
    aimVelocity,
    nextView,
    // 體力回滿（對戰模式新的一場開始時）
    rest: () => (stamina = 1),
    // 以下給對戰模式的對手用：和玩家同一套物理、出手點、切入路線
    physics,
    rim: physics.rim,
    shotAngle,
    drivePlan,
    releaseLocals: () => ({ jump: releaseLocal, set: setLocal, ...driveLocal }),
    // 玩家的狀態：shooting 是投籃動作的種類（jump、Layup、Dunk；沒在投是 null）、jumping 是沒持球時正在跳（從按下到落地）、
    // ball 是離手後場上的球（position、velocity、judged 判定過了沒、touchedRim 碰過籃框了沒、by 誰投的；沒有是 null）
    state: () => ({
      id: me(),
      position: character.position,
      facing: character.rotation.y,
      stamina,
      tired: tired(),
      bursting: burst > 0,
      hasBall,
      shooting: mode === 'shoot' ? shot.kind : null,
      jumping: isAirborneBlock(),
      ball: shot?.ball ? { position: shot.ball.p, velocity: shot.ball.v, judged: shot.judged, scored: shot.ball.scored, touchedRim: shot.ball.touchedRim, by: shot.by } : null,
    }),
  }
}
