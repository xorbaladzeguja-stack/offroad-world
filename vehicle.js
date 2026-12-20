import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { heightAt, normalAt, surfaceAt, SURF, WORLD, queryObstacles } from './world.js';

const V3 = THREE.Vector3;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* Data-driven vehicle definitions - add more 4x4s here later */
export const VEHICLES = [
  {
    id: 'crawler', name: 'ROCK CRAWLER 4X4',
    mass: 2200, power: 11500, brake: 16000, vmax: 34, vrev: 9,
    k: 30000, c: 4800, travel: 0.55, R: 0.5,
    // wheel mounts (local): +x = left, +z = forward. order: FL, FR, RL, RR
    mounts: [[1.05, -0.25, 1.45], [-1.05, -0.25, 1.45], [1.05, -0.25, -1.45], [-1.05, -0.25, -1.45]],
    inertia: [5200, 5600, 2300], // pitch(x), yaw(y), roll(z)
  },
];

/* ------------------------------------------------------------------ */
/*  3D model                                                            */
/* ------------------------------------------------------------------ */
function buildModel(def, color) {
  const group = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.35 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.8, metalness: 0.2 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.35, metalness: 0.9 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x0b1a24, roughness: 0.05, metalness: 0.6, transparent: true, opacity: 0.4 });
  const lamp = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2c0, emissiveIntensity: 0.3 });
  const tail = new THREE.MeshStandardMaterial({ color: 0x440000, emissive: 0xff1010, emissiveIntensity: 0.4 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.95 });

  const box = (w, h, d, mat, x = 0, y = 0, z = 0, parent = group) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m;
  };

  // body
  box(1.9, 0.75, 4.3, paint, 0, -0.125, 0);               // lower body  y -0.5 .. 0.25
  box(0.06, 0.5, 1.95, paint, 0.9, 0.5, -0.6);            // doors / sides
  box(0.06, 0.5, 1.95, paint, -0.9, 0.5, -0.6);
  box(1.8, 0.5, 0.06, paint, 0, 0.5, -1.58);              // rear wall
  box(1.8, 0.07, 2.1, paint, 0, 1.03, -0.6);              // roof
  for (const sx of [-1, 1]) {                             // pillars
    box(0.07, 0.8, 0.07, paint, sx * 0.86, 0.65, 0.38);
    box(0.07, 0.8, 0.07, paint, sx * 0.86, 0.65, -0.3);
    box(0.07, 0.8, 0.07, paint, sx * 0.86, 0.65, -1.55);
  }
  // glass
  const glass = [
    box(1.7, 0.38, 0.04, glassMat, 0, 0.82, 0.42),
    box(1.6, 0.3, 0.04, glassMat, 0, 0.84, -1.56),
    box(0.03, 0.32, 1.7, glassMat, 0.88, 0.86, -0.55),
    box(0.03, 0.32, 1.7, glassMat, -0.88, 0.86, -0.55),
  ];
  // interior
  box(1.7, 0.22, 0.45, dark, 0, 0.42, 0.28);              // dashboard
  box(0.5, 0.45, 0.5, dark, 0.42, 0.3, -0.45);            // driver seat
  box(0.5, 0.6, 0.12, dark, 0.42, 0.72, -0.72);
  box(0.5, 0.45, 0.5, dark, -0.42, 0.3, -0.45);
  box(0.5, 0.6, 0.12, dark, -0.42, 0.72, -0.72);
  box(1.6, 0.4, 0.5, dark, 0, 0.3, -1.25);                // rear bench
  const steerGroup = new THREE.Group(); steerGroup.position.set(0.42, 0.62, 0.02); steerGroup.rotation.x = -0.9;
  const steerWheel = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.022, 8, 20), dark);
  steerGroup.add(steerWheel); group.add(steerGroup);

  // hood (pivot so damage can crumple it)
  const hood = new THREE.Group(); hood.position.set(0, 0.3, 0.4); group.add(hood);
  box(1.8, 0.25, 1.7, paint, 0, 0.125, 0.85, hood);
  const scoop = box(0.5, 0.12, 0.4, dark, 0, 0.31, 0.9, hood);

  // bumpers, lights
  box(1.95, 0.3, 0.25, dark, 0, -0.3, 2.25);
  box(1.95, 0.3, 0.25, dark, 0, -0.3, -2.25);
  box(1.1, 0.28, 0.04, dark, 0, 0.0, 2.17);               // grille
  const lamps = [];
  for (const sx of [-1, 1]) {
    const l = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.1, 14).rotateX(Math.PI / 2), lamp);
    l.position.set(sx * 0.7, 0.08, 2.17); group.add(l); lamps.push(l);
    box(0.18, 0.2, 0.06, tail, sx * 0.8, 0.05, -2.17);
    box(0.3, 0.1, 1.2, dark, sx * 1.0, 0.27, 1.45);        // fender flares
    box(0.3, 0.1, 1.2, dark, sx * 1.0, 0.27, -1.45);
  }
  const lightbar = box(1.3, 0.09, 0.12, lamp, 0, 1.12, 0.2);
  const snorkel = box(0.1, 1.0, 0.1, dark, -0.96, 0.6, 0.55);

  const bullbar = new THREE.Group(); group.add(bullbar);
  box(1.6, 0.08, 0.08, metal, 0, -0.05, 2.45, bullbar);
  box(1.6, 0.08, 0.08, metal, 0, 0.3, 2.42, bullbar);
  box(0.08, 0.5, 0.08, metal, 0.7, 0.12, 2.43, bullbar);
  box(0.08, 0.5, 0.08, metal, -0.7, 0.12, 2.43, bullbar);

  const rack = new THREE.Group(); group.add(rack);
  box(0.06, 0.06, 2.0, metal, 0.7, 1.12, -0.6, rack);
  box(0.06, 0.06, 2.0, metal, -0.7, 1.12, -0.6, rack);
  for (const z of [-1.4, -0.6, 0.0]) box(1.5, 0.05, 0.05, metal, 0, 1.12, z, rack);

  // wheels
  const R = def.R;
  const parts = [new THREE.CylinderGeometry(R, R, 0.42, 24).rotateZ(Math.PI / 2)];
  for (let i = 0; i < 18; i++) {
    const g = new THREE.BoxGeometry(0.44, 0.13, 0.16).translate(0, R + 0.03, 0).rotateX((i / 18) * Math.PI * 2);
    parts.push(g);
  }
  const tireGeo = mergeGeometries(parts);
  const rimGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.44, 16).rotateZ(Math.PI / 2);
  const spokeGeoA = new THREE.BoxGeometry(0.46, 0.5, 0.07), spokeGeoB = new THREE.BoxGeometry(0.46, 0.07, 0.5);
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.3, metalness: 0.9 });

  const wheels = def.mounts.map((m) => {
    const pivot = new THREE.Group(), spin = new THREE.Group();
    const tire = new THREE.Mesh(tireGeo, tireMat); tire.castShadow = true;
    spin.add(tire, new THREE.Mesh(rimGeo, rimMat), new THREE.Mesh(spokeGeoA, dark), new THREE.Mesh(spokeGeoB, dark));
    pivot.add(spin); pivot.position.set(m[0], m[1] - def.travel, m[2]); group.add(pivot);
    return { pivot, spin };
  });
  const spare = new THREE.Mesh(tireGeo, tireMat); spare.rotation.y = Math.PI / 2; spare.position.set(0, 0.3, -2.62); spare.castShadow = true;
  group.add(spare);

  // headlight beams
  const spots = [];
  for (const sx of [-1, 1]) {
    const s = new THREE.SpotLight(0xfff1cc, 0, 90, 0.55, 0.6, 1.2);
    s.position.set(sx * 0.7, 0.1, 2.2); s.target.position.set(sx * 0.7, -1.5, 22);
    group.add(s, s.target); spots.push(s);
  }
  return { group, paint, hood, scoop, lightbar, snorkel, bullbar, rack, glass, wheels, steerWheel, lamp, tail, spots };
}

