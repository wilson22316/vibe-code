// 3 對 3（半場）：玩家這隊 3 人（you）對 AI 3 人（foe），輪流進攻。規則和 1 對 1 相同（duel.js）：
// 三分線內進球 1 分、線外 2 分，先得 WIN_SCORE 分獲勝；進球、出界、進攻超時換對方在弧頂開球；
// 防守籃板、抄截、抄到傳球不停球，拿到球的那隊要先把球帶出三分線（清球）才能出手。
// 操控：進攻時操控持球的人（傳球給隊友就換人），防守時自動換到離球最近的人。沒被操控的人都由這裡的 AI 控制：
//   進攻沒持球的人跑到空檔位置（偶爾往籃下切），對手持球的人運球、找空檔跳投、切入上籃灌籃、傳給有空檔的隊友；
//   防守的人一對一盯人（盯持球的人時貼身滑步、其他人站在盯的人和籃框之間），出手時跳起來干擾，沒進的球去搶籃板。
// 玩家的操控在 practice.js（用 bind 換角色），這裡用它的 rules 和 state() 接上；所有出手的球都交給它的物理和判定（foeShot）。
// 5 對 5（全場）也用這裡，差別在賽制（FORMATS.full）：每隊 5 人、兩個籃框（我隊攻原本那個、對手攻另一端的）、
// 正式規則——2 分／3 分、24 秒進攻時間（換球權後在前場界外發球是 14 秒）、打 4 節計時、時間到分數高的贏（平手打延長賽）；沒有清球，
// 進球、出界、進攻超時後由拿到球權的那隊界外發球（出界的地方；進球後在被進球那隊的底線），
// 每節開始在中線延長線的邊線外發球（見 startInbound、beginFull）；在後場拿到球要在 8 秒內過半場、過了就不能再回後場（8 秒違例、回場違例，見 checkBackcourt）；
// 犯規有投籃犯規、打手犯規、進攻犯規，記團隊犯規、加罰，罰球由玩家或 AI 投（見「犯規與罰球」）。
// 教學模式第二課（FORMATS.teamTutorial）也用這裡：2 對 2、沒有進攻時間、不會結束，對手不抄玩家的球、不抄玩家這隊的傳球；
// 教學（tutorial.js）用 setCoach 指定誰進攻、AI 要不要出手，玩家做到了什麼用 onLesson 通知它（見「教學」）。
// 下面所有「相對籃框」的位置都是相對現在進攻的那個籃框（rim，換球權時 physics.aimAt 會換），用 spotAt、polar 換算。
import * as THREE from 'three'
import { COURT } from './court.js'
import { FAR_BASKET_Z, FULL_CENTER_Z, MOVE_SPEEDS, NIGHT_BASKET_Z } from '../gallery/scene.js'
import { attachFire } from './fire.js'
import { FIXED_CAMERA, LEVELS, SHOT_CLOCK, WIN_SCORE, beyondArc } from './duel.js'
import {
  DRIVES,
  DRIVE_BRAKE,
  DRIVE_TAKEOFF,
  JUMP_START as SHOT_START,
  LAYUP_ERROR,
  PASS_WINDUP,
  SET_LENGTH,
  SET_RELEASE,
  SHOOT_LENGTH,
  SHOOT_RELEASE,
} from './practice.js'

// ===== 可以調整的參數 =====
// 賽制：size 每隊幾人。full 全場才有的——shotClock 進攻時間（秒）、shortClock 進攻時間重設成較短的情況（換球權後在前場界外發球、球碰過籃框後進攻方搶到籃板）、points 三分線內／外各幾分、
// quarters 打幾節、quarterSeconds 一節幾秒（球在場上才走）、overtimeSeconds 延長賽一節幾秒、
// transition 攻守轉換時（離要去的位置超過 TRANSITION_FROM m）AI 跑步速度的倍數、
// pickUp 防守最遠到離自己籃框幾公尺就不再往前（不全場緊迫）、backcourt 在後場拿到球後幾秒內要把球帶過半場（8 秒違例）、
// foulBonus 每節團隊犯規滿幾次後，再被打手犯規就罰 2 球、camera 鏡頭（和 1 對 1 一樣在球後方、朝現在進攻的籃框；球權換邊時轉過去，見 panCamera）
export const FORMATS = {
  team: { size: 3 },
  teamTutorial: { size: 2, lesson: true },
  full: {
    size: 5,
    full: true,
    shotClock: 24,
    shortClock: 14,
    points: [2, 3],
    quarters: 4,
    quarterSeconds: 120,
    overtimeSeconds: 60,
    transition: 1.4,
    pickUp: 9,
    backcourt: 8,
    foulBonus: 4,
    // position − target 決定鏡頭離注視點多遠、多高（同 duel.js 的 CAMERA_BACK − CAMERA_LOOK、CAMERA_HEIGHT）；yaw 由 panCamera 控制
    camera: { position: new THREE.Vector3(0, 4.5, FULL_CENTER_Z + 9), target: new THREE.Vector3(0, 1, FULL_CENTER_Z), yaw: 0 },
  },
}
const TRANSITION_FROM = 5
const CAMERA_PAN = 0.35 // 全場鏡頭跟上球的時間常數（秒）
const CAMERA_TURN = 0.3 // 球權換邊時鏡頭轉向另一個籃框的時間常數（秒）
const CAMERA_LOOK = 3 // 注視點最靠近籃框到它前方幾公尺（同 1 對 1）
const CAMERA_LEAD = 3 // 注視點在球往籃框方向幾公尺（球在畫面下半部、前方看得遠）
const CAMERA_HIDE = 4 // 鏡頭在籃架前方幾公尺以內（或跑到它後面）就先不畫那個籃架，免得擋住畫面
const CAMERA_SIDE = 0.5 // 注視點往球的左右跟多少比例（邊線發球、沿邊線運球時才拍得到）
const CAMERA_SIDE_MAX = 4
const FENCE_CLEAR = 0.5 // 鏡頭跑到圍欄外（或離它不到這麼近）時先不畫那一段圍欄
const PERIOD_DELAY = 3 // 一節結束後隔幾秒開始下一節
// 界外發球（全場）：發球的人站在線外 INBOUND_OUT m，接球的人在場內離線 INBOUND_REACH m 的地方接；
// 發球的人到位後至少等 INBOUND_WAIT 秒，等接球的人到位、傳球路線沒人擋才傳（最多等到 INBOUND_MAX 秒）。
// 進球後在被進球那隊的底線外、籃板旁邊 INBOUND_SIDE m 發球；其他底線發球不站在籃板正後方（離中間 INBOUND_BOARD m 內）
const INBOUND_OUT = 0.45
const INBOUND_REACH = 3.5
const INBOUND_WAIT = 0.8
const INBOUND_MAX = 3
const INBOUND_SIDE = 2
const INBOUND_BOARD = COURT.BOARD_WIDTH / 2 + 0.3
const TIP_WAIT = 1.5 // 每節開始時多等一下才發球，讓玩家看清楚站位
const FULL_SCORE_DELAY = 1.2 // 全場進球後隔幾秒就開始發球（不等慶祝做完）
// 每節開始的站位（相對進攻的籃框，同 SPOTS）：接球的人在發球的人旁邊，其他三人在前場散開
const TIP_SPOTS = [[2.5, 9.0], [-1.0, 6.0], [5.0, 3.5]]
// 跳球（全場第 1 節開場）：兩隊 0 號在中圈各站自己後場那側 JUMP_GAP m，其他人站在圈外（JUMP_SPOTS：x、往自己進攻方向幾公尺）。
// 站好後等 JUMP_WAIT 秒拋球：球從 JUMP_TOSS_FROM m 往上拋到 JUMP_TOSS_PEAK m，落到 JUMP_TIP_HEIGHT m 的那一刻撥球。
// 玩家按空白鍵起跳（Block），手最高的時刻（離地後 JUMP_REACH 秒）離撥球那一刻越近越好，差超過 JUMP_MISS 秒算沒碰到；
// 對手從開始起跳到手最高要 JUMP_PRESS 秒，時機誤差照難度（JUMP_AI_ERROR，常態分布的標準差）。誤差小的贏，把球撥給自己的 1 號。
// 之後各節照 FIBA 交替球權：跳球輸的那隊發第 2 節，之後輪流
const JUMP_WAIT = 1.5
const JUMP_GAP = 0.45
const JUMP_TOSS_FROM = 1.8
const JUMP_TOSS_PEAK = 3.6
const JUMP_TIP_HEIGHT = 3.0
const JUMP_REACH = 7 / 24 // Block 第 7 格離地、第 14 格手最高
const JUMP_PRESS = 12 / 24 // Block 從第 2 格開始播，到第 14 格手最高
const JUMP_MISS = 0.3
const JUMP_AI_ERROR = { easy: 0.22, normal: 0.14, hard: 0.08 }
const JUMP_SPOTS = [[-2.6, 1.0], [2.6, 1.0], [-2.6, -2.2], [2.6, -2.2]]
const GRAVITY = 9.8
const JUMP_PEAK_TIME = Math.sqrt((2 * (JUMP_TOSS_PEAK - JUMP_TOSS_FROM)) / GRAVITY)
const jumpCenter = new THREE.Vector3(0, 0, FULL_CENTER_Z)
const JUMP_TIP = JUMP_PEAK_TIME + Math.sqrt((2 * (JUMP_TOSS_PEAK - JUMP_TIP_HEIGHT)) / GRAVITY) // 拋球後幾秒撥球
// 喊暫停（全場，照 FIBA）：上半場每隊 2 次、下半場 3 次、延長賽每節 1 次（沒用完不累積），第 4 節最後 LATE_SECONDS 秒最多用 TIMEOUTS.late 次。
// 死球、界外發球還沒傳出去、或自己這隊持球（沒在投籃、傳球）時可以喊；暫停 TIMEOUT_SECONDS 秒，玩家體力回滿，同一隊在最近的線外發球。
// 第 4 節和延長賽最後 LATE_SECONDS 秒，喊暫停的隊要在後場發球的話改在前場發球線（離前場底線 THROW_IN_LINE m 的邊線外）發，
// 進攻時間剩 14 秒以上的改成 14。對手被連續得 RUN_TIMEOUT 分（中間沒得分）時會喊暫停
const TIMEOUTS = { first: 2, second: 3, overtime: 1, late: 2 }
const TIMEOUT_SECONDS = 3
const LATE_SECONDS = 120
const THROW_IN_LINE = 8.325
const RUN_TIMEOUT = 6
// 後場的規則（全場）：持球的人過半場 HALF_IN m（雙腳和球都過了）才算球到了前場。在後場拿到球後 backcourt 秒內沒到前場是 8 秒違例；
// 到了之後持球的人回到中線（中線算後場）、或在後場接到隊友的傳球是回場違例。AI 只傳給過半場 HALF_SAFE m 的隊友
// （不會回場違例，也不會在後場傳來傳去拖到 8 秒；接球前被推一下也不會回到後場）；前場的界外發球接球點至少過半場 FRONT_RECEIVE m
const HALF_IN = 0.5
const HALF_SAFE = 1
const FRONT_RECEIVE = 2.5
// 犯規與罰球（全場）：每隊每節的團隊犯規滿 F.foulBonus 次後（第 5 次起），打手犯規改罰 2 球；延長賽接著算第 4 節的。
// 個人犯規不記（沒有替補，不會犯滿離場）
// 投籃犯規（出手的那一刻，每個防守者各算一次機率）：
//   AI 在出手的人 SHOOT_FOUL_RANGE m 內、正跳起來干擾跳投（或靠近上籃、灌籃的人）：對手的機率是難度的 shootFoul、我隊是 MATE_SHOOT_FOUL
//   （AI 干擾跳投時大多離出手的人 1.2～1.4 m，範圍太小的話幾乎不會吹）
//   玩家跳起來封蓋、離出手的人不到 BLOCK_FOUL_RANGE m：從正面 BLOCK_FOUL、從側面或後面 BLOCK_FOUL_SIDE；沒跳但貼到 CONTACT_RANGE m 內：CONTACT_FOUL
// 打手犯規：伸手抄球沒抄到時，玩家有 REACH_FOUL、對手有難度的 reachFoul 的機率打到手
// 進攻犯規：玩家持球突破（A）時正面（方向差 CHARGE_ANGLE 度內）撞到站定（沒在跑、沒被晃開）的防守者
// 罰球：罰球的人站在籃框前 FT_SPOT m（罰球線後），每球之間隔 FT_WAIT 秒；其他人站在禁區兩側（FT_LANE）和三分線外（FT_OUTSIDE）
const SHOOT_FOUL_RANGE = 1.3
const MATE_SHOOT_FOUL = 0.1
const BLOCK_FOUL_RANGE = 0.8
const BLOCK_FOUL = 0.35
const BLOCK_FOUL_SIDE = 0.7
const CONTACT_RANGE = 0.6
const CONTACT_FOUL = 0.1
const REACH_FOUL = 0.3
const CHARGE_ANGLE = 35
const FT_SPOT = COURT.FREE_THROW - COURT.BASKET_TO_BASELINE + 0.25
const FT_WAIT = 1.2
// 罰球時其他人站的位置（相對籃框，同 SPOTS）：禁區兩側的搶籃板位置防守方佔最靠籃框的兩格和一個第三格、進攻方佔第二格，其他人在三分線外
const LANE_X = COURT.KEY_HALF_WIDTH + 0.35
const FT_LANE = { defense: [[LANE_X, 0.6], [-LANE_X, 0.6], [LANE_X, 2.7]], offense: [[LANE_X, 1.85], [-LANE_X, 1.85]] }
const FT_OUTSIDE = { defense: [[-2.2, 7.1], [2.2, 7.1]], offense: [[-5.2, 5.1], [5.2, 5.1]] }
// 3 對 3、5 對 5 才有的難度參數（其他的沿用 duel.js 的 LEVELS）：
//   passChance 對手持球時每次決定要傳給有空檔隊友的機率、intercept 傳球路線上的防守者抄到球的機率、
//   （全場）shootFoul 對手干擾出手時犯規的機率、reachFoul 對手抄球沒抄到時打到手的機率、ftError AI 罰球的誤差（同 shotError）
const TEAM_LEVELS = {
  // ftError 用物理模擬校準過：命中率約 簡單 60%、普通 70%、困難 80%
  easy: { passChance: 0.3, intercept: 0.25, shootFoul: 0.2, reachFoul: 0.3, ftError: { speed: 0.009, side: 0.9 } },
  normal: { passChance: 0.4, intercept: 0.4, shootFoul: 0.15, reachFoul: 0.22, ftError: { speed: 0.0078, side: 0.78 } },
  hard: { passChance: 0.5, intercept: 0.55, shootFoul: 0.1, reachFoul: 0.15, ftError: { speed: 0.006, side: 0.6 } },
}
// 進攻的站位（相對籃框中心：x 往右、z 往球場，公尺）：沒持球的人從這裡面挑離持球的人和隊友最遠的位置
const SPOTS = [
  [0, 7.2], [-4.6, 5.1], [4.6, 5.1], [-6.4, 1.0], [6.4, 1.0], [-2.4, 4.6], [2.4, 4.6], [-1.9, 1.3], [1.9, 1.3],
]
const SPOT_EVERY = 2.5 // 沒持球的人每幾秒重新挑一次位置
const CUT_CHANCE = 0.25 // 重新挑位置時，盯他的人離他夠遠（CUT_OPEN m）的話往籃下切的機率
const CUT_OPEN = 2.0
const OFFBALL_SPEED = 1.0 // 沒持球的人跑位的速度（Run 3.345 m/s 的幾倍）
// 防守：盯持球的人站在他往籃框 GUARD_GAP m；盯其他人的站在「盯的人 → 籃框」這條線上 HELP_SAG 比例的地方，
// 再往球的方向偏 HELP_BALL 比例（協防）
const GUARD_GAP = 1.2
const HELP_SAG = 0.35
const HELP_BALL = 0.15
const LEAD = 0.15 // 盯持球的人時預判他幾秒後的位置
const SLIDE_SCALE_MAX = 1.7
const RECOVER_FROM = 1.5 // 離防守位置超過這麼遠就轉身跑回去
const BODY_GAP = 0.6 // 兩個人中心最近的距離
const LANE_HALF_WIDTH = 0.55 // 玩家切入時，路線兩側這麼寬以內有對手就擋住
const GUARD_LANE_HALF_WIDTH = 1.0 // 對手切入時，路線兩側這麼寬以內有我方的人就不切
const DUNK_CLEAR = 1.5 // 玩家切入時最近的對手離超過這個距離才灌籃
const CONTEST_RANGE = 1.6
const CONTEST_FULL = 0.7
const CONTEST_JUMP = 0.3
const GUARD_CONTEST_RANGE = 2.4 // 我方干擾對手出手的範圍和強度
const GUARD_CONTEST_MAX = 5
const BURST_RANGE = 2.5 // 玩家突破時，這麼近的對手會愣住 BURST_STUN 秒
const BURST_STUN = 0.6
const TURNOVER_STUN = 0.85 // 換球權時（抄截、搶到籃板），失去球的那隊愣住幾秒
const STEAL_RANGE = 1.6 // 玩家抄球的範圍（成功率見 LEVELS 的 stealChance）
const BLOCK_RANGE = 1.8 // 對手出手時玩家正在跳、在他前方這麼近就蓋掉
const FOE_STEAL_RANGE = 1.05 // 對手貼近玩家到這麼近時，每 FOE_STEAL_EVERY 秒伸手抄一次（成功率見 LEVELS 的 foeSteal）
const FOE_STEAL_EVERY = 1.2
const FOE_STEAL_HIT = 7 / 24 // 抄截動作揮過球面的時機（秒）
const FOE_STEAL_DURATION = 16 / 24
const FOE_OPEN = 1.6 // 對手持球時，最近的防守者離他超過這個距離算有空檔
const FOE_SHOT_RANGE = 7.2
const FOE_DUNK_CLEAR = 2.5
const PASS_OPEN = 2.0 // 隊友最近的防守者離他超過這個距離，對手才會考慮傳給他
const PASS_SPEED = 10 // 傳球的速度（m/s）
const PASS_ARC = 0.03 // 傳球的弧度：每公尺往上拱幾公尺
const INTERCEPT_RANGE = 0.55 // 防守者離傳球路線這麼近就有機會抄到
const MATE_REBOUND_WAIT = 0.4 // 我方的 AI 隊友等幾秒才去搶籃板（對手的見 LEVELS 的 reboundWait）
const SWITCH_MARGIN = 1.0 // 防守時，別的隊友比目前操控的人近這麼多才換人
const FIRE_STREAK = 3 // 同一個人連進幾球（中間對手沒得分）就著火
const FIRE_ERROR = 0.6
const FIRE_ZONE = 1.6
const NEXT_DELAY = 1.8
const COACH_SERVE = 1 // 教學換步驟時要換球權的話，隔幾秒重新開球
const COACH_LOOSE = 4 // 教學的搶籃板：球判定完這麼久還沒人撿，就重新開球再投一次
const SCORE_DELAY = 2.8
// =========================

