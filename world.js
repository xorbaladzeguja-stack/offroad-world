import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm, vnoise, hash2, smoothstep, mulberry32, clamp, lerp } from './noise.js';

export const WORLD = { size: 1000, half: 500, water: 0, spawn: { x: -260, z: 300, yaw: 0.6 } };

/* ------------------------------------------------------------------ */
/*  Height field (analytic - used by both the mesh and the physics)     */
/* ------------------------------------------------------------------ */
const riverX = (z) => Math.sin(z * 0.0065) * 110 + Math.sin(z * 0.019 + 1.3) * 28 - 40;

export function heightAt(x, z) {
  const roll = fbm(x * 0.0045 + 10, z * 0.0045 + 20, 5);
  let h = 2 + Math.pow(roll, 1.6) * 34;

  // mountains in the north
  const north = smoothstep(60, -380, z);
  const ridge = 1 - Math.abs(2 * fbm(x * 0.007 + 40, z * 0.007 - 15, 4) - 1);
  h += north * (25 + ridge * ridge * 130);

  // mountain wall around the map border
  h += smoothstep(380, 490, Math.max(Math.abs(x), Math.abs(z))) * 110;

  // river
  const rf = smoothstep(-220, -60, z);
  const dr = Math.abs(x - riverX(z));
  const bed = -0.6 - 2.4 * (0.5 + 0.5 * Math.sin(z * 0.018)); // shallow fords and deep parts
  const w = smoothstep(75, 11, dr) * rf;
  h = h * (1 - w) + bed * w;

  // lake
  const wl = smoothstep(105, 45, Math.hypot(x - 260, z - 150));
  h = h * (1 - wl) - 3.2 * wl;

  // flat spawn pad
  const wp = smoothstep(70, 30, Math.hypot(x - WORLD.spawn.x, z - WORLD.spawn.z));
  h = h * (1 - wp) + 10 * wp;
  return h;
}

export function normalAt(x, z, out = new THREE.Vector3()) {
  const e = 1.0;
  const hl = heightAt(x - e, z), hr = heightAt(x + e, z), hd = heightAt(x, z - e), hu = heightAt(x, z + e);
  return out.set(hl - hr, 2 * e, hd - hu).normalize();
}

/* ------------------------------------------------------------------ */
/*  Surfaces                                                            */
/* ------------------------------------------------------------------ */
export const SURF = {
  grass: { mu: 0.9, rr: 1.0, col: 0x4f7a35 },
  mud: { mu: 0.58, rr: 3.2, col: 0x5a4129 },
  sand: { mu: 0.68, rr: 2.4, col: 0xbfa66a },
  rock: { mu: 0.98, rr: 0.9, col: 0x7b7a76 },
  snow: { mu: 0.42, rr: 2.0, col: 0xf1f5fa },
  water: { mu: 0.5, rr: 1.5, col: 0x4a4636 }, // river / lake bed colour
};

export function surfaceAt(x, z, h, ny) {
  if (h < WORLD.water) return 'water';
  if (h > 58 + (fbm(x * 0.03, z * 0.03, 2) - 0.5) * 14 && ny > 0.6) return 'snow';
  if (ny < 0.7) return 'rock';
  if (h < 1.6) return 'sand';
  if (h < 30 && fbm(x * 0.018 + 50, z * 0.018 - 30, 3) > 0.6) return 'mud';
  return 'grass';
}