/* ------------------------------------------------------------------ */
/*  Vehicle: rigid body + 4 spring/damper wheels + tyre friction        */
/* ------------------------------------------------------------------ */
export class Vehicle {
  constructor(def, save) {
    this.def = def;
    this.model = buildModel(def, save.color);
    this.group = this.model.group;
    this.pos = new V3(); this.quat = new THREE.Quaternion(); this.vel = new V3(); this.ang = new V3();
    this.wheels = def.mounts.map((m, i) => ({
      mount: new V3(m[0], m[1], m[2]), front: i < 2, rear: i >= 2,
      contact: false, susp: def.travel, vis: def.travel, spin: 0, surf: 'grass', slide: 0, wpos: new V3(),
    }));
    // body corner points for ground collision (roof, underside, bumpers)
    const cp = [[0.95, -0.5, 2.1], [-0.95, -0.5, 2.1], [0.95, -0.5, -2.1], [-0.95, -0.5, -2.1],
      [0.9, 1.05, 0.3], [-0.9, 1.05, 0.3], [0.9, 1.05, -1.6], [-0.9, 1.05, -1.6], [0, 0.4, 2.4], [0, 0.4, -2.4]];
    this.corners = cp.map((p) => ({ v: new V3(p[0], p[1], p[2]), touch: false }));
    this.health = 100; this.steerAngle = 0; this.speed = 0; this.fwdSpeed = 0; this.hit = 0;
    this.wetness = 0; this.dirty = true; this.lightsOn = false; this.cockpit = false;
    this.baseColor = new THREE.Color(save.color);
    this._n = new V3(); this._n2 = new V3(); this._o = [];
    this.applyUpgrades(save);
    this.updateDamageVisual();
  }

