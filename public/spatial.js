import * as THREE from "./vendor/three.module.min.js";

/**
 * Three.js Micro-3D Nocturnal Bedroom Sanctuary ("Ciel Cabin 14A" inspired dark edition)
 * - Dedicated interactive 3D architectural bedroom cutaway with real PCFSoftShadowMap shadows
 * - Articulating bed headrest & sleeping duvet micro-motion (Flat 180° Sleep / Lounge Winding / Upright Awake)
 * - Glowing selection halo frame around the bed (inspired by Suite 14A highlight)
 * - Warm indirect architectural cove wash + frosted bedside orb lamp + MagSafe dock LED
 * - Recessed night/dawn window with stars, moon/sun disc, swaying sheer curtains & volumetric light beam
 * - Real-time 3D -> 2D projected anchor coordinates for floating micro-HUD pills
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

const PRESETS = {
  asleep: {
    posture: "flat", // 180 deg flat sleep
    headrestAngle: 0.04,
    duvetCoverZ: 0.08,
    duvetScaleZ: 1.06,
    sleeperOpacity: 1,
    breathAmp: 0.038,
    breathSpeed: 1.25,
    ambientCol: new THREE.Color("#162744"),
    ambientInt: 1.05,
    keyCol: new THREE.Color("#6ec6ff"),
    keyInt: 2.3,
    lampCol: new THREE.Color("#ff9d42"),
    lampInt: 0.28,
    coveInt: 0.22,
    haloCol: new THREE.Color("#4cc3ff"),
    haloOp: 0.52,
    skyTop: new THREE.Color("#030917"),
    skyBot: new THREE.Color("#0e2952"),
    beamOp: 0.17,
    starOp: 0.95,
    camOffset: new THREE.Vector3(0, 0, 0),
  },
  likely_asleep: {
    posture: "flat",
    headrestAngle: 0.08,
    duvetCoverZ: 0.1,
    duvetScaleZ: 1.04,
    sleeperOpacity: 1,
    breathAmp: 0.032,
    breathSpeed: 1.32,
    ambientCol: new THREE.Color("#182a47"),
    ambientInt: 1.12,
    keyCol: new THREE.Color("#6bc2ff"),
    keyInt: 2.15,
    lampCol: new THREE.Color("#ffa44a"),
    lampInt: 0.55,
    coveInt: 0.34,
    haloCol: new THREE.Color("#54c7fc"),
    haloOp: 0.48,
    skyTop: new THREE.Color("#040b1c"),
    skyBot: new THREE.Color("#12305c"),
    beamOp: 0.15,
    starOp: 0.88,
    camOffset: new THREE.Vector3(0, 0, 0),
  },
  just_woke: {
    posture: "lounge", // Semi-reclined lounge
    headrestAngle: 0.48,
    duvetCoverZ: 0.24,
    duvetScaleZ: 0.88,
    sleeperOpacity: 0.35,
    breathAmp: 0.012,
    breathSpeed: 1.7,
    ambientCol: new THREE.Color("#2b293b"),
    ambientInt: 1.38,
    keyCol: new THREE.Color("#ffb870"),
    keyInt: 2.5,
    lampCol: new THREE.Color("#ffb55e"),
    lampInt: 1.45,
    coveInt: 0.62,
    haloCol: new THREE.Color("#f7b24d"),
    haloOp: 0.46,
    skyTop: new THREE.Color("#182744"),
    skyBot: new THREE.Color("#c97353"),
    beamOp: 0.21,
    starOp: 0.2,
    camOffset: new THREE.Vector3(-0.22, -0.08, 0.18),
  },
  awake: {
    posture: "upright", // Crisp daytime upright suite
    headrestAngle: 0.82,
    duvetCoverZ: 0.34,
    duvetScaleZ: 0.76,
    sleeperOpacity: 0,
    breathAmp: 0.003,
    breathSpeed: 1.4,
    ambientCol: new THREE.Color("#213a52"),
    ambientInt: 1.65,
    keyCol: new THREE.Color("#9beaff"),
    keyInt: 2.75,
    lampCol: new THREE.Color("#ffd394"),
    lampInt: 0.75,
    coveInt: 0.42,
    haloCol: new THREE.Color("#35d6be"),
    haloOp: 0.42,
    skyTop: new THREE.Color("#0f3357"),
    skyBot: new THREE.Color("#3a85b5"),
    beamOp: 0.18,
    starOp: 0.05,
    camOffset: new THREE.Vector3(0.18, 0.08, 0.1),
  },
  unknown: {
    posture: "lounge",
    headrestAngle: 0.35,
    duvetCoverZ: 0.2,
    duvetScaleZ: 0.92,
    sleeperOpacity: 0.2,
    breathAmp: 0.01,
    breathSpeed: 1.2,
    ambientCol: new THREE.Color("#18263b"),
    ambientInt: 1.15,
    keyCol: new THREE.Color("#7ac0f2"),
    keyInt: 1.85,
    lampCol: new THREE.Color("#ffa852"),
    lampInt: 0.65,
    coveInt: 0.3,
    haloCol: new THREE.Color("#6c9bc2"),
    haloOp: 0.35,
    skyTop: new THREE.Color("#060f1f"),
    skyBot: new THREE.Color("#173252"),
    beamOp: 0.12,
    starOp: 0.65,
    camOffset: new THREE.Vector3(0, 0, 0),
  },
};

export function initBedroomDiorama(canvas, { onAnchorsUpdate } = {}) {
  const noop = {
    setState() {},
    setPostureOverride() {},
    toggleNightLamp() {
      return false;
    },
    setScrubRatio() {},
    previewScrubHour() {},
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
  renderer.toneMappingExposure = 1.16;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(25, 1.6, 0.1, 40);
  const baseCamPos = new THREE.Vector3(3.85, 3.15, 4.75);
  camera.position.copy(baseCamPos);
  camera.lookAt(0.02, 0.42, -0.1);

  const root = new THREE.Group();
  root.rotation.y = -Math.PI * 0.19;
  scene.add(root);

  // =========================================================================
  // 1. Matte Nocturnal Architectural Shell + Warm Indirect Cove Wash
  // =========================================================================
  const shellMat = new THREE.MeshStandardMaterial({
    color: "#1e314d",
    roughness: 0.72,
    metalness: 0.08,
  });
  const innerWallMat = new THREE.MeshStandardMaterial({
    color: "#243a5c",
    roughness: 0.7,
    metalness: 0.06,
  });
  const floorMat = new THREE.MeshStandardMaterial({
    color: "#182842",
    roughness: 0.62,
    metalness: 0.12,
  });

  // Bevelled architectural floor plinth
  const plinth = new THREE.Mesh(createRoundedBox(4.0, 0.16, 3.5, 0.06, 4), floorMat);
  plinth.position.set(0, -0.08, 0);
  plinth.receiveShadow = true;
  root.add(plinth);

  // Back wall
  const backWall = new THREE.Mesh(createRoundedBox(4.0, 2.15, 0.14, 0.04, 3), innerWallMat);
  backWall.position.set(0, 1.0, -1.68);
  backWall.receiveShadow = true;
  root.add(backWall);

  // Headboard acoustic slat panel accent on back wall
  const slatGroup = new THREE.Group();
  slatGroup.position.set(0.08, 0.96, -1.59);
  const slatMat = new THREE.MeshStandardMaterial({
    color: "#2c456b",
    roughness: 0.6,
    metalness: 0.14,
  });
  for (let i = -6; i <= 6; i += 1) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(0.11, 1.72, 0.03), slatMat);
    slat.position.x = i * 0.165;
    slat.castShadow = true;
    slat.receiveShadow = true;
    slatGroup.add(slat);
  }
  root.add(slatGroup);

  // Warm indirect LED cove strip above acoustic wall (like Ciel cabin side wash!)
  const coveMat = new THREE.MeshBasicMaterial({
    color: "#ffad54",
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
  });
  const coveStrip = new THREE.Mesh(new THREE.PlaneGeometry(2.35, 0.18), coveMat);
  coveStrip.position.set(0.08, 1.84, -1.56);
  root.add(coveStrip);

  // Left cutaway window wall (4 segments framing panoramic night window)
  const wBottom = new THREE.Mesh(createRoundedBox(0.14, 0.52, 3.5, 0.025, 2), shellMat);
  wBottom.position.set(-1.93, 0.26, 0);
  wBottom.receiveShadow = true;
  root.add(wBottom);

  const wTop = new THREE.Mesh(createRoundedBox(0.14, 0.35, 3.5, 0.025, 2), shellMat);
  wTop.position.set(-1.93, 1.9, 0);
  root.add(wTop);

  const wBack = new THREE.Mesh(createRoundedBox(0.14, 1.06, 0.78, 0.025, 2), shellMat);
  wBack.position.set(-1.93, 1.05, -1.36);
  root.add(wBack);

  const wFront = new THREE.Mesh(createRoundedBox(0.14, 1.06, 0.78, 0.025, 2), shellMat);
  wFront.position.set(-1.93, 1.05, 1.36);
  root.add(wFront);

  // Window sky shader plane + stars + moon
  const skyUniforms = {
    uTop: { value: PRESETS.likely_asleep.skyTop.clone() },
    uBot: { value: PRESETS.likely_asleep.skyBot.clone() },
  };
  const skyPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(2.2, 1.4),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms,
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 uTop; uniform vec3 uBot; varying vec2 vUv; void main(){ gl_FragColor=vec4(mix(uBot,uTop,smoothstep(0.0,1.0,vUv.y)),1.0); }`,
      side: THREE.DoubleSide,
    }),
  );
  skyPlane.position.set(-2.18, 1.1, 0);
  skyPlane.rotation.y = Math.PI / 2;
  root.add(skyPlane);

  // Stars outside window
  const starGeo = new THREE.BufferGeometry();
  const starArr = new Float32Array(90 * 3);
  for (let i = 0; i < 90; i += 1) {
    starArr[i * 3] = -2.14;
    starArr[i * 3 + 1] = 0.56 + ((i * 0.618) % 1) * 1.08;
    starArr[i * 3 + 2] = (((i * 0.382) % 1) - 0.5) * 1.85;
  }
  starGeo.setAttribute("position", new THREE.BufferAttribute(starArr, 3));
  const starMat = new THREE.PointsMaterial({
    color: "#e6f4ff",
    size: 0.026,
    transparent: true,
    opacity: 0.9,
  });
  root.add(new THREE.Points(starGeo, starMat));

  // Moon / Sun outside window
  const moonMat = new THREE.MeshBasicMaterial({ color: "#dcf2ff", transparent: true, opacity: 0.95 });
  const moonDisc = new THREE.Mesh(new THREE.CircleGeometry(0.14, 32), moonMat);
  moonDisc.position.set(-2.12, 1.16, -0.32);
  moonDisc.rotation.y = Math.PI / 2;
  root.add(moonDisc);

  // Swaying sheer curtains
  const curtainMat = new THREE.MeshStandardMaterial({
    color: "#263a59",
    roughness: 0.85,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
  });
  const curtainGeoL = new THREE.PlaneGeometry(0.3, 1.32, 5, 10);
  const curtainL = new THREE.Mesh(curtainGeoL, curtainMat);
  curtainL.position.set(-1.82, 1.06, -0.84);
  curtainL.rotation.y = Math.PI / 2;
  root.add(curtainL);

  const curtainGeoR = curtainGeoL.clone();
  const curtainR = new THREE.Mesh(curtainGeoR, curtainMat);
  curtainR.position.set(-1.82, 1.06, 0.84);
  curtainR.rotation.y = Math.PI / 2;
  root.add(curtainR);
  const baseCurtainArr = curtainGeoL.attributes.position.array.slice();

  // Volumetric slant moonbeam
  const beamUniforms = {
    uColor: { value: PRESETS.likely_asleep.keyCol.clone() },
    uOp: { value: 0.15 },
  };
  const beamMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2.9, 1.5),
    new THREE.ShaderMaterial({
      uniforms: beamUniforms,
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 uColor; uniform float uOp; varying vec2 vUv; void main(){ float fx=smoothstep(0.0,0.14,vUv.x)*(1.0-smoothstep(0.22,1.0,vUv.x)); float fy=smoothstep(0.0,0.28,vUv.y)*smoothstep(1.0,0.72,vUv.y); gl_FragColor=vec4(uColor,fx*fy*uOp); }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  beamMesh.position.set(-0.58, 0.8, 0.04);
  beamMesh.rotation.z = -0.32;
  root.add(beamMesh);

  // Soft textured bedroom rug
  const rug = new THREE.Mesh(
    createRoundedBox(2.65, 0.024, 2.45, 0.1, 3),
    new THREE.MeshStandardMaterial({ color: "#152338", roughness: 0.94 }),
  );
  rug.position.set(0.08, 0.012, 0.06);
  rug.receiveShadow = true;
  root.add(rug);

  // =========================================================================
  // 2. Luxury Suite Bed + Glowing "Suite 14A" Selection Frame + Articulating Backrest
  // =========================================================================
  const bedRoot = new THREE.Group();
  bedRoot.position.set(0.08, 0, -0.14);
  root.add(bedRoot);

  // Glowing rounded selection ring on floor around bed (Ciel Suite 14A style!)
  const haloCanvas = document.createElement("canvas");
  haloCanvas.width = 256;
  haloCanvas.height = 256;
  const hCtx = haloCanvas.getContext("2d");
  hCtx.strokeStyle = "#ffffff";
  hCtx.lineWidth = 10;
  hCtx.shadowColor = "#ffffff";
  hCtx.shadowBlur = 22;
  hCtx.beginPath();
  hCtx.roundRect(22, 22, 212, 212, 38);
  hCtx.stroke();
  const haloTex = new THREE.CanvasTexture(haloCanvas);
  const haloMat = new THREE.MeshBasicMaterial({
    map: haloTex,
    color: "#54c7fc",
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const bedHalo = new THREE.Mesh(new THREE.PlaneGeometry(2.28, 2.68), haloMat);
  bedHalo.rotation.x = -Math.PI / 2;
  bedHalo.position.set(0, 0.028, 0.02);
  bedRoot.add(bedHalo);

  // Bed platform frame
  const frameMat = new THREE.MeshStandardMaterial({ color: "#1c2638", roughness: 0.55, metalness: 0.16 });
  const bedPlatform = new THREE.Mesh(createRoundedBox(1.88, 0.22, 2.3, 0.05, 4), frameMat);
  bedPlatform.position.set(0, 0.13, 0);
  bedPlatform.castShadow = true;
  bedPlatform.receiveShadow = true;
  bedRoot.add(bedPlatform);

  // Mattress
  const mattressMat = new THREE.MeshStandardMaterial({ color: "#d6e2f2", roughness: 0.82 });
  const mattress = new THREE.Mesh(createRoundedBox(1.72, 0.19, 2.14, 0.06, 4), mattressMat);
  mattress.position.set(0, 0.3, 0);
  mattress.castShadow = true;
  mattress.receiveShadow = true;
  bedRoot.add(mattress);

  // Articulating Backrest / Pillow Pivot (animates smoothly between Flat 180°, Lounge, Upright!)
  const headrestPivot = new THREE.Group();
  headrestPivot.position.set(0, 0.39, -0.68);
  bedRoot.add(headrestPivot);

  const cushionMat = new THREE.MeshStandardMaterial({ color: "#e5eefb", roughness: 0.78 });
  const bolsterL = new THREE.Mesh(createRoundedBox(0.68, 0.13, 0.46, 0.055, 4), cushionMat);
  bolsterL.position.set(-0.41, 0.06, -0.18);
  bolsterL.castShadow = true;
  headrestPivot.add(bolsterL);

  const bolsterR = new THREE.Mesh(createRoundedBox(0.68, 0.13, 0.46, 0.055, 4), cushionMat);
  bolsterR.position.set(0.41, 0.06, -0.18);
  bolsterR.castShadow = true;
  headrestPivot.add(bolsterR);

  // Duvet & Breathing Sleeper Silhouette
  const duvetWrap = new THREE.Group();
  duvetWrap.position.set(0, 0.4, 0.12);
  bedRoot.add(duvetWrap);

  const duvetMat = new THREE.MeshStandardMaterial({
    color: "#2b507d",
    roughness: 0.7,
    metalness: 0.05,
  });
  const duvetBody = new THREE.Mesh(createRoundedBox(1.76, 0.16, 1.52, 0.07, 4), duvetMat);
  duvetBody.castShadow = true;
  duvetBody.receiveShadow = true;
  duvetWrap.add(duvetBody);

  const duvetTrim = new THREE.Mesh(
    createRoundedBox(1.77, 0.085, 0.26, 0.04, 3),
    new THREE.MeshStandardMaterial({ color: "#436fa3", roughness: 0.72 }),
  );
  duvetTrim.position.set(0, 0.065, -0.64);
  duvetWrap.add(duvetTrim);

  const sleeperMound = new THREE.Mesh(new THREE.SphereGeometry(0.36, 24, 20), duvetMat);
  sleeperMound.scale.set(1.15, 0.34, 1.42);
  sleeperMound.position.set(-0.16, 0.05, -0.12);
  duvetWrap.add(sleeperMound);

  // =========================================================================
  // 3. Nightstand + Frosted Glass Lamp + Synced MagSafe Dock + Corner Planter
  // =========================================================================
  const standGroup = new THREE.Group();
  standGroup.position.set(1.38, 0, -0.96);
  root.add(standGroup);

  const standCyl = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.46, 32), frameMat);
  standCyl.position.y = 0.23;
  standCyl.castShadow = true;
  standCyl.receiveShadow = true;
  standGroup.add(standCyl);

  const lampStem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.07, 0.09, 0.13, 24),
    new THREE.MeshStandardMaterial({ color: "#a6bad4", metalness: 0.65, roughness: 0.26 }),
  );
  lampStem.position.set(0.04, 0.52, -0.04);
  standGroup.add(lampStem);

  const lampDomeMat = new THREE.MeshStandardMaterial({
    color: "#ffe7c4",
    emissive: new THREE.Color("#ff9f40"),
    emissiveIntensity: 0.7,
    roughness: 0.22,
  });
  const lampDome = new THREE.Mesh(
    new THREE.SphereGeometry(0.155, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.64),
    lampDomeMat,
  );
  lampDome.position.set(0.04, 0.57, -0.04);
  standGroup.add(lampDome);

  // MagSafe Phone Dock
  const phoneDock = new THREE.Mesh(
    createRoundedBox(0.14, 0.02, 0.25, 0.008, 2),
    new THREE.MeshStandardMaterial({ color: "#070c14", roughness: 0.18, metalness: 0.72 }),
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

  // Minimalist Architectural Planter in front-left corner
  const potGroup = new THREE.Group();
  potGroup.position.set(-1.38, 0, 1.18);
  root.add(potGroup);
  const pot = new THREE.Mesh(
    new THREE.CylinderGeometry(0.2, 0.16, 0.34, 24),
    new THREE.MeshStandardMaterial({ color: "#1c2a3e", roughness: 0.75 }),
  );
  pot.position.y = 0.17;
  pot.castShadow = true;
  potGroup.add(pot);

  const leafMat = new THREE.MeshStandardMaterial({ color: "#1f5954", roughness: 0.62 });
  for (let i = 0; i < 4; i += 1) {
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 12), leafMat);
    leaf.scale.set(0.75, 1.35, 0.32);
    leaf.position.set(Math.cos(i * 1.57) * 0.09, 0.42 + (i % 2) * 0.07, Math.sin(i * 1.57) * 0.09);
    leaf.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.28;
    leaf.castShadow = true;
    potGroup.add(leaf);
  }

  // =========================================================================
  // 4. Lighting Setup with Studio Fill, Rim & Soft Shadows
  // =========================================================================
  const ambientLight = new THREE.AmbientLight("#203659", 1.35);
  root.add(ambientLight);

  const hemiLight = new THREE.HemisphereLight("#7ec8ff", "#132238", 1.15);
  hemiLight.position.set(0, 4, 0);
  root.add(hemiLight);

  const rimDirLight = new THREE.DirectionalLight("#8fd4ff", 0.85);
  rimDirLight.position.set(3.5, 4.2, 4.0);
  root.add(rimDirLight);

  const windowSpot = new THREE.SpotLight("#6bc2ff", 2.4, 11, Math.PI * 0.38, 0.65, 1.05);
  windowSpot.position.set(-2.9, 2.05, -0.1);
  windowSpot.target.position.set(0.2, 0.2, 0.0);
  windowSpot.castShadow = true;
  windowSpot.shadow.mapSize.set(1024, 1024);
  windowSpot.shadow.bias = -0.0008;
  root.add(windowSpot);
  root.add(windowSpot.target);

  const lampPoint = new THREE.PointLight("#ffa44a", 0.55, 4.2, 1.5);
  lampPoint.position.set(1.42, 0.74, -1.0);
  root.add(lampPoint);

  // Subtle floating dust/sleep motes
  const moteCount = 38;
  const moteArr = new Float32Array(moteCount * 3);
  for (let i = 0; i < moteCount; i += 1) {
    moteArr[i * 3] = (((i * 0.73) % 1) - 0.5) * 2.6;
    moteArr[i * 3 + 1] = 0.28 + ((i * 0.51) % 1) * 1.45;
    moteArr[i * 3 + 2] = (((i * 0.29) % 1) - 0.5) * 2.2;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute("position", new THREE.BufferAttribute(moteArr, 3));
  const moteMat = new THREE.PointsMaterial({
    color: "#a8e8ff",
    size: 0.028,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  root.add(motes);

  // 3D World Anchors for floating Micro-HUD Pills (just like Ciel's ● 14A & ● 10,200 ft!)
  const anchorLocal = {
    bed: new THREE.Vector3(-0.35, 0.58, 0.35),
    window: new THREE.Vector3(-1.78, 1.45, -0.15),
    stand: new THREE.Vector3(1.38, 0.78, -0.96),
  };
  const projVec = new THREE.Vector3();

  // =========================================================================
  // 5. Interactive State & Render Loop
  // =========================================================================
  let inferredState = "likely_asleep";
  let overrideKey = null; // null = follow real inferredState; or 'asleep' | 'just_woke' | 'awake'
  let manualLampOn = false;
  let scrubRatio = 0;
  const ptr = { x: 0, y: 0, tx: 0, ty: 0 };

  function activePreset() {
    if (overrideKey && PRESETS[overrideKey]) return PRESETS[overrideKey];
    return PRESETS[inferredState] || PRESETS.unknown;
  }

  function resize() {
    const parent = canvas.parentElement;
    if (!parent) return;
    const w = Math.max(280, parent.clientWidth);
    const h = Math.max(220, parent.clientHeight);
    camera.aspect = w / h;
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

  function projectAnchor(localPos) {
    projVec.copy(localPos);
    root.localToWorld(projVec);
    projVec.project(camera);
    return {
      xPct: (projVec.x * 0.5 + 0.5) * 100,
      yPct: (-projVec.y * 0.5 + 0.5) * 100,
    };
  }

  function renderFrame(nowMs) {
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastMs) / 1000));
    lastMs = nowMs;
    if (!reducedMotion) elapsed += dt;

    const p = activePreset();

    // Articulating backrest, duvet length & breathing sleeper
    headrestPivot.rotation.x += (p.headrestAngle - headrestPivot.rotation.x) * 0.08;
    duvetWrap.position.z += (p.duvetCoverZ - duvetWrap.position.z) * 0.08;
    duvetBody.scale.z += (p.duvetScaleZ - duvetBody.scale.z) * 0.08;

    const breath = Math.sin(elapsed * p.breathSpeed) * 0.5 + 0.5;
    const targetMoundY = 0.08 + p.sleeperOpacity * 0.26 + breath * p.breathAmp * 3.8;
    sleeperMound.scale.y += (targetMoundY - sleeperMound.scale.y) * 0.1;
    sleeperMound.visible = sleeperMound.scale.y > 0.11;
    duvetWrap.position.y = 0.4 + breath * p.breathAmp * 0.42;

    // Halo pulse
    haloMat.color.lerp(p.haloCol, 0.07);
    const pulseOp = p.haloOp * (0.86 + 0.14 * Math.sin(elapsed * 2.0));
    haloMat.opacity += (pulseOp - haloMat.opacity) * 0.08;

    // Lighting & window sky transitions
    ambientLight.color.lerp(p.ambientCol, 0.06);
    ambientLight.intensity += (p.ambientInt - ambientLight.intensity) * 0.06;
    windowSpot.color.lerp(p.keyCol, 0.06);
    windowSpot.intensity += (p.keyInt - windowSpot.intensity) * 0.06;

    const targetLamp = p.lampInt + (manualLampOn ? 1.15 : 0);
    lampPoint.color.lerp(p.lampCol, 0.07);
    lampPoint.intensity += (targetLamp - lampPoint.intensity) * 0.09;
    lampDomeMat.emissiveIntensity = 0.28 + lampPoint.intensity * 0.68;
    coveMat.opacity += (p.coveInt + (manualLampOn ? 0.25 : 0) - coveMat.opacity) * 0.07;

    skyUniforms.uTop.value.lerp(p.skyTop, 0.06);
    skyUniforms.uBot.value.lerp(p.skyBot, 0.06);
    beamUniforms.uColor.value.lerp(p.keyCol, 0.06);
    beamUniforms.uOp.value += (p.beamOp - beamUniforms.uOp.value) * 0.06;
    starMat.opacity += (p.starOp - starMat.opacity) * 0.06;

    if (!reducedMotion) {
      // Gently swaying curtains
      for (const [mesh, phase] of [
        [curtainL, 0],
        [curtainR, 1.9],
      ]) {
        const attr = mesh.geometry.attributes.position;
        const arr = attr.array;
        for (let i = 0; i < arr.length; i += 3) {
          const weight = Math.max(0, 0.5 - baseCurtainArr[i + 1] / 1.32);
          arr[i + 2] = baseCurtainArr[i + 2] + Math.sin(elapsed * 1.2 + baseCurtainArr[i] * 5 + phase) * 0.04 * weight;
        }
        attr.needsUpdate = true;
      }

      // Floating motes
      const mPos = motes.geometry.attributes.position;
      for (let i = 0; i < moteCount; i += 1) {
        mPos.array[i * 3 + 1] += dt * 0.04;
        if (mPos.array[i * 3 + 1] > 1.8) mPos.array[i * 3 + 1] = 0.26;
      }
      mPos.needsUpdate = true;
    }

    // Subtle pointer & timeline-scrub 3D camera parallax
    ptr.x += (ptr.tx - ptr.x) * 0.06;
    ptr.y += (ptr.ty - ptr.y) * 0.06;
    root.rotation.y = -Math.PI * 0.19 + ptr.x * 0.09 + scrubRatio * 0.12;
    root.rotation.x = -ptr.y * 0.045;

    camera.position.x += (baseCamPos.x + p.camOffset.x - camera.position.x) * 0.05;
    camera.position.y += (baseCamPos.y + p.camOffset.y - camera.position.y) * 0.05;
    camera.position.z += (baseCamPos.z + p.camOffset.z - camera.position.z) * 0.05;
    camera.lookAt(0.05, 0.38, -0.08);

    renderer.render(scene, camera);

    if (onAnchorsUpdate) {
      onAnchorsUpdate({
        bed: projectAnchor(anchorLocal.bed),
        window: projectAnchor(anchorLocal.window),
        stand: projectAnchor(anchorLocal.stand),
      });
    }

    rafId = requestAnimationFrame(renderFrame);
  }

  // Initial synchronous render
  renderer.render(scene, camera);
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
      inferredState = stateName || "unknown";
    },
    setPostureOverride(modeKey) {
      // 'auto' resets to real inferred sleep state; or 'asleep' | 'just_woke' | 'awake'
      overrideKey = modeKey === "auto" ? null : modeKey;
    },
    toggleNightLamp() {
      manualLampOn = !manualLampOn;
      return manualLampOn;
    },
    setScrubRatio(ratio) {
      scrubRatio = Math.max(-1, Math.min(1, Number(ratio) || 0));
    },
    previewScrubHour(hourFloat, isAsleepAtInstant) {
      if (hourFloat === null || hourFloat === undefined) {
        overrideKey = null;
        return;
      }
      if (isAsleepAtInstant) overrideKey = "asleep";
      else if (hourFloat >= 5.5 && hourFloat < 8.5) overrideKey = "just_woke";
      else if (hourFloat >= 8.5 && hourFloat < 20.0) overrideKey = "awake";
      else overrideKey = "likely_asleep";
    },
  };
}
