import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

/*
 * Интерактивная 3D-модель рабочего места кассира Tabys (three.js).
 *
 * Что умеет:
 *  1. При загрузке устройства «собираются» на стойке (анимация появления).
 *  2. Наведение мышкой подсвечивает устройство и показывает подсказку.
 *  3. Клик по устройству: камера плавно подлетает к нему, и устройство выполняет своё действие:
 *       моноблок  — переключает экран «Заказ» ↔ «Панель владельца»;
 *       принтер   — печатает чек;
 *       терминал  — принимает оплату картой (карта, звуковая волна, «Оплачено»);
 *       кассовый ящик — открывается и закрывается.
 *  4. Кнопка «Показать заказ» проигрывает весь путь заказа по шагам:
 *     заказ → чек → оплата → деньги в ящике → Tabys пересчитывает выручку и показывает потери.
 *  Анимации сделаны своим маленьким «движком» твинов (tween) без сторонних библиотек.
 */

const GREEN = '#1E6B52'
const GOLD = '#E0A526'

const ORDER = [
  ['Лагман', 2, 2200],
  ['Самса', 3, 400],
  ['Чай с молоком', 1, 600],
]
const ORDER_TOTAL = ORDER.reduce((s, [, q, p]) => s + q * p, 0) // 6 200 ₸
const BASE_REVENUE = 4240800

const fmt = (n) => Math.round(n).toLocaleString('ru-RU').replace(/,/g, ' ') + ' ₸'

// Описание устройств: подписи, подсказки и куда подлетает камера
export const DEVICES = {
  monitor: {
    short: 'Моноблок',
    name: 'Моноблок с Tabys',
    text: 'Касса и панель владельца в одном экране. Нажмите ещё раз — экран переключится между заказом и панелью.',
    target: [0, 0.75, -0.1],
    cam: [0.9, 1.45, 4.2],
  },
  printer: {
    short: 'Принтер',
    name: 'Принтер чеков',
    text: 'Печатает чек гостю и бегунок на кухню. Нажмите — напечатает чек текущего заказа.',
    target: [1.65, -0.5, 0.35],
    cam: [3.6, 0.8, 2.7],
  },
  terminal: {
    short: 'Терминал',
    name: 'Платёжный терминал',
    text: 'Карта, Kaspi QR и чаевые. Нажмите — пройдёт оплата картой.',
    target: [-1.65, -0.35, 0.45],
    cam: [-3.5, 0.7, 2.9],
  },
  drawer: {
    short: 'Ящик',
    name: 'Денежный ящик',
    text: 'Открывается автоматически после оплаты наличными. Нажмите — откроется или закроется.',
    target: [0, -0.7, 0.8],
    cam: [1.0, 0.6, 3.8],
  },
}
const OVERVIEW = { target: [0, 0.15, 0], cam: [3.5, 2.6, 4.5] }

// ---------- текстуры, которые рисуются на canvas и перерисовываются при смене состояния ----------

function canvasTexture(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  return { c, g: c.getContext('2d'), tex }
}

