(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const THREE = window.THREE;
  if (!THREE) {
    $('title-screen').innerHTML = '<div class="title-card"><h2>3Dエンジンを読み込めませんでした</h2><p>通信環境を確認して再読み込みしてください。</p></div>';
    return;
  }

  const ui = {
    title: $('title-screen'), paint: $('paint-screen'), hud: $('game-hud'),
    result: $('result-screen'), pause: $('pause-screen'), help: $('help-modal'),
    touch: $('touch-controls'), top: $('top-actions'), desk: $('desktop-help'),
    toast: $('toast'), paintCanvas: $('paint-canvas')
  };
  const state = {
    phase: 'title', paused: false, timeLeft: 0, phaseEnd: 0,
    yaw: 0, pitch: 0.16, moveX: 0, moveZ: 0, crouch: false,
    detection: 0, caught: false, won: false, startedAt: 0, camoScore: 0, moving: false,
    toastTimer: null, pointer: null, lastFrame: 0, mobile: matchMedia('(pointer: coarse)').matches
  };
  let scene, camera, renderer, clock, player, seeker, bodyTexture, bodyMaterial;
  let paintCtx, paintHistory = [], paintDrawing = false, brushMode = 'paint';
  const blockers = [], colliders = [], worldObjects = [], seekerPath = [];
  const raycaster = new THREE.Raycaster();
  const clockEl = $('game-clock');
  const colors = ['#536b43','#a4ad72','#8c6846','#d6c49b','#627c88','#f0e6c8','#343a32','#d96e54'];

  function showToast(text) {
    ui.toast.textContent = text;
    ui.toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => ui.toast.classList.add('hidden'), 2200);
  }
  function formatTime(seconds) {
    const s = Math.max(0, Math.ceil(seconds));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  function setPhase(phase) {
    state.phase = phase;
    $('phase-label').textContent = phase === 'hide' ? 'HIDE' : 'SEEKER IS SEARCHING';
    $('mission-text').textContent = phase === 'hide' ? '25秒以内に隠れ場所へ移動！' : '鬼の視線を避けて生き残ろう';
    ui.hud.classList.toggle('hidden', phase === 'paint' || phase === 'title' || phase === 'result');
    ui.touch.classList.toggle('hidden', phase !== 'hide' && phase !== 'hunt');
    ui.top.classList.toggle('hidden', phase === 'title' || phase === 'result');
    ui.desk.classList.toggle('hidden', phase !== 'hide' && phase !== 'hunt');
    $('crosshair').classList.toggle('hidden', phase !== 'hunt');
  }
  function makeMat(color, roughness = 0.85, extra = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness, ...extra });
  }
  function addBox(x, y, z, w, h, d, color, options = {}) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), options.material || makeMat(color));
    mesh.position.set(x, y, z);
    if (options.rotation) mesh.rotation.set(options.rotation[0], options.rotation[1], options.rotation[2]);
    mesh.castShadow = options.castShadow !== false;
    mesh.receiveShadow = true;
    scene.add(mesh);
    worldObjects.push(mesh);
    if (options.block !== false) blockers.push(mesh);
    if (options.collider) colliders.push({ x, z, hw: w / 2, hd: d / 2 });
    return mesh;
  }
  function addCylinder(x, y, z, rt, rb, h, color, sides = 12, options = {}) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, sides), makeMat(color));
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    worldObjects.push(mesh);
    if (options.block) blockers.push(mesh);
    if (options.collider) colliders.push({ x, z, hw: Math.max(rt, rb), hd: Math.max(rt, rb) });
    return mesh;
  }
  function addSphere(x, y, z, sx, sy, sz, color, options = {}) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 10), makeMat(color));
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    worldObjects.push(mesh);
    if (options.block) blockers.push(mesh);
    return mesh;
  }
  function addPlant(x, z, scale = 1, leafColor = 0x567c4b) {
    const pot = addCylinder(x, 0.36 * scale, z, 0.42 * scale, 0.31 * scale, 0.72 * scale, 0x9a6948, 12, { block: true, collider: true });
    pot.material = makeMat(0x9a6948);
    addCylinder(x, 0.78 * scale, z, 0.32 * scale, 0.32 * scale, 0.12 * scale, 0x3f3425, 12);
    for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 0.4;
      const leaf = addSphere(x + Math.cos(a) * 0.34 * scale, 1.25 * scale + (i % 2) * 0.16 * scale, z + Math.sin(a) * 0.34 * scale, 0.25 * scale, 0.68 * scale, 0.18 * scale, leafColor);
      leaf.rotation.z = Math.cos(a) * 0.58;
      leaf.rotation.x = Math.sin(a) * 0.55;
      leaf.material = makeMat(leafColor, 0.95, { side: THREE.DoubleSide });
    }
    const center = addSphere(x, 1.38 * scale, z, 0.35 * scale, 0.48 * scale, 0.33 * scale, leafColor);
    center.material = makeMat(leafColor);
    return pot;
  }
  function addCrate(x, z, size = 1.4, color = 0x9a7048) {
    const h = size * 0.82;
    const crateMat=new THREE.MeshStandardMaterial({map:createWoodTexture(),color:color,roughness:.98});
    addBox(x, h / 2, z, size, h, size, color, { collider: true, material:crateMat });
    const edge = 0.09;
    for (let i = -1; i <= 1; i++) {
      addBox(x + i * size / 3, h / 2, z - size / 2 - 0.012, edge, h, 0.04, 0x694a31, { block: false });
    }
    addBox(x, h + 0.025, z, size + 0.06, 0.08, size + 0.06, color, { block: false });
  }
  function addBench(x, z, angle = 0) {
    const g = new THREE.Group();
    const wood = new THREE.MeshStandardMaterial({map:createWoodTexture(),color:0xffffff,roughness:.94}), leg = makeMat(0x454b3d);
    const seat = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.18, 0.72), wood);
    seat.position.y = 0.72; seat.castShadow = true; g.add(seat);
    for (const sx of [-0.92, 0.92]) {
      const l = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 0.56), leg);
      l.position.set(sx, 0.35, 0); l.castShadow = true; g.add(l);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.0, 0.12), leg);
      back.position.set(sx, 1.18, -0.28); g.add(back);
    }
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.16, 0.12), wood);
    board.position.set(0, 1.48, -0.28); board.castShadow = true; g.add(board);
    g.position.set(x, 0, z); g.rotation.y = angle; scene.add(g);
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; blockers.push(o); } });
    colliders.push({ x, z, hw: 1.22, hd: 0.48 });
  }
  function addShelf(x, z, angle = 0, width = 2.6) {
    const g = new THREE.Group(), dark = makeMat(0x594735), wood = new THREE.MeshStandardMaterial({map:createWoodTexture(),color:0xffffff,roughness:.94});
    const sideGeo = new THREE.BoxGeometry(0.12, 2.9, 0.62);
    for (const sx of [-width / 2, width / 2]) {
      const side = new THREE.Mesh(sideGeo, dark); side.position.set(sx, 1.45, 0); g.add(side);
    }
    for (const y of [0.12, 1.0, 1.92, 2.82]) {
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(width + 0.16, 0.14, 0.72), wood); shelf.position.set(0, y, 0); g.add(shelf);
    }
    const back = new THREE.Mesh(new THREE.BoxGeometry(width, 2.85, 0.08), dark); back.position.set(0, 1.45, -0.29); g.add(back);
    for (let level = 0; level < 3; level++) {
      const y = 0.46 + level * 0.91;
      for (let i = 0; i < 4; i++) {
        const bw = 0.24 + (i % 2) * 0.08;
        const book = new THREE.Mesh(new THREE.BoxGeometry(bw, 0.45 + (i % 3) * 0.12, 0.28), makeMat([0x73866b,0xb47455,0x7d8b9a,0xd2bc85][(i + level) % 4]));
        book.position.set(-width / 2 + 0.34 + i * (width - 0.7) / 3, y + 0.2, 0.03); g.add(book);
      }
    }
    g.position.set(x, 0, z); g.rotation.y = angle; scene.add(g);
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; blockers.push(o); } });
    colliders.push({ x, z, hw: width / 2 + 0.12, hd: 0.42 });
  }
  function addCabinet(x, z, color = 0x687b6c, angle = 0) {
    const g = new THREE.Group();
    const shell = new THREE.Mesh(new THREE.BoxGeometry(1.7, 2.2, 0.72), makeMat(color)); shell.position.y = 1.1; g.add(shell);
    for (const y of [0.5, 1.1, 1.7]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.045, 0.04), makeMat(0x3e4d40)); line.position.set(0, y, 0.38); g.add(line);
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), makeMat(0xd1c18e)); knob.position.set(0.55, y - 0.24, 0.42); g.add(knob);
    }
    g.position.set(x, 0, z); g.rotation.y = angle; scene.add(g);
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; blockers.push(o); } });
    colliders.push({ x, z, hw: 0.9, hd: 0.42 });
  }
  function addWindow(x, y, z, w, h) {
    addBox(x, y, z, w, h, 0.13, 0x354a40, { block: true });
    addBox(x, y, z + 0.085, w - 0.18, h - 0.18, 0.035, 0x9fc8c0, { block: false, material: new THREE.MeshStandardMaterial({ color: 0x9fc8c0, roughness: 0.2, metalness: 0.05, transparent: true, opacity: 0.55 }) });
    addBox(x, y, z + 0.12, 0.07, h, 0.05, 0x526354, { block: false });
    addBox(x, y, z + 0.12, w, 0.07, 0.05, 0x526354, { block: false });
  }
  function createFloorTexture() {
    const c=document.createElement('canvas'); c.width=512; c.height=512;
    const g=c.getContext('2d'); g.fillStyle='#747b60'; g.fillRect(0,0,512,512);
    let seed=29; const rand=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
    for(let y=0;y<512;y+=64) for(let x=0;x<512;x+=86) {
      const ox=(Math.floor(y/64)%2)*42;
      const xx=(x+ox)%512;
      const shade= Math.floor(108+rand()*32);
      g.fillStyle='rgb('+shade+','+(shade+5)+','+(shade-18)+')';
      g.fillRect(xx+2,y+2,82,58);
      g.strokeStyle='rgba(39,48,34,.25)';g.lineWidth=3;g.strokeRect(xx+2,y+2,82,58);
      g.strokeStyle='rgba(235,224,181,.10)';g.lineWidth=2;g.beginPath();g.moveTo(xx+7,y+6);g.lineTo(xx+76,y+6);g.stroke();
    }
    for(let i=0;i<6500;i++){
      const v=rand();g.fillStyle=v>.5?'rgba(245,236,196,.12)':'rgba(25,37,24,.12)';
      g.fillRect(rand()*512,rand()*512,1+rand()*2,1+rand()*2);
    }
    const tex=new THREE.CanvasTexture(c);tex.wrapS=THREE.RepeatWrapping;tex.wrapT=THREE.RepeatWrapping;tex.repeat.set(3,3);tex.colorSpace=THREE.SRGBColorSpace;return tex;
  }
  function createWoodTexture() {
    const c=document.createElement('canvas');c.width=512;c.height=512;
    const g=c.getContext('2d');
    for(let x=0;x<512;x+=86){
      const grad=g.createLinearGradient(x,0,x+86,0);grad.addColorStop(0,'#65482f');grad.addColorStop(.18,'#9d7950');grad.addColorStop(.55,'#b28a5e');grad.addColorStop(1,'#765537');
      g.fillStyle=grad;g.fillRect(x,0,84,512);
      g.strokeStyle='rgba(54,35,22,.32)';g.lineWidth=2;g.beginPath();g.moveTo(x+2,0);g.lineTo(x+2,512);g.stroke();
      for(let k=0;k<16;k++){
        const yy=randSeed(k+x)*512;
        g.strokeStyle=k%2?'rgba(255,220,159,.15)':'rgba(45,29,18,.19)';
        g.lineWidth=1+((k%3)*.35);g.beginPath();g.moveTo(x+5,yy);g.bezierCurveTo(x+25,yy-9,x+56,yy+11,x+80,yy+3);g.stroke();
      }
      if(x%172===0){g.strokeStyle='rgba(58,38,23,.45)';g.lineWidth=3;g.beginPath();g.ellipse(x+42,180,9,18,0,0,Math.PI*2);g.stroke();}
    }
    const tex=new THREE.CanvasTexture(c);tex.wrapS=THREE.RepeatWrapping;tex.wrapT=THREE.RepeatWrapping;tex.colorSpace=THREE.SRGBColorSpace;return tex;
  }
  function randSeed(n){const v=Math.sin(n*127.1+311.7)*43758.5453;return v-Math.floor(v);}
  function addRug(x,z,w,h,base,accent) {
    const c=document.createElement('canvas');c.width=256;c.height=256;const g=c.getContext('2d');
    g.fillStyle=base;g.fillRect(0,0,256,256);
    g.strokeStyle=accent;g.lineWidth=8;g.strokeRect(10,10,236,236);
    g.lineWidth=4;for(let y=26;y<240;y+=25){g.beginPath();g.moveTo(16,y);g.lineTo(240,y);g.stroke();}
    g.fillStyle=accent;for(let y=35;y<240;y+=50)for(let xx=35+(y%2)*25;xx<240;xx+=50){g.save();g.translate(xx,y);g.rotate(Math.PI/4);g.fillRect(-9,-9,18,18);g.restore();}
    const tex=new THREE.CanvasTexture(c);tex.colorSpace=THREE.SRGBColorSpace;
    const mesh=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshStandardMaterial({map:tex,roughness:1,side:THREE.DoubleSide}));
    mesh.rotation.x=-Math.PI/2;mesh.position.set(x,.025,z);scene.add(mesh);worldObjects.push(mesh);
  }

  function buildWorld() {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xa8c3ad);
    scene.fog = new THREE.Fog(0xa8c3ad, 26, 58);
    camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.1, 100);
    camera.position.set(0, 4.5, -8);

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, state.mobile ? 1.35 : 1.8));
    renderer.setSize(innerWidth, innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    $('world').appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xeaf5e7, 0x65745c, 1.9));
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.4);
    sun.position.set(-14, 20, -8); sun.castShadow = true;
    sun.shadow.mapSize.set(state.mobile ? 1024 : 1536, state.mobile ? 1024 : 1536);
    sun.shadow.camera.left = -22; sun.shadow.camera.right = 22;
    sun.shadow.camera.top = 22; sun.shadow.camera.bottom = -22;
    sun.shadow.bias = -0.00025; scene.add(sun);

    const floorTexture=createFloorTexture();
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(38, 38), new THREE.MeshStandardMaterial({map:floorTexture,roughness:1,color:0xffffff}));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
    const tile = new THREE.GridHelper(38, 38, 0x9c9a78, 0x8c9272);
    tile.position.y = 0.008; tile.material.transparent = true; tile.material.opacity = 0.08; scene.add(tile);

    // Greenhouse walls, timber posts and roof beams.
    addBox(0, 4, 18, 38, 8, 0.45, 0x566b54);
    addBox(-18, 4, 0, 0.45, 8, 36, 0x566b54);
    addBox(18, 4, 0, 0.45, 8, 36, 0x566b54);
    addBox(0, 4, -18, 38, 8, 0.45, 0x566b54);
    for (let x = -15; x <= 15; x += 5) {
      addBox(x, 4, -17.65, 0.22, 8, 0.3, 0x3d5343);
      addBox(x, 4, 17.65, 0.22, 8, 0.3, 0x3d5343);
    }
    addWindow(-7, 4.2, -17.69, 7.2, 3.1);
    addWindow(7, 4.2, -17.69, 7.2, 3.1);
    addBox(0, 7.7, 0, 36, 0.25, 36, 0x62765a, { block: false });
    for (let x = -15; x <= 15; x += 5) addBox(x, 7.3, 0, 0.13, 0.16, 35, 0x354a3b, { block: false });
    for (let z = -15; z <= 15; z += 5) addBox(0, 7.3, z, 35, 0.16, 0.13, 0x354a3b, { block: false });

    // Main furniture: tall shelves, counters, cabinets, benches and crates.
    addShelf(-11, -7, 0, 3.2);
    addShelf(11, -8, Math.PI, 3.0);
    addShelf(-12, 6, Math.PI / 2, 2.6);
    addShelf(13, 5, -Math.PI / 2, 2.6);
    addCabinet(-5.4, -11, 0x6f7d67, 0);
    addCabinet(6.2, -12, 0x8a7257, 0);
    addCabinet(10, 1.5, 0x687e83, Math.PI / 2);
    addBench(-5, 5, 0.2);
    addBench(5, 7, -0.3);
    addBench(0, -6, Math.PI / 2);
    addRug(-5,4,4.6,2.6,'#6d7560','#c0ad7d');
    addRug(4,7,4.2,2.5,'#687d78','#d9c69a');
    addRug(0,-6,3.4,2.1,'#82725d','#ddc58f');
    addCrate(-8, 1, 1.7, 0x946c47);
    addCrate(-6.4, 2.2, 1.1, 0x9d7950);
    addCrate(8, -2, 1.7, 0x8b6847);
    addCrate(9.4, -0.7, 1.0, 0x9d7950);
    addCrate(0, 11, 1.8, 0x806547);
    addCrate(-1.8, 11, 1.1, 0xa18359);

    // Planters, small tables and distinct visual landmarks.
    addPlant(-15, -13, 1.35, 0x4e7448);
    addPlant(15, -13, 1.2, 0x557d50);
    addPlant(-15, 13, 1.25, 0x628151);
    addPlant(15, 13, 1.4, 0x4a7048);
    addPlant(-3, -14, 0.95, 0x567d4e);
    addPlant(4, 13, 0.9, 0x66844c);
    addPlant(-9, 9, 0.85, 0x67804e);
    addPlant(9, 10, 0.95, 0x5a7849);
    for (let i = 0; i < 6; i++) {
      const x = -13 + i * 5.2;
      addBox(x, 0.45, 15.4, 1.1, 0.9, 0.8, 0x826b4b, { collider: true });
      addSphere(x, 1.08, 15.4, 0.33, 0.46, 0.34, [0xb9a16a,0x718c65,0xa87e5e][i % 3], { block: true });
    }
    // Decorative hanging lights and ceiling lamps.
    for (const [x,z] of [[-8,-2],[0,2],[8,0],[-4,12],[5,-13]]) {
      addCylinder(x, 6.8, z, 0.06, 0.06, 0.6, 0x394638, 8);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), new THREE.MeshStandardMaterial({ color: 0xf6e9b8, emissive: 0xf6d98a, emissiveIntensity: 0.5 }));
      lamp.position.set(x, 6.45, z); scene.add(lamp);
      const glow = new THREE.PointLight(0xffe8b1, 0.34, 7); glow.position.set(x, 6.2, z); scene.add(glow);
    }
    // Waypoints used by the seeker.
    seekerPath.push(new THREE.Vector3(-12,0,-1), new THREE.Vector3(-8,0,11), new THREE.Vector3(5,0,12), new THREE.Vector3(13,0,4), new THREE.Vector3(9,0,-12), new THREE.Vector3(-4,0,-13), new THREE.Vector3(-13,0,-8));
  }

  function buildCharacter(isSeeker = false) {
    const group = new THREE.Group();
    const white = isSeeker ? makeMat(0xc65d4b, 0.72) : bodyMaterial;
    const skin = isSeeker ? makeMat(0xe2ad83) : makeMat(0xf0d4b7);
    const limbGeo = new THREE.CapsuleGeometry(0.14, 0.42, 4, 8);
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.56, 5, 12), white);
    torso.position.y = 1.08; torso.castShadow = true; group.add(torso);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.31, 18, 14), skin);
    head.position.y = 1.88; head.castShadow = true; group.add(head);
    const face = new THREE.Group(); face.position.set(0,1.9,0.285); group.add(face);
    for (const x of [-0.105,0.105]) {
      const eyeWhite = new THREE.Mesh(new THREE.SphereGeometry(0.064,10,8), makeMat(0xffffff));
      eyeWhite.position.set(x,0.02,0); face.add(eyeWhite);
      const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.031,8,6), makeMat(0x26352c));
      pupil.position.set(x,0.015,0.05); face.add(pupil);
    }
    const smile = new THREE.Mesh(new THREE.BoxGeometry(0.12,0.018,0.018), makeMat(0x805a48));
    smile.position.set(0,-0.105,0.025); face.add(smile);
    for (const side of [-1,1]) {
      const arm = new THREE.Mesh(limbGeo, white);
      arm.position.set(side*0.43,1.05,0); arm.rotation.z = side * -0.16; arm.castShadow = true; group.add(arm);
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.16,0.43,4,8), white);
      leg.position.set(side*0.19,0.39,0); leg.castShadow = true; group.add(leg);
      const shoe = new THREE.Mesh(new THREE.SphereGeometry(0.18,10,8), isSeeker ? makeMat(0x3c3540) : makeMat(0xf1eee0));
      shoe.scale.set(1,0.5,1.4); shoe.position.set(side*0.19,0.13,0.08); group.add(shoe);
    }
    if (isSeeker) {
      const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.28,0.33,0.12,12), makeMat(0x334c43));
      hat.position.y = 2.17; group.add(hat);
      const badge = new THREE.Mesh(new THREE.SphereGeometry(0.08,8,8), makeMat(0xf5d36e));
      badge.position.set(0.12,1.23,0.28); group.add(badge);
    }
    group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return group;
  }

  function initPaint() {
    const c = ui.paintCanvas;
    paintCtx = c.getContext('2d', { willReadFrequently: false });
    paintCtx.fillStyle = '#f5f4ed';
    paintCtx.fillRect(0,0,c.width,c.height);
    // Subtle tailoring seams guide the body paint without limiting free drawing.
    paintCtx.strokeStyle = 'rgba(150,150,130,.18)';
    paintCtx.lineWidth = 3;
    paintCtx.beginPath(); paintCtx.moveTo(0,256); paintCtx.lineTo(1024,256); paintCtx.stroke();
    bodyTexture = new THREE.CanvasTexture(c);
    bodyTexture.colorSpace = THREE.SRGBColorSpace;
    bodyTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    bodyMaterial = new THREE.MeshStandardMaterial({ map: bodyTexture, color: 0xffffff, roughness: 0.86 });
    player = buildCharacter(false);
    player.position.set(0,0,2);
    scene.add(player);
    seeker = buildCharacter(true);
    seeker.position.set(-13,0,-2);
    seeker.visible = false;
    scene.add(seeker);
    paintHistory = [paintCtx.getImageData(0,0,c.width,c.height)];
    c.addEventListener('pointerdown', paintStart);
    c.addEventListener('pointermove', paintMove);
    ['pointerup','pointercancel','lostpointercapture'].forEach(ev => c.addEventListener(ev, paintEnd));
  }
  function snapshotPaint() {
    if (!paintCtx) return;
    paintHistory.push(paintCtx.getImageData(0,0,ui.paintCanvas.width,ui.paintCanvas.height));
    if (paintHistory.length > 6) paintHistory.shift();
  }
  function calculateCamouflage() {
    const pixels = paintCtx.getImageData(0,0,1024,512).data;
    const palette = [[83,107,67],[164,173,114],[140,104,70],[214,196,155],[98,124,136],[52,58,50],[240,230,200],[86,124,72]];
    let painted = 0, matched = 0, samples = 0;
    for (let y=4; y<512; y+=12) for (let x=4; x<1024; x+=12) {
      const i=(y*1024+x)*4, r=pixels[i], g=pixels[i+1], b=pixels[i+2]; samples++;
      if (r>241 && g>239 && b>232) continue;
      painted++;
      for (const c of palette) {
        const dr=r-c[0], dg=g-c[1], db=b-c[2];
        if (dr*dr+dg*dg+db*db < 78*78) { matched++; break; }
      }
    }
    const coverage=painted/Math.max(1,samples), blend=matched/Math.max(1,samples);
    state.camoScore=Math.min(0.82,blend*1.35+coverage*0.08);
    $('paint-clock').textContent='擬態度 '+Math.round(state.camoScore*100)+'%';
    return state.camoScore;
  }
  function paintPoint(e) {
    const rect = ui.paintCanvas.getBoundingClientRect();
    return { x: (e.clientX - rect.left) * ui.paintCanvas.width / rect.width, y: (e.clientY - rect.top) * ui.paintCanvas.height / rect.height };
  }
  let lastPaintPoint = null;
  function paintStart(e) {
    if (state.phase !== 'paint') return;
    e.preventDefault(); ui.paintCanvas.setPointerCapture(e.pointerId);
    paintDrawing = true; lastPaintPoint = paintPoint(e); snapshotPaint();
    paintCtx.beginPath(); paintCtx.moveTo(lastPaintPoint.x,lastPaintPoint.y);
  }
  function paintMove(e) {
    if (!paintDrawing) return;
    const p = paintPoint(e);
    paintCtx.lineCap = 'round'; paintCtx.lineJoin = 'round';
    paintCtx.lineWidth = Number($('brush-size').value);
    paintCtx.strokeStyle = brushMode === 'erase' ? '#f5f4ed' : $('paint-color').value;
    paintCtx.lineTo(p.x,p.y); paintCtx.stroke(); lastPaintPoint = p;
    bodyTexture.needsUpdate = true;
  }
  function paintEnd() {
    if (!paintDrawing) return;
    paintDrawing = false; lastPaintPoint = null; bodyTexture.needsUpdate = true; calculateCamouflage();
  }
  function clearPaint() {
    snapshotPaint();
    paintCtx.fillStyle = '#f5f4ed'; paintCtx.fillRect(0,0,1024,512);
    bodyTexture.needsUpdate = true; calculateCamouflage();
  }
  function undoPaint() {
    if (paintHistory.length < 2) return;
    paintHistory.pop();
    const image = paintHistory[paintHistory.length - 1];
    paintCtx.putImageData(image,0,0);
    bodyTexture.needsUpdate = true; calculateCamouflage();
  }
  function resetPaint() {
    paintCtx.fillStyle = '#f5f4ed'; paintCtx.fillRect(0,0,1024,512);
    paintHistory = [paintCtx.getImageData(0,0,1024,512)];
    state.camoScore=0; $('paint-clock').textContent='自由に描ける';
    bodyTexture.needsUpdate = true;
  }

  function collides(x,z) {
    if (Math.abs(x) > 16.1 || Math.abs(z) > 16.1) return true;
    for (const c of colliders) {
      const nearestX = Math.max(c.x-c.hw, Math.min(x,c.x+c.hw));
      const nearestZ = Math.max(c.z-c.hd, Math.min(z,c.z+c.hd));
      if ((x-nearestX)*(x-nearestX) + (z-nearestZ)*(z-nearestZ) < 0.5*0.5) return true;
    }
    return false;
  }
  function lineOfSight() {
    const from = seeker.position.clone().add(new THREE.Vector3(0,1.8,0));
    const to = player.position.clone().add(new THREE.Vector3(0,state.crouch ? 0.75 : 1.35,0));
    const delta = to.clone().sub(from), distance = delta.length();
    raycaster.set(from,delta.normalize());
    raycaster.far = Math.max(0.1,distance-0.45);
    const hits = raycaster.intersectObjects(blockers,false);
    return hits.length === 0;
  }
  function moveSeeker(dt) {
    if (state.phase !== 'hunt' || state.caught) return;
    const dx = player.position.x - seeker.position.x;
    const dz = player.position.z - seeker.position.z;
    const dist = Math.hypot(dx,dz);
    const direction = Math.atan2(dx,dz);
    const stealthRange = 11 * (1 - state.camoScore * 0.34) * (state.crouch ? 0.88 : 1);
    const sees = dist < stealthRange && Math.abs(THREE.MathUtils.euclideanModulo(direction-seeker.rotation.y+Math.PI,Math.PI*2)-Math.PI) < 1.05 && lineOfSight();
    if (sees) {
      const stealthRate = Math.max(0.2,1 - state.camoScore*0.78) * (state.crouch ? 0.65 : 1) * (state.moving ? 1.28 : 1);
      state.detection = Math.min(1,state.detection + dt * (dist < 5 ? 0.42 : 0.2) * stealthRate);
      seeker.rotation.y = THREE.MathUtils.lerp(seeker.rotation.y,direction,Math.min(1,dt*3));
      if (state.detection > 0.55) {
        const step = Math.min(dist,dt * 2.25);
        seeker.position.x += Math.sin(seeker.rotation.y) * step;
        seeker.position.z += Math.cos(seeker.rotation.y) * step;
      }
      if (dist < 1.55 || state.detection >= 1) {
        state.caught = true;
        finishRound(false,'鬼に見つかった！','見つかる前に、もっと背景になじむ場所を探そう。');
        return;
      }
    } else {
      state.detection = Math.max(0,state.detection-dt*0.16);
      const target = seekerPath[state.pathIndex || 0];
      const tx = target.x - seeker.position.x, tz = target.z - seeker.position.z;
      const d = Math.hypot(tx,tz);
      if (d < 0.8) state.pathIndex = ((state.pathIndex || 0) + 1) % seekerPath.length;
      else {
        const a = Math.atan2(tx,tz);
        seeker.rotation.y = THREE.MathUtils.lerp(seeker.rotation.y,a,Math.min(1,dt*2.4));
        const pace = 1.1 * dt;
        seeker.position.x += Math.sin(a) * pace;
        seeker.position.z += Math.cos(a) * pace;
      }
    }
    if (state.detection > 0.03) {
      const meter = Math.round(state.detection * 100);
      $('mission-text').textContent = meter > 65 ? '危ない！鬼に気づかれている！' : '鬼の視線を感じる…';
      $('phase-label').textContent = 'DETECTED ' + meter + '%';
    } else {
      $('mission-text').textContent = '鬼の視線を避けて生き残ろう';
      $('phase-label').textContent = 'SEEKER IS SEARCHING';
    }
  }
  function setPlayerMovement(dt) {
    if (!player || state.phase !== 'hide' && state.phase !== 'hunt') return;
    let ix = state.moveX + (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0);
    let iz = state.moveZ + (keys.s || keys.arrowdown ? 1 : 0) - (keys.w || keys.arrowup ? 1 : 0);
    const length = Math.hypot(ix,iz);
    state.moving = length > 0.08;
    if (length > 1) { ix /= length; iz /= length; }
    const forwardX = -Math.sin(state.yaw), forwardZ = Math.cos(state.yaw);
    const rightX = Math.cos(state.yaw), rightZ = Math.sin(state.yaw);
    let dx = (rightX*ix + forwardX*(-iz)) * (state.crouch ? 2.05 : 3.35) * dt;
    let dz = (rightZ*ix + forwardZ*(-iz)) * (state.crouch ? 2.05 : 3.35) * dt;
    if (!collides(player.position.x+dx,player.position.z)) player.position.x += dx;
    if (!collides(player.position.x,player.position.z+dz)) player.position.z += dz;
    if (length > 0.08) player.rotation.y = Math.atan2(dx,dz);
    player.scale.y = THREE.MathUtils.lerp(player.scale.y,state.crouch ? 0.64 : 1,Math.min(1,dt*9));
  }
  function updateCamera(dt) {
    if (!player) return;
    const distance = state.phase === 'paint' ? 5.9 : 7.4;
    const height = (state.phase === 'paint' ? 2.55 : (state.crouch ? 2.6 : 3.35)) + state.pitch * 2.5;
    const paintFront = state.phase === 'paint' ? 1 : -1;
    const target = new THREE.Vector3(
      player.position.x + Math.sin(state.yaw)*distance*paintFront,
      player.position.y + height,
      player.position.z + Math.cos(state.yaw)*distance*paintFront
    );
    camera.position.lerp(target,Math.min(1,dt*5));
    const look = player.position.clone().add(new THREE.Vector3(0,state.phase === 'paint' ? 1.2 : 1.25,0));
    if (state.phase === 'paint') look.z += 0.3;
    camera.lookAt(look);
  }
  function updateTimer() {
    if (!state.phaseEnd || state.paused) return;
    const left = Math.max(0,(state.phaseEnd-performance.now())/1000);
    clockEl.textContent = formatTime(left);
    if (left <= 0) {
      if (state.phase === 'hide') startHunt();
      else if (state.phase === 'hunt') finishRound(true,'最後まで見つからなかった！','カメレオンのようにステージへ溶け込めた！');
    }
  }
  function startHide() {
    state.caught = false; state.detection = 0; state.pathIndex = 0;
    state.phaseEnd = performance.now() + 25000;
    seeker.position.set(-13,0,-2); seeker.rotation.y = 0; seeker.visible = false;
    setPhase('hide'); showToast('25秒以内に隠れ場所へ！');
  }
  function startHunt() {
    state.huntStart = performance.now();
    state.phaseEnd = state.huntStart + 75000;
    seeker.visible = true;
    setPhase('hunt');
    showToast('鬼が探し始めた！物陰でやり過ごそう');
  }
  function finishRound(won,title,description) {
    if (state.phase === 'result') return;
    state.phase = 'result'; state.won = won; state.phaseEnd = 0;
    ui.hud.classList.add('hidden'); ui.touch.classList.add('hidden');
    ui.top.classList.add('hidden'); ui.desk.classList.add('hidden');
    $('crosshair').classList.add('hidden');
    $('result-mark').textContent = won ? '★' : '×';
    $('result-title').textContent = title;
    $('result-description').textContent = description;
    $('result-time').textContent = formatTime(won ? 75 : Math.max(0,(performance.now()-(state.huntStart || performance.now()))/1000));
    $('result-grade').textContent = won ? (state.detection < 0.2 ? 'S' : 'A') : 'C';
    ui.result.classList.remove('hidden');
  }
  function enterPaint() {
    state.phase = 'paint'; state.paused = false; state.yaw = 0.15; state.pitch = 0.15;
    player.position.set(0,0,2); player.rotation.y = 0; player.scale.y = 1;
    seeker.visible = false;
    resetPaint();
    ui.title.classList.add('hidden'); ui.result.classList.add('hidden'); ui.pause.classList.add('hidden');
    ui.paint.classList.remove('hidden'); ui.hud.classList.add('hidden');
    ui.touch.classList.add('hidden'); ui.top.classList.add('hidden');
    ui.desk.classList.add('hidden');
    $('repaint-button').textContent = 'ペイント確認';
    showToast('背景を見て、体に模様を描いてみよう');
  }
  function pauseGame() {
    if (state.paused || state.phase !== 'hide' && state.phase !== 'hunt') return;
    state.paused = true; state.pauseRemaining = Math.max(0,state.phaseEnd-performance.now());
    ui.pause.classList.remove('hidden');
  }
  function resumeGame() {
    if (!state.paused) return;
    state.paused = false; state.phaseEnd = performance.now() + state.pauseRemaining;
    ui.pause.classList.add('hidden'); state.lastFrame = performance.now();
  }

  const keys = {};
  document.addEventListener('keydown', e => {
    keys[e.key.toLowerCase()] = true;
    if (['arrowup','arrowdown','arrowleft','arrowright',' '].includes(e.key.toLowerCase())) e.preventDefault();
    if (e.key === 'Escape') pauseGame();
    if (e.key.toLowerCase() === 'shift') setCrouch(true);
  });
  document.addEventListener('keyup', e => {
    keys[e.key.toLowerCase()] = false;
    if (e.key.toLowerCase() === 'shift') setCrouch(false);
  });
  function setCrouch(on) {
    state.crouch = on;
    $('crouch-button').classList.toggle('active',on);
  }

  // Pointer-drag camera control; controls on the left and lower-right do not rotate the view.
  const canvasHost = $('world');
  let draggingCamera = false, previousPointer = null;
  canvasHost.addEventListener('pointerdown', e => {
    if (state.phase === 'title' || state.phase === 'result' || e.target.closest('button') || e.target.closest('#touch-controls')) return;
    draggingCamera = true; previousPointer = {x:e.clientX,y:e.clientY};
    if (renderer.domElement.setPointerCapture) renderer.domElement.setPointerCapture(e.pointerId);
  });
  canvasHost.addEventListener('pointermove', e => {
    if (!draggingCamera || !previousPointer) return;
    const dx = e.clientX - previousPointer.x, dy = e.clientY - previousPointer.y;
    state.yaw -= dx * 0.005;
    state.pitch = THREE.MathUtils.clamp(state.pitch + dy * 0.0015, -0.05, 0.46);
    previousPointer = {x:e.clientX,y:e.clientY};
  });
  ['pointerup','pointercancel','pointerleave'].forEach(ev => canvasHost.addEventListener(ev,() => { draggingCamera = false; previousPointer = null; }));

  // On-screen analog joystick for phones and tablets.
  const joy = $('joystick'), knob = $('joystick-knob');
  let joyPointer = null;
  function updateJoy(e) {
    const r = joy.getBoundingClientRect();
    const dx = e.clientX-(r.left+r.width/2), dy = e.clientY-(r.top+r.height/2);
    const len = Math.max(1,Math.hypot(dx,dy)), radius = r.width*0.30, amount = Math.min(radius,len);
    state.moveX = dx/len*(amount/radius);
    state.moveZ = dy/len*(amount/radius);
    knob.style.transform = 'translate('+state.moveX*radius+'px,'+state.moveZ*radius+'px)';
  }
  joy.addEventListener('pointerdown',e=>{joyPointer=e.pointerId;joy.setPointerCapture(e.pointerId);updateJoy(e)});
  joy.addEventListener('pointermove',e=>{if(joyPointer===e.pointerId)updateJoy(e)});
  function releaseJoy(){joyPointer=null;state.moveX=0;state.moveZ=0;knob.style.transform=''}
  ['pointerup','pointercancel','lostpointercapture'].forEach(ev=>joy.addEventListener(ev,releaseJoy));
  $('crouch-button').addEventListener('pointerdown',e=>{e.preventDefault();setCrouch(!state.crouch)});

  $('play-button').addEventListener('click',enterPaint);
  $('finish-paint').addEventListener('click',()=>{calculateCamouflage();ui.paint.classList.add('hidden');startHide();showToast('擬態度 '+Math.round(state.camoScore*100)+'% — 隠れ場所へ！')});
  $('pause-button').addEventListener('click',pauseGame);
  $('help-button').addEventListener('click',()=>ui.help.classList.remove('hidden'));
  $('close-help').addEventListener('click',()=>ui.help.classList.add('hidden'));
  $('close-help-bottom').addEventListener('click',()=>ui.help.classList.add('hidden'));
  $('resume-button').addEventListener('click',resumeGame);
  $('pause-title').addEventListener('click',()=>{state.paused=false;ui.pause.classList.add('hidden');ui.title.classList.remove('hidden');ui.hud.classList.add('hidden');ui.touch.classList.add('hidden');ui.top.classList.add('hidden');state.phase='title';state.phaseEnd=0});
  $('retry-button').addEventListener('click',enterPaint);
  $('back-title').addEventListener('click',()=>{ui.result.classList.add('hidden');ui.title.classList.remove('hidden');state.phase='title';state.phaseEnd=0;seeker.visible=false});
  $('repaint-button').addEventListener('click',()=>{if(state.phase==='paint')return;showToast('次のラウンドでペイントを変更できます')});
  $('paint-color').addEventListener('input',()=>{brushMode='paint';$('eraser-button').classList.remove('active')});
  $('eraser-button').addEventListener('click',()=>{brushMode=brushMode==='erase'?'paint':'erase';$('eraser-button').classList.toggle('active',brushMode==='erase')});
  $('undo-button').addEventListener('click',undoPaint);
  $('clear-button').addEventListener('click',clearPaint);
  document.querySelectorAll('#swatches button').forEach((b,i)=>{if(i===1)b.classList.add('active');b.addEventListener('click',()=>{document.querySelectorAll('#swatches button').forEach(s=>s.classList.remove('active'));b.classList.add('active');$('paint-color').value=b.dataset.color;brushMode='paint';$('eraser-button').classList.remove('active')})});

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05,Math.max(0.001,(now-state.lastFrame)/1000 || 0.016));
    state.lastFrame = now;
    if (!state.paused) {
      setPlayerMovement(dt);
      moveSeeker(dt);
      updateTimer();
    }
    updateCamera(dt);
    if (renderer) renderer.render(scene,camera);
  }
  function resize() {
    if (!camera || !renderer) return;
    camera.aspect = innerWidth/innerHeight; camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,state.mobile ? 1.35 : 1.8));
    renderer.setSize(innerWidth,innerHeight);
  }

  buildWorld();
  initPaint();
  state.lastFrame = performance.now();
  requestAnimationFrame(animate);
  window.addEventListener('resize',resize);
  $('world').addEventListener('contextmenu',e=>e.preventDefault());
})();