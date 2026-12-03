import * as THREE from "./vendor/three.module.min.js";

/**
 * Three.js Micro-3D Living Bedroom Sanctuary
 * - Stylized nocturnal architectural cutaway bedroom (large hero centerpiece)
 * - Articulated 3D mini-character:
 *     - Asleep / Likely Asleep: tucked in bed with cozy closed eyes, soft breathing,
 *       floating Zzz motes, and smooth random transitions across 4 sleeping poses
 *       (supine, left curl, right curl, relaxed sprawl).
 *     - Awake / Just Woke: neatly folded duvet while the character walks smoothly
 *       between 5 bedroom waypoints (window view, rug stretch, nightstand check,
 *       plant corner, sitting on bed edge) with articulated walking gait & idle motions.
 * - Real-time local timezone window sky (night stars & moon -> dawn sunrise ->
 *   blue daytime sky with soft clouds & sunlight -> amber sunset -> night).
 */

function createRoundedBox(w, h, d, radius = 0.045, smoothness = 4) {
  const shape = new THREE.Shape();
  const eps = 0.0001;
  const r = Math.max(0.002, Math.min(radius - eps, w / 2 - eps, h / 2 - eps));
  shape.absarc(r, r, r, -Math.PI, -Math.PI / 2, false);
  shape.absarc(w - r, r, r, -Math.PI / 2, 0, false);
  shape.absarc(w - r, h - r, r, 0, Math.PI / 2, false);
  shape.absarc(r, h - r, r, Math.PI / 2, Math.PI, false);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.002, d - r * 2),
    bevelEnabled: true,
    bevelSegments: smoothness * 2,
    steps: 1,
    bevelSize: r,
    bevelThickness: r,
    curveSegments: smoothness,
  });
  geo.center();
  return geo;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function createZzzTexture() {
  const c = document.createElement("canvas");
  c.width = 96;
  c.height = 96;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 96, 96);
  ctx.font = "700 54px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(116, 214, 255, 0.85)";
  ctx.shadowBlur = 14;
  ctx.fillStyle = "rgba(214, 242, 255, 0.92)";
  ctx.fillText("Z", 48, 50);
  return new THREE.CanvasTexture(c);
}

function createCloudTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 256, 128);

  // Unified soft puffy cloud silhouette painted cleanly with radial gradients (no seam overlap)
  const puffs = [
    [92, 74, 44],
    [134, 60, 52],
    [176, 76, 38],
    [128, 82, 46],
  ];
  for (const [cx, cy, r] of puffs) {
    const g = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r);
    g.addColorStop(0, "rgba(248, 252, 255, 0.92)");
    g.addColorStop(0.65, "rgba(232, 245, 255, 0.65)");
    g.addColorStop(1, "rgba(220, 240, 255, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function createGlowTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 14, 64, 64, 64);
  g.addColorStop(0, "rgba(255, 255, 255, 0.72)");
  g.addColorStop(0.45, "rgba(255, 255, 255, 0.24)");
  g.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

// Continuous 24h Sky & Lighting Keyframes (hour in [0, 24])
const SKY_KEYS = [
  {
    h: 0,
    top: "#030816",
    bot: "#0d254d",
    lightCol: "#67beff",
    lightInt: 1.9,
    ambCol: "#1a2d4c",
    ambInt: 1.15,
    hemiTop: "#5ea8e6",
    hemiInt: 0.95,
    beamOp: 0.16,
    starOp: 0.95,
    cloudOp: 0.0,
    lampAuto: 0.45,
    isDay: false,
  },
  {
    h: 5.0,
    top: "#071126",
    bot: "#1c335e",
    lightCol: "#7eb8f0",
    lightInt: 1.8,
    ambCol: "#1f304d",
    ambInt: 1.18,
    hemiTop: "#6fa6d9",
    hemiInt: 1.0,
    beamOp: 0.15,
    starOp: 0.72,
    cloudOp: 0.0,
    lampAuto: 0.4,
    isDay: false,
  },
  {
    h: 6.5,
    top: "#1b335c",
    bot: "#e08458",
    lightCol: "#ffb570",
    lightInt: 2.65,
    ambCol: "#302f47",
    ambInt: 1.45,
    hemiTop: "#ffbe8c",
    hemiInt: 1.25,
    beamOp: 0.24,
    starOp: 0.14,
    cloudOp: 0.42,
    lampAuto: 0.25,
    isDay: true,
  },
  {
    h: 9.0,
    top: "#1f6eb5",
    bot: "#8ed3f8",
    lightCol: "#fff2d6",
    lightInt: 3.15,
    ambCol: "#2d4563",
    ambInt: 1.72,
    hemiTop: "#b5e6ff",
    hemiInt: 1.55,
    beamOp: 0.24,
    starOp: 0.0,
    cloudOp: 0.78,
    lampAuto: 0.0,
    isDay: true,
  },
  {
    h: 14.0,
    top: "#1a68b8",
    bot: "#96dbff",
    lightCol: "#fff6e3",
    lightInt: 3.3,
    ambCol: "#304a69",
    ambInt: 1.78,
    hemiTop: "#c4ecff",
    hemiInt: 1.6,
    beamOp: 0.22,
    starOp: 0.0,
    cloudOp: 0.82,
    lampAuto: 0.0,
    isDay: true,
  },
  {
    h: 17.5,
    top: "#223966",
    bot: "#e8844c",
    lightCol: "#ffa65c",
    lightInt: 2.7,
    ambCol: "#322f47",
    ambInt: 1.42,
    hemiTop: "#ffb47d",
    hemiInt: 1.22,
    beamOp: 0.24,
    starOp: 0.12,
    cloudOp: 0.45,
    lampAuto: 0.35,
    isDay: true,
  },
  {
    h: 19.0,
    top: "#08142b",
    bot: "#1d3560",
    lightCol: "#78b9f2",
    lightInt: 2.0,
    ambCol: "#1d2e4c",
    ambInt: 1.22,
    hemiTop: "#6ca6db",
    hemiInt: 1.0,
    beamOp: 0.16,
    starOp: 0.72,
    cloudOp: 0.0,
    lampAuto: 0.72,
    isDay: false,
  },
  {
    h: 22.0,
    top: "#030918",
    bot: "#0f2852",
    lightCol: "#67beff",
    lightInt: 1.9,
    ambCol: "#1a2d4c",
    ambInt: 1.15,
    hemiTop: "#5ea8e6",
    hemiInt: 0.95,
    beamOp: 0.16,
    starOp: 0.94,
    cloudOp: 0.0,
    lampAuto: 0.52,
    isDay: false,
  },
  {
    h: 24.0,
    top: "#030816",
    bot: "#0d254d",
    lightCol: "#67beff",
    lightInt: 1.9,
    ambCol: "#1a2d4c",
    ambInt: 1.15,
    hemiTop: "#5ea8e6",
    hemiInt: 0.95,
    beamOp: 0.16,
    starOp: 0.95,
    cloudOp: 0.0,
    lampAuto: 0.45,
    isDay: false,
  },
];

const _cA = new THREE.Color();
const _cB = new THREE.Color();

function sampleSkyAtHour(hourRaw) {
  const h = ((Number(hourRaw) % 24) + 24) % 24;
  let k0 = SKY_KEYS[0];
  let k1 = SKY_KEYS[SKY_KEYS.length - 1];
  for (let i = 0; i < SKY_KEYS.length - 1; i += 1) {
    if (h >= SKY_KEYS[i].h && h <= SKY_KEYS[i + 1].h) {
      k0 = SKY_KEYS[i];
      k1 = SKY_KEYS[i + 1];
      break;
    }
  }
  const span = Math.max(0.001, k1.h - k0.h);
  const t = (h - k0.h) / span;
  const blendCol = (a, b) => _cA.set(a).clone().lerp(_cB.set(b), t);

  const isDay = h >= 6.2 && h <= 18.4;
  // Arc sun across daytime [6..18.5], moon across night [18.5..6]
  let celestialY = 1.12;
  let celestialZ = -0.2;
  if (isDay) {
    const p = (h - 6.2) / 12.2;
    celestialY = 0.72 + Math.sin(p * Math.PI) * 0.62;
    celestialZ = lerp(0.55, -0.55, p);
  } else {
    const nightH = h >= 18.4 ? h - 18.4 : h + (24 - 18.4);
    const p = nightH / 11.8;
    celestialY = 0.78 + Math.sin(p * Math.PI) * 0.54;
    celestialZ = lerp(0.45, -0.45, p);
  }

  return {
    top: blendCol(k0.top, k1.top),
    bot: blendCol(k0.bot, k1.bot),
    lightCol: blendCol(k0.lightCol, k1.lightCol),
    lightInt: lerp(k0.lightInt, k1.lightInt, t),
    ambCol: blendCol(k0.ambCol, k1.ambCol),
    ambInt: lerp(k0.ambInt, k1.ambInt, t),
    hemiTop: blendCol(k0.hemiTop, k1.hemiTop),
    hemiInt: lerp(k0.hemiInt, k1.hemiInt, t),
    beamOp: lerp(k0.beamOp, k1.beamOp, t),
    starOp: lerp(k0.starOp, k1.starOp, t),
    cloudOp: lerp(k0.cloudOp, k1.cloudOp, t),
    lampAuto: lerp(k0.lampAuto, k1.lampAuto, t),
    isDay,
    celestialY,
    celestialZ,
  };
}

// 4 Randomized Sleeping Poses in Bed (pos is local to bedRoot; with Rx(-PI/2), head sits at pz - 0.73 right on pillow!)
const SLEEP_POSES = [
  {
    name: "supine",
    pos: [-0.26, 0.45, -0.02],
    bodyRotY: 0.14,
    bodyRotZ: 0.0,
    headRotY: 0.16,
    headRotX: 0.12,
    armL: [-2.68, 0, -0.34],
    armR: [-0.22, 0, 0.14],
    legL: [0.05, 0, -0.05],
    legR: [0.05, 0, 0.05],
  },
  {
    name: "side_left",
    pos: [-0.32, 0.45, -0.02],
    bodyRotY: 1.05,
    bodyRotZ: 0.05,
    headRotY: 0.16,
    headRotX: 0.14,
    armL: [-2.72, 0, -0.18],
    armR: [-2.52, 0, -0.22],
    legL: [0.35, 0, 0],
    legR: [0.5, 0, 0],
  },
  {
    name: "side_right",
    pos: [0.26, 0.45, -0.02],
    bodyRotY: -0.92,
    bodyRotZ: -0.05,
    headRotY: -0.18,
    headRotX: 0.14,
    armL: [-2.52, 0, 0.22],
    armR: [-2.72, 0, 0.2],
    legL: [0.5, 0, 0],
    legR: [0.35, 0, 0],
  },
  {
    name: "sprawl",
    pos: [0.22, 0.45, -0.02],
    bodyRotY: 0.22,
    bodyRotZ: -0.14,
    headRotY: 0.24,
    headRotX: 0.08,
    armL: [-0.25, 0, -0.16],
    armR: [-2.78, 0, 0.42],
    legL: [0.06, 0, -0.14],
    legR: [0.08, 0, 0.14],
  },
];

// 5 Awake Bedroom Waypoints (standing / looking out window / nightstand / plant / sitting on bed)
const AWAKE_SPOTS = [
  { name: "window", x: -1.36, z: -0.05, faceY: -Math.PI / 2, action: "gaze" },
  { name: "rug_center", x: -0.35, z: 1.24, faceY: 0.35, action: "stretch" },
  { name: "nightstand", x: 1.26, z: -0.22, faceY: Math.PI, action: "check_phone" },
  { name: "planter", x: -1.16, z: 0.88, faceY: -2.4, action: "idle" },
  { name: "bed_edge", x: 0.18, z: 1.06, faceY: 0.15, action: "sit" },
];

function createMiniCharacter() {
  const root = new THREE.Group();

  const skinMat = new THREE.MeshStandardMaterial({ color: "#f7d5be", roughness: 0.52 });
  const hairMat = new THREE.MeshStandardMaterial({ color: "#1d2738", roughness: 0.65 });
  const pajamaTopMat = new THREE.MeshStandardMaterial({ color: "#4da8e8", roughness: 0.68 });
  const pajamaBotMat = new THREE.MeshStandardMaterial({ color: "#284b7a", roughness: 0.72 });
  const slipperMat = new THREE.MeshStandardMaterial({ color: "#d8e6f7", roughness: 0.8 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: "#162033" });
  const blushMat = new THREE.MeshBasicMaterial({ color: "#f5989d", transparent: true, opacity: 0.45 });

  // Inner body pivot so we can smoothly switch standing upright vs lying horizontally
  const bodyRig = new THREE.Group();
  root.add(bodyRig);

  // Torso (cozy pajama sweater)
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.145, 0.22, 10, 18), pajamaTopMat);
  torso.position.y = 0.46;
  torso.castShadow = true;
  bodyRig.add(torso);

  // Neck + Head Group
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.73, 0);
  bodyRig.add(headGroup);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.165, 24, 20), skinMat);
  head.castShadow = true;
  headGroup.add(head);

  // Soft stylized hair cap
  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.172, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat,
  );
  hairCap.rotation.x = -0.22;
  hairCap.position.y = 0.012;
  headGroup.add(hairCap);

  // Bangs tuft
  const tuft = new THREE.Mesh(new THREE.SphereGeometry(0.055, 14, 12), hairMat);
  tuft.position.set(0.03, 0.13, 0.11);
  tuft.scale.set(1.2, 0.75, 0.8);
  headGroup.add(tuft);

  // Awake Open Eyes
  const awakeFace = new THREE.Group();
  const eyeGeo = new THREE.SphereGeometry(0.019, 10, 10);
  const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
  eyeL.position.set(-0.055, 0.01, 0.152);
  const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
  eyeR.position.set(0.055, 0.01, 0.152);
  awakeFace.add(eyeL, eyeR);
  headGroup.add(awakeFace);

  // Sleepy Closed Eyelids
  const sleepFace = new THREE.Group();
  const lidGeo = new THREE.BoxGeometry(0.042, 0.008, 0.01);
  const lidL = new THREE.Mesh(lidGeo, eyeMat);
  lidL.position.set(-0.055, 0.008, 0.158);
  lidL.rotation.z = -0.14;
  const lidR = new THREE.Mesh(lidGeo, eyeMat);
  lidR.position.set(0.055, 0.008, 0.158);
  lidR.rotation.z = 0.14;
  sleepFace.add(lidL, lidR);
  sleepFace.visible = false;
  headGroup.add(sleepFace);

  // Warm cheeks
  const cheekGeo = new THREE.CircleGeometry(0.022, 12);
  const cheekL = new THREE.Mesh(cheekGeo, blushMat);
  cheekL.position.set(-0.095, -0.025, 0.135);
  cheekL.rotation.y = -0.45;
  const cheekR = new THREE.Mesh(cheekGeo, blushMat);
  cheekR.position.set(0.095, -0.025, 0.135);
  cheekR.rotation.y = 0.45;
  headGroup.add(cheekL, cheekR);

  // Arms
  function makeArm(side) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.175, 0.56, 0);
    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.048, 0.17, 8, 12), pajamaTopMat);
    sleeve.position.y = -0.11;
    sleeve.castShadow = true;
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 10), skinMat);
    hand.position.y = -0.22;
    pivot.add(sleeve, hand);
    return pivot;
  }
  const armL = makeArm(-1);
  const armR = makeArm(1);
  bodyRig.add(armL, armR);

  // Legs
  function makeLeg(side) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.072, 0.3, 0);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.054, 0.18, 8, 12), pajamaBotMat);
    leg.position.y = -0.12;
    leg.castShadow = true;
    const foot = new THREE.Mesh(createRoundedBox(0.095, 0.055, 0.13, 0.02, 2), slipperMat);
    foot.position.set(0, -0.25, 0.02);
    pivot.add(leg, foot);
    return pivot;
  }
  const legL = makeLeg(-1);
  const legR = makeLeg(1);
  bodyRig.add(legL, legR);

  return {
    root,
    bodyRig,
    headGroup,
    awakeFace,
    sleepFace,
    armL,
    armR,
    legL,
    legR,
    pajamaTopMat,
  };
}

