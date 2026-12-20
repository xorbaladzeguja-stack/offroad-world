import './style.css';
import * as THREE from 'three';
import { buildWorld, WORLD, heightAt } from './world.js';
import { Vehicle, VEHICLES } from './vehicle.js';
import { Environment } from './env.js';
import { Particles } from './particles.js';
import { Sound } from './audio.js';
import { Controls } from './controls.js';
import { Minimap } from './minimap.js';
import { loadSave, persist } from './save.js';
import * as UI from './ui.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const save = loadSave();

const QUALITY = {
  low: { pr: 0.75, aa: false, shadows: false, shadowSize: 512, trees: 900, rocks: 300, seg: 200 },
  medium: { pr: Math.min(window.devicePixelRatio || 1, 1.25), aa: false, shadows: true, shadowSize: 1024, trees: 1800, rocks: 500, seg: 256 },
  high: { pr: Math.min(window.devicePixelRatio || 1, 2), aa: true, shadows: true, shadowSize: 2048, trees: 3000, rocks: 700, seg: 300 },
};
const q = QUALITY[save.quality] || QUALITY.medium;

/* ---------- renderer / scene / camera ---------- */
const renderer = new THREE.WebGLRenderer({ canvas: $('game'), antialias: q.aa, powerPreference: 'high-performance' });
renderer.setPixelRatio(q.pr);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
if (q.shadows) { renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; }
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 2600);
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
});

/* ---------- game objects (created in init) ---------- */
let env, world, car, particles, minimap, controls;
const sound = new Sound(); sound.on = save.sound === 'on';
let showroom;

let state = 'loading';            // loading | menu | garage | play | pause
let camMode = 'third';            // third | cockpit
let autoLights = true;
let orbit = 0, garageYaw = 0, camYaw = 0, camSnap = true;
let acc = 0, distAcc = 0, saveTimer = 0, last = performance.now(), time = 0;
const H = 1 / 120;
const IDLE = { steer: 0, gas: 0, brake: 0, hand: false, repair: false };
const Y = new THREE.Vector3(0, 1, 0);

function setState(s) { state = s; document.body.dataset.state = s; }

function toast(text) {
  const t = $('toast'); t.textContent = text; t.classList.add('show');
  clearTimeout(toast.id); toast.id = setTimeout(() => t.classList.remove('show'), 1600);
}

/* ---------- garage showroom (far above the map) ---------- */
function buildShowroom() {
  const g = new THREE.Group(); g.position.set(0, 2000, 0);
  const floor = new THREE.Mesh(new THREE.CylinderGeometry(7, 7.4, 0.4, 56), new THREE.MeshStandardMaterial({ color: 0x1b1f26, roughness: 0.35, metalness: 0.8 }));
  floor.position.y = -0.2; g.add(floor);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(7.1, 0.08, 8, 64).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff8a1f }));
  ring.position.y = 0.02; g.add(ring);
  const l1 = new THREE.PointLight(0xfff0dd, 900, 45, 2); l1.position.set(6, 9, 6);
  const l2 = new THREE.PointLight(0x7fa8ff, 500, 45, 2); l2.position.set(-8, 5, -6);
  g.add(l1, l2); scene.add(g);
  return g;
}

/* ---------- state transitions ---------- */
function enterMenu() {
  setState('menu'); UI.showScreen('menu'); UI.updateCoins(save);
  if (inShowroom) leaveShowroom();
  sound.silence();
}

let inShowroom = false, lastPose = null;
function enterShowroom() {
  lastPose = { pos: car.pos.clone(), quat: car.quat.clone() };
  inShowroom = true;
  car.group.position.set(0, 2000 + 1.1, 0); car.group.quaternion.identity();
  car.wheels.forEach((w, i) => {
    const mw = car.model.wheels[i];
    mw.pivot.position.set(w.mount.x, w.mount.y - car.S * 0.8, w.mount.z); mw.pivot.rotation.y = 0;
  });
  car.setCockpit(false);
}
function leaveShowroom() {
  inShowroom = false;
  car.pos.copy(lastPose.pos); car.quat.copy(lastPose.quat);
  car.vel.set(0, 0, 0); car.ang.set(0, 0, 0);
  car.syncMesh(1 / 60);
}