/* ------------------------------------------------------------------ */
/*  Obstacles (trees + rocks) in a spatial grid                         */
/* ------------------------------------------------------------------ */
const CELL = 16;
const GRID = new Map();
const cellKey = (cx, cz) => (cx + 200) * 1000 + (cz + 200);
function addObstacle(o) {
  const k = cellKey(Math.floor(o.x / CELL), Math.floor(o.z / CELL));
  let a = GRID.get(k); if (!a) { a = []; GRID.set(k, a); }
  a.push(o);
}
export function queryObstacles(x, z, out) {
  out.length = 0;
  const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const a = GRID.get(cellKey(cx + dx, cz + dz));
    if (a) for (const o of a) out.push(o);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Textures                                                            */
/* ------------------------------------------------------------------ */
function detailTexture(size, repeat) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const v = 205 + hash2(x, y) * 40 + Math.sin((x / size) * 25.13) * Math.sin((y / size) * 18.85) * 10;
    const i = (y * size + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

function waterNormal(n = 128) {
  const data = new Uint8Array(n * n * 4);
  const hf = (u, v) => 0.5 * Math.sin(6.2832 * (3 * u + 2 * v)) + 0.3 * Math.sin(6.2832 * (5 * u - 4 * v + 0.3)) + 0.2 * Math.sin(6.2832 * (9 * u + 7 * v + 0.7));
  const e = 1 / n;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n, v = y / n;
    const nx = -(hf(u + e, v) - hf(u - e, v)) * 3, ny = -(hf(u, v + e) - hf(u, v - e)) * 3, nz = 1;
    const l = Math.hypot(nx, ny, nz), i = (y * n + x) * 4;
    data[i] = (nx / l * 0.5 + 0.5) * 255; data[i + 1] = (ny / l * 0.5 + 0.5) * 255; data[i + 2] = (nz / l * 0.5 + 0.5) * 255; data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(140, 140); t.needsUpdate = true;
  return t;
}

/* ------------------------------------------------------------------ */
/*  Terrain + water                                                     */
/* ------------------------------------------------------------------ */
function buildTerrain(seg) {
  const geo = new THREE.PlaneGeometry(WORLD.size, WORLD.size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();

  const nor = geo.attributes.normal, colors = new Float32Array(pos.count * 3), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i), h = pos.getY(i);
    const s = surfaceAt(x, z, h, nor.getY(i));
    c.setHex(SURF[s].col);
    const v = 0.85 + (fbm(x * 0.09, z * 0.09, 2) - 0.5) * 0.5;
    colors[i * 3] = c.r * v; colors[i * 3 + 1] = c.g * v; colors[i * 3 + 2] = c.b * v;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, map: detailTexture(256, 170), roughness: 1, metalness: 0 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

function buildWater() {
  const geo = new THREE.PlaneGeometry(1400, 1400).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({
    color: 0x2f7fa8, roughness: 0.12, metalness: 0.15, transparent: true, opacity: 0.8,
    normalMap: waterNormal(), normalScale: new THREE.Vector2(0.6, 0.6),
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.y = WORLD.water; m.renderOrder = 1;
  return m;
}

/* ------------------------------------------------------------------ */
/*  Forests + rocks                                                     */
/* ------------------------------------------------------------------ */
function buildVegetation(scene, q) {
  const rng = mulberry32(20261220);
  const dummy = new THREE.Object3D(), col = new THREE.Color(), n = new THREE.Vector3(), white = new THREE.Color(1, 1, 1);
  const span = WORLD.size - 60, sp = WORLD.spawn;

  // --- pines ---
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.34, 2.4, 6).translate(0, 1.2, 0);
  const foliGeo = mergeGeometries([
    new THREE.ConeGeometry(2.3, 3.4, 7).translate(0, 3.6, 0),
    new THREE.ConeGeometry(1.8, 3.0, 7).translate(0, 5.3, 0),
    new THREE.ConeGeometry(1.25, 2.6, 7).translate(0, 6.9, 0),
  ]);
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 }), q.trees);
  const foli = new THREE.InstancedMesh(foliGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }), q.trees);
  let cnt = 0;
  for (let t = 0; t < q.trees * 16 && cnt < q.trees; t++) {
    const x = (rng() - 0.5) * span, z = (rng() - 0.5) * span;
    const h = heightAt(x, z);
    if (h < 1.8 || h > 64) continue;
    if (fbm(x * 0.012 + 7, z * 0.012 + 3, 3) < 0.46) continue;       // forest clusters
    if (Math.hypot(x - sp.x, z - sp.z) < 35) continue;
    if (normalAt(x, z, n).y < 0.82) continue;
    const s = 0.8 + rng() * 0.9;
    dummy.position.set(x, h - 0.15, z);
    dummy.rotation.set(0, rng() * 6.28, 0);
    dummy.scale.set(s, s * (0.9 + rng() * 0.4), s);
    dummy.updateMatrix();
    trunks.setMatrixAt(cnt, dummy.matrix); foli.setMatrixAt(cnt, dummy.matrix);
    col.setHSL(0.07, 0.4, 0.12 + rng() * 0.06); trunks.setColorAt(cnt, col);
    col.setHSL(0.28 + rng() * 0.07, 0.5, 0.14 + rng() * 0.08);
    col.lerp(white, clamp((h - 38) / 22, 0, 0.85));                  // snowy trees up high
    foli.setColorAt(cnt, col);
    addObstacle({ x, z, r: 0.5 * s, top: 9, y: h });
    cnt++;
  }
  trunks.count = foli.count = cnt;
  for (const m of [trunks, foli]) { m.castShadow = q.shadows; m.frustumCulled = false; scene.add(m); }

  // --- rocks / boulders ---
  const rockGeo = new THREE.IcosahedronGeometry(1, 1);
  const rp = rockGeo.attributes.position;
  for (let i = 0; i < rp.count; i++) {
    const x = rp.getX(i), y = rp.getY(i), z = rp.getZ(i);
    const d = 0.78 + 0.4 * vnoise(x * 2.1 + 5, y * 2.3 + z * 1.7);
    rp.setXYZ(i, x * d, y * d, z * d);
  }
  rockGeo.computeVertexNormals();
  const rocks = new THREE.InstancedMesh(rockGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true }), q.rocks);
  let rc = 0;
  for (let t = 0; t < q.rocks * 20 && rc < q.rocks; t++) {
    const x = (rng() - 0.5) * span, z = (rng() - 0.5) * span;
    const h = heightAt(x, z);
    if (h < -0.3 || Math.hypot(x - sp.x, z - sp.z) < 30) continue;
    const ny = normalAt(x, z, n).y;
    if (ny > 0.9 && rng() > 0.22) continue;                           // more rocks on slopes
    const s = 0.7 + Math.pow(rng(), 2) * 3.8, sy = s * (0.6 + rng() * 0.4);
    dummy.position.set(x, h + sy * 0.25, z);
    dummy.rotation.set(rng() * 0.4, rng() * 6.28, rng() * 0.4);
    dummy.scale.set(s, sy, s * (0.8 + rng() * 0.4));
    dummy.updateMatrix();
    rocks.setMatrixAt(rc, dummy.matrix);
    const g = 0.38 + rng() * 0.22; col.setRGB(g, g * 0.97, g * 0.92); rocks.setColorAt(rc, col);
    addObstacle({ x, z, r: s * 0.85, top: sy * 1.1, y: h });
    rc++;
  }
  rocks.count = rc; rocks.castShadow = q.shadows; rocks.receiveShadow = q.shadows; rocks.frustumCulled = false;
  scene.add(rocks);
}