export function initBedroomDiorama(canvas, { onCharacterActivity } = {}) {
  const noop = {
    setState() {},
    setLocalHour() {},
    toggleNightLamp() {
      return false;
    },
    setScrubRatio() {},
    previewScrubInstant() {},
    clearPreview() {},
    cycleAction() {},
  };
  if (!canvas) return noop;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
  } catch {
    return noop;
  }

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(27, 1.6, 0.1, 45);
  const baseCamPos = new THREE.Vector3(5.05, 3.82, 6.05);
  camera.position.copy(baseCamPos);
  camera.lookAt(0.0, 0.42, 0.04);

  const root = new THREE.Group();
  root.rotation.y = -Math.PI * 0.2;
  scene.add(root);

  // =========================================================================
  // 1. Dark Nocturnal Architectural Bedroom Cutaway
  // =========================================================================
  const shellMat = new THREE.MeshStandardMaterial({ color: "#1d2f4a", roughness: 0.72, metalness: 0.08 });
  const innerWallMat = new THREE.MeshStandardMaterial({ color: "#233959", roughness: 0.7, metalness: 0.06 });
  const floorMat = new THREE.MeshStandardMaterial({ color: "#182840", roughness: 0.64, metalness: 0.1 });

  // Floor plinth
  const plinth = new THREE.Mesh(createRoundedBox(4.2, 0.16, 3.8, 0.06, 4), floorMat);
  plinth.position.set(0, -0.08, 0.1);
  plinth.receiveShadow = true;
  root.add(plinth);

  // Back wall
  const backWall = new THREE.Mesh(createRoundedBox(4.2, 2.25, 0.14, 0.04, 3), innerWallMat);
  backWall.position.set(0, 1.05, -1.73);
  backWall.receiveShadow = true;
  root.add(backWall);

  // Acoustic vertical wood-slate slats behind bed
  const slatMat = new THREE.MeshStandardMaterial({ color: "#2c466b", roughness: 0.62, metalness: 0.12 });
  for (let i = -6; i <= 6; i += 1) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(0.11, 1.78, 0.03), slatMat);
    slat.position.set(0.06 + i * 0.168, 0.98, -1.64);
    slat.castShadow = true;
    slat.receiveShadow = true;
    root.add(slat);
  }

  // Warm indirect ceiling cove light strip
  const coveMat = new THREE.MeshBasicMaterial({
    color: "#ffad54",
    transparent: true,
    opacity: 0.3,
    blending: THREE.AdditiveBlending,
  });
  const coveStrip = new THREE.Mesh(new THREE.PlaneGeometry(2.35, 0.15), coveMat);
  coveStrip.position.set(0.06, 1.9, -1.61);
  root.add(coveStrip);

  // Left Wall with Large Recessed Window (x = -2.03)
  const wBottom = new THREE.Mesh(createRoundedBox(0.14, 0.52, 3.8, 0.025, 2), shellMat);
  wBottom.position.set(-2.03, 0.26, 0.1);
  wBottom.receiveShadow = true;
  root.add(wBottom);

  const wTop = new THREE.Mesh(createRoundedBox(0.14, 0.36, 3.8, 0.025, 2), shellMat);
  wTop.position.set(-2.03, 1.98, 0.1);
  root.add(wTop);

  const wBack = new THREE.Mesh(createRoundedBox(0.14, 1.18, 0.88, 0.025, 2), shellMat);
  wBack.position.set(-2.03, 1.12, -1.36);
  root.add(wBack);

  const wFront = new THREE.Mesh(createRoundedBox(0.14, 1.18, 0.96, 0.025, 2), shellMat);
  wFront.position.set(-2.03, 1.12, 1.52);
  root.add(wFront);

  const sill = new THREE.Mesh(createRoundedBox(0.24, 0.05, 2.02, 0.015, 2), slatMat);
  sill.position.set(-1.99, 0.52, 0.06);
  root.add(sill);

  // =========================================================================
  // 2. Real-Time Local Day/Night Window Exterior (Sky, Sun/Moon, Stars, Clouds, Beam)
  // =========================================================================
  const skyUniforms = {
    uTop: { value: new THREE.Color("#030816") },
    uBot: { value: new THREE.Color("#0d254d") },
  };
  const skyPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(2.5, 1.65),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms,
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 uTop; uniform vec3 uBot; varying vec2 vUv; void main(){ gl_FragColor=vec4(mix(uBot,uTop,smoothstep(0.0,1.0,vUv.y)),1.0); }`,
      side: THREE.DoubleSide,
    }),
  );
  skyPlane.position.set(-2.28, 1.14, 0.06);
  skyPlane.rotation.y = Math.PI / 2;
  root.add(skyPlane);

  // Night Starfield outside window (two independent deterministic hashes -> natural scatter)
  const starGeo = new THREE.BufferGeometry();
  const starCount = 95;
  const starArr = new Float32Array(starCount * 3);
  const hash01 = (n) => {
    const s = Math.sin(n) * 43758.5453123;
    return s - Math.floor(s);
  };
  for (let i = 0; i < starCount; i += 1) {
    starArr[i * 3] = -2.23;
    starArr[i * 3 + 1] = 0.58 + hash01(i * 12.9898 + 1.37) * 1.14;
    starArr[i * 3 + 2] = 0.06 + (hash01(i * 78.233 + 4.91) - 0.5) * 1.98;
  }
  starGeo.setAttribute("position", new THREE.BufferAttribute(starArr, 3));
  const starMat = new THREE.PointsMaterial({ color: "#e8f6ff", size: 0.032, transparent: true, opacity: 0.9 });
  const starPoints = new THREE.Points(starGeo, starMat);
  root.add(starPoints);

  // Sun / Moon Disc + soft halo outside window
  const celestialMat = new THREE.MeshBasicMaterial({ color: "#dcf2ff", transparent: true, opacity: 0.96 });
  const celestialDisc = new THREE.Mesh(new THREE.CircleGeometry(0.15, 32), celestialMat);
  celestialDisc.position.set(-2.22, 1.18, -0.25);
  celestialDisc.rotation.y = Math.PI / 2;
  root.add(celestialDisc);

  const haloMat = new THREE.MeshBasicMaterial({
    map: createGlowTexture(),
    color: "#9fd8ff",
    transparent: true,
    opacity: 0.45,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const celestialHalo = new THREE.Mesh(new THREE.PlaneGeometry(0.68, 0.68), haloMat);
  celestialHalo.position.set(-2.225, 1.18, -0.25);
  celestialHalo.rotation.y = Math.PI / 2;
  root.add(celestialHalo);

  // Soft Daytime Clouds outside window (single smooth CanvasTexture per cloud — zero circle-overlap seams)
  const cloudGroup = new THREE.Group();
  cloudGroup.position.set(-2.2, 1.12, 0.06);
  const cloudTex = createCloudTexture();
  const cloudMat = new THREE.MeshBasicMaterial({
    map: cloudTex,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const clouds = [];
  const cloudSpecs = [
    { y: 0.26, z: -0.45, sx: 0.64, sy: 0.32 },
    { y: -0.02, z: 0.22, sx: 0.72, sy: 0.36 },
    { y: 0.16, z: 0.68, sx: 0.52, sy: 0.26 },
  ];
  for (const spec of cloudSpecs) {
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(spec.sx, spec.sy), cloudMat);
    plane.position.set(0, spec.y, spec.z);
    plane.rotation.y = Math.PI / 2;
    cloudGroup.add(plane);
    clouds.push(plane);
  }
  root.add(cloudGroup);

  // Swaying sheer curtains
  const curtainMat = new THREE.MeshStandardMaterial({
    color: "#2c4263",
    roughness: 0.84,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
  });
  const curtainGeo = new THREE.PlaneGeometry(0.32, 1.42, 5, 10);
  const curtainL = new THREE.Mesh(curtainGeo, curtainMat);
  curtainL.position.set(-1.91, 1.12, -0.84);
  curtainL.rotation.y = Math.PI / 2;
  root.add(curtainL);

  const curtainR = new THREE.Mesh(curtainGeo.clone(), curtainMat);
  curtainR.position.set(-1.91, 1.12, 0.96);
  curtainR.rotation.y = Math.PI / 2;
  root.add(curtainR);
  const baseCurtainArr = curtainGeo.attributes.position.array.slice();

  // Slanting volumetric window light shaft
  const beamUniforms = {
    uColor: { value: new THREE.Color("#67beff") },
    uOp: { value: 0.16 },
  };
  const beamMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(3.1, 1.58),
    new THREE.ShaderMaterial({
      uniforms: beamUniforms,
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 uColor; uniform float uOp; varying vec2 vUv; void main(){ float fx=smoothstep(0.0,0.14,vUv.x)*(1.0-smoothstep(0.25,1.0,vUv.x)); float fy=smoothstep(0.0,0.28,vUv.y)*smoothstep(1.0,0.72,vUv.y); gl_FragColor=vec4(uColor,fx*fy*uOp); }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  beamMesh.position.set(-0.62, 0.85, 0.08);
  beamMesh.rotation.z = -0.32;
  root.add(beamMesh);

  // Soft woven floor rug
  const rug = new THREE.Mesh(
    createRoundedBox(2.95, 0.024, 2.75, 0.12, 3),
    new THREE.MeshStandardMaterial({ color: "#1c2e47", roughness: 0.92 }),
  );
  rug.position.set(0.05, 0.012, 0.22);
  rug.receiveShadow = true;
  root.add(rug);

  // =========================================================================
  // 3. Bed, Duvet, Nightstand, Lamp, Phone Dock & Corner Planter
  // =========================================================================
  const bedRoot = new THREE.Group();
  bedRoot.position.set(0.06, 0, -0.34);
  root.add(bedRoot);

  const frameMat = new THREE.MeshStandardMaterial({ color: "#213047", roughness: 0.55, metalness: 0.16 });
  const bedPlatform = new THREE.Mesh(createRoundedBox(1.88, 0.22, 2.26, 0.05, 4), frameMat);
  bedPlatform.position.set(0, 0.13, 0);
  bedPlatform.castShadow = true;
  bedPlatform.receiveShadow = true;
  bedRoot.add(bedPlatform);

  const mattress = new THREE.Mesh(
    createRoundedBox(1.74, 0.19, 2.1, 0.06, 4),
    new THREE.MeshStandardMaterial({ color: "#dbe6f5", roughness: 0.82 }),
  );
  mattress.position.set(0, 0.3, 0);
  mattress.castShadow = true;
  mattress.receiveShadow = true;
  bedRoot.add(mattress);

  const pillowMat = new THREE.MeshStandardMaterial({ color: "#eef4fc", roughness: 0.78 });
  const pillowL = new THREE.Mesh(createRoundedBox(0.72, 0.13, 0.44, 0.055, 4), pillowMat);
  pillowL.position.set(-0.38, 0.435, -0.76);
  pillowL.rotation.x = 0.08;
  pillowL.castShadow = true;
  bedRoot.add(pillowL);

  const pillowR = new THREE.Mesh(createRoundedBox(0.72, 0.13, 0.44, 0.055, 4), pillowMat);
  pillowR.position.set(0.38, 0.435, -0.76);
  pillowR.rotation.x = 0.08;
  pillowR.castShadow = true;
  bedRoot.add(pillowR);

  // Cozy Puffy Duvet (scales cleanly as one group between asleep-tucked vs awake-folded)
  const duvetWrap = new THREE.Group();
  duvetWrap.position.set(0, 0.515, 0.24);
  bedRoot.add(duvetWrap);

  const duvetMat = new THREE.MeshStandardMaterial({ color: "#2c578a", roughness: 0.72, metalness: 0.04 });
  const duvetBody = new THREE.Mesh(createRoundedBox(1.76, 0.22, 1.44, 0.08, 4), duvetMat);
  duvetBody.castShadow = true;
  duvetBody.receiveShadow = true;
  duvetWrap.add(duvetBody);

  const duvetFold = new THREE.Mesh(
    createRoundedBox(1.77, 0.09, 0.26, 0.04, 3),
    new THREE.MeshStandardMaterial({ color: "#4a7cb5", roughness: 0.7 }),
  );
  duvetFold.position.set(0, 0.08, -0.62);
  duvetWrap.add(duvetFold);

  // Nightstand + Frosted Lamp + MagSafe Phone Dock
  const standGroup = new THREE.Group();
  standGroup.position.set(1.42, 0, -1.04);
  root.add(standGroup);

  const standCyl = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.46, 32), frameMat);
  standCyl.position.y = 0.23;
  standCyl.castShadow = true;
  standCyl.receiveShadow = true;
  standGroup.add(standCyl);

  const lampStem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.065, 0.088, 0.13, 24),
    new THREE.MeshStandardMaterial({ color: "#adc2db", metalness: 0.65, roughness: 0.26 }),
  );
  lampStem.position.set(0.05, 0.52, -0.04);
  standGroup.add(lampStem);

  const lampDomeMat = new THREE.MeshStandardMaterial({
    color: "#ffe7c4",
    emissive: new THREE.Color("#ff9d3b"),
    emissiveIntensity: 0.55,
    roughness: 0.22,
  });
  const lampDome = new THREE.Mesh(
    new THREE.SphereGeometry(0.155, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.64),
    lampDomeMat,
  );
  lampDome.position.set(0.05, 0.57, -0.04);
  standGroup.add(lampDome);

  const phoneDock = new THREE.Mesh(
    createRoundedBox(0.14, 0.02, 0.25, 0.008, 2),
    new THREE.MeshStandardMaterial({ color: "#090f1a", roughness: 0.18, metalness: 0.72 }),
  );
  phoneDock.position.set(-0.12, 0.47, 0.1);
  phoneDock.rotation.y = 0.3;
  standGroup.add(phoneDock);

  const phoneGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.11, 0.2),
    new THREE.MeshBasicMaterial({ color: "#54c7fc", transparent: true, opacity: 0.48 }),
  );
  phoneGlow.rotation.x = -Math.PI / 2;
  phoneGlow.rotation.z = -0.3;
  phoneGlow.position.set(-0.12, 0.482, 0.1);
  standGroup.add(phoneGlow);

  // Corner Planter
  const potGroup = new THREE.Group();
  potGroup.position.set(-1.52, 0, 1.38);
  root.add(potGroup);
  const pot = new THREE.Mesh(
    new THREE.CylinderGeometry(0.2, 0.16, 0.34, 24),
    new THREE.MeshStandardMaterial({ color: "#253852", roughness: 0.74 }),
  );
  pot.position.y = 0.17;
  pot.castShadow = true;
  potGroup.add(pot);

  const leafMat = new THREE.MeshStandardMaterial({ color: "#267369", roughness: 0.58 });
  for (let i = 0; i < 4; i += 1) {
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 12), leafMat);
    leaf.scale.set(0.75, 1.38, 0.32);
    leaf.position.set(Math.cos(i * 1.57) * 0.09, 0.42 + (i % 2) * 0.07, Math.sin(i * 1.57) * 0.09);
    leaf.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.28;
    leaf.castShadow = true;
    potGroup.add(leaf);
  }

  // =========================================================================
  // 4. Living 3D Mini-Character + Floating Zzz Sprites
  // =========================================================================
  const char = createMiniCharacter();
  root.add(char.root);

  // Floating Zzz particles above sleeping character
  const zzzTex = createZzzTexture();
  const zzzSprites = [];
  for (let i = 0; i < 3; i += 1) {
    const mat = new THREE.SpriteMaterial({
      map: zzzTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const sp = new THREE.Sprite(mat);
    sp.scale.setScalar(0.16 + i * 0.04);
    root.add(sp);
    zzzSprites.push({ sprite: sp, phase: i * 0.33 });
  }

  // =========================================================================
  // 5. Studio Lighting Rig
  // =========================================================================
  const ambientLight = new THREE.AmbientLight("#1c3152", 1.2);
  root.add(ambientLight);

  const hemiLight = new THREE.HemisphereLight("#6db8f5", "#14243b", 1.05);
  hemiLight.position.set(0, 4.5, 0);
  root.add(hemiLight);

  const rimDirLight = new THREE.DirectionalLight("#90d4ff", 0.72);
  rimDirLight.position.set(3.5, 4.2, 4.2);
  root.add(rimDirLight);

  const windowSpot = new THREE.SpotLight("#6bc2ff", 2.1, 12, Math.PI * 0.4, 0.65, 1.0);
  windowSpot.position.set(-3.1, 2.25, -0.05);
  windowSpot.target.position.set(0.2, 0.2, 0.15);
  windowSpot.castShadow = true;
  windowSpot.shadow.mapSize.set(1024, 1024);
  windowSpot.shadow.bias = -0.0008;
  root.add(windowSpot);
  root.add(windowSpot.target);

  const lampPoint = new THREE.PointLight("#ffa44a", 0.55, 4.4, 1.5);
  lampPoint.position.set(1.46, 0.74, -1.08);
  root.add(lampPoint);

  // =========================================================================
  // 6. State Machine: Sleeping Poses vs Awake Walking Waypoints + Local Time Sky
  // =========================================================================
  let realState = "likely_asleep";
  let realHourFloat = 23.0;
  let previewOverride = null; // { hourFloat, isSleeping } | null
  let lampManualOverride = null; // null = auto by night/day, true = on, false = off
  let scrubRatio = 0;
  const ptr = { x: 0, y: 0, tx: 0, ty: 0 };

  // Character Sleep Pose State
  let sleepPoseIdx = 0;
  let sleepPoseTimer = 7.5;

  // Character Awake Waypoint Walker State
  let spotIdx = 0;
  let nextSpotIdx = 1;
  let walkProgress = 1; // 1 = arrived & idling at spotIdx, <1 = walking from spotIdx -> nextSpotIdx
  let idleTimer = 4.2;
  const walkFrom = new THREE.Vector2(AWAKE_SPOTS[0].x, AWAKE_SPOTS[0].z);
  const walkTo = new THREE.Vector2(AWAKE_SPOTS[0].x, AWAKE_SPOTS[0].z);
  const currXZ = new THREE.Vector2(AWAKE_SPOTS[0].x, AWAKE_SPOTS[0].z);
  let currFaceY = AWAKE_SPOTS[0].faceY;
  let walkCycle = 0;

  function isCurrentlySleeping() {
    if (previewOverride) return Boolean(previewOverride.isSleeping);
    return realState === "asleep" || realState === "likely_asleep";
  }

  function currentHourFloat() {
    return previewOverride ? previewOverride.hourFloat : realHourFloat;
  }

  function pickNextSleepPose() {
    let next = Math.floor(Math.random() * SLEEP_POSES.length);
    if (next === sleepPoseIdx) next = (sleepPoseIdx + 1) % SLEEP_POSES.length;
    sleepPoseIdx = next;
    sleepPoseTimer = 7 + Math.random() * 6;
  }

  function pickNextAwakeSpot() {
    let next = Math.floor(Math.random() * AWAKE_SPOTS.length);
    if (next === spotIdx) next = (spotIdx + 1) % AWAKE_SPOTS.length;
    nextSpotIdx = next;
    walkFrom.set(currXZ.x, currXZ.y);
    walkTo.set(AWAKE_SPOTS[next].x, AWAKE_SPOTS[next].z);
    walkProgress = 0;
  }

  function resize() {
    const parent = canvas.parentElement;
    if (!parent) return;
    const w = Math.max(280, parent.clientWidth);
    const h = Math.max(260, parent.clientHeight);
    camera.aspect = w / h;
    // Pull camera smoothly back on narrow portrait screens so the full cutaway bedroom fits cleanly below overlays
    const zoomScale = camera.aspect < 1.25 ? Math.min(1.72, 1.25 / Math.max(0.55, camera.aspect)) : 1;
    const lookY = camera.aspect < 1.0 ? 0.68 : 0.42;
    camera.position.copy(baseCamPos).multiplyScalar(zoomScale);
    camera.lookAt(0.0, lookY, 0.04);
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
  }

  resize();
  window.addEventListener("resize", resize, { passive: true });
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
  if (ro && canvas.parentElement) ro.observe(canvas.parentElement);

  window.addEventListener(
    "pointermove",
    (e) => {
      ptr.tx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      ptr.ty = -(e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    },
    { passive: true },
  );

  let elapsed = 0;
  let lastMs = performance.now();
  let rafId = 0;

  function stepCharacter(dt, sleeping) {
    char.awakeFace.visible = !sleeping;
    char.sleepFace.visible = sleeping;

    if (sleeping) {
      sleepPoseTimer -= dt;
      if (sleepPoseTimer <= 0 && !reducedMotion) pickNextSleepPose();

      const pose = SLEEP_POSES[sleepPoseIdx];
      const breath = Math.sin(elapsed * 1.45) * 0.5 + 0.5;

      // World position tucked on bed (bedRoot is at x=0.06, z=-0.34)
      const tx = 0.06 + pose.pos[0];
      const ty = pose.pos[1] + breath * 0.012;
      const tz = -0.34 + pose.pos[2];

      char.root.position.x = lerp(char.root.position.x, tx, 0.08);
      char.root.position.y = lerp(char.root.position.y, ty, 0.08);
      char.root.position.z = lerp(char.root.position.z, tz, 0.08);
      char.root.rotation.y = lerpAngle(char.root.rotation.y, 0, 0.08);

      // Rx(-PI/2) lays local +Y (head) toward headboard (-Z) and local +Z (face) straight UP (+Y)
      // Ry rolls around character's spine (left/right side-sleeping); Rz pivots diagonally on mattress
      char.bodyRig.rotation.x = lerp(char.bodyRig.rotation.x, -Math.PI / 2, 0.09);
      char.bodyRig.rotation.y = lerp(char.bodyRig.rotation.y, pose.bodyRotY, 0.07);
      char.bodyRig.rotation.z = lerp(char.bodyRig.rotation.z, pose.bodyRotZ, 0.07);
      char.bodyRig.position.y = lerp(char.bodyRig.position.y, 0, 0.1);

      // Rest head slightly lifted onto the plush pillow (+Z local becomes +Y world under Rx(-PI/2))
      char.headGroup.position.z = lerp(char.headGroup.position.z, 0.06, 0.08);
      char.headGroup.rotation.y = lerp(char.headGroup.rotation.y, pose.headRotY, 0.07);
      char.headGroup.rotation.x = lerp(char.headGroup.rotation.x, pose.headRotX, 0.07);

      char.armL.rotation.set(
        lerp(char.armL.rotation.x, pose.armL[0], 0.07),
        lerp(char.armL.rotation.y, pose.armL[1], 0.07),
        lerp(char.armL.rotation.z, pose.armL[2], 0.07),
      );
      char.armR.rotation.set(
        lerp(char.armR.rotation.x, pose.armR[0], 0.07),
        lerp(char.armR.rotation.y, pose.armR[1], 0.07),
        lerp(char.armR.rotation.z, pose.armR[2], 0.07),
      );
      char.legL.rotation.x = lerp(char.legL.rotation.x, pose.legL[0], 0.07);
      char.legL.rotation.z = lerp(char.legL.rotation.z, pose.legL[2], 0.07);
      char.legR.rotation.x = lerp(char.legR.rotation.x, pose.legR[0], 0.07);
      char.legR.rotation.z = lerp(char.legR.rotation.z, pose.legR[2], 0.07);

      // Puffy duvet pulled cozily over torso/legs with subtle breathing rise
      duvetWrap.position.z = lerp(duvetWrap.position.z, 0.24, 0.08);
      duvetWrap.position.y = lerp(duvetWrap.position.y, 0.515 + breath * 0.018, 0.1);
      duvetWrap.scale.y = lerp(duvetWrap.scale.y, 1.0, 0.08);
      duvetWrap.scale.z = lerp(duvetWrap.scale.z, 1.0, 0.08);

      // Floating Zzz particles drifting upward directly from pillow & sleeping head
      for (const item of zzzSprites) {
        const p = (elapsed * 0.26 + item.phase) % 1;
        item.sprite.position.set(
          tx + 0.14 + Math.sin(p * Math.PI * 2) * 0.08,
          ty + 0.34 + p * 0.62,
          tz - 0.74,
        );
        item.sprite.material.opacity = Math.sin(p * Math.PI) * 0.74;
        item.sprite.scale.setScalar(0.11 + p * 0.11);
      }
      return;
    }

    // Hide Zzz when awake
    for (const item of zzzSprites) {
      item.sprite.material.opacity = lerp(item.sprite.material.opacity, 0, 0.14);
    }

    // Neatly fold duvet back toward foot of bed when awake (scales as a single group so fold stays flush)
    duvetWrap.position.z = lerp(duvetWrap.position.z, 0.46, 0.08);
    duvetWrap.position.y = lerp(duvetWrap.position.y, 0.47, 0.08);
    duvetWrap.scale.y = lerp(duvetWrap.scale.y, 0.68, 0.08);
    duvetWrap.scale.z = lerp(duvetWrap.scale.z, 0.72, 0.08);

    // Reset sleep-specific head offset and spine roll
    char.headGroup.position.z = lerp(char.headGroup.position.z, 0, 0.14);
    char.bodyRig.rotation.y = lerp(char.bodyRig.rotation.y, 0, 0.14);

    // Awake Waypoint Walking & Idle Loop
    if (walkProgress < 1) {
      const dist = Math.max(0.35, walkFrom.distanceTo(walkTo));
      const speed = 0.62; // calm cozy indoor walk speed
      walkProgress = Math.min(1, walkProgress + (dt * speed) / dist);
      // Smooth ease-in-out
      const ease = walkProgress < 0.5 ? 2 * walkProgress * walkProgress : 1 - Math.pow(-2 * walkProgress + 2, 2) / 2;
      currXZ.lerpVectors(walkFrom, walkTo, ease);

      const dx = walkTo.x - walkFrom.x;
      const dz = walkTo.y - walkFrom.y;
      const walkHeading = Math.atan2(dx, dz);
      currFaceY = lerpAngle(currFaceY, walkHeading, 0.14);

      walkCycle += dt * 7.8;
      const swing = Math.sin(walkCycle) * 0.55;
      const bob = Math.abs(Math.sin(walkCycle)) * 0.032;

      char.root.position.set(
        lerp(char.root.position.x, currXZ.x, 0.25),
        lerp(char.root.position.y, bob, 0.25),
        lerp(char.root.position.z, currXZ.y, 0.25),
      );
      char.root.rotation.y = currFaceY;
      char.bodyRig.rotation.x = lerp(char.bodyRig.rotation.x, 0.05, 0.14);
      char.bodyRig.rotation.z = lerp(char.bodyRig.rotation.z, 0, 0.14);
      char.bodyRig.position.y = lerp(char.bodyRig.position.y, 0, 0.14);

      char.headGroup.rotation.set(0, Math.sin(walkCycle * 0.5) * 0.08, 0);
      char.armL.rotation.set(swing * 0.85, 0, 0.12);
      char.armR.rotation.set(-swing * 0.85, 0, -0.12);
      char.legL.rotation.set(-swing, 0, 0);
      char.legR.rotation.set(swing, 0, 0);

      if (walkProgress >= 1) {
        spotIdx = nextSpotIdx;
        idleTimer = 3.8 + Math.random() * 4.5;
        if (onCharacterActivity) onCharacterActivity(AWAKE_SPOTS[spotIdx].name);
      }
    } else {
      idleTimer -= dt;
      if (idleTimer <= 0 && !reducedMotion) pickNextAwakeSpot();

      const spot = AWAKE_SPOTS[spotIdx];
      const isSitting = spot.action === "sit";
      const targetY = isSitting ? 0.16 : 0;

      currFaceY = lerpAngle(currFaceY, spot.faceY, 0.09);
      char.root.position.set(
        lerp(char.root.position.x, spot.x, 0.12),
        lerp(char.root.position.y, targetY, 0.12),
        lerp(char.root.position.z, spot.z, 0.12),
      );
      char.root.rotation.y = currFaceY;
      char.bodyRig.rotation.x = lerp(char.bodyRig.rotation.x, 0, 0.12);
      char.bodyRig.rotation.z = lerp(char.bodyRig.rotation.z, 0, 0.12);

      if (isSitting) {
        char.legL.rotation.x = lerp(char.legL.rotation.x, -1.35 + Math.sin(elapsed * 2.2) * 0.14, 0.1);
        char.legR.rotation.x = lerp(char.legR.rotation.x, -1.35 - Math.sin(elapsed * 2.2) * 0.14, 0.1);
        char.armL.rotation.set(lerp(char.armL.rotation.x, -0.2, 0.1), 0, 0.18);
        char.armR.rotation.set(lerp(char.armR.rotation.x, -0.2, 0.1), 0, -0.18);
        char.headGroup.rotation.y = Math.sin(elapsed * 0.9) * 0.25;
      } else if (spot.action === "stretch") {
        const stretchPhase = Math.max(0, Math.sin(elapsed * 1.4));
        char.armL.rotation.set(lerp(char.armL.rotation.x, -2.5 * stretchPhase, 0.08), 0, 0.25 + stretchPhase * 0.2);
        char.armR.rotation.set(lerp(char.armR.rotation.x, -2.5 * stretchPhase, 0.08), 0, -0.25 - stretchPhase * 0.2);
        char.legL.rotation.x = lerp(char.legL.rotation.x, 0, 0.12);
        char.legR.rotation.x = lerp(char.legR.rotation.x, 0, 0.12);
        char.headGroup.rotation.set(-0.15 * stretchPhase, Math.sin(elapsed * 0.7) * 0.15, 0);
      } else if (spot.action === "check_phone") {
        char.headGroup.rotation.set(0.32, Math.sin(elapsed * 1.1) * 0.1, 0);
        char.armL.rotation.set(-0.4, 0, 0.14);
        char.armR.rotation.set(-0.65, 0, -0.16);
        char.legL.rotation.x = lerp(char.legL.rotation.x, 0, 0.12);
        char.legR.rotation.x = lerp(char.legR.rotation.x, 0, 0.12);
      } else {
        // Gaze out window / admire plant
        const sway = Math.sin(elapsed * 1.2) * 0.04;
        char.headGroup.rotation.set(-0.08, Math.sin(elapsed * 0.65) * 0.34, 0);
        char.armL.rotation.set(sway, 0, 0.14);
        char.armR.rotation.set(-sway, 0, -0.14);
        char.legL.rotation.x = lerp(char.legL.rotation.x, 0, 0.12);
        char.legR.rotation.x = lerp(char.legR.rotation.x, 0, 0.12);
      }
    }
  }

  function applySkyAndLighting(dt, sleeping) {
    const sky = sampleSkyAtHour(currentHourFloat());

    skyUniforms.uTop.value.lerp(sky.top, 0.08);
    skyUniforms.uBot.value.lerp(sky.bot, 0.08);
    windowSpot.color.lerp(sky.lightCol, 0.08);
    windowSpot.intensity = lerp(windowSpot.intensity, sky.lightInt, 0.08);
    ambientLight.color.lerp(sky.ambCol, 0.08);
    ambientLight.intensity = lerp(ambientLight.intensity, sky.ambInt, 0.08);
    hemiLight.color.lerp(sky.hemiTop, 0.08);
    hemiLight.intensity = lerp(hemiLight.intensity, sky.hemiInt, 0.08);

    beamUniforms.uColor.value.lerp(sky.lightCol, 0.08);
    beamUniforms.uOp.value = lerp(beamUniforms.uOp.value, sky.beamOp, 0.08);
    starMat.opacity = lerp(starMat.opacity, sky.starOp, 0.08);
    starPoints.visible = starMat.opacity > 0.015;
    cloudMat.opacity = lerp(cloudMat.opacity, sky.cloudOp, 0.08);
    cloudGroup.visible = cloudMat.opacity > 0.015;

    // Sun vs Moon tint, glow halo, and arc position outside window
    const targetCelCol = sky.isDay ? _cA.set("#fff4cf") : _cA.set("#dcf2ff");
    const targetHaloCol = sky.isDay ? _cB.set("#ffdd80") : _cB.set("#8ecfff");
    celestialMat.color.lerp(targetCelCol, 0.08);
    haloMat.color.lerp(targetHaloCol, 0.08);
    haloMat.opacity = lerp(haloMat.opacity, sky.isDay ? 0.65 : 0.48, 0.08);
    celestialDisc.position.y = lerp(celestialDisc.position.y, sky.celestialY, 0.08);
    celestialDisc.position.z = lerp(celestialDisc.position.z, sky.celestialZ, 0.08);
    celestialHalo.position.y = celestialDisc.position.y;
    celestialHalo.position.z = celestialDisc.position.z;

    // Drift daytime clouds gently across window
    if (!reducedMotion && cloudGroup.visible) {
      clouds.forEach((c, idx) => {
        c.position.z += dt * (0.042 + idx * 0.014);
        if (c.position.z > 1.05) c.position.z = -1.05;
      });
    }

    // Bedside lamp: dim when sleeping, cozy at night when awake, off in bright day (unless manually toggled)
    let desiredLamp = sleeping ? sky.lampAuto * 0.45 : sky.lampAuto;
    if (lampManualOverride === true) desiredLamp = 1.45;
    if (lampManualOverride === false) desiredLamp = 0.04;
    lampPoint.intensity = lerp(lampPoint.intensity, desiredLamp, 0.09);
    lampDomeMat.emissiveIntensity = 0.14 + lampPoint.intensity * 0.72;
    coveMat.opacity = lerp(coveMat.opacity, sky.isDay ? 0.14 : 0.34, 0.07);
  }

  function animateCurtains() {
    if (reducedMotion) return;
    for (const [mesh, phase] of [
      [curtainL, 0],
      [curtainR, 1.8],
    ]) {
      const attr = mesh.geometry.attributes.position;
      const arr = attr.array;
      for (let i = 0; i < arr.length; i += 3) {
        const w = Math.max(0, 0.5 - baseCurtainArr[i + 1] / 1.42);
        arr[i + 2] = baseCurtainArr[i + 2] + Math.sin(elapsed * 1.15 + baseCurtainArr[i] * 5 + phase) * 0.04 * w;
      }
      attr.needsUpdate = true;
    }
  }

  function snapInitialState() {
    // Instantly place character & sky on first frame so there's zero teleport glitch on paint
    const sleeping = isCurrentlySleeping();
    for (let i = 0; i < 65; i += 1) {
      stepCharacter(0.016, sleeping);
      applySkyAndLighting(0.016, sleeping);
    }
    renderer.render(scene, camera);
  }

  function renderFrame(nowMs) {
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastMs) / 1000));
    lastMs = nowMs;
    if (!reducedMotion) elapsed += dt;

    const sleeping = isCurrentlySleeping();
    stepCharacter(dt, sleeping);
    applySkyAndLighting(dt, sleeping);
    animateCurtains();

    ptr.x += (ptr.tx - ptr.x) * 0.055;
    ptr.y += (ptr.ty - ptr.y) * 0.055;
    root.rotation.y = -Math.PI * 0.2 + ptr.x * 0.1 + scrubRatio * 0.12;
    root.rotation.x = -ptr.y * 0.045;

    renderer.render(scene, camera);
    rafId = requestAnimationFrame(renderFrame);
  }

  snapInitialState();
  rafId = requestAnimationFrame(renderFrame);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancelAnimationFrame(rafId);
    else {
      lastMs = performance.now();
      rafId = requestAnimationFrame(renderFrame);
    }
  });

  return {
    setState(stateName) {
      const prevSleep = isCurrentlySleeping();
      realState = stateName || "unknown";
      const nextSleep = isCurrentlySleeping();
      if (prevSleep !== nextSleep) {
        if (nextSleep) pickNextSleepPose();
        else {
          // If just woke, start right at foot of bed stretching!
          spotIdx = realState === "just_woke" ? 1 : Math.floor(Math.random() * AWAKE_SPOTS.length);
          currXZ.set(AWAKE_SPOTS[spotIdx].x, AWAKE_SPOTS[spotIdx].z);
          walkProgress = 1;
          idleTimer = 3.2;
        }
      }
      snapInitialState();
    },
    setLocalHour(hourFloat) {
      if (Number.isFinite(hourFloat)) {
        realHourFloat = ((hourFloat % 24) + 24) % 24;
      }
    },
    toggleNightLamp() {
      if (lampManualOverride === true) lampManualOverride = false;
      else lampManualOverride = true;
      return lampManualOverride;
    },
    setScrubRatio(ratio) {
      scrubRatio = Math.max(-1, Math.min(1, Number(ratio) || 0));
    },
    previewScrubInstant(hourFloat, isSleeping) {
      previewOverride = { hourFloat, isSleeping };
    },
    clearPreview() {
      previewOverride = null;
    },
    cycleAction() {
      if (isCurrentlySleeping()) pickNextSleepPose();
      else pickNextAwakeSpot();
    },
  };
}