function openGarage() {
  setState('garage'); UI.showScreen('garage'); enterShowroom();
  UI.renderGarage(save, { onBuy: buyUpgrade, onPaint: paint });
}
function buyUpgrade(id) {
  const lvl = save.upgrades[id], cost = UI.upgradeCost(lvl);
  if (lvl >= UI.MAXLVL || save.coins < cost) return;
  save.coins -= cost; save.upgrades[id]++; persist(save);
  car.applyUpgrades(save);
  UI.renderGarage(save, { onBuy: buyUpgrade, onPaint: paint });
}
function paint(c) { save.color = c; persist(save); car.setPaint(c); UI.renderGarage(save, { onBuy: buyUpgrade, onPaint: paint }); }

function startPlay(fresh) {
  sound.start(); sound.setEnabled(save.sound === 'on');
  if (inShowroom) leaveShowroom();
  if (fresh) { car.reset(WORLD.spawn.x, WORLD.spawn.z, WORLD.spawn.yaw); camSnap = true; }
  setState('play'); UI.showScreen(null); controls.release(); acc = 0;
}
function pauseGame() { if (state !== 'play') return; setState('pause'); UI.showScreen('pause'); controls.release(); sound.silence(); }
function resumeGame() { setState('play'); UI.showScreen(null); }

/* ---------- actions ---------- */
function onAction(a) {
  if (a === 'pause') { if (state === 'play') pauseGame(); else if (state === 'pause') resumeGame(); return; }
  if (state !== 'play') return;
  if (a === 'cam') { camMode = camMode === 'third' ? 'cockpit' : 'third'; car.setCockpit(camMode === 'cockpit'); camSnap = true; toast(camMode === 'cockpit' ? '📷 სალონი' : '📷 მესამე პირი'); }
  if (a === 'lights') { autoLights = false; car.setLights(!car.lightsOn); toast(car.lightsOn ? '💡 ფარები ჩართულია' : '💡 ფარები გამორთულია'); }
  if (a === 'unflip') { car.unflip(); toast('⟲ მანქანა გასწორდა'); }
}

/* ---------- cameras ---------- */
const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3(), tmpQ = new THREE.Quaternion();
function carForwardHoriz(out) { out.set(0, 0, 1).applyQuaternion(car.quat); out.y = 0; if (out.lengthSq() < 1e-4) out.set(0, 0, 1); return out.normalize(); }

function updateCamera(dt) {
  const spdF = clamp(car.speed / 30, 0, 1);
  if (state === 'garage') {
    garageYaw += dt * 0.15;
    const p = new THREE.Vector3(Math.sin(garageYaw) * 9.5, 2000 + 3.2, Math.cos(garageYaw) * 9.5);
    camera.position.lerp(p, Math.min(1, dt * 4)); camera.lookAt(0, 2000 + 1, 0);
    camera.fov = 50; camera.updateProjectionMatrix(); return;
  }
  if (state === 'menu') {
    orbit += dt * 0.12;
    const t = new THREE.Vector3(car.pos.x + Math.cos(orbit) * 10, car.pos.y + 3.2, car.pos.z + Math.sin(orbit) * 10);
    const g = heightAt(t.x, t.z) + 1.5; if (t.y < g) t.y = g;
    camera.position.lerp(t, Math.min(1, dt * 3)); camera.lookAt(car.pos.x, car.pos.y + 1.2, car.pos.z);
    camera.fov = 55; camera.updateProjectionMatrix(); return;
  }
  if (camMode === 'cockpit') {
    camera.position.copy(tmpV.set(0.42, 0.68, -0.25).applyQuaternion(car.quat).add(car.pos));
    tmpQ.setFromAxisAngle(Y, Math.PI + car.steerAngle * 0.2);
    camera.quaternion.copy(car.quat).multiply(tmpQ);
    camera.fov = 72 + spdF * 8; camera.updateProjectionMatrix(); return;
  }
  // third person chase
  const f = carForwardHoriz(tmpV2);
  const target = Math.atan2(f.x, f.z);
  if (camSnap) camYaw = target;
  let d = target - camYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
  camYaw += d * Math.min(1, dt * 3.5);
  const dist = 8.6 + spdF * 2.5;
  const want = new THREE.Vector3(car.pos.x - Math.sin(camYaw) * dist, car.pos.y + 3.5, car.pos.z - Math.cos(camYaw) * dist);
  const gh = heightAt(want.x, want.z) + 1.3; if (want.y < gh) want.y = gh;
  if (camSnap) camera.position.copy(want); else camera.position.lerp(want, Math.min(1, dt * 6));
  camera.lookAt(car.pos.x + f.x * 2, car.pos.y + 1.1, car.pos.z + f.z * 2);
  camera.fov = 62 + spdF * 10; camera.updateProjectionMatrix();
  camSnap = false;
}

