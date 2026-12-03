// 教學模式：一步一步教操作，分兩課——
//   基本操作（basic）：練習模式的半場，移動 → 突破 → 跳投 → 投進 → 上籃 → 灌籃；
//   團隊攻防（team）：team.js 的 2 對 2（FORMATS.teamTutorial），傳球 → 要球 → 跟防 → 抄球 → 搶籃板與封蓋。
// 每一步有標題、說明、要做幾次（count）；做到了打勾、停一下（DONE_PAUSE）再進下一步，全部做完顯示完成畫面。
// 畫面（說明卡、完成畫面）在 PracticeView.vue；這裡只管步驟、完成條件、移動那一步地上的標記，和團隊攻防每一步的 AI 設定（team.js 的 setCoach）。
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
const GUARD_NEAR = 2.2 // 跟防：離持球的對手多近（水平）才算貼住
const GUARD_MOVING = 0.5 // 跟防：持球的對手移動速度超過這個值（m/s）才算時間（站著不動不算跟住）
const MISS = 0.02 // 搶籃板那一步對手跳投的出手速度隨機多或少這個比例（打框彈出來，落在籃框 1～2 m 外）
// ==============================

// keys：說明卡上顯示的按鍵；coach：團隊攻防這一步的 AI 設定（team.js 的 setCoach）
const BASIC_STEPS = [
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
    text: '離籃框 8 公尺內，朝籃框跑的時候點一下空白鍵，會自動跑到籃下上籃；起跳時再按一下空白鍵對準力道條會更準。上籃進 1 球。',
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

const TEAM_STEPS = [
  {
    key: 'pass',
    title: '傳球',
    text: '按 F 把球傳給隊友（按著方向鍵可以選傳給哪個方向的隊友）。這一課對手不會抄球，放心傳。',
    keys: ['F'],
    count: 1,
    coach: { offense: 'you', hold: { you: true } },
  },
  {
    key: 'receive',
    title: '要球',
    text: '沒持球時按 F 跟隊友要球，接到就換你運球。球在你手上的話，先傳出去再要回來。',
    keys: ['F'],
    count: 1,
    coach: { offense: 'you', hold: { you: true } },
  },
  {
    key: 'guard',
    title: '跟防',
    text: '換對手進攻。按住 A、不按方向鍵，會自動滑步跟住持球的人；貼住他 3 秒（自己用方向鍵跟也可以）。',
    keys: ['A'],
    count: 3,
    coach: { offense: 'foe', hold: { foe: true } },
  },
  {
    key: 'steal',
    title: '抄球',
    text: '靠近持球的對手按 D 伸手抄球，抄到 1 次。太遠抄不到，沒抄到就再靠近一點試試。',
    keys: ['A', 'D'],
    count: 1,
    coach: { offense: 'foe', hold: { foe: true } },
  },
  {
    key: 'rebound',
    title: '搶籃板與封蓋',
    text: '對手會跳投。球沒進就跑過去撿，或按空白鍵跳起來搶；在投籃的人正前方跳起來還能蓋火鍋。搶到 1 次籃板或蓋到 1 次火鍋。',
    keys: ['空白鍵'],
    count: 1,
    coach: { offense: 'foe', shoot: 'foe', miss: MISS, leaveBall: true },
  },
]

export const LESSONS = { basic: BASIC_STEPS, team: TEAM_STEPS }

// lesson：'basic' 或 'team'。baseRules：練習模式的規則（鏡頭、體力）或 team.js 的 rules，教學模式沿用；
// 基本操作再加上「上籃那一步不灌籃」。match：團隊攻防的 team.js（用它的 setCoach、foeHolder）。
// onChange(view) 步驟或進度變了就呼叫：view 是 { lesson, index, total, title, text, keys, progress, count, done }，
// 全部做完是 { lesson, finished: true }，按了「繼續自由練習」之後是 null
export function createTutorial({ lesson = 'basic', match = null, baseRules = {}, onChange = () => {} } = {}) {
  const STEPS = LESSONS[lesson]
  let index = 0
  let progress = 0
  let passed = 0 // 完成這一步後還要停幾秒
  let finished = false
  let free = false // 教學做完、選了繼續自由練習
  let mark = null
  let clock = 0
  let guardTime = 0 // 跟防那一步貼住了幾秒
  const lastHolder = new THREE.Vector3() // 上一格持球對手的位置（算他有沒有在動）
  let hadHolder = false

  const step = () => STEPS[index]
  const rules =
    lesson === 'basic'
      ? {
          ...baseRules,
          // 練習場上沒有防守者，切入一定灌籃；上籃那一步改成上籃
          dunkOpen: () => free || finished || step().key !== 'layup',
        }
      : baseRules

  function view() {
    if (free) return null
    if (finished) return { lesson, finished: true, total: STEPS.length }
    const s = step()
    return { lesson, index, total: STEPS.length, title: s.title, text: s.text, keys: s.keys, progress, count: s.count, done: passed > 0 }
  }

  const notify = () => onChange(view())

  function begin(i) {
    index = i
    progress = 0
    passed = 0
    finished = i >= STEPS.length
    guardTime = 0
    match?.setCoach(finished ? null : (step().coach ?? null))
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
    if (lesson !== 'basic') return begin(0)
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
    else if (key === 'guard') {
      // 跟防：持球的對手在移動、玩家貼住他的時間（離開不歸零），每滿 1 秒進度加 1
      const holder = match?.foeHolder()
      const moving = holder && hadHolder && delta > 0 && Math.hypot(holder.x - lastHolder.x, holder.z - lastHolder.z) / delta > GUARD_MOVING
      hadHolder = Boolean(holder)
      if (holder) lastHolder.copy(holder)
      if (!moving || Math.hypot(state.position.x - holder.x, state.position.z - holder.z) > GUARD_NEAR) return
      guardTime += delta
      if (guardTime >= progress + 1) advance()
    }
  }

  return {
    rules,
    start,
    update,
    // 出手時的判定（practice.js 的 onShot）
    shot(grade, kind) {
      // 只算跳投（上籃、灌籃的第二下也會送判定，不算）
      if (!free && !finished && step().key === 'charge' && kind === 'jump' && (grade === 'perfect' || grade === 'good')) advance()
    },
    // 每球的結果（practice.js 的 onResult）
    result({ made, kind }) {
      if (free || finished || !made) return
      const key = step().key
      if ((key === 'score' && kind === 'jump') || (key === 'layup' && kind === 'Layup') || (key === 'dunk' && kind === 'Dunk')) advance()
    },
    // 團隊攻防：玩家做到的事（team.js 的 onLesson：pass 傳出去被接到、receive 接到隊友的傳球、steal 抄到、rebound 搶到籃板、block 火鍋）
    event(kind) {
      if (free || finished) return
      const key = step().key
      if (kind === key || (key === 'rebound' && kind === 'block')) advance()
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
      match?.setCoach(null)
      placeMark()
      notify()
    },
  }
}