// экран моноблока: режим «заказ» или «панель владельца»
function drawScreen(g, s) {
  g.fillStyle = '#0f2e25'
  g.fillRect(0, 0, 1024, 640)
  g.fillStyle = GREEN
  g.fillRect(0, 0, 1024, 80)
  g.fillStyle = GOLD
  g.font = 'bold 44px Arial'
  g.textAlign = 'left'
  g.fillText('Tabys', 32, 56)
  g.fillStyle = '#fff'
  g.font = '26px Arial'
  g.fillText(s.mode === 'order' ? 'Касса · Стол 5' : 'Панель владельца', 200, 52)

  if (s.mode === 'order') {
    g.fillStyle = '#17463a'
    g.fillRect(32, 110, 600, 500)
    g.fillStyle = '#9fc9b9'
    g.font = '26px Arial'
    g.fillText('Заказ', 60, 155)
    ORDER.slice(0, s.items).forEach(([name, q, p], i) => {
      const y = 215 + i * 70
      g.fillStyle = '#fff'
      g.font = '32px Arial'
      g.fillText(`${name} × ${q}`, 60, y)
      g.textAlign = 'right'
      g.fillText(fmt(q * p), 600, y)
      g.textAlign = 'left'
    })
    const total = ORDER.slice(0, s.items).reduce((a, [, q, p]) => a + q * p, 0)
    g.fillStyle = '#2b5f50'
    g.fillRect(60, 500, 540, 2)
    g.fillStyle = GOLD
    g.font = 'bold 44px Arial'
    g.fillText('Итого', 60, 565)
    g.textAlign = 'right'
    g.fillText(fmt(total), 600, 565)
    g.textAlign = 'left'
    // статус оплаты
    g.fillStyle = s.paid ? '#1f8a5c' : '#5a4a1d'
    g.fillRect(670, 110, 320, 150)
    g.fillStyle = '#fff'
    g.font = 'bold 34px Arial'
    g.fillText(s.paid ? 'Оплачено ✓' : 'Ждёт оплаты', 695, 200)
    g.fillStyle = '#9fc9b9'
    g.font = '24px Arial'
    ;['Официант: Айгерим', 'Гостей: 2', 'Время: 12:40'].forEach((l, i) => g.fillText(l, 680, 330 + i * 44))
    return
  }

  // режим «панель владельца»
  const cards = [['Выручка', fmt(s.revenue)], ['Средний чек', '4 249 ₸'], ['Food cost', '25,1 %']]
  cards.forEach(([t, v], i) => {
    const x = 32 + i * 330
    g.fillStyle = i === 0 && s.flash > 0 ? `rgba(224,165,38,${0.25 + 0.5 * s.flash})` : '#17463a'
    g.fillRect(x, 110, 300, 130)
    g.fillStyle = '#9fc9b9'
    g.font = '24px Arial'
    g.fillText(t, x + 20, 150)
    g.fillStyle = '#fff'
    g.font = 'bold 38px Arial'
    g.fillText(v, x + 20, 210)
  })
  const bars = [54, 69, 82, 69, 47, 49, 54 + s.bar]
  bars.forEach((h, i) => {
    g.fillStyle = i === 6 ? GOLD : '#3fa07f'
    g.fillRect(48 + i * 70, 590 - h * 3.6, 46, h * 3.6)
  })
  // карточка аудитора потерь (мигает рамкой, когда Tabys «нашёл» потерю)
  g.fillStyle = '#4a1f1f'
  g.fillRect(560, 280, 430, 310)
  if (s.alert > 0) {
    g.strokeStyle = `rgba(255,120,100,${s.alert})`
    g.lineWidth = 10
    g.strokeRect(565, 285, 420, 300)
  }
  g.fillStyle = '#ffb4a8'
  g.font = 'bold 30px Arial'
  g.fillText('⚠ Аудитор потерь', 585, 330)
  g.fillStyle = '#fff'
  g.font = '26px Arial'
  ;['Говядина: +26,5 кг', '≈ 106 200 ₸ за 4 недели', 'Вт и Чт, вечер', '', 'Удаления после пречека:', 'в 4 раза чаще нормы'].forEach((l, i) =>
    g.fillText(l, 585, 380 + i * 36),
  )
}