/* ------------------------------------------------------------------ */
/*  Coins                                                               */
/* ------------------------------------------------------------------ */
class Coins {
  constructor(scene, count = 30) {
    this.list = []; this.count = count;
    const geo = new THREE.TorusGeometry(0.7, 0.16, 8, 20);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({
      color: 0xffc640, emissive: 0xaa6a00, emissiveIntensity: 0.7, metalness: 0.8, roughness: 0.3 }), count);
    this.beam = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.12, 0.12, 40, 6).translate(0, 20, 0),
      new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.18, depthWrite: false }), count);
    this.mesh.frustumCulled = this.beam.frustumCulled = false;
    this.dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) this.list.push(this.spot());
    scene.add(this.mesh, this.beam);
  }
  spot() {
    const n = new THREE.Vector3();
    for (let t = 0; t < 80; t++) {
      const x = (Math.random() - 0.5) * 800, z = (Math.random() - 0.5) * 800, h = heightAt(x, z);
      if (h > 1.2 && h < 45 && normalAt(x, z, n).y > 0.9) return { x, z, y: h };
    }
    return { x: WORLD.spawn.x + 25, z: WORLD.spawn.z, y: heightAt(WORLD.spawn.x + 25, WORLD.spawn.z) };
  }
  update(t) {
    const d = this.dummy;
    this.list.forEach((c, i) => {
      d.position.set(c.x, c.y + 1.2 + Math.sin(t * 2 + i) * 0.15, c.z); d.rotation.set(0, t * 2 + i, 0); d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
      d.position.set(c.x, c.y, c.z); d.rotation.set(0, 0, 0); d.updateMatrix();
      this.beam.setMatrixAt(i, d.matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true; this.beam.instanceMatrix.needsUpdate = true;
  }
  collect(x, z, y) {
    let n = 0;
    this.list.forEach((c, i) => {
      if (Math.hypot(c.x - x, c.z - z) < 3.4 && Math.abs(c.y - y) < 6) { this.list[i] = this.spot(); n++; }
    });
    return n;
  }
}

/* ------------------------------------------------------------------ */
export async function buildWorld(scene, q, step) {
  await step(10, 'რელიეფი…');
  const terrain = buildTerrain(q.seg); scene.add(terrain);
  await step(35, 'მდინარეები და ტბა…');
  const water = buildWater(); scene.add(water);
  await step(50, 'ტყეები და ქვები…');
  buildVegetation(scene, q);
  await step(75, 'მონეტები…');
  const coins = new Coins(scene);
  return {
    terrain, water, coins,
    update(t) { water.material.normalMap.offset.set(t * 0.012, t * 0.007); coins.update(t); },
  };
}

export { lerp };