  applyUpgrades(save) {
    const u = save.upgrades, d = this.def, m = this.model;
    this.power = d.power * (1 + 0.12 * u.engine);
    this.gripMul = 1 + 0.07 * u.tires;
    this.k = d.k * (1 + 0.08 * u.susp);
    this.c = d.c * (1 + 0.1 * u.susp);
    this.S = d.travel + 0.03 * u.susp;
    this.armor = 1 - 0.1 * u.armor;
    m.snorkel.visible = u.engine >= 1; m.scoop.visible = u.engine >= 2;
    m.bullbar.visible = u.armor >= 1; m.rack.visible = u.armor >= 2;
    m.lightbar.visible = u.susp >= 1;
    this.setPaint(save.color);
  }

  setPaint(hex) { this.baseColor.set(hex); this.updateDamageVisual(); }

  updateDamageVisual() {
    const dmg = 1 - this.health / 100;
    this.model.paint.color.copy(this.baseColor).lerp(new THREE.Color(0x3a302a), dmg * 0.6);
    this.model.hood.rotation.x = this.health < 40 ? -(0.1 + (40 - this.health) * 0.006) : 0;
  }

  damage(a) { this.health = Math.max(0, this.health - a * this.armor); this.dirty = true; }
  setLights(on) {
    this.lightsOn = on;
    this.model.spots.forEach((s) => { s.intensity = on ? 70 : 0; });
    this.model.lamp.emissiveIntensity = on ? 2.2 : 0.3;
    this.model.tail.emissiveIntensity = on ? 1.4 : 0.4;
  }
  setCockpit(on) { this.cockpit = on; this.model.glass.forEach((g) => { g.visible = !on; }); }

  reset(x, z, yaw) {
    this.pos.set(x, heightAt(x, z) + 1.5, z);
    this.quat.setFromAxisAngle(new V3(0, 1, 0), yaw);
    this.vel.set(0, 0, 0); this.ang.set(0, 0, 0); this.steerAngle = 0;
    this.wheels.forEach((w) => { w.susp = w.vis = this.S * 0.8; });
    this.syncMesh(1 / 60);
  }

  unflip() {
    const f = new V3(0, 0, 1).applyQuaternion(this.quat);
    this.quat.setFromAxisAngle(new V3(0, 1, 0), Math.atan2(f.x, f.z));
    this.pos.y += 2.5; this.vel.set(0, 0, 0); this.ang.set(0, 0, 0);
  }