// экран терминала: ожидание → обработка → оплачено
function drawTerminal(g, state) {
  g.fillStyle = state === 'paid' ? '#e9f7f1' : '#f4f6f5'
  g.fillRect(0, 0, 256, 320)
  g.textAlign = 'center'
  if (state === 'paid') {
    g.fillStyle = GREEN
    g.beginPath()
    g.arc(128, 115, 60, 0, Math.PI * 2)
    g.fill()
    g.strokeStyle = '#fff'
    g.lineWidth = 14
    g.beginPath()
    g.moveTo(98, 117)
    g.lineTo(120, 141)
    g.lineTo(162, 93)
    g.stroke()
    g.fillStyle = '#0f2e25'
    g.font = 'bold 30px Arial'
    g.fillText('Оплачено', 128, 225)
    g.font = '26px Arial'
    g.fillText(fmt(ORDER_TOTAL), 128, 268)
  } else if (state === 'wait') {
    g.fillStyle = '#0f2e25'
    g.font = 'bold 28px Arial'
    g.fillText('Обработка…', 128, 150)
    g.font = '22px Arial'
    g.fillText('не убирайте карту', 128, 190)
  } else {
    g.fillStyle = '#0f2e25'
    g.font = 'bold 30px Arial'
    g.fillText(fmt(ORDER_TOTAL), 128, 70)
    g.font = '22px Arial'
    g.fillText('Приложите карту', 128, 110)
    g.fillText('или Kaspi QR', 128, 140)
    // упрощённый QR-код
    g.fillStyle = '#0f2e25'
    for (let x = 0; x < 9; x++)
      for (let y = 0; y < 9; y++) if ((x * 7 + y * 3 + x * y) % 3 === 0 || x % 8 === 0 || y % 8 === 0) g.fillRect(83 + x * 10, 170 + y * 10, 9, 9)
  }
}

// чек: печатается сверху вниз
function drawReceipt(g) {
  g.fillStyle = '#fff'
  g.fillRect(0, 0, 256, 512)
  g.fillStyle = '#222'
  g.textAlign = 'center'
  g.font = 'bold 28px Arial'
  g.fillText('TABYS', 128, 44)
  g.font = '17px Arial'
  g.fillText('Кафе «Достар» · Стол 5', 128, 72)
  g.fillText('- - - - - - - - - - - - - - -', 128, 98)
  g.textAlign = 'left'
  g.font = '18px Arial'
  ORDER.forEach(([n, q, p], i) => {
    g.fillText(`${n} ×${q}`, 16, 134 + i * 34)
    g.textAlign = 'right'
    g.fillText(fmt(q * p), 240, 134 + i * 34)
    g.textAlign = 'left'
  })
  g.textAlign = 'center'
  g.fillText('- - - - - - - - - - - - - - -', 128, 250)
  g.font = 'bold 26px Arial'
  g.fillText('ИТОГО ' + fmt(ORDER_TOTAL), 128, 290)
  for (let x = 0; x < 10; x++)
    for (let y = 0; y < 10; y++) if ((x * 5 + y * 7 + x * y) % 3 === 0 || x % 9 === 0 || y % 9 === 0) g.fillRect(78 + x * 10, 320 + y * 10, 9, 9)
  g.font = '18px Arial'
  g.fillText('Фискальный чек', 128, 455)
  g.fillText('Спасибо!', 128, 485)
}

// ---------- сама модель ----------