/* ---------- effects ---------- */
const FXCOL = { mud: [0.35, 0.25, 0.15], sand: [0.75, 0.65, 0.45], snow: [0.95, 0.97, 1], grass: [0.45, 0.42, 0.27], rock: [0.55, 0.53, 0.5], water: [0.75, 0.88, 1] };
function vehicleFx(dt) {
  const sp = car.speed;
  if (sp > 2) {
    for (const w of car.wheels) {
      if (!w.contact) continue;
      const rate = (w.surf === 'water' ? 1.4 : w.surf === 'grass' ? 0.45 : 0.9) * clamp(sp / 8 + w.slide * 0.3, 0, 2);
      if (Math.random() > rate * dt * 40) continue;
      const c = FXCOL[w.surf] || FXCOL.grass;
      particles.emit(w.wpos.x, w.wpos.y + 0.15, w.wpos.z,
        -car.vel.x * 0.15 + (Math.random() - 0.5) * 2, 1 + Math.random() * 2.2 + (w.surf === 'water' ? 1.5 : 0), -car.vel.z * 0.15 + (Math.random() - 0.5) * 2,
        c[0], c[1], c[2], 0.7 + Math.random() * 0.6);
    }
  }
  if (car.health < 45 && Math.random() < dt * (1 - car.health / 45) * 30) {
    tmpV.set(0, 0.7, 1.4).applyQuaternion(car.quat).add(car.pos);
    const g = car.health < 18 ? 0.08 : 0.5;
    particles.emit(tmpV.x, tmpV.y, tmpV.z, (Math.random() - 0.5) * 0.6, 2.5, (Math.random() - 0.5) * 0.6, g, g, g, 1.4);
  }
}

/* ---------- HUD ---------- */
let lastSpd = -1, lastHp = -1, lastClock = '', lastWeather = '';
function updateHud() {
  const kmh = Math.round(Math.abs(car.fwdSpeed) * 3.6);
  if (kmh !== lastSpd) { $('spd').textContent = kmh; lastSpd = kmh; }
  const g = car.fwdSpeed < -0.6 ? 'R' : Math.abs(car.fwdSpeed) < 0.6 ? 'N' : String(gearOf(Math.abs(car.fwdSpeed)) + 1);
  if ($('gear').textContent !== g) $('gear').textContent = g;
  const hp = Math.round(car.health);
  if (hp !== lastHp) { const b = $('hpbar'); b.style.width = hp + '%'; b.style.background = `hsl(${hp * 1.2},75%,50%)`; lastHp = hp; }
  const c = env.clockText; if (c !== lastClock) { $('clock').textContent = c; lastClock = c; }
  const w = env.weatherText; if (w !== lastWeather) { $('weather').textContent = w; lastWeather = w; }
  UI.updateCoins(save);
  minimap.draw(car, world.coins);
}
const GEARS = [7, 13, 19, 26, 40];
function gearOf(v) { let i = 0; while (i < GEARS.length - 1 && v > GEARS[i]) i++; return i; }
function rpmOf(v) { const i = gearOf(v), lo = i === 0 ? 0 : GEARS[i - 1]; return 0.18 + 0.82 * clamp((v - lo) / (GEARS[i] - lo), 0, 1); }

