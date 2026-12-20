import * as THREE from 'three';
import { smoothstep, clamp, mulberry32 } from './noise.js';

const wrap = (v, c, s) => c + ((((v - c + s / 2) % s) + s) % s) - s / 2;

export class Environment {
  constructor(scene, q) {
    this.scene = scene;
    this.hour = 9.5; this.timeMode = 'auto'; this.weatherMode = 'auto';
    this.rain = 0; this.snow = 0; this.cover = 0; this.target = 'clear'; this.timer = 70;
    this.day = 1; this.drift = 0; this.t = 0; this.terrainMat = null;
    this.sunDir = new THREE.Vector3(0, 1, 0);

    scene.fog = new THREE.FogExp2(0x9ec5ff, 0.0007);

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    if (q.shadows) {
      this.sun.castShadow = true;
      this.sun.shadow.mapSize.set(q.shadowSize, q.shadowSize);
      const c = this.sun.shadow.camera;
      c.left = -70; c.right = 70; c.top = 70; c.bottom = -70; c.near = 10; c.far = 500;
      this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.6;
    }
    scene.add(this.sun, this.sun.target);
    this.moon = new THREE.DirectionalLight(0x7f9fff, 0); scene.add(this.moon);
    this.hemi = new THREE.HemisphereLight(0x9ec5ff, 0x4a3b2a, 0.6); scene.add(this.hemi);

    // sky dome
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, sun: { value: new THREE.Vector3(0, 1, 0) }, sunCol: { value: new THREE.Color() } },
      vertexShader: `
        varying vec3 vD;
        void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 top; uniform vec3 hor; uniform vec3 sun; uniform vec3 sunCol; varying vec3 vD;
        void main(){
          vec3 d = normalize(vD);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 c = mix(hor, top, pow(h, 0.55));
          if (d.y < 0.0) c = hor;
          float s = max(dot(d, normalize(sun)), 0.0);
          c += sunCol * (pow(s, 4000.0) * 8.0 + pow(s, 10.0) * 0.22);
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1500, 32, 16), this.skyMat);
    this.dome.frustumCulled = false; this.dome.renderOrder = -10; scene.add(this.dome);

    // stars + moon
    const rng = mulberry32(99), sp = new Float32Array(1500 * 3);
    for (let i = 0; i < 1500; i++) {
      const u = rng() * 2 - 1, a = rng() * 6.283, r = Math.sqrt(1 - u * u);
      sp[i * 3] = Math.cos(a) * r * 1400; sp[i * 3 + 1] = Math.abs(u) * 1400; sp[i * 3 + 2] = Math.sin(a) * r * 1400;
    }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 2.4, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    this.stars.frustumCulled = false; this.stars.renderOrder = -9; scene.add(this.stars);
    this.moonMesh = new THREE.Mesh(new THREE.SphereGeometry(26, 16, 12), new THREE.MeshBasicMaterial({ color: 0xe6ecff, fog: false, transparent: true, opacity: 0, depthWrite: false }));
    this.moonMesh.frustumCulled = false; this.moonMesh.renderOrder = -8; scene.add(this.moonMesh);

    // clouds
    this.cloudCount = 60;
    this.clouds = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, transparent: true, opacity: 0.9 }), this.cloudCount);
    this.clouds.frustumCulled = false; scene.add(this.clouds);
    this.cloudData = [];
    for (let i = 0; i < this.cloudCount; i++) this.cloudData.push({ x: (rng() - 0.5) * 1400, y: 150 + rng() * 80, z: (rng() - 0.5) * 1400, sx: 35 + rng() * 45, sy: 9 + rng() * 6, sz: 25 + rng() * 30 });
    this.dummy = new THREE.Object3D();

    // rain
    this.RN = 3500;
    this.rdp = new Float32Array(this.RN * 3);
    for (let i = 0; i < this.RN; i++) { this.rdp[i * 3] = (rng() - 0.5) * 60; this.rdp[i * 3 + 1] = (rng() - 0.5) * 40; this.rdp[i * 3 + 2] = (rng() - 0.5) * 60; }
    this.rainPos = new Float32Array(this.RN * 6);
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rainMesh = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0x9fb4d0, transparent: true, opacity: 0.35 }));
    this.rainMesh.frustumCulled = false; this.rainMesh.visible = false; scene.add(this.rainMesh);

    // snow
    this.snowPos = new Float32Array(this.RN * 3);
    const ng = new THREE.BufferGeometry(); ng.setAttribute('position', new THREE.BufferAttribute(this.snowPos, 3));
    this.snowMesh = new THREE.Points(ng, new THREE.PointsMaterial({ color: 0xffffff, size: 0.22, transparent: true, opacity: 0.9, depthWrite: false }));
    this.snowMesh.frustumCulled = false; this.snowMesh.visible = false; scene.add(this.snowMesh);

    this.cTop = new THREE.Color(); this.cHor = new THREE.Color(); this.tmp = new THREE.Color();
    this.nightTop = new THREE.Color(0.01, 0.02, 0.06); this.dayTop = new THREE.Color(0.1, 0.28, 0.65);
    this.nightHor = new THREE.Color(0.03, 0.05, 0.1); this.dayHor = new THREE.Color(0.55, 0.7, 0.88);
    this.dusk = new THREE.Color(1.0, 0.42, 0.18); this.white = new THREE.Color(1, 1, 1); this.orange = new THREE.Color(1, 0.55, 0.28);
  }

  setTimeMode(m) { this.timeMode = m; if (m === 'day') this.hour = 12; if (m === 'night') this.hour = 0.5; }
  setWeatherMode(m) { this.weatherMode = m; }
  get dark() { return this.day < 0.45; }
  get clockText() {
    const h = Math.floor(this.hour), m = Math.floor((this.hour - h) * 60);
    return `${this.day > 0.4 ? '☀' : '🌙'} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  get weatherText() { return this.rain > 0.3 ? '🌧 წვიმა' : this.snow > 0.3 ? '❄ თოვლი' : ''; }