function buildModel() {
  const root = new THREE.Group()
  const dark = new THREE.MeshStandardMaterial({ color: '#22262b', roughness: 0.45, metalness: 0.3 })
  const body = new THREE.MeshStandardMaterial({ color: '#2d3238', roughness: 0.35, metalness: 0.4 })
  const white = new THREE.MeshStandardMaterial({ color: '#f1f2ef', roughness: 0.6 })
  const green = new THREE.MeshStandardMaterial({ color: GREEN, roughness: 0.5 })
  const gold = new THREE.MeshStandardMaterial({ color: GOLD, roughness: 0.3, metalness: 0.6 })

  // стойка
  const counter = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 0.18, 64), new THREE.MeshStandardMaterial({ color: '#c9b79c', roughness: 0.8 }))
  counter.position.y = -0.09
  counter.receiveShadow = true
  root.add(counter)
  const rim = new THREE.Mesh(new THREE.TorusGeometry(3.2, 0.04, 12, 96), gold)
  rim.rotation.x = Math.PI / 2
  root.add(rim)

  // денежный ящик: корпус + выдвижной лоток с купюрами и монетами
  const drawer = new THREE.Group()
  const housing = new THREE.Mesh(new RoundedBoxGeometry(2.4, 0.45, 1.7, 4, 0.06), dark)
  housing.position.set(0, 0.225, 0.1)
  housing.castShadow = true
  drawer.add(housing)
  const tray = new THREE.Group()
  const trayBox = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.26, 1.5), new THREE.MeshStandardMaterial({ color: '#3a4047', roughness: 0.6 }))
  trayBox.position.set(0, 0.2, 0.1)
  tray.add(trayBox)
  const front = new THREE.Mesh(new RoundedBoxGeometry(2.3, 0.36, 0.06, 2, 0.02), body)
  front.position.set(0, 0.22, 0.97)
  tray.add(front)
  const handle = new THREE.Mesh(new RoundedBoxGeometry(0.8, 0.06, 0.06, 2, 0.02), gold)
  handle.position.set(0, 0.25, 1.02)
  tray.add(handle)
  const billColors = ['#7fb7a3', '#c9a7d8', '#e7c27a', '#9ec3e6']
  billColors.forEach((col, i) => {
    const bill = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.7), new THREE.MeshStandardMaterial({ color: col, roughness: 0.8 }))
    bill.position.set(-0.75 + i * 0.5, 0.35, 0.2)
    tray.add(bill)
  })
  for (let i = 0; i < 4; i++) {
    const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.05 + i * 0.02, 24), gold)
    stack.position.set(-0.75 + i * 0.5, 0.35, 0.72)
    tray.add(stack)
  }
  drawer.add(tray)
  drawer.userData.device = 'drawer'
  root.add(drawer)

  // моноблок
  const monitorGroup = new THREE.Group()
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.55, 0.08, 40), body)
  base.position.set(0, 0.49, -0.1)
  monitorGroup.add(base)
  const neck = new THREE.Mesh(new RoundedBoxGeometry(0.22, 0.9, 0.14, 3, 0.05), body)
  neck.position.set(0, 0.95, -0.2)
  neck.rotation.x = -0.18
  monitorGroup.add(neck)
  const monitor = new THREE.Group()
  monitor.position.set(0, 1.55, -0.12)
  monitor.rotation.x = -0.22
  const shell = new THREE.Mesh(new RoundedBoxGeometry(2.0, 1.3, 0.12, 4, 0.05), body)
  shell.castShadow = true
  monitor.add(shell)
  const scr = canvasTexture(1024, 640)
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(1.86, 1.16), new THREE.MeshBasicMaterial({ map: scr.tex }))
  screen.position.z = 0.061
  monitor.add(screen)
  const logo = new THREE.Mesh(new THREE.CircleGeometry(0.18, 32), green)
  logo.position.z = -0.061
  logo.rotation.y = Math.PI
  monitor.add(logo)
  monitorGroup.add(monitor)
  monitorGroup.userData.device = 'monitor'
  root.add(monitorGroup)

  // принтер чеков
  const printer = new THREE.Group()
  printer.position.set(1.65, 0, 0.35)
  printer.rotation.y = -0.5
  const pBody = new THREE.Mesh(new RoundedBoxGeometry(0.75, 0.55, 0.9, 4, 0.08), white)
  pBody.position.y = 0.275
  pBody.castShadow = true
  printer.add(pBody)
  const pLid = new THREE.Mesh(new RoundedBoxGeometry(0.72, 0.06, 0.5, 2, 0.03), dark)
  pLid.position.set(0, 0.56, -0.15)
  printer.add(pLid)
  const rec = canvasTexture(256, 512)
  drawReceipt(rec.g)
  rec.tex.needsUpdate = true
  const paperGeo = new THREE.PlaneGeometry(0.46, 0.92)
  paperGeo.translate(0, 0.46, 0) // растёт вверх от щели принтера
  const paper = new THREE.Mesh(paperGeo, new THREE.MeshStandardMaterial({ map: rec.tex, side: THREE.DoubleSide, roughness: 0.9, transparent: true }))
  paper.position.set(0, 0.58, 0.12)
  paper.rotation.x = -0.35
  paper.scale.y = 0.001
  printer.add(paper)
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 16), new THREE.MeshBasicMaterial({ color: '#39e07a' }))
  led.position.set(0.25, 0.4, 0.452)
  printer.add(led)
  printer.userData.device = 'printer'
  root.add(printer)

  // платёжный терминал
  const term = new THREE.Group()
  term.position.set(-1.65, 0, 0.45)
  term.rotation.y = 0.55
  const tBase = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.38, 0.1, 32), dark)
  tBase.position.y = 0.05
  term.add(tBase)
  const tBody = new THREE.Mesh(new RoundedBoxGeometry(0.5, 0.85, 0.12, 4, 0.05), dark)
  tBody.position.set(0, 0.55, 0)
  tBody.rotation.x = -0.35
  tBody.castShadow = true
  const ter = canvasTexture(256, 320)
  const tScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.52), new THREE.MeshBasicMaterial({ map: ter.tex }))
  tScreen.position.set(0, 0.1, 0.061)
  tBody.add(tScreen)
  const keys = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.16), green)
  keys.position.set(0, -0.28, 0.061)
  tBody.add(keys)
  // банковская карта (появляется при оплате)
  const card = new THREE.Mesh(new RoundedBoxGeometry(0.42, 0.27, 0.015, 2, 0.01), new THREE.MeshStandardMaterial({ color: GOLD, metalness: 0.5, roughness: 0.3 }))
  card.visible = false
  tBody.add(card)
  // «волна» бесконтактной оплаты
  const wave = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.22, 48), new THREE.MeshBasicMaterial({ color: '#39e07a', transparent: true, opacity: 0, side: THREE.DoubleSide }))
  wave.position.set(0, 0.1, 0.07)
  tBody.add(wave)
  term.add(tBody)
  term.userData.device = 'terminal'
  root.add(term)

  // монеты «табыс» на ящике
  const coins = []
  for (let i = 0; i < 5; i++) {
    const coin = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.04, 32), gold)
    coin.position.set(0.9 + (i % 2) * 0.05, 0.47 + i * 0.045, 0.55)
    root.add(coin)
    coins.push(coin)
  }
  // монета, которая «летит» в ящик после оплаты
  const flyCoin = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.04, 32), gold.clone())
  flyCoin.visible = false
  root.add(flyCoin)

  const groups = { monitor: monitorGroup, printer, terminal: term, drawer }
  // у каждого устройства свои материалы, чтобы подсветка не перекрашивала соседей
  Object.values(groups).forEach((grp) =>
    grp.traverse((o) => {
      if (o.isMesh && o.material.isMeshStandardMaterial) o.material = o.material.clone()
    }),
  )

  return { root, groups, tray, paper, led, coins, flyCoin, card, wave, scr, ter }
}