const BASELINE_Z = NIGHT_BASKET_Z - COURT.BASKET_TO_BASELINE
// 全場兩個籃框的 z，和球場在它的哪一側（+1 是 +Z）
const HOOP_Z = [NIGHT_BASKET_Z, FAR_BASKET_Z]
const HOOP_DIR = [1, -1]
const MARGIN = 0.3
const TURN_SPEED = 10
const FADE = 0.2
const SLIDE_SPEED = MOVE_SPEEDS.DefenseSlide
const CONTEST_FROM = 2 / 24
const CONTEST_TO = 24 / 24
const CATCH_END = 13 / 24
const PASS_FROM = 4 / 24 // 傳球動作從第 4 格開始播（同 practice.js 的 ACTS.pass）
const PASS_LENGTH = 10 / 24
const PICKUP_RADIUS = 0.7
const PICKUP_HEIGHT = 1.3
const UP = THREE.Object3D.DEFAULT_UP

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random())
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const other = (team) => (team === 'you' ? 'foe' : 'you')
const newStats = () => ({ shots: 0, makes: 0, twos: 0, blocks: 0, steals: 0, rebounds: 0 })

// 介面和 duel.js 的 createDuel 相同（PracticeView 各種模式共用）；format 是賽制（FORMATS）
export function createTeamMatch({
  onScore = () => {},
  onMessage = () => {},
  onMoment = () => {},
  onSound = () => {},
  onEnd = () => {},
  onLesson = () => {},
  onHalftime = () => {},
  format: F = FORMATS.team,
  playerLock: initialLock = true,
} = {}) {
  let playerLock = Boolean(initialLock)
  let callTimer = 0
  let isPaused = false
  const TEAM_SIZE = F.size
  const CLOCK = F.shotClock ?? SHOT_CLOCK
  const POINTS = F.points ?? [1, 2]
  const Z_MAX = BASELINE_Z + (F.full ? 2 : 1) * COURT.HALF_LENGTH
  let L = { ...LEVELS.normal, ...TEAM_LEVELS.normal }
  let controls = null
  let physics = null
  let rim = null
  let locals = null
  let stage = null
  let hoopParts = [] // 兩個籃架的物件（籃架、籃網），全場鏡頭太靠近時藏起來
  let fenceParts = [] // 圍欄的每一段（court.js 的 userData.fence），全場鏡頭跑到外面時藏起來
  const agents = [] // 所有人（兩隊各 TEAM_SIZE 個）：{ id, team, index, actor, pos, mark, act, clip, ... }
  let ctrl = null // 玩家操控中的人
  let marker = null // 操控中的人腳下的光圈
  let passBall = null // 傳球時飛行中的球
  const score = { you: 0, foe: 0 }
  const stats = { you: newStats(), foe: newStats() }
  let offense = 'you'
  let phase = 'play' // play、dead（等重新開球）、inbound（全場的界外發球）、over
  let next = 'you'
  let nextSpot = null // 全場死球後在哪裡發球（null 是每節開始的中線發球）
  let inbound = null // 界外發球：{ passer 發球的人, receiver 接球的人, spot 發球點, point 接球點, ready 發球的人到位了沒, wait, time }
  let frontcourt = false // 全場：這次球權的球到過前場了沒（之後回到後場就是回場違例）
  let backTime = 0 // 全場：這次球權的球在後場多久了（到 F.backcourt 秒還沒到前場就是 8 秒違例）
  let rimHit = false // 場上（最近投出）的那顆球碰過籃框了沒（進攻籃板的進攻時間用）
  const teamFouls = { you: 0, foe: 0 } // 全場：這一節兩隊的團隊犯規
  let pendingFoul = null // 投籃犯規：{ shooter, count }，球判定後才決定罰幾球（進了照算分、加罰 1 球）
  let nextFT = null // 死球後要罰球：{ shooter, count }
  let nextClock = null // 死球後同一隊繼續界外發球時的進攻時間（被打手犯規、還沒加罰）
  let nextBack = null // 喊暫停後同一隊繼續發球：8 秒違例接著算（後場已經過了幾秒）
  let ft = null // 罰球中：{ shooter, total 共幾球, done 罰完幾球, wait 下一球還要等幾秒, armed 玩家拿好球了沒, act AI 的出手動作 { time, released } }
  let laterMessage = null // 下一格才顯示的訊息（在 result 裡發的訊息會被投籃結果蓋掉）
  // 教學（只有 F.lesson）：{ offense 這一步由哪隊進攻, hold { you, foe } 這隊的 AI 持球時只運球換位置（不出手、不傳）,
  //   shoot 這隊的 AI 持球一進射程就跳投, miss 那一隊跳投的出手速度隨機多或少這個比例（打框彈出來）, leaveBall AI 不去搶籃板（留給玩家） }；null 是照常比賽
  let coach = null
  let wait = 0
  let holder = null // 拿著球的人（玩家操控的人拿球時也是）
  let pass = null // 傳球：{ from, to, t, delay, duration, start, end, released, intercept }
  let needClear = false
  let shotClock = CLOCK
  let ticked = 0
  // 全場的比賽時間：第幾節、這節還剩幾秒、時間到了沒（到了要等空中的球判定完才結束這一節）、這節誰先進攻
  let quarter = 1
  let gameClock = F.quarterSeconds ?? 0
  let periodOver = false
  let tip = 'you'
  let swapped = false // 全場：下半場兩隊交換進攻的籃框
  let jump = null // 跳球中：{ time, tipped, playerAir 玩家最後一次離地的時刻（拋球後幾秒）, wasAir, aiAt, aiErr, aiJumped, told }
  let levelName = 'normal'
  const timeouts = { you: TIMEOUTS.first, foe: TIMEOUTS.first } // 全場：這個半場（延長賽是這一節）還能喊幾次暫停
  const lateUsed = { you: 0, foe: 0 } // 第 4 節最後 LATE_SECONDS 秒用了幾次
  const run = { you: 0, foe: 0 } // 連續得分（對方得分就歸零；喊暫停也歸零）
  let missed = false
  let looseFor = 0 // 球判定完多久了（搶籃板用）
  let lastFoeShooter = null
  let time = 0
  let denied = 0
  const target = new THREE.Vector3()
  const to = new THREE.Vector3()
  const ballWorld = new THREE.Vector3()
  const assist = new THREE.Vector3()
  const lead = new THREE.Vector3()
  const report = () =>
    onScore({
      ...score,
      offense,
      clear: needClear,
      quarter,
      fouls: { ...teamFouls },
      timeouts: { ...timeouts },
      ft: ft ? { done: ft.done, total: ft.total } : null,
      fire: { you: teamOnFire('you'), foe: teamOnFire('foe') },
    })
  // 每隊進攻哪個籃框（全場：我隊攻原本的、對手攻另一端的）；rim 相對位置的方向（球場在籃框的 +Z 側是 1）
  const hoopOf = (t) => (F.full && (t === 'foe') !== swapped ? 1 : 0) // 下半場（swapped）兩隊換邊
  const dir = () => physics.dir()
  // 相對現在進攻的籃框的位置：x 往右、z 往球場（另一端的籃框整個轉 180 度）
  const spotAt = (v, x, z) => v.set(rim.x + x * dir(), 0, rim.z + z * dir())
  // p 在籃框的哪個方向（弧頂是 0）
  const polar = (p) => Math.atan2((p.x - rim.x) * dir(), (p.z - rim.z) * dir())
  // 全場：p 過半場多遠（往現在進攻的籃框是正的；中線算後場）
  const pastHalf = (p) => (FULL_CENTER_Z - p.z) * dir()
  // 全場：m 還在後場（過半場不到 HALF_SAFE m）。AI 不傳給這樣的隊友
  const inBack = (m) => Boolean(F.full) && pastHalf(m.pos) < HALF_SAFE
  // 全場：from 傳給 m 會不會回場違例（球到過前場、或 from 已經過半場，m 卻還在後場）
  const backPass = (from, m) => (frontcourt || pastHalf(from.pos) > 0) && inBack(m)

  // ---------- 建立 ----------
  function start(court, playerControls, foeColors, homeColors) {
    stage = court
    controls = playerControls
    physics = controls.physics
    rim = controls.rim
    locals = controls.releaseLocals()
    hoopParts = [['Hoop', 'Net'], ['Hoop2', 'Net2']].map((names) => names.map((n) => stage.scene.getObjectByName(n)).filter(Boolean))
    fenceParts = stage.scene.getObjectByName('Fence')?.children.filter((o) => o.userData.fence) ?? []
    const main = controls.actor()
    for (const team of ['you', 'foe']) {
      for (let index = 0; index < TEAM_SIZE; index++) {
        const actor = team === 'you' && index === 0 ? main : stage.addCharacter(team === 'you' ? homeColors : foeColors)
        actor.id = `${team}${index}`
        agents.push({
          id: actor.id,
          team,
          index,
          actor,
          pos: actor.root.position,
          mark: null,
          act: null, // 做到一半的動作：{ kind: 'shot' | 'pass' | 'contest' | 'reach', ... }
          clip: null,
          stun: 0,
          jumped: false,
          stealWait: FOE_STEAL_EVERY,
          spot: new THREE.Vector3(),
          spotWait: 0,
          think: 0,
          side: 1,
          streak: 0,
          dribbleLow: false,
          seen: new THREE.Vector3(),
          seenBefore: new THREE.Vector3(),
          fire: attachFire(actor.ball, actor.root),
        })
      }
    }
    for (const a of agents) a.mark = agents.find((b) => b.team !== a.team && b.index === a.index)
    ctrl = agents[0]
    marker = new THREE.Mesh(
      new THREE.RingGeometry(0.34, 0.42, 40),
      new THREE.MeshBasicMaterial({ color: 0xffd23a, transparent: true, opacity: 0.85, depthWrite: false, fog: false }),
    )
    marker.rotation.x = -Math.PI / 2
    marker.position.y = 0.02
    ctrl.actor.root.add(marker)
    passBall = main.ball.clone()
    main.ball.getWorldScale(passBall.scale)
    passBall.visible = false
    stage.scene.add(passBall)
    if (F.full) beginJump()
    else begin('you')
  }

  // ---------- 小工具 ----------
  const team = (t) => agents.filter((a) => a.team === t)
  const isCtrl = (a) => a === ctrl
  const teamOnFire = (t) => team(t).some((a) => a.streak >= FIRE_STREAK)
  const byId = (id) => agents.find((a) => a.id === id)

  function setClip(a, name, scale = 1, startAt = 0, fade = FADE) {
    if (a.clip !== name) a.actor.play(name, fade, scale, startAt)
    else a.actor.setTimeScale(scale)
    a.clip = name
  }

  function turnTowards(a, angle, delta) {
    const diff = wrapAngle(angle - a.actor.root.rotation.y)
    a.actor.root.rotation.y = wrapAngle(a.actor.root.rotation.y + Math.sign(diff) * Math.min(Math.abs(diff), TURN_SPEED * delta))
  }

  const face = (a, p, delta) => turnTowards(a, Math.atan2(p.x - a.pos.x, p.z - a.pos.z), delta)

  // 在場內移動；已經在界外的人（剛發完球）不會一下被推回場內，只是不能再往外走
  function moveBy(a, dx, dz) {
    const x0 = -COURT.HALF_WIDTH + MARGIN
    const x1 = COURT.HALF_WIDTH - MARGIN
    const z0 = BASELINE_Z + MARGIN
    const z1 = Z_MAX - MARGIN
    a.pos.x = THREE.MathUtils.clamp(a.pos.x + dx, Math.min(x0, a.pos.x), Math.max(x1, a.pos.x))
    a.pos.z = THREE.MathUtils.clamp(a.pos.z + dz, Math.min(z0, a.pos.z), Math.max(z1, a.pos.z))
  }

  // 轉身往 target 跑（name：Run 沒球、Sprint 運球）；全場攻守轉換、離得還遠時跑快一點
  function runTo(a, delta, name = 'Run', scale = L.runScale) {
    if (F.transition && flat(target, a.pos) > TRANSITION_FROM) scale *= F.transition
    face(a, target, delta)
    setClip(a, name, scale)
    const v = MOVE_SPEEDS[name] * scale
    const turn = a.actor.root.rotation.y
    moveBy(a, Math.sin(turn) * v * delta, Math.cos(turn) * v * delta)
  }

  // 面向 facing、滑步往 target（DefenseSlide 往左滑，往右倒著播）；到位就站防守姿勢
  function slideTo(a, facing, delta) {
    face(a, facing, delta)
    to.set(target.x - a.pos.x, 0, target.z - a.pos.z)
    const d = to.length()
    const v = Math.min(SLIDE_SPEED * SLIDE_SCALE_MAX, d / 0.15)
    if (d > 1e-4) moveBy(a, (to.x / d) * v * delta, (to.z / d) * v * delta)
    const turn = a.actor.root.rotation.y
    const left = d > 1e-4 ? ((to.x * Math.cos(turn) - to.z * Math.sin(turn)) / d) * v : 0
    if (Math.abs(left) > (a.clip === 'DefenseSlide' ? 0.15 : 0.4)) setClip(a, 'DefenseSlide', left / SLIDE_SPEED)
    else setClip(a, 'Defense')
  }

  // 走到 target 附近就停下來面向 facing（沒球的人跑位用）
  function goTo(a, facing, delta, stand = 'Idle') {
    if (flat(target, a.pos) > 0.35) runTo(a, delta, 'Run', OFFBALL_SPEED)
    else {
      face(a, facing, delta)
      setClip(a, stand)
    }
  }

  // 所有人互相不重疊（玩家操控的人由 rules.collide 推開）。界外發球的人不會被推開、別人讓開，
  // 不然有人站在發球點旁邊時他永遠走不到
  function separate() {
    const anchored = (a) => isCtrl(a) || (phase === 'inbound' && a === inbound.passer)
    for (let i = 0; i < agents.length; i++) {
      for (let j = i + 1; j < agents.length; j++) {
        const a = agents[i]
        const b = agents[j]
        to.set(a.pos.x - b.pos.x, 0, a.pos.z - b.pos.z)
        const d = to.length()
        if (d >= BODY_GAP || d < 1e-6) continue
        const push = (BODY_GAP - d) / d
        if (anchored(a) && anchored(b)) continue
        if (anchored(a)) b.pos.addScaledVector(to, -push)
        else if (anchored(b)) a.pos.addScaledVector(to, push)
        else {
          a.pos.addScaledVector(to, push / 2)
          b.pos.addScaledVector(to, -push / 2)
        }
      }
    }
    // 全場：AI 持球的人過了半場就不會回後場（剛接到球轉身起跑、被人推到時擋在中線前）
    if (F.full && frontcourt && holder && !isCtrl(holder) && pastHalf(holder.pos) < HALF_IN) holder.pos.z = FULL_CENTER_Z - dir() * HALF_IN
  }

  // 防守位置：從 p 往籃框 gap m（已經在籃下就站在他和籃框中間）
  function guardSpot(p, gap) {
    to.set(rim.x - p.x, 0, rim.z - p.z)
    const d = to.length()
    target.copy(p).addScaledVector(to, Math.min(gap, d * 0.5) / Math.max(d, 1e-6))
    target.y = 0
    return target
  }

  // 全場：防守位置離自己的籃框（沿球場長邊）超過 F.pickUp m 的話拉回那條線上（對手還在後場時先退回來等，不全場緊迫）
  function holdLine() {
    if (F.pickUp && (target.z - rim.z) * dir() > F.pickUp) target.z = rim.z + dir() * F.pickUp
  }

  // from 到籃框（或 end）的直線上有沒有 team 的人擋著
  function laneClear(from, blockers, halfWidth, end = rim) {
    const lx = end.x - from.x
    const lz = end.z - from.z
    const length = Math.hypot(lx, lz)
    return blockers.every((b) => {
      const along = ((b.pos.x - from.x) * lx + (b.pos.z - from.z) * lz) / length
      if (along < 0 || along > length) return true
      return Math.abs((b.pos.x - from.x) * lz - (b.pos.z - from.z) * lx) / length > halfWidth
    })
  }

  function contestBy(defender, from, jumping, range = CONTEST_RANGE, max = L.contestMax) {
    let k = THREE.MathUtils.clamp((range - flat(defender, from)) / (range - CONTEST_FULL), 0, 1)
    const front = (defender.x - from.x) * (rim.x - from.x) + (defender.z - from.z) * (rim.z - from.z) > 0
    if (!front) k *= 0.3
    else if (jumping && k > 0) k = Math.min(1, k + CONTEST_JUMP)
    return 1 + max * k
  }

  const nearest = (list, p) => list.reduce((best, a) => (!best || flat(a.pos, p) < flat(best.pos, p) ? a : best), null)

  // 球現在在哪裡（拿著的人、傳球中、等著發球的人、場上滾的球）
  function ballSpot(state) {
    if (holder) return holder.pos
    if (pass) return pass.released ? passBall.position : pass.from.pos
    if (phase === 'inbound') return inbound.passer.pos
    if (phase === 'jump') return passBall.visible ? passBall.position : jumpCenter // 跳球：鏡頭對著中圈
    return state.ball?.position ?? null
  }

  // ---------- 操控換人 ----------
  function control(a, ball = false, options = {}) {
    if (a === ctrl) {
      if (ball && !controls.state().hasBall) controls.giveBall(options)
      return
    }
    const prev = ctrl
    ctrl = a
    controls.bind(a.actor, { ball, ...options })
    a.act = null
    prev.clip = null
    prev.act = null
    a.actor.root.add(marker)
  }

  // 切換「只操作自己」與「切換操控全隊」，立即同步場上控制權
  function setPlayerLock(on) {
    playerLock = Boolean(on)
    if (!ctrl) return
    if (playerLock) {
      const main = team('you')[0]
      if (!main || ctrl === main || controls.busy()) return
      const prev = ctrl
      const prevHeld = holder === prev
      control(main, holder === main)
      if (prevHeld) {
        prev.spot.copy(prev.pos)
        prev.think = 0.35
        prev.clock = 0
        setClip(prev, 'Dribble')
      }
      return
    }
    if (!controls.busy() && phase === 'play' && holder && holder.team === 'you' && holder !== ctrl) control(holder, true)
  }

  // ---------- 開球、換球權 ----------
  // 半場（3 對 3）開球：0 號在弧頂（三分線外）拿球，另外兩人在兩翼；防守各自站在盯的人和籃框之間。全場見 beginFull、startInbound
  function begin(who) {
    offense = who
    physics.aimAt(hoopOf(who))
    phase = 'play'
    pass = null
    callTimer = 0
    passBall.visible = false
    needClear = false
    shotClock = CLOCK
    ticked = 0
    missed = false
    looseFor = 0
    if (!F.lesson && Math.max(score.you, score.foe) >= WIN_SCORE - 1) onSound('alert') // 賽末點
    const attackers = team(who)
    const defenders = team(other(who))
    const starts = [[0, 7.3], [-4.6, 5.1], [4.6, 5.1]]
    attackers.forEach((a, i) => spotAt(a.pos, ...starts[i]))
    defenders.forEach((d) => d.pos.copy(guardSpot(d.mark.pos, GUARD_GAP)))
    settle(who)
    holder = attackers[0]
    // 玩家：只操作一人時固定操控自己的角色（0 號）；切換全隊時進攻操控持球者、防守操控盯持球的人
    const mine = playerLock ? team('you')[0] : who === 'you' ? holder : holder.mark
    control(mine, holder === mine)
    controls.reset({ ball: holder === mine, position: mine.pos.clone() })
    for (const a of agents) {
      if (isCtrl(a)) continue
      setClip(a, a === holder ? 'Dribble' : a.team === who ? 'Idle' : 'Defense', 1, 0, 0)
    }
    holder.think = 1
    holder.clock = 0
    report()
  }

  // 開球時每個人重新來過：沒在做動作、手上沒球，進攻方面向籃框、防守方面向盯的人
  function settle(who) {
    for (const a of agents) {
      a.act = null
      a.clip = null
      a.stun = 0
      a.jumped = false
      a.stealWait = FOE_STEAL_EVERY
      a.spotWait = 0
      a.actor.ball.visible = false
      const facing = a.team === who ? rim : a.mark.pos
      a.actor.root.rotation.y = Math.atan2(facing.x - a.pos.x, facing.z - a.pos.z)
      a.seen.copy(a.mark.pos)
      a.spot.copy(a.pos)
    }
  }

  // ---------- 全場：界外發球 ----------
  // 換球權：進攻方和要攻的籃框換過來，進攻時間重新算（球進場、有人接到才開始走）
  function newPossession(who) {
    offense = who
    physics.aimAt(hoopOf(who))
    holder = null
    pass = null
    callTimer = 0
    passBall.visible = false
    needClear = false
    shotClock = CLOCK
    ticked = 0
    missed = false
    looseFor = 0
    pendingFoul = null
    ft = null
  }

  // 每節開始（和一開始）：兩隊排好位置，進攻方在中線延長線的邊線外發球，0 號接球、1 號發球
  function beginFull(who) {
    newPossession(who)
    const attackers = team(who)
    const spot = new THREE.Vector3(-(COURT.HALF_WIDTH + INBOUND_OUT), 0, FULL_CENTER_Z)
    const point = receivePoint(spot)
    const [receiver, passer, ...rest] = attackers
    passer.pos.copy(spot)
    receiver.pos.copy(point)
    rest.forEach((a, i) => spotAt(a.pos, ...TIP_SPOTS[i]))
    for (const d of team(other(who))) {
      guardSpot(d.mark.pos, GUARD_GAP)
      holdLine()
      d.pos.copy(target)
    }
    settle(who)
    setupInbound(passer, receiver, spot, point, TIP_WAIT)
    separate()
    for (const a of agents) if (!isCtrl(a) && a !== passer) setClip(a, a.team === who ? 'Idle' : 'Defense', 1, 0, 0)
    panCamera(0, true)
    controls.reset({ ball: false, position: ctrl.pos.clone() })
    face(ctrl, passer.pos, 1)
  }

  // 死球後（出界、進攻超時、進球）在 spot 界外發球：離發球點最近的人走過去發球、離接球點最近的人去接，其他人都不會瞬間移動
  function startInbound(who, spot) {
    newPossession(who)
    controls.loseBall()
    controls.takeBall()
    const attackers = team(who)
    const point = receivePoint(spot)
    // 只操作自己時，玩家的角色（0 號）不去發球
    const passer = nearest(attackers.filter((a) => !(playerLock && a === team('you')[0])), spot)
    const receiver = nearest(attackers.filter((a) => a !== passer), point)
    for (const a of agents) {
      a.spotWait = 0
      a.jumped = false
    }
    setupInbound(passer, receiver, spot, point)
    // 被打手犯規後同一隊繼續發球：進攻時間照犯規當時算的（見 reachFoul）
    if (nextClock !== null) shotClock = nextClock
    nextClock = null
    if (nextBack !== null && !frontcourt) backTime = nextBack
    nextBack = null
  }

  // 開始發球。玩家：切換操控全隊時，我隊發球操控接球的人、對手發球操控盯接球的人；
  // 只操作自己時一直是 0 號（我隊發球時按 F 可以要球）
  function setupInbound(passer, receiver, spot, point, wait = INBOUND_WAIT) {
    phase = 'inbound'
    inbound = { passer, receiver, spot, point, ready: false, wait, time: 0 }
    frontcourt = pastHalf(spot) > 0 // 在前場發球：不能傳回後場（每節開始的中線發球不算）
    backTime = 0
    if (frontcourt) shotClock = F.shortClock // 換球權後在前場發球：進攻時間只有 14 秒（這裡的界外發球都是換球權）
    let mine = team('you')[0]
    if (!playerLock) mine = offense === 'you' ? receiver : (team('you').find((d) => d.mark === receiver) ?? nearest(team('you'), point))
    control(mine, false)
    controls.endEmote()
    if (flat(passer.pos, spot) < 0.05) readyPasser()
    report()
  }

  // 發球的人到了發球點：拿好球、面向接球的人
  function readyPasser() {
    const { passer, spot, receiver } = inbound
    passer.pos.copy(spot)
    inbound.ready = true
    face(passer, receiver.pos, 1)
    setClip(passer, 'TripleThreat', 1, 0, 0.15)
  }

  // 發球的人跑到發球點（在場外，不受 moveBy 的界線限制）
  function walkToSpot(a, delta) {
    to.set(inbound.spot.x - a.pos.x, 0, inbound.spot.z - a.pos.z)
    const d = to.length()
    const scale = L.runScale * (d > TRANSITION_FROM ? F.transition : 1)
    const step = MOVE_SPEEDS.Run * scale * delta
    if (d <= step) {
      readyPasser()
      return
    }
    face(a, inbound.spot, delta)
    setClip(a, 'Run', scale)
    a.pos.addScaledVector(to, step / d)
  }

  // 接發球的地方：從發球點往場內 INBOUND_REACH m；底線發球時再往旁邊偏一點，不站在發球的人正前方
  function receivePoint(spot) {
    const p = new THREE.Vector3()
    if (Math.abs(spot.x) > COURT.HALF_WIDTH) p.set(spot.x - Math.sign(spot.x) * (INBOUND_OUT + INBOUND_REACH), 0, spot.z)
    else p.set(spot.x + Math.sign(spot.x) * 1.5, 0, spot.z + Math.sign(FULL_CENTER_Z - spot.z) * (INBOUND_OUT + INBOUND_REACH))
    if (pastHalf(spot) > 0) p.z = FULL_CENTER_Z - dir() * Math.max(pastHalf(p), FRONT_RECEIVE) // 前場發球：在前場接
    p.x = THREE.MathUtils.clamp(p.x, -COURT.HALF_WIDTH + 1, COURT.HALF_WIDTH - 1)
    p.z = THREE.MathUtils.clamp(p.z, BASELINE_Z + 1, Z_MAX - 1)
    return p
  }

  // 出界、進攻超時的發球點：離 p 最近的邊線或底線外 INBOUND_OUT m（底線不站在籃板正後方）
  function throwInSpot(p) {
    const side = COURT.HALF_WIDTH - Math.abs(p.x)
    const near = p.z - BASELINE_Z
    const far = Z_MAX - p.z
    if (side <= Math.min(near, far)) {
      const z = THREE.MathUtils.clamp(p.z, BASELINE_Z + 1, Z_MAX - 1)
      return new THREE.Vector3(Math.sign(p.x || 1) * (COURT.HALF_WIDTH + INBOUND_OUT), 0, z)
    }
    let x = THREE.MathUtils.clamp(p.x, -COURT.HALF_WIDTH + 1, COURT.HALF_WIDTH - 1)
    if (Math.abs(x) < INBOUND_BOARD) x = Math.sign(x || 1) * INBOUND_BOARD
    return new THREE.Vector3(x, 0, near < far ? BASELINE_Z - INBOUND_OUT : Z_MAX + INBOUND_OUT)
  }

  // 進球後的發球點：被進球那隊在自己的底線外、籃板旁邊（hoop 是被進球的籃框）
  function baselineSpot(hoop) {
    const x = (Math.random() < 0.5 ? -1 : 1) * INBOUND_SIDE
    return new THREE.Vector3(x, 0, hoop === 0 ? BASELINE_Z - INBOUND_OUT : Z_MAX + INBOUND_OUT)
  }

  // 界外發球中（每一格）：發球的人走到發球點、拿好球，接球的人到位、路線沒人擋就傳；其他人跑位、防守。
  // 比賽時間、進攻時間都不走，球進場有人接到才開始
  function updateInbound(delta, state) {
    const ib = inbound
    if (pass) {
      updatePass(delta)
      if (phase !== 'inbound') return
    } else if (!ib.ready) walkToSpot(ib.passer, delta)
    else {
      ib.time += delta
      face(ib.passer, ib.receiver.pos, delta)
      setClip(ib.passer, 'TripleThreat')
      // 前場發球時，接球的人（包括玩家）還在後場就先不傳
      const legal = !backPass(ib.passer, ib.receiver)
      const set = (isCtrl(ib.receiver) || flat(ib.receiver.pos, ib.point) < 1.2) && legal
      const open = laneClear(ib.passer.pos, team(other(offense)), INTERCEPT_RANGE, ib.receiver.pos)
      if (ib.time >= ib.wait && ((set && open) || (ib.time >= INBOUND_MAX && legal))) startPass(ib.passer, ib.receiver)
    }
    if (ib.passer.act?.kind === 'pass') {
      ib.passer.act.time += delta
      if (ib.passer.act.time >= PASS_FROM + PASS_LENGTH) ib.passer.act = null
    }
    for (const a of agents) {
      if (isCtrl(a) || a === ib.passer) continue
      if (pass && (a === pass.to || a === pass.intercept)) {
        face(a, pass.from.pos, delta)
        setClip(a, a.team === offense ? 'Idle' : 'Defense')
      } else if (a === ib.receiver) {
        target.copy(ib.point)
        goTo(a, ib.passer.pos, delta)
      } else if (a.team === offense) offBall(a, delta, ib.passer.pos)
      else defend(a, delta, state)
    }
    separate()
    showBalls()
  }

  // 不停球的攻守轉換（防守籃板、抄截）：a 拿到球，他那隊要先帶出三分線才能出手
  function takeOver(a, message) {
    const was = offense
    offense = a.team
    holder = a
    pass = null
    callTimer = 0
    passBall.visible = false
    physics.aimAt(hoopOf(a.team))
    needClear = !F.full && !beyondArc(a.pos, rim)
    frontcourt = false
    backTime = 0
    shotClock = CLOCK
    ticked = 0
    missed = false
    looseFor = 0
    a.spot.copy(a.pos)
    for (const b of agents) {
      b.act = isCtrl(b) ? b.act : null
      b.spotWait = 0
      b.jumped = false
      if (b.team === was) b.stun = TURNOVER_STUN
    }
    if (a === ctrl || (!playerLock && a.team === 'you')) control(a, true)
    else {
      a.think = 0.4
      a.clock = 0
      if (a.team === 'you') setClip(a, 'Dribble')
      // 防守時操控離球最近的人（玩家動作做到一半就等做完，見 switchOnDefense）
      if (!playerLock && a.team !== 'you' && !controls.busy()) control(nearest(team('you'), a.pos), false)
    }
    if (message) onMessage(message)
    report()
    // 教學：這一步要另一隊進攻（例如抄到球、搶到籃板之後），重新開球
    if (coach?.offense && a.team !== coach.offense) deadBall(coach.offense, null, NEXT_DELAY)
  }

  // spot：全場在哪裡界外發球（null 是每節開始的中線發球；半場不用）。
  // extra.freeThrows：死球後改成罰球 { shooter, count }；extra.clock：同一隊繼續發球時的進攻時間
  function deadBall(who, message, delay = NEXT_DELAY, spot = null, extra = {}) {
    if (coach?.offense) who = coach.offense // 教學：重新開球一律給這一步要進攻的那隊
    phase = 'dead'
    next = who
    nextSpot = spot
    nextFT = extra.freeThrows ?? null
    nextClock = extra.clock ?? null
    nextBack = extra.back ?? null
    wait = delay
    holder = null
    pass = null
    callTimer = 0
    passBall.visible = false
    for (const a of agents) {
      a.act = null
      if (!isCtrl(a) && a.clip !== 'Celebrate' && a.clip !== 'Frustrated') setClip(a, 'Idle')
    }
    if (message) onMessage(message)
  }

  const outside = (p) => Math.abs(p.x) > COURT.HALF_WIDTH || p.z < BASELINE_Z || (F.full && p.z > Z_MAX)

  // 全場的後場規則（每一格）：球到前場（持球的人過半場 HALF_IN m、在前場接到球、前場界外發球）之前，
  // 球權在後場超過 F.backcourt 秒是 8 秒違例（傳球中也算）；到了之後持球的人又回到後場（運回去、或在後場接到隊友的傳球）是回場違例。回傳有沒有吹
  function checkBackcourt(delta) {
    if (!holder && !pass) {
      // 球投出去了：沒有球權了，搶到籃板重新算
      frontcourt = false
      backTime = 0
      return false
    }
    const past = holder ? pastHalf(holder.pos) : 0
    if (holder && past >= HALF_IN) frontcourt = true
    if (holder && frontcourt && past <= 0) return violation(holder.pos, offense === 'you' ? '回場違例，換對手進攻' : '對手回場違例，換你進攻')
    if (frontcourt) return false
    backTime += delta
    if (backTime < F.backcourt) return false
    return violation((holder ?? pass.from).pos, offense === 'you' ? '8 秒違例，換對手進攻' : '對手 8 秒違例，換你進攻')
  }

  // ---------- 犯規與罰球（全場） ----------
  const teamName = (t) => (t === 'you' ? '我隊' : '對手')
  // d 在出手的人 s 和籃框之間（正面）
  const inFront = (d, s) => (d.pos.x - s.pos.x) * (rim.x - s.pos.x) + (d.pos.z - s.pos.z) * (rim.z - s.pos.z) > 0

  // 吹犯規：t 記一次團隊犯規。回傳這次之後 t 是不是已經進入加罰（這節第 F.foulBonus + 1 次起）
  function foul(t) {
    teamFouls[t]++
    onSound('whistle')
    report()
    return teamFouls[t] > F.foulBonus
  }

  // 投籃犯規：shooter 出手的那一刻誰犯規了（機率見 SHOOT_FOUL_RANGE 等參數；沒有回傳 null）。drive：上籃、灌籃
  function shootingFouler(shooter, drive, playerJumping) {
    if (!F.full) return null
    for (const d of team(other(shooter.team))) {
      const dist = flat(d.pos, shooter.pos)
      let chance = 0
      if (isCtrl(d)) {
        if (playerJumping && dist < BLOCK_FOUL_RANGE) chance = inFront(d, shooter) ? BLOCK_FOUL : BLOCK_FOUL_SIDE
        else if (dist < CONTACT_RANGE) chance = CONTACT_FOUL
      } else if (dist < SHOOT_FOUL_RANGE && (drive || d.act?.kind === 'contest')) {
        chance = d.team === 'foe' ? L.shootFoul : MATE_SHOOT_FOUL
      }
      if (chance > 0 && Math.random() < chance) return d
    }
    return null
  }

  // 吹投籃犯規：球照樣飛，判定後才決定罰幾球（三分球出手罰 3 球、其他 2 球；進了照算分、加罰 1 球，見 result）
  function callShootingFoul(shooter, fouler, spot) {
    foul(fouler.team)
    pendingFoul = { shooter, count: beyondArc(spot, rim) ? 3 : 2 }
    onMessage(`${teamName(fouler.team)}投籃犯規！`)
  }

  // 打手犯規（伸手抄球打到持球的人 on）：進入加罰後罰 2 球；不然被犯規的那隊在最近的線外繼續發球
  // （進攻時間：在後場發球 24 秒；在前場發球剩不到 14 秒的補到 14 秒，FIBA）
  function reachFoul(fouler, on) {
    if (foul(fouler.team)) {
      deadBall(on.team, `${teamName(fouler.team)}打手犯規（加罰）`, NEXT_DELAY, null, { freeThrows: { shooter: on, count: 2 } })
      return
    }
    const spot = throwInSpot(on.pos)
    const clock = pastHalf(spot) > 0 ? Math.max(shotClock, F.shortClock) : CLOCK
    deadBall(on.team, `${teamName(fouler.team)}打手犯規，${teamName(on.team)}發球`, NEXT_DELAY, spot, { clock })
  }

  // 進攻犯規：玩家持球突破時正面撞到站定（沒在跑、沒被晃開）的防守者 a。回傳有沒有吹
  function charging(a) {
    if (!F.full || phase !== 'play' || holder !== ctrl || a.team === ctrl.team || a.running || a.stun > 0) return false
    const state = controls.state()
    if (!state.bursting || !state.hasBall) return false
    const toward = Math.atan2(a.pos.x - ctrl.pos.x, a.pos.z - ctrl.pos.z)
    if (Math.abs(wrapAngle(toward - state.facing)) > THREE.MathUtils.degToRad(CHARGE_ANGLE)) return false
    foul(ctrl.team)
    deadBall(other(ctrl.team), '進攻犯規（撞人），換對手進攻', NEXT_DELAY, throwInSpot(ctrl.pos))
    return true
  }

  // 罰球的人站的位置（罰球線後）
  const ftSpot = () => spotAt(new THREE.Vector3(), 0, FT_SPOT)

  // 開始罰球：罰球的人站上罰球線，其他人站到禁區兩側和三分線外。罰球的人是玩家操控的人就由玩家罰（按空白鍵），不然 AI 罰。
  // 切換操控全隊時我隊罰球都由玩家罰；只操作自己時隊友罰球、玩家站在自己的位置
  function startFreeThrows(shooter, count) {
    const t = shooter.team
    offense = t
    physics.aimAt(hoopOf(t))
    phase = 'freeThrow'
    holder = shooter
    pass = null
    passBall.visible = false
    callTimer = 0
    pendingFoul = null
    shotClock = CLOCK // 罰球時進攻時間不走（罰完一定是新的球權或搶籃板，會重新算）
    ticked = 0
    controls.loseBall()
    controls.takeBall()
    ft = { shooter, total: count, done: 0, wait: FT_WAIT, armed: false, act: null }
    shooter.pos.copy(ftSpot())
    const place = (list, spots) => list.forEach((a, i) => spotAt(a.pos, ...spots[i]))
    place(team(t).filter((a) => a !== shooter), [...FT_LANE.offense, ...FT_OUTSIDE.offense])
    place(team(other(t)), [...FT_LANE.defense, ...FT_OUTSIDE.defense])
    settle(t)
    for (const a of agents) a.actor.root.rotation.y = Math.atan2(rim.x - a.pos.x, rim.z - a.pos.z)
    if (!playerLock && t === 'you') control(shooter, false)
    for (const a of agents) if (!isCtrl(a)) setClip(a, a === shooter ? 'TripleThreat' : a.team === t ? 'Idle' : 'Defense', 1, 0, 0)
    if (isCtrl(shooter)) {
      ft.armed = true
      controls.freeThrow(shooter.pos.clone())
    } else {
      controls.reset({ ball: false, position: ctrl.pos.clone() })
      ctrl.actor.root.rotation.y = Math.atan2(rim.x - ctrl.pos.x, rim.z - ctrl.pos.z)
    }
    onMessage(`${teamName(other(t))}犯規，${t === 'you' ? '' : '對手'}${count === 1 ? '加罰 1 球' : `罰 ${count} 球`}`)
    report()
  }

  // 罰球中（每一格）：玩家罰球時等玩家按空白鍵；AI 等一下就出手（定點投籃）。其他人站著看
  function updateFreeThrow(delta) {
    const { shooter } = ft
    if (isCtrl(shooter)) {
      if (!ft.armed) {
        ft.wait -= delta
        if (ft.wait <= 0) {
          ft.armed = true
          controls.freeThrow(ftSpot())
        }
      }
    } else if (!ft.act) {
      ft.wait -= delta
      face(shooter, rim, delta)
      if (ft.wait <= 0) {
        ft.act = { time: 0, released: false }
        setClip(shooter, 'SetShot', 1, 0, 0.12)
      }
    } else {
      ft.act.time += delta
      if (!ft.act.released && ft.act.time >= SET_RELEASE) releaseFreeThrow(shooter)
    }
    for (const a of agents) if (!isCtrl(a) && a !== shooter) face(a, shooter.pos, delta)
    showBalls()
  }

  // AI 罰球出手：和跳投一樣瞄準籃框，再加上難度的罰球誤差（著火時誤差小一點）
  function releaseFreeThrow(a) {
    ft.act.released = true
    const from = locals.set.clone().applyAxisAngle(UP, a.actor.root.rotation.y).add(a.pos)
    const velocity = controls.aimVelocity(from) ?? physics.launchVelocity(from, controls.shotAngle(from), 9)
    const k = rules.accuracy(a.id)
    velocity.multiplyScalar(1 + gauss() * L.ftError.speed * k)
    velocity.applyAxisAngle(UP, THREE.MathUtils.degToRad(gauss() * L.ftError.side * k))
    holder = null
    controls.foeShot({ by: a.id, kind: 'set', spot: a.pos.clone(), from, velocity })
  }

  // 罰球的結果（result 轉過來的）：進了 1 分。還有下一球就再罰；最後一球進了換對方在底線發球，
  // 沒進的話球是活的（大家去搶籃板），沒碰到籃框算違例，換對方在罰球線延長線的邊線外發球。回傳得幾分
  function freeThrowResult(made) {
    const { shooter } = ft
    const t = shooter.team
    if (made) {
      score[t] += 1
      addRun(t, 1)
    }
    ft.done++
    if (ft.done < ft.total) {
      ft.wait = FT_WAIT
      ft.armed = false
      if (!isCtrl(shooter)) {
        ft.act = null
        holder = shooter
        setClip(shooter, 'TripleThreat', 1, 0, 0.2)
      }
      report()
      return made ? 1 : 0
    }
    const touched = Boolean(controls.state().ball?.touchedRim)
    ft = null
    if (made) deadBall(other(t), null, FULL_SCORE_DELAY, baselineSpot(hoopOf(t)))
    else if (!touched) {
      onSound('whistle')
      laterMessage = `${teamName(t)}罰球沒碰到籃框，換${teamName(other(t))}進攻`
      const line = rim.z + dir() * (COURT.FREE_THROW - COURT.BASKET_TO_BASELINE)
      deadBall(other(t), null, NEXT_DELAY, new THREE.Vector3(-(COURT.HALF_WIDTH + INBOUND_OUT), 0, line))
    } else {
      // 最後一球沒進、碰到籃框：球是活的，搶籃板
      phase = 'play'
      holder = null
      missed = true
      looseFor = 0
    }
    report()
    return made ? 1 : 0
  }

  // 違例（回場、8 秒）：換對方在他們的前場（違例那隊的後場）、離 p 最近的線外發球（不在中線上）
  function violation(p, message) {
    const spot = throwInSpot(p)
    if (pastHalf(spot) > -HALF_IN) spot.z = FULL_CENTER_Z + dir() * HALF_IN
    onSound('whistle')
    deadBall(other(offense), message, NEXT_DELAY, spot)
    return true
  }

  // ---------- 傳球 ----------
  // from 傳給 to：先做傳球動作（PASS_WINDUP 秒後出手），路線上有對方的人可能被抄
  function startPass(from, toAgent) {
    pass = { from, to: toAgent, t: 0, delay: PASS_WINDUP, released: false }
    holder = null
    if (!isCtrl(from)) {
      from.act = { kind: 'pass', time: PASS_FROM }
      face(from, toAgent.pos, 1)
      setClip(from, 'Pass', 1, PASS_FROM, 0.1)
    }
  }

  function releasePass() {
    const { from } = pass
    pass.released = true
    pass.start = from.actor.ball.getWorldPosition(new THREE.Vector3())
    // 抄截：對方離傳球路線夠近的人（最靠近傳球者的那個）有機會抄到
    const end = pass.to.pos
    const lx = end.x - from.pos.x
    const lz = end.z - from.pos.z
    const length = Math.hypot(lx, lz) || 1
    const thieves = team(other(from.team))
      .map((d) => ({ d, along: ((d.pos.x - from.pos.x) * lx + (d.pos.z - from.pos.z) * lz) / length }))
      .filter(({ d, along }) => along > 0.15 * length && along < length - 0.5 && Math.abs((d.pos.x - from.pos.x) * lz - (d.pos.z - from.pos.z) * lx) / length < INTERCEPT_RANGE)
      .sort((a, b) => a.along - b.along)
    // 對手抄玩家的傳球用難度的 intercept；玩家這隊抄對手的傳球用固定一半的機率
    const chance = from.team === 'you' ? (F.lesson ? 0 : L.intercept) : 0.5
    if (thieves.length && Math.random() < chance) pass.intercept = thieves[0].d
    const receiver = pass.intercept ?? pass.to
    pass.end = receiver.pos.clone().setY(1.15)
    pass.spinAxis = new THREE.Vector3(pass.end.x - pass.start.x, 0, pass.end.z - pass.start.z).normalize().cross(UP)
    if (pass.spinAxis.lengthSq() < 1e-6) pass.spinAxis.set(1, 0, 0)
    pass.duration = Math.max(0.2, pass.start.distanceTo(pass.end) / PASS_SPEED)
    pass.t = 0
    passBall.position.copy(pass.start)
    passBall.visible = true
    from.actor.ball.visible = false
    if (!isCtrl(from)) from.act = { kind: 'pass', time: PASS_FROM + PASS_WINDUP }
  }

  function updatePass(delta) {
    if (!pass.released) {
      pass.t += delta
      pass.from.actor.ball.visible = true // 出手前球還在手上
      if (pass.t >= pass.delay) releasePass()
      return
    }
    pass.t += delta
    const receiver = pass.intercept ?? pass.to
    pass.end.set(receiver.pos.x, 1.15, receiver.pos.z) // 接球的人還在動的話跟著他
    if (!pass.preCatch && pass.duration - pass.t <= 0.18 && !isCtrl(receiver)) {
      pass.preCatch = true
      face(receiver, pass.from.pos, 1)
      setClip(receiver, 'Catch', 1, 3 / 24, 0.08)
    }
    const k = Math.min(1, pass.t / pass.duration)
    passBall.position.lerpVectors(pass.start, pass.end, k)
    passBall.position.y += Math.sin(Math.PI * k) * PASS_ARC * pass.start.distanceTo(pass.end)
    passBall.rotateOnWorldAxis(pass.spinAxis, delta * 12)
    if (k < 1) return
    const arrivePos = passBall.position.clone()
    passBall.visible = false
    const thief = pass.intercept
    const passer = pass.from
    pass = null
    if (phase === 'inbound' || phase === 'jump') {
      // 界外發球進場了（或跳球撥出去有人接到）：比賽時間、進攻時間開始走
      phase = 'play'
      inbound = null
      jump = null
    }
    if (thief) {
      if (isCtrl(thief)) onLesson('steal')
      stats[thief.team].steals++
      onSound('steal')
      controls.impact('steal', arrivePos)
      if (!isCtrl(thief)) setClip(thief, 'Steal', 1, 6 / 24, 0.05)
      takeOver(thief, thief.team === 'you' ? '抄到傳球！' : '傳球被抄了！')
      return
    }
    holder = receiver
    receiver.spot.copy(receiver.pos)
    if (isCtrl(passer)) onLesson('pass')
    else if (isCtrl(receiver)) onLesson('receive')
    onSound('catch')
    controls.impact('catch', arrivePos)
    if (receiver === ctrl || (!playerLock && receiver.team === 'you')) control(receiver, true, { catchBall: true })
    else {
      receiver.act = { kind: 'catch', time: 8 / 24 }
      receiver.think = 0.35
      receiver.clock = 0
      setClip(receiver, 'Catch', 1, 8 / 24, 0.05)
    }
  }

  // ---------- 進攻 ----------
  // 沒持球的人：跑到空檔位置，偶爾往籃下切
  function offBall(a, delta, ballPos) {
    a.spotWait -= delta
    if (a.spotWait <= 0) {
      a.spotWait = SPOT_EVERY * (0.7 + Math.random() * 0.6)
      const mates = team(a.team).filter((b) => b !== a)
      const defender = nearest(team(other(a.team)), a.pos)
      if (defender && flat(defender.pos, a.pos) > CUT_OPEN && Math.random() < CUT_CHANCE) {
        spotAt(a.spot, (a.pos.x - rim.x) * dir() > 0 ? 1.2 : -1.2, 1.3) // 往籃下切
      } else {
        let best = null
        let bestScore = -Infinity
        for (const [x, z] of SPOTS) {
          const p = spotAt(new THREE.Vector3(), x, z)
          let s = Math.min(flat(p, ballPos), ...mates.map((m) => (m === holder || isCtrl(m) ? flat(p, m.pos) : flat(p, m.spot))))
          if (flat(p, ballPos) < 3) s -= 5
          s += Math.random() * 0.8
          if (s > bestScore) {
            bestScore = s
            best = p
          }
        }
        a.spot.copy(best)
      }
    }
    target.copy(a.spot)
    goTo(a, ballPos, delta)
  }

  // 對手持球：清球、運球找機會，每 L.think 秒決定一次
  function dribble(a, delta) {
    a.clock = (a.clock ?? 0) + delta
    if (needClear) {
      const angle = THREE.MathUtils.clamp(polar(a.pos), -1, 1)
      const radius = COURT.THREE_RADIUS + 0.7
      spotAt(target, Math.sin(angle) * radius, Math.cos(angle) * radius)
      runTo(a, delta, 'Sprint', L.foeSprint)
      return
    }
    a.think -= delta
    if (a.think <= 0) {
      a.think = L.think
      if (decide(a)) return
    }
    target.copy(a.spot)
    if (flat(target, a.pos) > 0.3) runTo(a, delta, 'Sprint', L.foeSprint)
    else {
      face(a, rim, delta)
      setClip(a, 'Dribble')
    }
  }

  // 決定下一步：切入、跳投、傳球，或換個位置。開始了動作就回傳 true
  function decide(a) {
    const p = a.pos
    const defenders = team(other(a.team))
    const dRim = flat(rim, p)
    const dDef = Math.min(...defenders.map((d) => flat(d.pos, p)))
    const hurry = shotClock < 3
    // 教學：只運球換位置，或一進射程就跳投
    if (coach?.shoot === a.team && dRim < FOE_SHOT_RANGE) {
      startShot(a, 'jump', SHOT_START, Math.atan2(rim.x - p.x, rim.z - p.z), 0)
      return true
    }
    if (coach?.hold?.[a.team] || coach?.shoot === a.team) return reposition(a, p, dRim)
    if (dRim < 6 && dRim > 2.2 && laneClear(p, defenders, GUARD_LANE_HALF_WIDTH)) {
      let name = dDef > FOE_DUNK_CLEAR && Math.random() < 0.5 ? 'Dunk' : 'Layup'
      let plan = controls.drivePlan(name, p)
      if (plan === 'near' && name === 'Dunk') {
        name = 'Layup'
        plan = controls.drivePlan(name, p)
      }
      if (plan === 'far') {
        a.spot.set(rim.x + (p.x - rim.x) * 0.3, 0, rim.z + (p.z - rim.z) * 0.3)
        a.think = 0.1
        return false
      }
      if (plan !== 'near') {
        startShot(a, name, plan.start, plan.heading, plan.air)
        return true
      }
    }
    if (dRim < FOE_SHOT_RANGE && ((dDef > FOE_OPEN && Math.random() < L.shootChance) || hurry || dRim <= 2.2)) {
      startShot(a, 'jump', SHOT_START, Math.atan2(rim.x - p.x, rim.z - p.z), 0)
      return true
    }
    // 傳給有空檔、傳球路線沒人擋的隊友
    if (Math.random() < L.passChance) {
      const open = team(a.team)
        .filter((m) => m !== a && !inBack(m))
        .map((m) => ({ m, space: Math.min(...defenders.map((d) => flat(d.pos, m.pos))) }))
        .filter(({ m, space }) => space > PASS_OPEN && laneClear(p, defenders, INTERCEPT_RANGE, m.pos))
        .sort((x, y) => y.space - x.space)
      if (open.length) {
        startPass(a, open[0].m)
        return true
      }
    }
    return reposition(a, p, dRim)
  }

  // 換位置：往旁邊繞、慢慢往裡面靠
  function reposition(a, p, dRim) {
    const angle = polar(p)
    if (Math.abs(angle) > 1) a.side = angle > 0 ? -1 : 1
    else if (Math.random() < 0.35) a.side = -a.side
    const spotAngle = THREE.MathUtils.clamp(angle + a.side * (0.4 + Math.random() * 0.4), -1.1, 1.1)
    const radius = Math.max(4.2, Math.min(dRim, 6.5) - 0.6)
    spotAt(a.spot, Math.sin(spotAngle) * radius, Math.cos(spotAngle) * radius)
    return false
  }

  function startShot(a, kind, startAt, heading, air) {
    a.act = { kind: 'shot', shot: kind, time: startAt, air, spot: a.pos.clone(), released: false }
    a.actor.root.rotation.y = heading
    setClip(a, kind === 'jump' ? 'Shoot' : kind, 1, startAt)
  }

  // 對手的投籃動作：上籃、灌籃照 practice.js 的方式移動；到出手那一格把球交給物理
  function updateShot(a, delta, state) {
    const act = a.act
    const drive = DRIVES[act.shot]
    act.time += delta
    if (drive) {
      let v = MOVE_SPEEDS.Sprint
      if (act.time >= DRIVE_TAKEOFF) v = act.air * THREE.MathUtils.clamp(1 - (act.time - drive.land) / DRIVE_BRAKE, 0, 1)
      const turn = a.actor.root.rotation.y
      moveBy(a, Math.sin(turn) * v * delta, Math.cos(turn) * v * delta)
    }
    if (!act.released && act.time >= (drive ? drive.release : SHOOT_RELEASE)) release(a, state)
    else if (!act.released) a.actor.ball.visible = true
    if (act.time >= (drive ? drive.length : SHOOT_LENGTH) - 1e-3) a.act = null
  }

  function release(a, state) {
    const act = a.act
    const heading = a.actor.root.rotation.y
    const from = locals[act.shot].clone().applyAxisAngle(UP, heading).add(a.pos)
    const defenders = team(other(a.team))
    const contest = Math.max(
      ...defenders.map((d) =>
        contestBy(d.pos, from, isCtrl(d) ? state.jumping : d.act?.kind === 'contest', GUARD_CONTEST_RANGE, GUARD_CONTEST_MAX),
      ),
    )
    // 投籃犯規（全場）：吹了就沒有火鍋，球照樣飛（見 callShootingFoul）
    const fouler = shootingFouler(a, Boolean(DRIVES[act.shot]), state.jumping)
    if (fouler) callShootingFoul(a, fouler, act.spot)
    // 火鍋：玩家正在跳、在出手的人前方夠近
    const blocker =
      !fouler &&
      ctrl.team !== a.team &&
      state.jumping &&
      flat(ctrl.pos, a.pos) < BLOCK_RANGE &&
      (ctrl.pos.x - a.pos.x) * (rim.x - a.pos.x) + (ctrl.pos.z - a.pos.z) * (rim.z - a.pos.z) > 0
    let velocity
    let scored = false
    if (blocker) {
      const away = Math.atan2(ctrl.pos.x - rim.x, ctrl.pos.z - rim.z) + (Math.random() - 0.5) * 0.8
      velocity = new THREE.Vector3(Math.sin(away) * 6.2, from.y > 2.2 ? -1.4 : 1.1, Math.cos(away) * 6.2)
      stats[ctrl.team].blocks++
      onLesson('block')
      a.stun = 0.6
      controls.impact('block', from)
      onMessage('火鍋！')
      onSound('block')
      onMoment('block')
    } else if (act.shot === 'Dunk') {
      velocity = new THREE.Vector3(Math.sin(heading) * 0.3, -2.5, Math.cos(heading) * 0.3)
      scored = true
    } else {
      const angle = controls.shotAngle(from)
      const ideal = physics.idealSpeed(from, angle) ?? 9
      const error = act.shot === 'Layup' ? LAYUP_ERROR : L.shotError
      // 上籃打板；跳投在籃下也會打板（practice.js 的 aimVelocity）
      velocity =
        (act.shot === 'Layup' ? physics.bankShotVelocity(from) : controls.aimVelocity(from)) ||
        physics.launchVelocity(from, angle, ideal)
      // 教學的搶籃板沒有隨機誤差（也不算干擾），球照 coach.miss 打框彈出來
      const k = coach?.shoot === a.team ? 0 : contest * rules.accuracy(a.id)
      velocity.multiplyScalar(1 + gauss() * error.speed * k)
      velocity.applyAxisAngle(UP, THREE.MathUtils.degToRad(gauss() * error.side * k))
      // 教學的搶籃板：故意投長或投短，打框彈出來
      if (coach?.miss && coach.shoot === a.team && act.shot === 'jump') velocity.multiplyScalar(1 + (Math.random() < 0.5 ? -1 : 1) * coach.miss)
    }
    act.released = true
    a.actor.ball.visible = false
    holder = null
    looseFor = 0
    lastFoeShooter = a
    controls.foeShot({ by: a.id, kind: act.shot, spot: act.spot, from, velocity, scored })
  }

  // ---------- 防守 ----------
  function defend(a, delta, state) {
    const mark = a.mark
    const ballPos = ballSpot(state)
    if (a.stun > 0) {
      a.stun -= delta
      setClip(a, 'Defense')
      return
    }
    const markShooting = isCtrl(mark) ? state.shooting === 'jump' && !state.ball : mark.act?.kind === 'shot' && mark.act.shot === 'jump' && !mark.act.released
    if (markShooting && !a.jumped && flat(mark.pos, a.pos) < CONTEST_RANGE) {
      a.jumped = true
      a.act = { kind: 'contest' }
      a.clip = null
      setClip(a, 'Block', 1, CONTEST_FROM)
      return
    }
    if (!markShooting) a.jumped = false
    if (holder === mark) {
      // 盯持球的人：預判位置、貼身滑步；貼夠近就伸手抄球（只有對手抄玩家）
      a.seenBefore.copy(a.seen)
      a.seen.lerp(mark.pos, Math.min(1, delta / L.reaction))
      const speed = a.seen.distanceTo(a.seenBefore) / delta
      lead.copy(a.seen).addScaledVector(a.seenBefore.sub(a.seen), -LEAD / delta)
      guardSpot(lead, GUARD_GAP + 0.15 * speed)
      if (a.team === 'foe' && isCtrl(mark) && tryReach(a, delta, state)) return
    } else {
      // 協防：站在盯的人和籃框之間，往球的方向偏一點
      a.seen.copy(mark.pos)
      target.set(mark.pos.x + (rim.x - mark.pos.x) * HELP_SAG, 0, mark.pos.z + (rim.z - mark.pos.z) * HELP_SAG)
      if (ballPos) {
        target.x += (ballPos.x - target.x) * HELP_BALL
        target.z += (ballPos.z - target.z) * HELP_BALL
      }
    }
    holdLine()
    const far = flat(target, a.pos) > (a.running ? 0.6 : RECOVER_FROM)
    a.running = far
    if (far) runTo(a, delta)
    else slideTo(a, mark.pos, delta)
  }

  // 對手伸手抄玩家的球（先播 Steal 動作，第 7 格才判定是否抄到）
  function tryReach(a, delta, state) {
    a.stealWait -= delta
    if (F.lesson) return false // 教學：對手不抄玩家的球
    if (!state.hasBall || state.shooting || state.bursting || a.stealWait > 0 || flat(a.pos, ctrl.pos) > FOE_STEAL_RANGE) return false
    a.stealWait = FOE_STEAL_EVERY
    face(a, ctrl.pos, 1)
    a.act = { kind: 'reach', time: 0, checked: false }
    a.clip = null
    setClip(a, 'Steal', 1, 0)
    return true
  }

  // ---------- 搶籃板 ----------
  // 球在場上：每隊離球最近的 AI 去搶（對手等 L.reboundWait 秒、隊友等 MATE_REBOUND_WAIT 秒），其他人回位置
  function rebound(delta, state) {
    const ball = state.ball
    looseFor = ball.judged ? looseFor + delta : 0
    // 教學：AI 不搶籃板（留給玩家），太久沒人撿就重新開球
    if (coach?.leaveBall && looseFor > COACH_LOOSE) {
      controls.takeBall()
      deadBall(coach.offense ?? offense, null, 0)
      return
    }
    for (const t of ['you', 'foe']) {
      const chaser = coach?.leaveBall ? null : nearest(team(t).filter((a) => !isCtrl(a) && !a.act), ball.position)
      for (const a of team(t)) {
        if (isCtrl(a) || a.act) continue
        if (a !== chaser) {
          if (a.team === offense) offBall(a, delta, ball.position)
          else defend(a, delta, state)
          continue
        }
        const waitFor = t === 'foe' ? L.reboundWait : MATE_REBOUND_WAIT
        target.set(ball.position.x + ball.velocity.x * 0.3, 0, ball.position.z + ball.velocity.z * 0.3)
        const d = flat(ball.position, a.pos)
        if (looseFor > waitFor && d > 0.4) runTo(a, delta)
        else {
          face(a, ball.position, delta)
          setClip(a, 'Defense')
        }
        if (looseFor > waitFor && !state.shooting && ball.judged && ball.position.y < PICKUP_HEIGHT && d < PICKUP_RADIUS) {
          pickUp(a)
          return
        }
      }
    }
  }

  // 進攻籃板後的進攻時間：半場重新算。全場照 FIBA：球碰過籃框是 F.shortClock 秒；沒碰到（麵包球、被蓋、只打到籃板）不重算，
  // 接著出手時剩的秒數走（投籃出手到有人拿到球之間進攻時間是停住的）
  function reboundClock() {
    if (!F.full) return CLOCK
    return rimHit ? F.shortClock : shotClock
  }

  // AI 撿到場上的球
  function pickUp(a) {
    controls.takeBall()
    if (missed) stats[a.team].rebounds++
    missed = false
    if (a.team !== offense) {
      takeOver(a, a.team === 'you' ? '隊友搶到籃板！' : '對手搶到籃板！')
      return
    }
    // 進攻籃板：繼續進攻
    holder = a
    a.spot.copy(a.pos)
    shotClock = reboundClock()
    looseFor = 0
    if (a === ctrl || (!playerLock && a.team === 'you')) control(a, true)
    else {
      a.think = 0.3
      a.clock = 0
      setClip(a, 'Dribble')
    }
  }

  // ---------- 每一格 ----------
  function update(delta, paused) {
    isPaused = paused
    if (!ctrl || paused || delta <= 0) return
    delta = Math.min(delta, 0.1)
    if (playerLock && !controls.busy() && ctrl.index !== 0) setPlayerLock(true)
    time += delta
    if (laterMessage) {
      onMessage(laterMessage)
      laterMessage = null
    }
    for (const a of agents) a.fire(a.streak >= FIRE_STREAK, time)
    if (F.full) {
      panCamera(delta)
      // 這一節時間到了：等空中的球判定完、罰球罰完才結束
      const flying = controls.state().ball
      if (periodOver && phase !== 'over' && phase !== 'freeThrow' && !nextFT && !(flying && !flying.judged)) endPeriod()
    }
    if (phase === 'dead') {
      wait -= delta
      if (wait <= 0) {
        if (!F.full) begin(next)
        else if (nextFT) {
          const { shooter, count } = nextFT
          nextFT = null
          startFreeThrows(shooter, count)
        } else if (nextSpot) startInbound(next, nextSpot)
        else beginFull(next)
      }
      return
    }
    if (phase === 'inbound') {
      updateInbound(delta, controls.state())
      return
    }
    if (phase === 'jump') {
      updateJump(delta, controls.state())
      return
    }
    if (phase === 'freeThrow') {
      updateFreeThrow(delta)
      return
    }
    if (phase !== 'play') return
    const state = controls.state()
    if (state.ball) rimHit = state.ball.touchedRim // 撿起來之後就看不到了，先記著

    // 玩家操控的人撿到球、或在投籃
    if (state.hasBall && holder !== ctrl && !pass) {
      if (missed) onLesson('rebound')
      if (missed) stats[ctrl.team].rebounds++
      missed = false
      if (offense !== ctrl.team) takeOver(ctrl, '搶到籃板！')
      else {
        holder = ctrl
        shotClock = reboundClock()
      }
    }
    if (holder === ctrl && state.shooting && state.ball) holder = null // 玩家投出去了
    if (holder === ctrl && !state.hasBall && !pass) holder = null

    if (pass) updatePass(delta)
    if (F.full && !periodOver) {
      gameClock = Math.max(0, gameClock - delta)
      if (gameClock <= 0) {
        periodOver = true
        onSound('buzzer')
      }
    }
    runShotClock(delta, state)
    if (phase !== 'play') return
    if (needClear && holder && beyondArc(holder.pos, rim)) {
      needClear = false
      report()
    }
    if (holder === ctrl && !state.shooting && outside(ctrl.pos)) {
      onSound('whistle')
      deadBall(other(ctrl.team), coach?.offense ? '踩出界了' : '踩出界了，換對手進攻', NEXT_DELAY, F.full ? throwInSpot(ctrl.pos) : null)
      return
    }
    if (F.full && checkBackcourt(delta)) return

    // AI
    for (const a of agents) {
      if (isCtrl(a)) continue
      if (a.act?.kind === 'shot') updateShot(a, delta, state)
      else if (a.act?.kind === 'pass') {
        a.act.time += delta
        if (a.act.time >= PASS_FROM + PASS_LENGTH) a.act = null
      } else if (a.act?.kind === 'contest') {
        if (a.actor.actionTime() >= CONTEST_TO) a.act = null
      } else if (a.act?.kind === 'catch') {
        a.act.time += delta
        if (a.act.time >= CATCH_END) a.act = null
      } else if (a.act?.kind === 'reach') {
        a.act.time += delta
        if (!a.act.checked && a.act.time >= FOE_STEAL_HIT) {
          a.act.checked = true
          if (state.hasBall && !state.shooting && !state.bursting && flat(a.pos, ctrl.pos) < FOE_STEAL_RANGE && Math.random() < L.foeSteal) {
            controls.loseBall()
            controls.impact('steal', ctrl.pos.clone().setY(0.95))
            stats.foe.steals++
            onSound('steal')
            takeOver(a, '被抄截了！')
            break
          }
          onSound('whiff')
          // 沒抄到：全場有機率打到手（打手犯規）
          if (F.full && state.hasBall && !state.shooting && flat(a.pos, ctrl.pos) < FOE_STEAL_RANGE && Math.random() < L.reachFoul) {
            reachFoul(a, ctrl)
            break
          }
        }
        if (a.act.time >= FOE_STEAL_DURATION) a.act = null
      }
    }
    if (phase !== 'play') return
    if (callTimer > 0) {
      callTimer = Math.max(0, callTimer - delta)
      if (holder && holder !== ctrl && holder.team === ctrl.team && !holder.act && !pass && !backPass(holder, ctrl)) {
        callTimer = 0
        startPass(holder, ctrl)
      }
    }
    if (state.ball && !holder && !pass) rebound(delta, state)
    else {
      const ballPos = ballSpot(state) ?? ctrl.pos
      for (const a of agents) {
        if (isCtrl(a) || a.act) continue
        if (pass && (a === pass.to || a === pass.intercept)) {
          face(a, pass.from.pos, delta)
          setClip(a, a.team === offense ? 'Idle' : 'Defense')
        } else if (a === holder) dribble(a, delta)
        else if (a.team === offense) offBall(a, delta, ballPos)
        else defend(a, delta, state)
      }
    }
    if (phase !== 'play') return
    separate()
    switchOnDefense(state)
    showBalls()
  }

  // AI 手上的球（持球、投籃和傳球出手前、拿好球等著發球）和運球聲
  function showBalls() {
    for (const a of agents) {
      if (isCtrl(a)) continue
      const shooting = a.act?.kind === 'shot' && !a.act.released
      const passing = pass && !pass.released && pass.from === a
      const inbounding = phase === 'inbound' && inbound.ready && !pass && a === inbound.passer
      a.actor.ball.visible = Boolean(a === holder || shooting || passing || inbounding)
      const low = a === holder && a.actor.ball.getWorldPosition(ballWorld).y < 0.18
      if (low && !a.dribbleLow) onSound('bounce', 0.6)
      a.dribbleLow = low
    }
  }

  // 防守時操控離球最近的人（只操作自己時不自動換人；玩家做動作到一半時不換）
  function switchOnDefense(state) {
    if (playerLock || offense === ctrl.team || controls.busy()) return
    const ballPos = ballSpot(state)
    if (!ballPos) return
    const best = nearest(team(ctrl.team), ballPos)
    if (best === ctrl || flat(best.pos, ballPos) >= flat(ctrl.pos, ballPos) - SWITCH_MARGIN) return
    control(best, false)
    // 換盯人：原本盯持球的那位改去盯玩家原本盯的人，免得兩個人包夾持球的人、放空另一個
    const ballMan = holder ?? pass?.to
    const guard = ballMan && team(ctrl.team).find((a) => a !== ctrl && a.mark === ballMan)
    if (guard) [guard.mark, ctrl.mark] = [ctrl.mark, guard.mark]
  }

  // 全場的鏡頭：在球後方、朝現在進攻的籃框（↑ 固定是往那個籃框）。注視點跟著球前後移動、左右跟一部分（CAMERA_SIDE），
  // 球權換邊時整個轉 180 度（鏡頭的距離、俯角不變，見 practice.js 的 updateCamera）。snap：直接到位（每節開始）
  function panCamera(delta, snap = false) {
    const cam = F.camera
    const ease = (t) => (snap ? 1 : Math.min(1, delta / t))
    const goal = dir() > 0 ? 0 : Math.PI
    cam.yaw += wrapAngle(goal - cam.yaw) * ease(CAMERA_TURN)
    const spot = phase === 'over' ? null : ballSpot(controls.state())
    if (spot) {
      // 只操作一人且沒持球時，玩家落在球後面（鏡頭那側）的話鏡頭往後拉一些，免得玩家跑出畫面；
      // 玩家在球前面時本來就拍得到，不往前拉（往前拉的話球、發球的人會跑出畫面下緣）
      const ballLocal = (spot.z - rim.z) * dir()
      const behind = playerLock && holder !== ctrl ? Math.max(0, (ctrl.pos.z - rim.z) * dir() - ballLocal) : 0
      const local = Math.max(CAMERA_LOOK, ballLocal + behind * 0.4 - CAMERA_LEAD)
      cam.target.z += (rim.z + dir() * local - cam.target.z) * ease(CAMERA_PAN)
      const x = THREE.MathUtils.clamp(spot.x * CAMERA_SIDE, -CAMERA_SIDE_MAX, CAMERA_SIDE_MAX)
      cam.target.x += (x - cam.target.x) * ease(CAMERA_PAN)
    }
    hideBlocking()
  }

  // 擋住鏡頭的先不畫：鏡頭在籃架前方 CAMERA_HIDE m 內（或跑到它後面）時的那個籃架、鏡頭跑到圍欄外時的那一段圍欄
  function hideBlocking() {
    const cam = stage.camera.position
    hoopParts.forEach((parts, i) => {
      const hidden = (cam.z - HOOP_Z[i]) * HOOP_DIR[i] < CAMERA_HIDE
      for (const o of parts) o.visible = !hidden
    })
    for (const part of fenceParts) {
      const { axis, at, out } = part.userData.fence
      part.visible = (cam[axis] - at) * out < -FENCE_CLEAR
    }
  }

  // ---------- 全場：跳球 ----------
  // 第 1 節開場：兩隊 0 號在中圈跳球（玩家的角色一定是我隊 0 號），其他人站在圈外
  function beginJump() {
    newPossession('you') // 跳球前先照我隊的方向擺鏡頭；撥到球才決定誰進攻
    phase = 'jump'
    frontcourt = false
    backTime = 0
    for (const t of ['you', 'foe']) {
      const s = Math.sign(HOOP_Z[hoopOf(t)] - FULL_CENTER_Z) // 這隊進攻的方向（z 的正負）
      const [jumper, ...rest] = team(t)
      jumper.pos.set(0, 0, FULL_CENTER_Z - s * JUMP_GAP)
      rest.forEach((a, i) => a.pos.set(-s * JUMP_SPOTS[i][0], 0, FULL_CENTER_Z + s * JUMP_SPOTS[i][1]))
    }
    const [mine, theirs] = [team('you')[0], team('foe')[0]]
    for (const a of agents) {
      a.act = null
      a.clip = null
      a.stun = 0
      a.jumped = false
      a.actor.ball.visible = false
      const facing = a === mine ? theirs.pos : a === theirs ? mine.pos : new THREE.Vector3(0, 0, FULL_CENTER_Z)
      a.actor.root.rotation.y = Math.atan2(facing.x - a.pos.x, facing.z - a.pos.z)
      a.spot.copy(a.pos)
      if (!isCtrl(a)) setClip(a, a === theirs ? 'Defense' : 'Idle', 1, 0, 0)
    }
    control(mine, false)
    controls.reset({ ball: false, position: mine.pos.clone() })
    face(mine, theirs.pos, 1)
    const aiErr = gauss() * JUMP_AI_ERROR[levelName]
    jump = { time: 0, tipped: false, playerAir: null, wasAir: false, aiAt: JUMP_TIP - JUMP_PRESS + aiErr, aiErr: Math.abs(aiErr), aiJumped: false, told: false }
    passBall.visible = false
    panCamera(0, true)
    report()
  }

  // 跳球中（每一格）：拋球、記下玩家起跳的時刻、對手起跳，到撥球那一刻比誰的時機準
  function updateJump(delta, state) {
    const j = jump
    if (!j.told) {
      j.told = true
      onMessage('跳球！球往下掉時按空白鍵起跳')
    }
    j.time += delta
    const t = j.time - JUMP_WAIT // 拋球後幾秒（負的是還沒拋）
    if (state.jumping && !j.wasAir) j.playerAir = t
    j.wasAir = state.jumping
    const theirs = team('foe')[0]
    if (!j.aiJumped && t >= j.aiAt) {
      j.aiJumped = true
      setClip(theirs, 'Block', 1, 2 / 24, 0.05)
    }
    if (j.tipped) {
      if (pass) updatePass(delta)
      return
    }
    if (t < 0) return
    passBall.visible = true
    passBall.position.set(0, JUMP_TOSS_FROM + GRAVITY * JUMP_PEAK_TIME * t - (GRAVITY / 2) * t * t, FULL_CENTER_Z)
    if (t >= JUMP_TIP) tipBall()
  }

  // 撥球：時機誤差小的那隊把球撥給自己的 1 號，那隊開始進攻；之後各節照交替球權
  function tipBall() {
    const j = jump
    j.tipped = true
    const playerErr = j.playerAir === null ? Infinity : Math.abs(j.playerAir + JUMP_REACH - JUMP_TIP)
    const winner = playerErr <= JUMP_MISS && playerErr <= j.aiErr ? 'you' : 'foe'
    tip = winner
    newPossession(winner)
    frontcourt = false
    backTime = 0
    const from = team(winner)[0]
    const to = team(winner)[1]
    const start = new THREE.Vector3(0, JUMP_TIP_HEIGHT, FULL_CENTER_Z)
    const end = to.pos.clone().setY(1.15)
    const spinAxis = new THREE.Vector3(end.x - start.x, 0, end.z - start.z).normalize().cross(UP)
    pass = { from, to, t: 0, delay: 0, released: true, start, end, spinAxis, duration: Math.max(0.2, start.distanceTo(end) / PASS_SPEED) }
    passBall.position.copy(start)
    onSound('catch')
    const late = j.playerAir !== null && playerErr > JUMP_MISS ? '（時機差太多）' : j.playerAir === null ? '（沒有起跳）' : ''
    onMessage(winner === 'you' ? '跳球贏了！我隊先進攻' : `跳球輸了，對手先進攻${late}`)
    panCamera(0, true)
    report()
  }

  // ---------- 全場：喊暫停 ----------
  // 記連續得分（投籃、罰球都算；對方得分就歸零），我隊連得 RUN_TIMEOUT 分時對手喊暫停
  function addRun(t, points) {
    run[t] += points
    run[other(t)] = 0
    if (t === 'you' && run.you >= RUN_TIMEOUT) callTimeout('foe')
  }

  // 第 4 節（含延長賽）最後 LATE_SECONDS 秒
  const lateGame = () => quarter >= F.quarters && gameClock <= LATE_SECONDS
  // t 這隊 p 這個發球點在不在自己的後場
  const inOwnBack = (t, p) => (FULL_CENTER_Z - p.z) * HOOP_DIR[hoopOf(t)] <= 0
  // t 這隊的前場發球線（離前場底線 THROW_IN_LINE m 的邊線外；side 是哪一側的邊線）
  function throwInLine(t, side) {
    const h = hoopOf(t)
    const baseline = HOOP_Z[h] - HOOP_DIR[h] * COURT.BASKET_TO_BASELINE
    return new THREE.Vector3((side || -1) * (COURT.HALF_WIDTH + INBOUND_OUT), 0, baseline + HOOP_DIR[h] * THROW_IN_LINE)
  }

  function callTimeout(t) {
    const say = (m) => (t === 'you' ? onMessage(m) : null)
    // 這一節時間到了（等空中的球判定、或已經在節間）就不能喊，免得次數被扣了卻沒有暫停
    if (!F.full || periodOver || phase === 'over' || phase === 'jump' || phase === 'freeThrow') return say('現在不能喊暫停'), false
    if (timeouts[t] <= 0) return say('暫停次數用完了'), false
    if (quarter === F.quarters && lateGame() && lateUsed[t] >= TIMEOUTS.late) return say(`第 ${F.quarters} 節最後 2 分鐘最多喊 ${TIMEOUTS.late} 次暫停`), false
    const state = controls.state()
    const live = phase === 'play' || (phase === 'inbound' && !pass)
    if (phase === 'play' && (!holder || holder.team !== t || holder.act || pass || (isCtrl(holder) && state.shooting))) {
      return say('要在死球或我隊持球時才能喊暫停'), false
    }
    if (phase === 'inbound' && (pass || offense !== t)) return say('要在死球或我隊持球時才能喊暫停'), false
    timeouts[t]--
    if (quarter === F.quarters && lateGame()) lateUsed[t]++
    run.you = run.foe = 0
    controls.rest()
    onSound('whistle')
    onMoment('timeout')
    const message = `${teamName(t)}喊暫停（還剩 ${timeouts[t]} 次）`
    if (live) {
      // 同一隊在最近的線外繼續發球，進攻時間照喊暫停時的
      const at = phase === 'inbound' ? inbound.spot.clone() : throwInSpot(ballSpot(state) ?? holder.pos)
      if (holder === ctrl) controls.loseBall()
      deadBall(offense, message, TIMEOUT_SECONDS, at, { clock: shotClock, back: frontcourt ? null : backTime })
    } else {
      wait += TIMEOUT_SECONDS
      laterMessage = message // 進球後對手喊的暫停：下一格才顯示，免得被投籃結果的訊息蓋掉
    }
    // 第 4 節、延長賽最後 2 分鐘：喊暫停的隊要在後場發球的話，改在前場發球線發（進攻時間剩 14 秒以上的改成 14）
    if (lateGame() && next === t && nextSpot && !nextFT && inOwnBack(t, nextSpot)) {
      nextSpot = throwInLine(t, Math.sign(nextSpot.x))
      if (nextClock !== null) nextClock = Math.min(nextClock, F.shortClock)
    }
    report()
    return true
  }

  // 全場：一節結束。打完規定的節數、分數不同就結束比賽；不然進下一節（平手是延長賽），兩隊輪流先進攻
  function endPeriod() {
    periodOver = false
    if (quarter >= F.quarters && score.you !== score.foe) {
      const t = score.you > score.foe ? 'you' : 'foe'
      phase = 'over'
      holder = null
      pass = null
      passBall.visible = false
      controls.takeBall()
      for (const a of agents) {
        const emote = a.team === t ? 'Celebrate' : 'Frustrated'
        if (isCtrl(a)) controls.playEmote(emote)
        else {
          a.act = null
          setClip(a, emote)
        }
      }
      onSound(t === 'you' ? 'win' : 'lose')
      onEnd(t, stats, { replay: false })
      return
    }
    quarter++
    gameClock = quarter > F.quarters ? F.overtimeSeconds : F.quarterSeconds
    if (quarter <= F.quarters) teamFouls.you = teamFouls.foe = 0 // 團隊犯規每節重算，延長賽接著算第 4 節的
    tip = other(tip)
    // 下半場：兩隊換邊、暫停次數重給；延長賽每節 1 次（方向同下半場）
    const half = quarter === Math.floor(F.quarters / 2) + 1
    if (half) swapped = true
    if (half || quarter > F.quarters) {
      for (const t of ['you', 'foe']) {
        timeouts[t] = quarter > F.quarters ? TIMEOUTS.overtime : TIMEOUTS.second
        lateUsed[t] = 0
      }
    }
    controls.takeBall()
    const message = quarter > F.quarters ? '平手，進入延長賽' : half ? '上半場結束，下半場兩隊換邊' : `第 ${quarter - 1} 節結束`
    deadBall(tip, message, PERIOD_DELAY)
    report()
    if (half) onHalftime({ score: { ...score }, stats: JSON.parse(JSON.stringify(stats)) })
  }

  // 進攻時間：進攻方拿著球（或傳球中）時倒數，剩 3 秒起每秒滴答，歸零換球權
  function runShotClock(delta, state) {
    if (F.lesson) return // 教學沒有進攻時間
    const live = (holder && holder.team === offense && !(isCtrl(holder) && state.shooting) && holder.act?.kind !== 'shot') || pass
    if (!live) return
    shotClock -= delta
    const left = Math.ceil(shotClock)
    if (left <= 3 && left >= 1 && left !== ticked) {
      ticked = left
      onSound('tick')
    }
    if (shotClock <= 0) {
      shotClock = 0
      onSound('buzzer')
      const at = ballSpot(state)
      const message = offense === 'you' ? '進攻超時，換對手進攻' : '對手進攻超時，換你進攻'
      deadBall(other(offense), message, NEXT_DELAY, F.full && at ? throwInSpot(at) : null)
    }
  }

  // 每投一球的結果（practice.js 的 onResult；by 是出手者的 id）。回傳這球得幾分
  function result({ made, spot, by }) {
    const shooter = byId(by)
    if (phase === 'freeThrow') return ft && shooter === ft.shooter ? freeThrowResult(made) : 0
    if (phase !== 'play' || !shooter) return 0
    const t = shooter.team
    // 投籃犯規（全場）：沒進的話不算出手、罰 2 球（三分球 3 球）；進了照算分、加罰 1 球
    const fouled = pendingFoul?.shooter === shooter ? pendingFoul : null
    pendingFoul = null
    if (!made) {
      missed = true
      if (fouled) deadBall(t, null, NEXT_DELAY, null, { freeThrows: { shooter, count: fouled.count } })
      else stats[t].shots++
      return 0
    }
    stats[t].shots++
    const points = POINTS[beyondArc(spot, rim) ? 1 : 0]
    score[t] += points
    stats[t].makes++
    if (points === POINTS[1]) stats[t].twos++
    shooter.streak++
    for (const a of team(other(t))) a.streak = 0
    if (shooter.streak === FIRE_STREAK) {
      onSound('fire')
      onMoment('fire')
    }
    onSound(t === 'you' ? 'cheer' : 'groan')
    report()
    // 得分的那隊慶祝、另一隊沮喪
    for (const a of agents) {
      const emote = a.team === t ? 'Celebrate' : 'Frustrated'
      if (isCtrl(a)) controls.playEmote(emote)
      else {
        a.act = null
        setClip(a, emote)
      }
    }
    if (!F.full && !F.lesson && score[t] >= WIN_SCORE) {
      phase = 'over'
      holder = null
      onSound('buzzer')
      onSound(t === 'you' ? 'win' : 'lose')
      onEnd(t, stats)
    } else if (fouled) deadBall(t, null, NEXT_DELAY, null, { freeThrows: { shooter, count: 1 } })
    else if (F.full) deadBall(other(t), null, FULL_SCORE_DELAY, baselineSpot(hoopOf(t)))
    else deadBall(other(t), null, SCORE_DELAY)
    if (F.full) addRun(t, points)
    return points
  }

  function restart() {
    for (const t of ['you', 'foe']) {
      score[t] = 0
      stats[t] = newStats()
    }
    for (const a of agents) a.streak = 0
    teamFouls.you = teamFouls.foe = 0
    quarter = 1
    gameClock = F.quarterSeconds ?? 0
    periodOver = false
    tip = 'you'
    swapped = false
    for (const t of ['you', 'foe']) {
      timeouts[t] = TIMEOUTS.first
      lateUsed[t] = run[t] = 0
    }
    controls.rest()
    if (F.full) beginJump()
    else begin('you')
  }

  function setLevel(name) {
    levelName = LEVELS[name] ? name : 'normal'
    L = { ...(LEVELS[name] ?? LEVELS.normal), ...(TEAM_LEVELS[name] ?? TEAM_LEVELS.normal) }
  }

  // ---------- 重播 ----------
  // 記下所有人的位置、方向、動作、手上的球，和傳球中的球；x、z 是對手最後出手的人（重播鏡頭用）
  function snapshot() {
    const focus = lastFoeShooter ?? holder ?? agents[TEAM_SIZE]
    return {
      x: focus.pos.x,
      z: focus.pos.z,
      actors: agents.map((a) => ({
        x: a.pos.x,
        z: a.pos.z,
        turn: a.actor.root.rotation.y,
        clip: a.actor.clip,
        time: a.actor.actionTime(),
        ball: a.actor.ball.visible,
      })),
      pass: passBall.visible ? passBall.position.clone() : null,
      passSpin: passBall.visible ? passBall.quaternion.clone() : null,
    }
  }

  function restore(a, b = a, k = 0, resume = false) {
    agents.forEach((agent, i) => {
      const s = a.actors[i]
      const e = b.actors[i]
      const same = e.clip === s.clip && e.time >= s.time
      agent.pos.set(s.x + (e.x - s.x) * k, 0, s.z + (e.z - s.z) * k)
      agent.actor.root.rotation.y = s.turn + wrapAngle(e.turn - s.turn) * k
      if (s.clip) agent.actor.play(s.clip, 0, resume ? 1 : 0, same ? s.time + (e.time - s.time) * k : s.time)
      agent.actor.ball.visible = s.ball
      if (resume) agent.clip = s.clip
    })
    passBall.visible = Boolean(a.pass)
    if (a.pass) passBall.position.copy(a.pass).lerp(b.pass ?? a.pass, k)
    if (a.passSpin) passBall.quaternion.copy(a.passSpin).slerp(b.passSpin ?? a.passSpin, k)
  }

  // ---------- 給 practice.js 的規則 ----------
  const opponents = () => team(other(ctrl.team))
  const rules = {
    collide(position) {
      for (const a of agents) {
        if (isCtrl(a)) continue
        to.set(position.x - a.pos.x, 0, position.z - a.pos.z)
        const d = to.length()
        if (d >= BODY_GAP || d < 1e-6) continue
        if (charging(a)) return // 突破撞到站定的防守者：進攻犯規
        position.addScaledVector(to, (BODY_GAP - d) / d)
      }
    },
    laneOpen: () => laneClear(ctrl.pos, opponents(), LANE_HALF_WIDTH),
    dunkOpen: () => Math.min(...opponents().map((a) => flat(a.pos, ctrl.pos))) > DUNK_CLEAR,
    contest: (from) => Math.max(...opponents().map((a) => contestBy(a.pos, from, a.act?.kind === 'contest'))),
    onBurst() {
      for (const a of opponents()) if (flat(a.pos, ctrl.pos) < BURST_RANGE && a.mark === ctrl) a.stun = BURST_STUN
    },
    // 玩家伸手抄球：對手持球的人在範圍內才有機會（第 7 格才判定）
    steal() {
      if (phase !== 'play' || !holder || holder.team === ctrl.team || holder.act) return false
      if (flat(ctrl.pos, holder.pos) > STEAL_RANGE) return false
      if (Math.random() > L.stealChance) {
        // 沒抄到：全場有機率打到手（打手犯規）
        if (F.full && Math.random() < REACH_FOUL) reachFoul(ctrl, holder)
        return false
      }
      const pos = holder.pos.clone().setY(0.95)
      onLesson('steal')
      stats[ctrl.team].steals++
      takeOver(ctrl, '抄截成功！')
      return { pos }
    },
    onBlock() {
      onLesson('block')
      stats[ctrl.team].blocks++
      if (lastFoeShooter) lastFoeShooter.stun = 0.6
      onMessage('火鍋！')
      onMoment('block')
    },
    defending: () => offense !== ctrl.team,
    // 防守時面向持球的人（界外發球時面向發球的人）
    faceTarget() {
      if (offense === ctrl.team) return null
      return (holder ?? (phase === 'inbound' ? inbound.passer : null))?.pos ?? null
    },
    guardSpot() {
      if (offense === ctrl.team || (phase !== 'play' && phase !== 'inbound')) return null
      const mark = holder && holder.team !== ctrl.team ? holder : ctrl.mark
      return assist.copy(guardSpot(mark.pos, GUARD_GAP))
    },
    canShoot: () => !(offense === ctrl.team && needClear),
    onDenied() {
      if (performance.now() - denied < 1500) return
      denied = performance.now()
      onMessage('先把球帶出三分線')
    },
    bounds: true,
    // 玩家出手的那一刻（跳投、上籃、灌籃）：全場判投籃犯規
    onRelease({ kind, spot }) {
      if (phase !== 'play') return
      const fouler = shootingFouler(ctrl, Boolean(DRIVES[kind]), false)
      if (fouler) callShootingFoul(ctrl, fouler, spot)
    },
    // 被吹投籃犯規的那一球不能再空中補蓋
    canBlock: () => !pendingFoul,
    // 跳球時站在原地（只能按空白鍵起跳）
    get anchored() {
      return phase === 'jump'
    },
    // 球出界（at 是出界的位置）。被犯規的那一球不算出界，判定完去罰球
    onBallOut(by, at) {
      if (phase !== 'play' || pendingFoul) return
      const shooter = byId(by)
      onSound('whistle')
      controls.takeBall()
      const t = other(shooter?.team ?? offense)
      const message = coach?.offense ? '球出界' : t === 'foe' ? '球出界，換對手進攻' : '球出界，換你進攻'
      deadBall(t, message, NEXT_DELAY, F.full && at ? throwInSpot(at) : null)
    },
    stamina: true,
    fullCourt: Boolean(F.full),
    externalFire: true,
    accuracy: (id) => ((byId(id)?.streak ?? 0) >= FIRE_STREAK ? FIRE_ERROR : 1),
    onFire: (id) => (byId(id)?.streak ?? 0) >= FIRE_STREAK,
    zoneScale: () => (ctrl.streak >= FIRE_STREAK ? FIRE_ZONE : 1),
    side(id) {
      const shooter = byId(id)
      if (!shooter || shooter.team !== 'you') return 'foe'
      return isCtrl(shooter) ? 'you' : 'mate'
    },
    // 按 F 傳球：傳給方向鍵指的那位隊友（沒按方向鍵就傳給最有空檔的）
    pass(direction) {
      if (phase !== 'play' || holder !== ctrl || pass) return false
      const mates = team(ctrl.team).filter((a) => !isCtrl(a))
      let receiver = null
      if (direction) {
        let best = 0.3
        for (const m of mates) {
          to.set(m.pos.x - ctrl.pos.x, 0, m.pos.z - ctrl.pos.z).normalize()
          const cos = to.dot(direction)
          if (cos > best) {
            best = cos
            receiver = m
          }
        }
      }
      // 沒按方向鍵：先挑不會回場違例的
      if (!receiver) {
        receiver = mates
          .map((m) => ({ m, space: Math.min(...opponents().map((d) => flat(d.pos, m.pos))), back: backPass(ctrl, m) }))
          .sort((x, y) => x.back - y.back || y.space - x.space)[0].m
      }
      startPass(ctrl, receiver)
      ctrl.actor.root.rotation.y = Math.atan2(receiver.pos.x - ctrl.pos.x, receiver.pos.z - ctrl.pos.z)
      return true
    },
    // 按 F 要球：沒持球且我方進攻時跟隊友要球（隊友空檔沒做動作就馬上傳，不然先記著等接球或空檔）；
    // 界外發球還沒傳出去時，改成傳給玩家。全場球過了半場、玩家還在後場時，隊友等玩家過半場才傳（不回場違例）
    callForPass() {
      if (isPaused || offense !== ctrl.team || holder === ctrl) return false
      if (phase === 'inbound' && !pass) {
        inbound.receiver = ctrl
        return true
      }
      if (phase !== 'play' && phase !== 'inbound') return false
      if (pass) {
        if (pass.to !== ctrl) callTimer = 1.5
        return pass.to !== ctrl
      }
      if (!holder) return false
      if (!holder.act && !backPass(holder, ctrl)) {
        callTimer = 0
        startPass(holder, ctrl)
        return true
      }
      callTimer = 1.5
      return true
    },
    fixedCamera: F.camera ?? FIXED_CAMERA,
  }

  return {
    start,
    update,
    result,
    restart,
    setLevel,
    setPlayerLock,
    snapshot,
    restore,
    rules,
    shotClock: () => shotClock,
    // 教學：換這一步的 AI 設定（見 coach）；要換進攻的隊就重新開球
    setCoach(next) {
      coach = next
      if (coach?.offense && phase !== 'over' && (offense !== coach.offense || phase === 'dead')) deadBall(coach.offense, null, COACH_SERVE)
    },
    // 重播前把全場鏡頭靠近時藏起來的籃架、圍欄都顯示出來
    revealAll() {
      for (const part of [...hoopParts.flat(), ...fenceParts]) part.visible = true
    },
    // 全場：喊暫停（t 是 'you' 或 'foe'）；不能喊時顯示原因、回傳 false
    timeout: (t = 'you') => callTimeout(t),
    // 教學：對手持球的人在哪（跟防那一步量距離用；不是對手持球就是 null）
    foeHolder: () => (holder && holder.team !== ctrl.team ? holder.pos : null),
    // 全場：這一節還剩幾秒
    gameClock: () => gameClock,
  }
}