  update(dt, cam, focus) {
    this.t += dt;
    if (this.timeMode === 'auto') this.hour = (this.hour + dt * 0.04) % 24; // ~10 min per day

    if (this.weatherMode === 'auto') {
      this.timer -= dt;
      if (this.timer <= 0) { const r = Math.random(); this.target = r < 0.5 ? 'clear' : r < 0.78 ? 'rain' : 'snow'; this.timer = 60 + Math.random() * 80; }
    } else this.target = this.weatherMode;
    this.rain += clamp((this.target === 'rain' ? 1 : 0) - this.rain, -dt * 0.25, dt * 0.25);
    this.snow += clamp((this.target === 'snow' ? 1 : 0) - this.snow, -dt * 0.25, dt * 0.25);

    // sun / moon
    const a = ((this.hour - 6) / 24) * Math.PI * 2;
    this.sunDir.set(Math.cos(a), Math.sin(a), 0.35).normalize();
    const e = this.sunDir.y;
    const day = smoothstep(-0.14, 0.25, e), dusk = Math.exp(-Math.pow(e / 0.2, 2));
    this.day = day;
    const oc = Math.max(this.rain, this.snow * 0.8);

    this.cTop.copy(this.nightTop).lerp(this.dayTop, day);
    this.cHor.copy(this.nightHor).lerp(this.dayHor, day).lerp(this.dusk, dusk * 0.7 * (1 - oc * 0.6));
    this.tmp.setRGB(0.42, 0.45, 0.5).multiplyScalar(0.12 + 0.88 * day);
    this.cTop.lerp(this.tmp, oc * 0.75); this.cHor.lerp(this.tmp, oc * 0.8);

    const u = this.skyMat.uniforms;
    u.top.value.copy(this.cTop); u.hor.value.copy(this.cHor); u.sun.value.copy(this.sunDir);
    u.sunCol.value.copy(this.white).lerp(this.orange, dusk).multiplyScalar(day * (1 - oc));

    this.scene.fog.color.copy(this.cHor);
    this.scene.fog.density = 0.0007 + 0.0035 * this.rain + 0.0025 * this.snow;

    // lights follow the focus point (snapped so shadows don't swim)
    const fx = Math.round(focus.x / 4) * 4, fy = Math.round(focus.y / 4) * 4, fz = Math.round(focus.z / 4) * 4;
    this.sun.position.set(fx + this.sunDir.x * 200, fy + this.sunDir.y * 200, fz + this.sunDir.z * 200);
    this.sun.target.position.set(fx, fy, fz);
    this.sun.color.copy(this.white).lerp(this.orange, clamp(dusk * 0.8, 0, 1));
    this.sun.intensity = 3.4 * day * (1 - 0.75 * oc);
    this.moon.position.set(-this.sunDir.x * 100, -this.sunDir.y * 100, -this.sunDir.z * 100);
    this.moon.intensity = 0.55 * (1 - day) * (1 - 0.6 * oc);
    this.hemi.color.copy(this.cTop).lerp(this.white, 0.5);
    this.hemi.intensity = 0.18 + 0.9 * day * (1 - 0.35 * oc);

    // sky objects follow camera
    this.dome.position.copy(cam.position); this.stars.position.copy(cam.position);
    this.stars.material.opacity = (1 - day) * (1 - oc);
    this.moonMesh.position.set(cam.position.x - this.sunDir.x * 1300, cam.position.y - this.sunDir.y * 1300, cam.position.z - this.sunDir.z * 1300);
    this.moonMesh.material.opacity = (1 - day) * (1 - oc);

    // clouds
    this.drift += dt * 4;
    const cm = this.clouds.material;
    cm.color.copy(this.white).lerp(this.tmp.setRGB(0.4, 0.42, 0.46), oc * 0.7);
    for (let i = 0; i < this.cloudCount; i++) {
      const c = this.cloudData[i];
      this.dummy.position.set(wrap(c.x + this.drift, cam.position.x, 1400), c.y, wrap(c.z, cam.position.z, 1400));
      this.dummy.scale.set(c.sx, c.sy, c.sz); this.dummy.updateMatrix();
      this.clouds.setMatrixAt(i, this.dummy.matrix);
    }
    this.clouds.instanceMatrix.needsUpdate = true;

    // ground wetness / snow cover
    if (this.terrainMat) {
      const w = this.rain, m = this.terrainMat;
      m.color.setRGB(1 - 0.3 * w, 1 - 0.3 * w, 1 - 0.28 * w);
      m.roughness = 1 - 0.35 * w;
      this.cover = clamp(this.cover + (this.snow > 0.5 ? dt * 0.03 : -dt * 0.01), 0, 1);
      m.emissive.setRGB(0.55, 0.6, 0.7).multiplyScalar(this.cover * 0.22 * day);
    }

    this.updatePrecip(dt, cam);
  }