  step(dt, inp) {
    const d = this.def, m = d.mass, q = this.quat, S = this.S, R = d.R;
    const up = new V3(0, 1, 0).applyQuaternion(q);
    const fwd = new V3(0, 0, 1).applyQuaternion(q);
    const fwdSpeed = this.vel.dot(fwd);
    this.fwdSpeed = fwdSpeed; this.speed = this.vel.length();

    // steering (speed sensitive) + damaged pull
    const maxAng = 0.6 / (1 + Math.abs(fwdSpeed) * 0.06);
    const rate = 2.6 * dt;
    this.steerAngle += clamp(inp.steer * maxAng - this.steerAngle, -rate, rate);
    const pull = (1 - this.health / 100) * 0.05;

    // pedals
    let drive = 0, brake = 0;
    if (inp.gas > 0) { if (fwdSpeed < -1.2) brake = inp.gas; else drive = inp.gas; }
    if (inp.brake > 0) { if (fwdSpeed > 1.2) brake = Math.max(brake, inp.brake); else drive = -inp.brake; }

    // engine power: damage + water
    let eng = this.power * (0.35 + 0.65 * this.health / 100);
    const wet = WORLD.water - (this.pos.y + 0.1);
    if (wet > 0) eng *= Math.max(0, 1 - wet * 1.2);

    const F = new V3(0, -9.81 * m, 0), T = new V3();

    /* ---- wheels ---- */
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const mount = w.mount.clone().applyQuaternion(q).add(this.pos);
      const r = mount.clone().sub(this.pos);
      const gy = heightAt(mount.x, mount.z);
      w.contact = false;
      if (up.y < 0.2) continue;
      const dist = (mount.y - gy) / up.y;
      let comp = S + R - dist;
      if (comp <= 0) { w.susp = S; w.spin += (this.fwdSpeed / R) * dt * 0.9; continue; }
      comp = Math.min(comp, S + 0.12);
      w.contact = true; w.susp = Math.max(0.02, S - comp);

      const n = normalAt(mount.x, mount.z, this._n);
      const vp = this.ang.clone().cross(r).add(this.vel);
      let Fn = this.k * comp - this.c * vp.dot(n);
      if (comp > S * 0.9) Fn += (comp - S * 0.9) * this.k * 8;     // bump stop
      if (Fn < 0) Fn = 0;

      const wc = mount.clone().addScaledVector(up, -w.susp);           // wheel centre
      const gp = wc.clone().addScaledVector(up, -R);                  // contact point
      w.wpos.copy(gp);
      const surfName = surfaceAt(wc.x, wc.z, gy, n.y);
      w.surf = surfName;
      const sf = SURF[surfName];
      let mu = sf.mu * this.gripMul * (1 - 0.15 * this.wetness);

      const rt = gp.clone().addScaledVector(up, 0.35).sub(this.pos);  // tyre force application point
      const vw = this.ang.clone().cross(rt).add(this.vel);

      const f = fwd.clone().addScaledVector(n, -fwd.dot(n));
      if (f.lengthSq() < 1e-4) f.set(0, 0, 1);
      f.normalize();
      if (w.front) f.applyAxisAngle(n, this.steerAngle + pull);
      const lat = new V3().crossVectors(n, f);
      const vlong = vw.dot(f), vlat = vw.dot(lat);

      let Fx = 0;
      if (drive !== 0) {
        const fc = drive > 0 ? clamp(1 - fwdSpeed / d.vmax, 0, 1) : clamp(1 + fwdSpeed / d.vrev, 0, 1);
        Fx += drive * eng * 0.25 * fc;
      }
      if (brake > 0) { const bf = brake * d.brake * 0.25; Fx -= clamp(vlong * 2500, -bf, bf); }
      if (inp.hand && w.rear) { Fx -= vlong * 3500; mu *= 0.6; }
      Fx -= vlong * 35 * sf.rr;
      if (drive === 0 && brake === 0) {
        Fx -= clamp(vlong * 260, -1500, 1500);
        const hold = 1 - clamp(Math.abs(fwdSpeed) / 1.5, 0, 1);
        Fx -= vlong * 9000 * hold * hold;                              // static hold on slopes
      }
      const sub = clamp((WORLD.water - wc.y) / (R * 2), 0, 1.2);       // wading drag
      if (sub > 0) { Fx -= vlong * 350 * sub; mu *= 0.85; }
      let Fy = -vlat * 8000 * (inp.hand && w.rear ? 0.35 : 1);

      const maxF = mu * Fn, mag = Math.hypot(Fx, Fy);
      if (mag > maxF) { const s = maxF / Math.max(mag, 1e-6); Fx *= s; Fy *= s; }
      w.slide = Math.abs(vlat) + (Math.abs(Fx) > maxF * 0.85 ? 2.5 : 0);

      const fN = n.clone().multiplyScalar(Fn);
      const fT = f.clone().multiplyScalar(Fx).addScaledVector(lat, Fy);
      F.add(fN).add(fT);
      T.add(new V3().crossVectors(wc.clone().sub(this.pos), fN));
      T.add(new V3().crossVectors(rt, fT));
      w.spin += (vlong / R) * dt;
    }