/* ---------- main loop ---------- */
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;
  if (state === 'loading') return;

  if (state === 'play' || state === 'menu') {
    const inp = state === 'play' ? controls.input : IDLE;
    car.wetness = env.rain;
    acc += dt; let n = 0;
    while (acc >= H && n < 8) { car.step(H, inp); acc -= H; n++; }
    if (acc > H) acc = 0;
    car.syncMesh(dt);
    if (car.dirty) { car.updateDamageVisual(); car.dirty = false; }
  }

  if (state === 'play') {
    const inp = controls.input;
    if (autoLights) { const on = env.dark; if (on !== car.lightsOn) car.setLights(on); }
    if (car.hit > 0) { sound.hit(car.hit); car.hit = 0; }
    sound.engine(rpmOf(Math.abs(car.fwdSpeed)), inp.gas || (inp.brake && car.fwdSpeed < 0.5) ? 1 : 0);

    // coins + distance reward
    const got = world.coins.collect(car.pos.x, car.pos.z, car.pos.y);
    if (got) { save.coins += 25 * got; persist(save); sound.coin(); toast(`🪙 +${25 * got}`); }
    distAcc += car.speed * dt;
    while (distAcc >= 80) { save.coins += 2; distAcc -= 80; }

    // repair (hold) - costs 1 coin per 4 hp, car must be almost still
    if (inp.repair && car.speed < 1.5 && car.health < 100 && save.coins > 0) {
      const gain = Math.min(100 - car.health, 25 * dt, save.coins * 4);
      car.health += gain; save.coins -= gain / 4; car.updateDamageVisual();
      if (Math.random() < dt * 3) toast('🔧 შეკეთება…');
    }
    vehicleFx(dt);
    updateHud();
    saveTimer += dt; if (saveTimer > 5) { persist(save); saveTimer = 0; }
  }

  world.update(time);
  particles.update(dt);
  updateCamera(dt);
  env.update(dt, camera, state === 'garage' ? new THREE.Vector3(0, 2000, 0) : car.pos);
  renderer.render(scene, camera);
}

/* ---------- init ---------- */
const tick = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
async function init() {
  const bar = $('loadbar'), txt = $('loadtxt');
  const step = async (p, t) => { bar.style.width = p + '%'; txt.textContent = t; await tick(); };

  await step(4, 'ატმოსფერო…');
  env = new Environment(scene, q);
  env.setTimeMode(save.time); env.setWeatherMode(save.weather);
  world = await buildWorld(scene, q, step);
  env.terrainMat = world.terrain.material;

  await step(82, 'მანქანის აწყობა…');
  car = new Vehicle(VEHICLES[0], save);
  scene.add(car.group);
  car.reset(WORLD.spawn.x, WORLD.spawn.z, WORLD.spawn.yaw);
  particles = new Particles(scene, 500);
  showroom = buildShowroom();

  await step(92, 'რუკა…');
  minimap = new Minimap($('minimap'));
  controls = new Controls(onAction);

  // UI bindings
  $('btnPlay').onclick = () => startPlay(false);
  $('btnGarage').onclick = openGarage;
  $('btnGarageBack').onclick = enterMenu;
  $('btnSettings').onclick = () => { UI.showScreen('settings'); UI.buildSettings(save, onSetting); };
  $('btnSettingsBack').onclick = () => UI.showScreen('menu');
  $('btnResume').onclick = resumeGame;
  $('btnRespawn').onclick = () => startPlay(true);
  $('btnToMenu').onclick = enterMenu;
  // drag to rotate car in the garage
  let dragX = null;
  const cv = $('game');
  cv.addEventListener('pointerdown', (e) => { if (state === 'garage') dragX = e.clientX; });
  addEventListener('pointerup', () => { dragX = null; });
  cv.addEventListener('pointermove', (e) => { if (state === 'garage' && dragX !== null) { garageYaw -= (e.clientX - dragX) * 0.01; dragX = e.clientX; } });
  // first time: start the engine loop for the car physics settle
  car.setLights(false);

  await step(100, 'მზადაა!');
  setTimeout(() => { UI.showScreen('menu'); setState('menu'); UI.updateCoins(save); }, 250);
}

function onSetting(key, val, reload) {
  save[key] = val; persist(save);
  if (key === 'time') env.setTimeMode(val);
  if (key === 'weather') env.setWeatherMode(val);
  if (key === 'sound') sound.setEnabled(val === 'on');
  if (reload) location.reload();
}

requestAnimationFrame(frame);
init();