// ---------- маленький «движок» плавных анимаций ----------

const ease = {
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  out: (t) => 1 - Math.pow(1 - t, 3),
  back: (t) => 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2),
}

function createTweens() {
  const list = []
  let now = 0
  return {
    // запускает анимацию длительностью dur секунд; onUpdate получает прогресс 0..1 (уже со сглаживанием)
    run(dur, onUpdate, fn = ease.inOut, delay = 0) {
      return new Promise((resolve) => list.push({ start: now + delay, dur, onUpdate, fn, resolve }))
    },
    wait(sec) {
      return this.run(sec, () => {})
    },
    tick(t) {
      now = t
      for (let i = list.length - 1; i >= 0; i--) {
        const tw = list[i]
        if (t < tw.start) continue
        const p = Math.min(1, (t - tw.start) / tw.dur)
        tw.onUpdate(tw.fn(p))
        if (p >= 1) {
          list.splice(i, 1)
          tw.resolve()
        }
      }
    },
  }
}

const STEPS = [
  'Шаг 1 из 5 · Кассир пробивает заказ',
  'Шаг 2 из 5 · Печать чека',
  'Шаг 3 из 5 · Оплата картой',
  'Шаг 4 из 5 · Деньги в кассе',
  'Шаг 5 из 5 · Tabys пересчитал выручку и показал потери',
]