    /* ---- body vs ground ---- */
    for (const cp of this.corners) {
      const p = cp.v.clone().applyQuaternion(q).add(this.pos);
      const gy = heightAt(p.x, p.z), pen = gy - p.y;
      if (pen <= 0) { cp.touch = false; continue; }
      const n = normalAt(p.x, p.z, this._n2), r = p.clone().sub(this.pos);
      const vp = this.ang.clone().cross(r).add(this.vel), vn = vp.dot(n);
      const Fn = Math.max(0, pen * 70000 - vn * 3500);
      const vt = vp.clone().addScaledVector(n, -vn);
      const force = n.clone().multiplyScalar(Fn).addScaledVector(vt, -1800);
      F.add(force); T.add(new V3().crossVectors(r, force));
      if (!cp.touch && vn < -4) { this.damage((-vn - 4) * 2.2); this.hit = Math.max(this.hit, -vn); }
      cp.touch = true;
    }

    /* ---- trees / rocks ---- */
    const lat3 = [-1.4, 0, 1.5];
    for (const lz of lat3) {
      const c = new V3(0, 0, lz).applyQuaternion(q).add(this.pos);
      for (const o of queryObstacles(c.x, c.z, this._o)) {
        if (this.pos.y - 0.4 > o.y + o.top) continue;
        const dx = c.x - o.x, dz = c.z - o.z, dd = Math.hypot(dx, dz), minD = o.r + 1.05;
        if (dd >= minD || dd < 1e-4) continue;
        const nx = dx / dd, nz = dz / dd, pen = minD - dd;
        this.pos.x += nx * pen; this.pos.z += nz * pen;
        const vn = this.vel.x * nx + this.vel.z * nz;
        if (vn < 0) {
          this.vel.x -= 1.25 * vn * nx; this.vel.z -= 1.25 * vn * nz;
          if (-vn > 3) { this.damage((-vn - 3) * 3.2); this.hit = Math.max(this.hit, -vn); }
        }
      }
    }

    /* ---- drag, damping, integration ---- */
    F.addScaledVector(this.vel, -0.6 * this.vel.length());
    T.addScaledVector(this.ang, -900);

    this.vel.addScaledVector(F, dt / m);
    const qi = q.clone().invert(), I = d.inertia;
    const Tl = T.applyQuaternion(qi), wl = this.ang.clone().applyQuaternion(qi);
    Tl.sub(new V3().crossVectors(wl, new V3(I[0] * wl.x, I[1] * wl.y, I[2] * wl.z)));
    wl.x += (Tl.x / I[0]) * dt; wl.y += (Tl.y / I[1]) * dt; wl.z += (Tl.z / I[2]) * dt;
    this.ang.copy(wl).applyQuaternion(q);
    this.pos.addScaledVector(this.vel, dt);
    const wq = new THREE.Quaternion(this.ang.x * dt * 0.5, this.ang.y * dt * 0.5, this.ang.z * dt * 0.5, 0).multiply(q);
    q.set(q.x + wq.x, q.y + wq.y, q.z + wq.z, q.w + wq.w).normalize();

    // map limits + safety
    const lim = WORLD.half - 15;
    if (Math.abs(this.pos.x) > lim) { this.pos.x = Math.sign(this.pos.x) * lim; this.vel.x *= -0.3; }
    if (Math.abs(this.pos.z) > lim) { this.pos.z = Math.sign(this.pos.z) * lim; this.vel.z *= -0.3; }
    if (this.pos.y < heightAt(this.pos.x, this.pos.z) - 6) this.reset(this.pos.x, this.pos.z, Math.atan2(fwd.x, fwd.z));
  }

  syncMesh(dt) {
    this.group.position.copy(this.pos);
    this.group.quaternion.copy(this.quat);
    const k = Math.min(1, dt * 30);
    this.wheels.forEach((w, i) => {
      w.vis += (w.susp - w.vis) * k;
      const mw = this.model.wheels[i];
      mw.pivot.position.set(w.mount.x, w.mount.y - w.vis, w.mount.z);
      mw.pivot.rotation.y = w.front ? this.steerAngle : 0;
      mw.spin.rotation.x = w.spin;
    });
    this.model.steerWheel.rotation.z = -this.steerAngle * 6;
  }
}