  updatePrecip(dt, cam) {
    const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z, W = 60, H = 40;
    const dp = this.rdp;
    if (this.rain > 0.02) {
      this.rainMesh.visible = true;
      const n = Math.floor(this.RN * this.rain), P = this.rainPos;
      for (let i = 0; i < n; i++) {
        const k = i * 3;
        dp[k + 1] -= 38 * dt; dp[k] += 4 * dt;
        const x = (dp[k] = wrap(dp[k], cx, W)), y = (dp[k + 1] = wrap(dp[k + 1], cy, H)), z = (dp[k + 2] = wrap(dp[k + 2], cz, W));
        const j = i * 6;
        P[j] = x; P[j + 1] = y; P[j + 2] = z; P[j + 3] = x - 0.1; P[j + 4] = y + 0.9; P[j + 5] = z;
      }
      this.rainMesh.geometry.setDrawRange(0, n * 2);
      this.rainMesh.geometry.attributes.position.needsUpdate = true;
    } else this.rainMesh.visible = false;

    if (this.snow > 0.02) {
      this.snowMesh.visible = true;
      const n = Math.floor(this.RN * this.snow), P = this.snowPos;
      for (let i = 0; i < n; i++) {
        const k = i * 3;
        dp[k + 1] -= 2.6 * dt; dp[k] += Math.sin(this.t + i) * 0.6 * dt;
        const x = (dp[k] = wrap(dp[k], cx, W)), y = (dp[k + 1] = wrap(dp[k + 1], cy, H)), z = (dp[k + 2] = wrap(dp[k + 2], cz, W));
        P[k] = x; P[k + 1] = y; P[k + 2] = z;
      }
      this.snowMesh.geometry.setDrawRange(0, n);
      this.snowMesh.geometry.attributes.position.needsUpdate = true;
    } else this.snowMesh.visible = false;
  }
}