export default function PosModel3D({ height = 420 }) {
  const mountRef = useRef(null)
  const tipRef = useRef(null)
  const api = useRef(null)
  const [selected, setSelected] = useState(null)
  const [step, setStep] = useState('')
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    const mount = mountRef.current
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(40, mount.clientWidth / height, 0.1, 100)
    camera.position.set(...OVERVIEW.cam)

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(mount.clientWidth, height)
    renderer.shadowMap.enabled = true
    renderer.outputColorSpace = THREE.SRGBColorSpace
    mount.appendChild(renderer.domElement)

    scene.add(new THREE.HemisphereLight('#ffffff', '#3b4a44', 1.3))
    const sun = new THREE.DirectionalLight('#ffffff', 2.2)
    sun.position.set(4, 7, 5)
    sun.castShadow = true
    sun.shadow.mapSize.set(1024, 1024)
    scene.add(sun)
    const rimLight = new THREE.PointLight(GOLD, 8, 12)
    rimLight.position.set(-4, 3, -3)
    scene.add(rimLight)

    const m = buildModel()
    m.root.position.y = -0.6
    scene.add(m.root)

    // состояние экранов
    const screen = { mode: 'dash', items: ORDER.length, paid: false, revenue: BASE_REVENUE, flash: 0, alert: 0, bar: 0 }
    const redrawScreen = () => {
      drawScreen(m.scr.g, screen)
      m.scr.tex.needsUpdate = true
    }
    const setTerminal = (s) => {
      drawTerminal(m.ter.g, s)
      m.ter.tex.needsUpdate = true
    }
    redrawScreen()
    setTerminal('idle')

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.autoRotate = !reduced
    controls.autoRotateSpeed = 1.2
    controls.minDistance = 2.5
    controls.maxDistance = 11
    controls.maxPolarAngle = Math.PI / 2.05
    controls.target.set(...OVERVIEW.target)
    controls.enablePan = false

    const tw = createTweens()
    let alive = true
    let busy = false
    let drawerOpen = false
    let hovered = null

    // ---- камера ----
    const flyTo = (view, dur = 1.1) => {
      controls.autoRotate = false
      controls.enabled = false
      const p0 = camera.position.clone()
      const t0 = controls.target.clone()
      const p1 = new THREE.Vector3(...view.cam)
      const t1 = new THREE.Vector3(...view.target)
      return tw.run(dur, (k) => {
        camera.position.lerpVectors(p0, p1, k)
        controls.target.lerpVectors(t0, t1, k)
      }).then(() => {
        controls.enabled = true
      })
    }

    // ---- действия устройств ----
    const actions = {
      async monitor() {
        screen.mode = screen.mode === 'order' ? 'dash' : 'order'
        screen.items = ORDER.length
        redrawScreen()
        const g = m.groups.monitor.children[2]
        await tw.run(0.35, (k) => (g.rotation.y = Math.sin(k * Math.PI) * 0.12))
      },
      async printer() {
        const paper = m.paper
        paper.material.opacity = 1
        paper.position.y = 0.58
        const map = paper.material.map
        await tw.run(1.6, (k) => {
          paper.scale.y = Math.max(0.001, k)
          map.repeat.y = Math.max(0.001, k)
          map.offset.y = 1 - Math.max(0.001, k)
          m.led.material.color.set(Math.sin(k * 40) > 0 ? '#39e07a' : '#145c33')
        }, (t) => t)
        await tw.wait(0.8)
        // чек «отрывают»
        await tw.run(0.6, (k) => {
          paper.position.y = 0.58 + k * 0.6
          paper.material.opacity = 1 - k
        })
        paper.scale.y = 0.001
        paper.position.y = 0.58
      },
      async terminal() {
        const { card, wave } = m
        setTerminal('idle')
        card.visible = true
        await tw.run(0.8, (k) => card.position.set(0, 0.1 + (1 - k) * 0.5, 0.08 + (1 - k) * 0.6), ease.out)
        setTerminal('wait')
        await tw.run(0.9, (k) => {
          const r = 1 + k * 1.8
          wave.scale.set(r, r, r)
          wave.material.opacity = 0.9 * (1 - k)
        })
        setTerminal('paid')
        screen.paid = true
        if (screen.mode === 'order') redrawScreen()
        await tw.run(0.6, (k) => card.position.set(0, 0.1 + k * 0.6, 0.08 + k * 0.4))
        card.visible = false
      },
      async drawer() {
        const from = drawerOpen ? 0.95 : 0
        const to = drawerOpen ? 0 : 0.95
        drawerOpen = !drawerOpen
        await tw.run(0.7, (k) => (m.tray.position.z = from + (to - from) * k), drawerOpen ? ease.back : ease.inOut)
      },
    }

    const runDevice = async (key, { fly = true } = {}) => {
      if (busy || !alive) return
      busy = true
      setSelected(key)
      if (fly) await flyTo(DEVICES[key])
      await actions[key]()
      busy = false
    }

    const overview = async () => {
      if (busy) return
      busy = true
      setSelected(null)
      await flyTo(OVERVIEW)
      controls.autoRotate = !reduced
      busy = false
    }

    // весь путь заказа по шагам
    const scenario = async () => {
      if (busy || !alive) return
      busy = true
      setPlaying(true)
      setSelected(null)
      if (drawerOpen) {
        drawerOpen = false
        m.tray.position.z = 0
      }
      // 1. заказ появляется на экране по одной позиции
      setStep(STEPS[0])
      screen.mode = 'order'
      screen.items = 0
      screen.paid = false
      redrawScreen()
      setTerminal('idle')
      await flyTo(DEVICES.monitor)
      for (let i = 1; i <= ORDER.length; i++) {
        await tw.wait(0.55)
        screen.items = i
        redrawScreen()
      }
      await tw.wait(0.6)
      // 2. чек
      setStep(STEPS[1])
      await flyTo(DEVICES.printer)
      await actions.printer()
      // 3. оплата
      setStep(STEPS[2])
      await flyTo(DEVICES.terminal)
      await actions.terminal()
      // 4. ящик открывается, монета летит с терминала в лоток
      setStep(STEPS[3])
      await flyTo(DEVICES.drawer)
      await actions.drawer()
      const c = m.flyCoin
      c.visible = true
      const a = new THREE.Vector3(-1.4, 0.9, 0.6)
      const b = new THREE.Vector3(0.25, 0.44, 1.2)
      await tw.run(0.9, (k) => {
        c.position.lerpVectors(a, b, k)
        c.position.y += Math.sin(k * Math.PI) * 1.0
        c.rotation.x = k * Math.PI * 4
      }, (t) => t)
      c.visible = false
      await tw.wait(0.4)
      await actions.drawer()
      // 5. выручка пересчитывается, аудитор потерь мигает
      setStep(STEPS[4])
      screen.mode = 'dash'
      screen.revenue = BASE_REVENUE
      redrawScreen()
      await flyTo(DEVICES.monitor)
      const from = BASE_REVENUE
      await tw.run(1.4, (k) => {
        screen.revenue = from + ORDER_TOTAL * k
        screen.flash = 1 - k
        screen.bar = 4 * k
        redrawScreen()
      })
      await tw.run(1.6, (k) => {
        screen.alert = Math.abs(Math.sin(k * Math.PI * 3))
        redrawScreen()
      }, (t) => t)
      screen.alert = 0
      screen.bar = 0
      screen.revenue = BASE_REVENUE + ORDER_TOTAL
      redrawScreen()
      await tw.wait(0.8)
      setStep('')
      setPlaying(false)
      busy = false
      await overview()
    }

    api.current = { runDevice, overview, scenario }

    // ---- наведение и клик мышкой ----
    const ray = new THREE.Raycaster()
    const ptr = new THREE.Vector2()
    const pick = (e) => {
      const r = renderer.domElement.getBoundingClientRect()
      ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
      ray.setFromCamera(ptr, camera)
      const hit = ray.intersectObjects(Object.values(m.groups), true)[0]
      let o = hit?.object
      while (o && !o.userData.device) o = o.parent
      return o?.userData.device || null
    }
    const highlight = (key, on) => {
      if (!key) return
      m.groups[key].traverse((o) => {
        if (o.isMesh && o.material.emissive) o.material.emissive.set(on ? '#3a2a00' : '#000000')
      })
    }
    const onMove = (e) => {
      const key = pick(e)
      if (key !== hovered) {
        highlight(hovered, false)
        highlight(key, true)
        hovered = key
        renderer.domElement.style.cursor = key ? 'pointer' : 'grab'
      }
      const tip = tipRef.current
      if (tip) {
        if (key) {
          const r = mount.getBoundingClientRect()
          tip.textContent = DEVICES[key].name + ' — нажмите'
          tip.style.transform = `translate(${e.clientX - r.left + 14}px, ${e.clientY - r.top + 14}px)`
          tip.style.opacity = 1
        } else tip.style.opacity = 0
      }
    }
    const onLeave = () => {
      highlight(hovered, false)
      hovered = null
      if (tipRef.current) tipRef.current.style.opacity = 0
    }
    let down = null
    const onDown = (e) => (down = [e.clientX, e.clientY])
    const onUp = (e) => {
      if (!down) return
      const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1])
      down = null
      if (moved > 6) return // это было вращение, а не клик
      const key = pick(e)
      if (key) runDevice(key)
    }
    const el = renderer.domElement
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerleave', onLeave)
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointerup', onUp)

    // ---- анимация появления: устройства «собираются» на стойке ----
    const intro = async () => {
      if (reduced) return
      busy = true
      const items = [m.groups.drawer, m.groups.monitor, m.groups.printer, m.groups.terminal]
      items.forEach((g) => {
        g.userData.y0 = g.position.y
        g.scale.setScalar(0.001)
      })
      await Promise.all(
        items.map((g, i) =>
          tw.run(0.8, (k) => {
            g.scale.setScalar(Math.max(0.001, k))
            g.position.y = g.userData.y0 + (1 - k) * 1.5
          }, ease.back, 0.15 + i * 0.22),
        ),
      )
      busy = false
    }
    intro()

    const clock = new THREE.Clock()
    let frame
    const animate = () => {
      if (!alive) return
      const t = clock.getElapsedTime()
      tw.tick(t)
      if (!busy) m.led.material.color.set(Math.sin(t * 4) > 0 ? '#39e07a' : '#145c33')
      m.coins.forEach((c, i) => (c.position.y = 0.47 + i * 0.045 + Math.sin(t * 2 + i) * 0.01))
      controls.update()
      renderer.render(scene, camera)
      frame = requestAnimationFrame(animate)
    }
    animate()

    const onResize = () => {
      camera.aspect = mount.clientWidth / height
      camera.updateProjectionMatrix()
      renderer.setSize(mount.clientWidth, height)
    }
    const ro = new ResizeObserver(onResize)
    ro.observe(mount)

    return () => {
      alive = false
      api.current = null
      cancelAnimationFrame(frame)
      ro.disconnect()
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerleave', onLeave)
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointerup', onUp)
      controls.dispose()
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose()
        if (o.material) {
          if (o.material.map) o.material.map.dispose()
          o.material.dispose()
        }
      })
      renderer.dispose()
      mount.removeChild(el)
    }
  }, [height])

  return (
    <div className="model3d-wrap">
      <div ref={mountRef} className="model3d" style={{ height }} aria-label="Интерактивная 3D-модель кассы Tabys" />
      <div ref={tipRef} className="model3d-tip" aria-hidden="true" />
      {step && <div className="model3d-step" role="status">{step}</div>}
      {!step && selected && (
        <div className="model3d-info" role="status">
          <strong>{DEVICES[selected].name}</strong>
          <span>{DEVICES[selected].text}</span>
        </div>
      )}
      <div className="model3d-bar">
        <button className="btn" disabled={playing} onClick={() => api.current?.scenario()}>
          {playing ? 'Идёт показ…' : '▶ Показать заказ'}
        </button>
        {Object.entries(DEVICES).map(([key, d]) => (
          <button key={key} className={`chip${selected === key ? ' active' : ''}`} disabled={playing} onClick={() => api.current?.runDevice(key)}>
            {d.short}
          </button>
        ))}
        <button className="chip" disabled={playing} onClick={() => api.current?.overview()}>
          Общий вид
        </button>
      </div>
    </div>
  )
}
