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
    detection: 0, caught: false, won: false, startedAt: 0, camoScore: 0, moving: false, overlookScore: 0, bodyScale: 1,
    jumpVelocity: 0, grounded: true, eyedropper: false,
    toastTimer: null, pointer: null, lastFrame: 0, mobile: matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints||0)>0
  };
  let scene, camera, renderer, clock, player, seeker, bodyTexture, bodyMaterial;
  let paintCtx, paintHistory = [], paintDrawing = false, brushMode = 'paint', sampleCanvas=null, sampleCtx=null;
  const blockers = [], colliders = [], platforms = [], ramps = [], worldObjects = [], seekerPath = [];
  const raycaster = new THREE.Raycaster();
  const clockEl = $('game-clock');
  const colors = ['#536b43','#a4ad72','#8c6846','#d6c49b','#627c88','#f0e6c8','#343a32','#d96e54'];
  const paintTargets=[];
  const savedStage=(localStorage.getItem('camo-stage')||'greenhouse');
  state.stage=['greenhouse','school','warehouse','museum','park'].includes(savedStage)?savedStage:'greenhouse';
  state.painting=false;state.pose='stand';state.nearbyTarget=null;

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
    $('phase-label').textContent = phase === 'paint' ? 'FIND & PAINT' : phase === 'hide' ? 'HIDE' : 'SEEKER IS SEARCHING';
    $('mission-text').textContent = phase === 'paint' ? '物に近づいて体へ直接ペイント' : phase === 'hide' ? '鬼が来る前に隠れよう' : '鬼の視線を避けて生き残ろう';
    ui.hud.classList.toggle('hidden', phase === 'title' || phase === 'result');
    ui.touch.classList.toggle('hidden', phase !== 'paint' && phase !== 'hide' && phase !== 'hunt');
    ui.top.classList.toggle('hidden', phase === 'title' || phase === 'result' || phase === 'paint');
    $('paint-prompt').classList.toggle('hidden', phase !== 'paint' || state.painting);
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
    if (options.collider) colliders.push({ x, z, hw: w / 2, hd: d / 2, baseY: y - h / 2, topY: options.platformTop || (y + h / 2) });
    if (options.platformTop) platforms.push({x,z,hw:w/2,hd:d/2,topY:options.platformTop,angle:0});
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
    if (options.collider) colliders.push({ x, z, hw: Math.max(rt, rb), hd: Math.max(rt, rb), baseY: y - h / 2, topY: y + h / 2 });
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
    registerPaintTarget(x,z,'植物','#'+leafColor.toString(16).padStart(6,'0'));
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
    registerPaintTarget(x,z,'木箱','#'+color.toString(16).padStart(6,'0'));
    const h = size * 0.82;
    const crateMat=new THREE.MeshStandardMaterial({map:createWoodTexture(),color:color,roughness:.98});
    addBox(x, h / 2, z, size, h, size, color, { collider: true, platformTop:h, material:crateMat });
    const edge = 0.09;
    for (let i = -1; i <= 1; i++) {
      addBox(x + i * size / 3, h / 2, z - size / 2 - 0.012, edge, h, 0.04, 0x694a31, { block: false });
    }
    addBox(x, h + 0.025, z, size + 0.06, 0.08, size + 0.06, color, { block: false });
  }
  function addBench(x, z, angle = 0) {
    registerPaintTarget(x,z,'ベンチ','#8a6345');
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
    g.position.set(x, 0, z); g.rotation.y = angle; scene.add(g); worldObjects.push(g);
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; blockers.push(o); } });
    colliders.push({ x, z, hw: 1.22, hd: 0.48, topY: 0.81 });
    platforms.push({x,z,hw:1.2,hd:0.36,topY:0.81,angle});
  }
  function addShelf(x, z, angle = 0, width = 2.6) {
    registerPaintTarget(x,z,'棚','#98734e');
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
    g.position.set(x, 0, z); g.rotation.y = angle; scene.add(g); worldObjects.push(g);
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; blockers.push(o); } });
    colliders.push({ x, z, hw: width / 2 + 0.12, hd: 0.42, topY: 2.9 });
  }
  function addCabinet(x, z, color = 0x687b6c, angle = 0) {
    registerPaintTarget(x,z,'ロッカー','#'+color.toString(16).padStart(6,'0'));
    const g = new THREE.Group();
    const shell = new THREE.Mesh(new THREE.BoxGeometry(1.7, 2.2, 0.72), makeMat(color)); shell.position.y = 1.1; g.add(shell);
    for (const y of [0.5, 1.1, 1.7]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.045, 0.04), makeMat(0x3e4d40)); line.position.set(0, y, 0.38); g.add(line);
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), makeMat(0xd1c18e)); knob.position.set(0.55, y - 0.24, 0.42); g.add(knob);
    }
    g.position.set(x, 0, z); g.rotation.y = angle; scene.add(g); worldObjects.push(g);
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; blockers.push(o); } });
    colliders.push({ x, z, hw: 0.9, hd: 0.42, topY: 2.2 });
  }
  function addWindow(x, y, z, w, h) {
    addBox(x, y, z, w, h, 0.13, 0x354a40, { block: true });
    addBox(x, y, z + 0.085, w - 0.18, h - 0.18, 0.035, 0x9fc8c0, { block: false, material: new THREE.MeshStandardMaterial({ color: 0x9fc8c0, roughness: 0.2, metalness: 0.05, transparent: true, opacity: 0.55 }) });
    addBox(x, y, z + 0.12, 0.07, h, 0.05, 0x526354, { block: false });
    addBox(x, y, z + 0.12, w, 0.07, 0.05, 0x526354, { block: false });
  }
  function createFloorTexture(stageId='greenhouse') {
    const c=document.createElement('canvas'); c.width=512; c.height=512;
    const g=c.getContext('2d');
    const base=stageId==='school'?'#918979':stageId==='warehouse'?'#686e6d':stageId==='museum'?'#b3a995':stageId==='park'?'#5c7950':'#747b60';
    g.fillStyle=base; g.fillRect(0,0,512,512);
    let seed=29; const rand=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
    for(let y=0;y<512;y+=64) for(let x=0;x<512;x+=86) {
      const ox=(Math.floor(y/64)%2)*42;
      const xx=(x+ox)%512;
      const shade= Math.floor(108+rand()*32);
      const variant=stageId==='school'?'rgb('+(shade+4)+','+(shade-2)+','+(shade-13)+')':stageId==='warehouse'?'rgb('+(shade-23)+','+(shade-18)+','+(shade-17)+')':stageId==='museum'?'rgb('+(shade+17)+','+(shade+11)+','+(shade-2)+')':stageId==='park'?'rgb('+(shade-20)+','+(shade+16)+','+(shade-34)+')':'rgb('+shade+','+(shade+5)+','+(shade-18)+')';
      g.fillStyle=variant;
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


  function addRampZ(x,zStart,zEnd,width,startY,endY,color=0x8d7453) {
    const dz=zEnd-zStart;if(Math.abs(dz)<.1)return;
    const length=Math.abs(dz),slope=(endY-startY)/dz,angleX=-Math.atan(slope),thickness=.28;
    const centerZ=(zStart+zEnd)/2;
    const centerY=startY-(zStart-centerZ)*Math.sin(angleX)-thickness*.5*Math.cos(angleX);
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(width,thickness,length),makeMat(color,.92));
    mesh.position.set(x,centerY,centerZ);mesh.rotation.x=angleX;mesh.castShadow=true;mesh.receiveShadow=true;scene.add(mesh);
    blockers.push(mesh);worldObjects.push(mesh);ramps.push({x,zStart,zEnd,width,startY,endY});
    for(const side of [-1,1]){
      const rail=new THREE.Mesh(new THREE.BoxGeometry(.12,.14,length),makeMat(0x4d5145));
      rail.position.set(x+side*(width/2),centerY+.63,centerZ);rail.rotation.x=angleX;
      rail.castShadow=true;scene.add(rail);blockers.push(rail);worldObjects.push(rail);
    }
    for(let i=1;i<12;i++){
      const t=i/12,z=zStart+dz*t,y=startY+(endY-startY)*t;
      addBox(x,y+.055,z,width-.14,.10,.16,0x6f593f,{block:false});
    }
  }
  function rampHeightAt(x,z){
    let best=null;
    for(const r of ramps){
      if(Math.abs(x-r.x)>r.width/2||z<Math.min(r.zStart,r.zEnd)||z>Math.max(r.zStart,r.zEnd))continue;
      const t=(z-r.zStart)/(r.zEnd-r.zStart),y=r.startY+(r.endY-r.startY)*t;
      if(best===null||y>best)best=y;
    }
    return best;
  }
  function buildUpperLevel(stageId){
    const deckX=-31,deckZ=-16,deckW=44,deckD=28,deckY=4.25;
    const deckColors={greenhouse:0x63785b,school:0x9b8c73,warehouse:0x5e686c,museum:0xb6ad9b,park:0x765a3e};
    const wood=deckColors[stageId]||0x806a4d;
    const deck=addBox(deckX,deckY-.18,deckZ,deckW,.36,deckD,wood,{block:false});
    blockers.push(deck);platforms.push({x:deckX,z:deckZ,hw:deckW/2,hd:deckD/2,topY:deckY,angle:0});
    for(const x of [deckX-deckW/2+1,deckX+deckW/2-1])for(const z of [deckZ-deckD/2+1,deckZ+deckD/2-1])addBox(x,deckY/2,z,.48,deckY,.48,0x565a4d,{collider:true});
    addBox(deckX,deckY+.62,deckZ+deckD/2-.15,deckW,.14,.18,0x4f594b,{block:false});
    addBox(deckX-deckW/2+.08,deckY+.62,deckZ,.16,.14,deckD,0x4f594b,{block:false});
    addBox(deckX+deckW/2-.08,deckY+.62,deckZ,.16,.14,deckD,0x4f594b,{block:false});
    addRampZ(deckX,-52,-30,6,0,deckY,wood);
    const palettes={
      greenhouse:[0x617b58,0x8d7050,0x718a70,0x9a7752],
      school:[0x9c815e,0x6d7b80,0x8e755d,0xb49a72],
      warehouse:[0x788184,0x8d704c,0x6d7773,0x9b8058],
      museum:[0x9b9588,0x8c806c,0x6d7978,0xb5ae9f],
      park:[0x6e8a4d,0x856446,0x547849,0x9a7652]
    }[stageId]||[0x8d7050,0x718a70,0x9a7752,0x617b58];
    for(let i=0;i<6;i++){
      const x=deckX-18+i*7.1,z=deckZ-6+(i%2)*12,h=1.2+(i%3)*.22,c=palettes[i%palettes.length];
      addBox(x,deckY+h/2,z,2.7,h,1.05,c,{collider:true});
      registerPaintTarget(x,z,stageId==='museum'?'展示台':'上階の家具','#'+c.toString(16).padStart(6,'0'));
      addBox(x,deckY+h+.07,z,2.82,.14,1.13,0x4f594b,{block:false});
      if(i%2===0)addBox(x,deckY+h+.28,z,1.5,.3,.82,palettes[(i+1)%palettes.length],{block:false});
    }
    for(const [x,z,size] of [[-47,-8,1.7],[-34,-25,1.5],[-17,-8,1.8],[-24,-22,1.25]]){
      const h=size*.82;
      addBox(x,deckY+h/2,z,size,h,size,0x98734d,{collider:true,platformTop:deckY+h});
      registerPaintTarget(x,z,'上階の木箱','#98734d');
    }
    for(const [x,z,w,d] of [[-43,-16,7,.22],[-24,-28,.22,4],[-12,-8,6,.22]])addBox(x,deckY+1.12,z,w,2.24,d,0x6c6b5b,{collider:true});
  }
  function addOuterFurnishings(stageId){
    const leaf=stageId==='park'?0x4d7d43:0x59794e;
    const stations=[[-82,-80],[-54,-84],[-22,-84],[22,-84],[54,-84],[82,-80],[-82,80],[-54,84],[-22,84],[22,84],[54,84],[82,80]];
    stations.forEach(([x,z],i)=>{
      addCrate(x,z,1.65+(i%3)*.18,[0x96704a,0x887052,0x987751][i%3]);
      addPlant(x+(i%2?4:-4),z+(z<0?4:-4),.95+(i%3)*.08,leaf);
    });
    for(const side of [-1,1])for(const z of [-54,-24,10,43,68]){
      addShelf(side*88,z,side<0?Math.PI/2:-Math.PI/2,3.8);
      if(z===-24||z===43)addCabinet(side*77,z+(side<0?6:-6),0x727b73,0);
    }
    for(const [x,z,angle] of [[-69,-56,0],[69,-56,0],[-69,56,Math.PI],[69,56,Math.PI],[-88,0,Math.PI/2],[88,0,-Math.PI/2]])addBench(x,z,angle);
    const wallColor=stageId==='park'?0x657c4f:0x646d64;
    const partitions=[[-72,-48,11,.42,2.3],[-55,-34,.42,10,1.6],[-72,-18,10,.42,2.0],[58,-58,.42,13,2.4],[74,-38,12,.42,1.7],[59,4,.42,16,2.0],[-74,28,12,.42,1.8],[-57,48,.42,11,2.2],[73,48,13,.42,2.3],[42,70,12,.42,1.5],[-28,70,13,.42,1.9]];
    for(const [x,z,w,d,h] of partitions)addBox(x,h/2,z,w,h,d,wallColor,{collider:true,platformTop:h});
    for(const [x,z,w,d,h] of [[-86,-28,3.5,3.5,1.25],[-64,22,4,3.2,1.75],[62,28,4.2,3.8,1.4],[86,25,3.4,3.4,2.0],[-35,72,4,4,1.1],[35,-72,4.5,4,1.55]])addBox(x,h/2,z,w,h,d,0x8e795d,{collider:true,platformTop:h});
  }

  function buildWorld(stageId = 'greenhouse') {
    state.stage = stageId;
    blockers.length=0;colliders.length=0;platforms.length=0;ramps.length=0;worldObjects.length=0;paintTargets.length=0;seekerPath.length=0;
    scene = new THREE.Scene();
    const themes = {
      greenhouse:{sky:0xa8c3ad,fog:0xa8c3ad,wall:0x566b54,ground:0x747b60,light:0xfff0d8},
      school:{sky:0xaabdc9,fog:0xaabdc9,wall:0x737d80,ground:0x9b927d,light:0xfff3dc},
      warehouse:{sky:0x87949a,fog:0x87949a,wall:0x4e5a62,ground:0x6b706e,light:0xf0dfbd},
      museum:{sky:0xbfc4c0,fog:0xbfc4c0,wall:0x8c8b81,ground:0xb3a995,light:0xfff2d5},
      park:{sky:0x9ec7d1,fog:0x9ec7d1,wall:0x58764c,ground:0x5c7950,light:0xfff4d8}
    };
    const theme=themes[stageId]||themes.greenhouse;
    scene.background = new THREE.Color(theme.sky);
    scene.fog = new THREE.Fog(theme.fog, 110, 330);
    camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 460);
    camera.position.set(0, 5, -12);
    renderer = new THREE.WebGLRenderer({ antialias: !state.mobile, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, state.mobile ? 1.05 : 1.7));
    renderer.setSize(innerWidth, innerHeight);
    renderer.shadowMap.enabled = !state.mobile;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    $('world').appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xeaf5e7, 0x65745c, stageId==='warehouse'?1.35:1.85));
    const sun = new THREE.DirectionalLight(theme.light, stageId==='warehouse'?1.8:2.35);
    sun.position.set(-28, 36, -24); sun.castShadow = !state.mobile;
    sun.shadow.mapSize.set(state.mobile ? 512 : 1536, state.mobile ? 512 : 1536);
    sun.shadow.camera.left = -112; sun.shadow.camera.right = 112;
    sun.shadow.camera.top = 112; sun.shadow.camera.bottom = -112;
    sun.shadow.bias = -0.00025; scene.add(sun);

    const floorTexture=createFloorTexture(stageId);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({map:floorTexture,roughness:1,color:0xffffff}));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground); worldObjects.push(ground);
    const tile = new THREE.GridHelper(200, 100, 0x9c9a78, 0x8c9272);
    tile.position.y = 0.009; tile.material.transparent = true; tile.material.opacity = stageId==='warehouse'?0.09:0.045; scene.add(tile);

    // Expanded walkable map: 200 x 200 units, with multiple rooms and vertical routes.
    const wallColor=theme.wall;
    const wallHeight=stageId==='park'?3.4:10,wallY=wallHeight/2;
    addBox(0, wallY, 100, 200, wallHeight, 0.55, wallColor);
    addBox(-100, wallY, 0, 0.55, wallHeight, 200, wallColor);
    addBox(100, wallY, 0, 0.55, wallHeight, 200, wallColor);
    addBox(0, wallY, -100, 200, wallHeight, 0.55, wallColor);
    for (let x=-96;x<=96;x+=8) {
      addBox(x,wallY,-99.65,.24,wallHeight,.32,stageId==='school'?0x48565d:0x3d5343,{block:false});
      addBox(x,wallY,99.65,.24,wallHeight,.32,stageId==='school'?0x48565d:0x3d5343,{block:false});
    }
    if (stageId==='greenhouse') {
      addWindow(-13,5.1,-59.68,10,4);
      addWindow(13,5.1,-59.68,10,4);
      for(let z=-24;z<=24;z+=12) addWindow(-59.68,4.7,z,3.5,3.2);
      addBox(0,9.6,0,70,.24,70,0x62765a,{block:false});
      for(let x=-32;x<=32;x+=8) addBox(x,9.2,0,.13,.16,70,0x354a3b,{block:false});
      for(let z=-32;z<=32;z+=8) addBox(0,9.2,z,70,.16,.13,0x354a3b,{block:false});
      // Long greenhouse aisles with benches, plant tables and flower beds.
      for(const x of [-25,-13,0,13,25]) {
        addShelf(x,-21,0,3.6); addShelf(x,22,Math.PI,3.6);
      }
      addCabinet(-8,-26,0x6f7d67,0); addCabinet(8,-26,0x8a7257,0);
      addBench(-20,0,.2); addBench(-7,0,.2); addBench(7,0,-.2); addBench(20,0,-.2);
      addBench(-20,13,0); addBench(20,13,0);
      addRug(-7,0,5.5,3,'#6d7560','#c0ad7d');
      addRug(8,13,5,3,'#687d78','#d9c69a');
      for(let x=-29;x<=29;x+=7.2) {
        addPlant(x,-30,1.2,0x4e7448);
        addPlant(x,30,1.25,0x557d50);
      }
      for(let z=-23;z<=23;z+=9) {
        addPlant(-30,z,1.05,0x628151);
        addPlant(30,z,1.12,0x4a7048);
      }
      for(const [x,z] of [[-20,-10],[-12,10],[0,-10],[12,10],[20,-10],[-20,20],[20,20],[0,27]]) addCrate(x,z,1.65,0x946c47);
      for(let x=-28;x<=28;x+=14) for(let z=-16;z<=16;z+=16) addPlant(x,z,.86,0x67804e);
      for(const [x,z] of [[-10,-4],[10,-4],[-10,17],[10,17]]) addCabinet(x,z,0x687e83,Math.PI/2);
      for(const [x,z] of [[-24,-12],[0,0],[24,12],[-24,24],[24,-24]]) {
        addCylinder(x,7.8,z,.06,.06,1.2,0x394638,8);
        const lamp=new THREE.Mesh(new THREE.SphereGeometry(.32,12,10),new THREE.MeshStandardMaterial({color:0xf6e9b8,emissive:0xf6d98a,emissiveIntensity:.5}));
        lamp.position.set(x,7.1,z);scene.add(lamp);
        const glow=new THREE.PointLight(0xffe8b1,.27,10);glow.position.set(x,6.8,z);scene.add(glow);
      }
    } else if (stageId==='school') {
      // A large school classroom with a blackboard, rows of desks, lockers and a reading corner.
      addBox(0,3.9,-59.56,18,4.2,.16,0x263a42,{block:false});
      addBox(0,3.9,-59.35,17.2,3.5,.08,0x2f554d,{block:false});
      addBox(0,1.15,-35.1,20,.22,.65,0x96704e,{collider:true});
      for(let x=-27;x<=27;x+=9) addWindow(x,5,-59.68,6,3.8);
      for(let x=-30;x<=30;x+=10) {
        addCabinet(x,28,0x697780,Math.PI);
        addCabinet(x,-28,0x7c6c5d,0);
      }
      for(let row=0;row<5;row++) {
        const z=-19+row*9;
        for(let col=0;col<6;col++) {
          const x=-24+col*9.6;
          addDesk(x,z,((row+col)%2)*.025,[0xb39a70,0x9b805e,0xc0a67c][(row+col)%3]);
        }
      }
      addShelf(-31,-4,Math.PI/2,3.2); addShelf(31,-4,-Math.PI/2,3.2);
      addBench(-29,19,0); addBench(29,19,0);
      addPlant(-32,-31,1.1,0x557d50);addPlant(32,-31,1.1,0x557d50);
      addPlant(-32,31,1.1,0x557d50);addPlant(32,31,1.1,0x557d50);
      addCrate(-3,8,1.2,0x9c815b);addCrate(3,8,1.2,0x9c815b);
      // Wall clock and posters.
      const clockFace=new THREE.Mesh(new THREE.CircleGeometry(.72,32),makeMat(0xe9e4d4));clockFace.position.set(12,6.2,-59.35);scene.add(clockFace);
      const clockHand=new THREE.Mesh(new THREE.BoxGeometry(.05,.52,.04),makeMat(0x343b3d));clockHand.position.set(12,6.2,-35.28);scene.add(clockHand);
      for(const x of [-25,-17,20,27]) addBox(x,4.5,-35.25,2.6,3,.14,[0x9b725f,0x70866d,0x7e8ea1,0xb49b66][Math.abs(x)%4],{block:false});
    } else if (stageId==='museum') {
      for(let x=-28;x<=28;x+=14) {
        addCylinder(x,2.2,-25,1.0,1.25,4.4,0x9b9588,16,{block:true,collider:true});
        addCylinder(x,4.6,-25,.34,.55,.5,0x777e78,14,{block:true});
        addSphere(x,5.35,-25,.7,.95,.55,[0x8d948f,0xb3a68f,0x6c7a7b][Math.abs(x)%3],{block:true});
        addCylinder(x,2.2,25,1.0,1.25,4.4,0x9b9588,16,{block:true,collider:true});
        addCylinder(x,4.6,25,.34,.55,.5,0x777e78,14,{block:true});
        addSphere(x,5.35,25,.7,.95,.55,[0x8d948f,0xb3a68f,0x6c7a7b][Math.abs(x)%3],{block:true});
      }
      for(let x=-30;x<=30;x+=12) {
        const frameIndex=Math.abs(Math.round(x/12))%5;
        addBox(x,3.4,-35.55,5.2,3.8,.14,[0x86644f,0x617b77,0x8f7e61,0x6f7d91,0x9a8466][frameIndex],{block:false});
        addBox(x,3.4,35.55,5.2,3.8,.14,[0x617b77,0x8f7e61,0x6f7d91,0x9a8466,0x86644f][frameIndex],{block:false});
      }
      for(const [x,z] of [[-20,-12],[0,-12],[20,-12],[-20,12],[0,12],[20,12]]) {
        addBox(x,1.25,z,3.6,2.5,2.2,0x8d8c83,{collider:true});
        addBox(x,2.65,z,3.3,.14,2,0xb7b4a8,{block:false});
        addSphere(x,3.15,z,.42,.5,.42,0x8a9b91,{block:true});
        registerPaintTarget(x,z,'展示ケース','#8d8c83');
      }
      for(let x=-30;x<=30;x+=10) {
        addShelf(x,0,(x%20===0)?0:Math.PI,3.4);
        addPlant(x,-31,.8,0x63825b);addPlant(x,31,.8,0x63825b);
      }
      addBench(-7,0,Math.PI/2);addBench(7,0,Math.PI/2);
      addCabinet(-31,15,0x7c7b70,Math.PI/2);addCabinet(31,-15,0x7c7b70,-Math.PI/2);
    } else if (stageId==='park') {
      for(let x=-28;x<=28;x+=14) {addPlant(x,-30,1.8,0x477346);addPlant(x,30,1.8,0x477346);}
      for(let z=-24;z<=24;z+=12) {addPlant(-30,z,1.65,0x4c7a42);addPlant(30,z,1.65,0x4c7a42);}
      for(const [x,z] of [[-22,-16],[-10,-23],[9,-18],[23,-12],[-23,12],[-9,23],[12,20],[25,22]]) {
        addCylinder(x,1.7,z,.55,.85,3.4,0x76523a,12,{block:true,collider:true});
        addSphere(x,4.5,z,2.1,2.6,2.1,0x4d824b,{block:true});
        addSphere(x-1.05,3.8,z+.25,1.5,1.8,1.5,0x5b914d,{block:true});
        registerPaintTarget(x,z,'木の幹','#76523a');
      }
      for(let x=-24;x<=24;x+=8) {
        addBox(x,.7,0,3.8,1.4,.9,0x547c43,{collider:true});
        addBox(x,.18,0,4.2,.35,1.2,0x9a7652,{block:false});
        registerPaintTarget(x,0,'生け垣','#547c43');
      }
      for(const [x,z] of [[-18,-4],[0,-4],[18,-4],[-18,17],[0,17],[18,17]]) addBench(x,z,0);
      const fountain=addCylinder(0,.42,0,3.6,3.9,.84,0xb5b5a6,24,{block:true,collider:true});
      const water=new THREE.Mesh(new THREE.CylinderGeometry(3.25,3.25,.08,32),new THREE.MeshStandardMaterial({color:0x6ca4b2,roughness:.18,metalness:.25}));
      water.position.set(0,.9,0);scene.add(water);
      addCylinder(0,1.25,0,.32,.5,.7,0x9b9889,16,{block:true});
      for(let a=0;a<Math.PI*2;a+=Math.PI/3){const x=Math.cos(a)*3.7,z=Math.sin(a)*3.7;addPlant(x,z,.8,0x6b8c4d);}
      for(const [x,z] of [[-28,24],[-22,24],[-28,30],[-22,30]]) addCylinder(x,1.5,z,.13,.16,3,0x72563d,10,{block:true,collider:true});
      addBox(-25,3.15,27,7.5,.25,7.5,0x806346,{block:false});addBench(-25,27,0);
    } else {
      // Spacious logistics warehouse with high racks, cargo, pallets and containers.
      addBox(0,8,0,68,.3,68,0x505b60,{block:false});
      for(let x=-30;x<=30;x+=12) {
        addShelf(x,-24,0,6);addShelf(x,24,Math.PI,6);
        addBox(x,4,-21,.22,8,.22,0x66747a,{block:false});
        addBox(x,4,21,.22,8,.22,0x66747a,{block:false});
      }
      for(let z=-18;z<=18;z+=12) {
        addShelf(-29,z,Math.PI/2,5.5);addShelf(29,z,-Math.PI/2,5.5);
      }
      for(let row=0;row<4;row++) for(let col=0;col<5;col++) {
        const x=-22+col*11, z=-15+row*10;
        const size=1.8+(row+col)%2*.35;
        addCrate(x,z,size,[0x9a7048,0x6f8185,0x88724e,0x7a6254][(row+col)%4]);
        if((row+col)%2===0) addCrate(x+2.15,z+.25,1.15,0xa17b50);
      }
      for(const [x,z,c] of [[-10,0,0x526b73],[10,0,0x6b7779],[0,16,0x7b6959],[0,-16,0x6c7770]]) {
        addBox(x,1.8,z,5.8,3.6,2.7,c,{collider:true});
        addBox(x,3.65,z,5.9,.12,2.8,0x3e4a4d,{block:false});
      }
      for(let x=-28;x<=28;x+=14) {addPlant(x,-31,.95,0x527048);addPlant(x,31,.95,0x527048);}
      addCabinet(-4,30,0x778185,0);addCabinet(4,30,0x778185,0);
      for(let x=-24;x<=24;x+=12) {
        addBox(x,.15,0,2.8,.3,2.8,0x896f4d,{collider:true});
        addBox(x,.5,0,2.4,.4,2.4,0x9b8058,{collider:true});
      }
    }
    // Lighting fixtures and signs are shared by every hall.
    if(stageId!=='park') {
      for(let x=-24;x<=24;x+=16) for(let z=-24;z<=24;z+=16) {
        addCylinder(x,8.8,z,.055,.055,1.1,0x394638,8);
        const lamp=new THREE.Mesh(new THREE.BoxGeometry(2.2,.16,.65),new THREE.MeshStandardMaterial({color:0xfff3d2,emissive:0xffedc2,emissiveIntensity:.3}));
        lamp.position.set(x,8.15,z);scene.add(lamp);
      }
    } else {
      for(const [x,z] of [[-30,-28],[30,-28],[-30,28],[30,28]]) {
        addCylinder(x,2.2,z,.09,.12,4.4,0x414b39,10,{block:true,collider:true});
        const lamp=new THREE.Mesh(new THREE.SphereGeometry(.27,12,10),new THREE.MeshStandardMaterial({color:0xffedc4,emissive:0xffd98c,emissiveIntensity:.45}));
        lamp.position.set(x,4.55,z);scene.add(lamp);
        const glow=new THREE.PointLight(0xffe6ad,.35,12);glow.position.set(x,4.35,z);scene.add(glow);
      }
    }
    // Outer wings contain furniture clusters, broken sightlines and climbable terrain.
    addOuterFurnishings(stageId);
    buildUpperLevel(stageId);
    seekerPath.push(new THREE.Vector3(-88,0,-8),new THREE.Vector3(-72,0,70),new THREE.Vector3(-12,0,88),new THREE.Vector3(72,0,70),new THREE.Vector3(88,0,-34),new THREE.Vector3(12,0,-88),new THREE.Vector3(-76,0,-74),new THREE.Vector3(0,0,0));
  }
  function buildCharacter(isSeeker = false) {
    const group=new THREE.Group(),white=isSeeker?makeMat(0xc65d4b,.72):bodyMaterial;
    // Rounded blank charm body: a larger head, plump torso and short soft limbs.
    const torso=new THREE.Mesh(new THREE.CapsuleGeometry(.34,.62,6,14),white);
    torso.position.y=1.02;torso.scale.set(1.08,1,.94);group.add(torso);
    const head=new THREE.Mesh(new THREE.SphereGeometry(.29,24,18),white);
    head.position.y=1.74;head.scale.set(1.02,1.06,.98);group.add(head);
    const arms=[],legs=[],shoes=[];
    const armGeo=new THREE.CapsuleGeometry(.145,.45,5,10),legGeo=new THREE.CapsuleGeometry(.17,.40,5,10);
    for(const side of [-1,1]){
      const arm=new THREE.Mesh(armGeo,white);arm.position.set(side*.42,.98,0);arm.rotation.z=side*-.14;group.add(arm);arms.push(arm);
      const leg=new THREE.Mesh(legGeo,white);leg.position.set(side*.19,.37,0);group.add(leg);legs.push(leg);
      const shoe=new THREE.Mesh(new THREE.SphereGeometry(.17,12,10),white);shoe.scale.set(1,.46,1.3);shoe.position.set(side*.19,.09,.05);group.add(shoe);shoes.push(shoe);
    }
    if(isSeeker){
      const hat=new THREE.Mesh(new THREE.CylinderGeometry(.22,.26,.11,14),makeMat(0x334c43));hat.position.y=2.08;group.add(hat);
      const badge=new THREE.Mesh(new THREE.SphereGeometry(.06,8,8),makeMat(0xf5d36e));badge.position.set(.14,1.12,.28);group.add(badge);
    }
    const paintMeshes=[];
    group.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;if(!isSeeker&&o.material===bodyMaterial)paintMeshes.push(o);}});
    group.userData.parts={torso,head,arms,legs,shoes};group.userData.paintMeshes=paintMeshes;return group;
  }
  function applyPose(character,poseName){
    if(!character||!character.userData.parts)return;
    const p=character.userData.parts;
    p.torso.position.set(0,1.02,0);p.torso.rotation.set(0,0,0);p.torso.scale.set(1.08,1,.94);
    p.head.position.set(0,1.74,0);p.head.rotation.set(0,0,0);
    p.arms.forEach((a,i)=>{const side=i===0?-1:1;a.position.set(side*.42,.98,0);a.rotation.set(0,0,side*-.14);});
    p.legs.forEach((l,i)=>{const side=i===0?-1:1;l.position.set(side*.19,.37,0);l.rotation.set(0,0,0);});
    p.shoes.forEach((sh,i)=>{const side=i===0?-1:1;sh.position.set(side*.19,.09,.05);sh.rotation.set(0,0,0);});
    if(poseName==='spread')p.arms.forEach((a,i)=>{a.rotation.z=i===0?1.0:-1.0;});
    if(poseName==='wave'){p.arms[1].rotation.z=-2.05;p.arms[1].rotation.x=-.12;p.arms[0].rotation.z=.16;}
    if(poseName==='crouch'){
      p.torso.position.y=.79;p.torso.scale.set(1.08,.84,.94);p.head.position.y=1.38;
      p.arms.forEach((a,i)=>{a.position.y=.78;a.rotation.z=i===0?.78:-.78;});
      p.legs.forEach((l,i)=>{l.position.y=.27;l.rotation.x=-.52;});
      p.shoes.forEach(sh=>{sh.position.y=.07;sh.position.z=.19;});
    }
    if(poseName==='sit'){
      p.torso.position.y=.77;p.head.position.y=1.42;
      p.arms.forEach((a,i)=>{a.position.y=.85;a.rotation.z=i===0?.62:-.62;});
      p.legs.forEach(l=>{l.position.y=.31;l.position.z=.28;l.rotation.x=1.15;});
      p.shoes.forEach(sh=>{sh.position.y=.14;sh.position.z=.63;});
    }
    character.userData.pose=poseName;
  }
    function addDesk(x,z,angle=0,woodColor=0xb39a70) {
    const g=new THREE.Group(),topMat=makeMat(woodColor),metal=makeMat(0x555c5d);
    const top=new THREE.Mesh(new THREE.BoxGeometry(1.9,.14,1.25),topMat);top.position.y=.92;g.add(top);
    for(const sx of [-.72,.72])for(const sz of [-.42,.42]){const leg=new THREE.Mesh(new THREE.BoxGeometry(.09,.84,.09),metal);leg.position.set(sx,.43,sz);g.add(leg)}
    const book=new THREE.Mesh(new THREE.BoxGeometry(.48,.08,.32),makeMat(0x6f8791));book.position.set(-.36,1.04,-.18);g.add(book);
    const seat=new THREE.Mesh(new THREE.BoxGeometry(1.05,.13,.78),makeMat(0x70665a));seat.position.set(0,.48,1.22);g.add(seat);
    const back=new THREE.Mesh(new THREE.BoxGeometry(1.05,.82,.13),makeMat(0x70665a));back.position.set(0,.89,1.55);g.add(back);
    g.position.set(x,0,z);g.rotation.y=angle;scene.add(g);
    g.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;blockers.push(o)}});
    colliders.push({x,z,hw:1.05,hd:1.25,topY:.99});platforms.push({x,z,hw:.95,hd:.62,topY:.99,angle});worldObjects.push(g);registerPaintTarget(x,z,'学校の机','#b39a70');
  }

  function initPaint() {
    const c=document.createElement('canvas');c.width=1024;c.height=512;
    ui.paintCanvas=c;
    paintCtx=c.getContext('2d',{willReadFrequently:false});
    paintCtx.fillStyle='#ffffff';paintCtx.fillRect(0,0,c.width,c.height);
    bodyTexture=new THREE.CanvasTexture(c);
    bodyTexture.colorSpace=THREE.SRGBColorSpace;
    bodyTexture.anisotropy=renderer.capabilities.getMaxAnisotropy();
    bodyTexture.wrapS=THREE.ClampToEdgeWrapping;bodyTexture.wrapT=THREE.ClampToEdgeWrapping;
    bodyMaterial=new THREE.MeshStandardMaterial({map:bodyTexture,color:0xffffff,roughness:.86});
    player=buildCharacter(false);player.position.set(0,0,8);scene.add(player);applyPose(player,state.pose||'stand');
    seeker=buildCharacter(true);seeker.position.set(-28,0,-2);seeker.visible=false;scene.add(seeker);
    paintHistory=[paintCtx.getImageData(0,0,c.width,c.height)];
  }
  function snapshotPaint() {
    if(!paintCtx)return;
    paintHistory.push(paintCtx.getImageData(0,0,ui.paintCanvas.width,ui.paintCanvas.height));
    if(paintHistory.length>8)paintHistory.shift();
  }
  function calculateCamouflage() {
    const pixels=paintCtx.getImageData(0,0,1024,512).data;
    const palette=[[83,107,67],[164,173,114],[140,104,70],[214,196,155],[98,124,136],[52,58,50],[240,230,200],[86,124,72]];
    let painted=0,matched=0,samples=0;
    for(let y=4;y<512;y+=12)for(let x=4;x<1024;x+=12){
      const i=(y*1024+x)*4,r=pixels[i],g=pixels[i+1],b=pixels[i+2];samples++;
      if(r>247&&g>247&&b>247)continue;painted++;
      for(const c of palette){const dr=r-c[0],dg=g-c[1],db=b-c[2];if(dr*dr+dg*dg+db*db<78*78){matched++;break}}
    }
    const coverage=painted/Math.max(1,samples),blend=matched/Math.max(1,samples);
    state.camoScore=Math.min(.82,blend*1.35+coverage*.08);
    $('paint-clock').textContent='擬態度 '+Math.round(state.camoScore*100)+'%';
    return state.camoScore;
  }
  const paintNdc=new THREE.Vector2();
  function getPaintHit(e) {
    const rect=renderer.domElement.getBoundingClientRect();
    paintNdc.x=((e.clientX-rect.left)/rect.width)*2-1;
    paintNdc.y=-((e.clientY-rect.top)/rect.height)*2+1;
    raycaster.setFromCamera(paintNdc,camera);
    const hits=raycaster.intersectObjects(player.userData.paintMeshes,false);
    return hits.length?hits[0]:null;
  }
  function uvPoint(hit) {
    if(!hit||!hit.uv)return null;
    return {x:hit.uv.x*ui.paintCanvas.width,y:(1-hit.uv.y)*ui.paintCanvas.height};
  }
  function sampleWorldColor(e) {
    const r=renderer.domElement.getBoundingClientRect();
    const n=new THREE.Vector2(((e.clientX-r.left)/r.width)*2-1,-((e.clientY-r.top)/r.height)*2+1);
    raycaster.setFromCamera(n,camera);
    const hits=raycaster.intersectObjects(worldObjects,true);
    if(!hits.length)return null;
    const hit=hits[0],m=Array.isArray(hit.object.material)?hit.object.material[(hit.face&&hit.face.materialIndex)||0]:hit.object.material;
    if(!m)return null;
    if(m.map&&m.map.image&&hit.uv){
      try{
        const img=m.map.image,w=img.width||img.videoWidth,h=img.height||img.videoHeight;
        if(w&&h){
          if(!sampleCanvas){sampleCanvas=document.createElement('canvas');sampleCtx=sampleCanvas.getContext('2d',{willReadFrequently:true});}
          if(sampleCanvas.width!==w||sampleCanvas.height!==h){sampleCanvas.width=w;sampleCanvas.height=h;}
          sampleCtx.clearRect(0,0,w,h);sampleCtx.drawImage(img,0,0,w,h);
          const map=m.map;let u=hit.uv.x*(map.repeat?map.repeat.x:1)+(map.offset?map.offset.x:0),v=hit.uv.y*(map.repeat?map.repeat.y:1)+(map.offset?map.offset.y:0);
          u=((u%1)+1)%1;v=((v%1)+1)%1;
          const p=sampleCtx.getImageData(Math.min(w-1,Math.floor(u*w)),Math.min(h-1,Math.floor((1-v)*h)),1,1).data,b=m.color?m.color.getHex():0xffffff;
          const rr=Math.round(p[0]*((b>>16&255)/255)),gg=Math.round(p[1]*((b>>8&255)/255)),bb=Math.round(p[2]*(b&255)/255);
          return '#'+[rr,gg,bb].map(v=>v.toString(16).padStart(2,'0')).join('');
        }
      }catch(err){}
    }
    return m.color?'#'+m.color.getHexString():'#ffffff';
  }
  function setEyedropper(active) {
    state.eyedropper=active;
    $('eyedropper-button').classList.toggle('active',active);
    $('eyedropper-button').textContent=active?'スポイト中…':'3Dスポイト';
  }
  let lastPaintPoint=null;
  function paintStart(e) {
    if(state.phase!=='paint'||!state.painting||e.target.closest('#paint-screen'))return false;
    const hit=getPaintHit(e);if(!hit)return false;
    e.preventDefault();e.stopPropagation();
    renderer.domElement.setPointerCapture(e.pointerId);
    paintDrawing=true;lastPaintPoint=uvPoint(hit);snapshotPaint();
    paintCtx.fillStyle=brushMode==='erase'?'#ffffff':$('paint-color').value;
    paintCtx.beginPath();paintCtx.arc(lastPaintPoint.x,lastPaintPoint.y,Number($('brush-size').value)/2,0,Math.PI*2);paintCtx.fill();
    bodyTexture.needsUpdate=true;
    return true;
  }
  function paintMove(e) {
    if(!paintDrawing)return;
    e.preventDefault();e.stopPropagation();
    const hit=getPaintHit(e);if(!hit)return;
    const p=uvPoint(hit);
    paintCtx.lineCap='round';paintCtx.lineJoin='round';paintCtx.lineWidth=Number($('brush-size').value);
    paintCtx.strokeStyle=brushMode==='erase'?'#ffffff':$('paint-color').value;
    if(lastPaintPoint && Math.abs(p.x-lastPaintPoint.x)<380 && Math.abs(p.y-lastPaintPoint.y)<240) {
      paintCtx.beginPath();paintCtx.moveTo(lastPaintPoint.x,lastPaintPoint.y);paintCtx.lineTo(p.x,p.y);paintCtx.stroke();
    } else {paintCtx.beginPath();paintCtx.arc(p.x,p.y,Number($('brush-size').value)/2,0,Math.PI*2);paintCtx.fillStyle=paintCtx.strokeStyle;paintCtx.fill()}
    lastPaintPoint=p;bodyTexture.needsUpdate=true;
  }
  function paintEnd(e) {
    if(!paintDrawing)return;
    paintDrawing=false;lastPaintPoint=null;bodyTexture.needsUpdate=true;calculateCamouflage();
  }
  function clearPaint() {
    snapshotPaint();paintCtx.fillStyle='#ffffff';paintCtx.fillRect(0,0,1024,512);bodyTexture.needsUpdate=true;calculateCamouflage();
  }
  function undoPaint() {
    if(paintHistory.length<2)return;
    paintHistory.pop();paintCtx.putImageData(paintHistory[paintHistory.length-1],0,0);
    bodyTexture.needsUpdate=true;calculateCamouflage();
  }
  function resetPaint() {
    paintCtx.fillStyle='#ffffff';paintCtx.fillRect(0,0,1024,512);
    paintHistory=[paintCtx.getImageData(0,0,1024,512)];state.camoScore=0;
    $('paint-clock').textContent='物に近づいてください';bodyTexture.needsUpdate=true;
  }
  function registerPaintTarget(x,z,label,color) {
    paintTargets.push({x,z,label,color});
  }
  function updateNearbyPaintTarget() {
    if(state.phase!=='paint'||state.painting||!player)return;
    let best=null,bestDist=Infinity;
    for(const target of paintTargets){const d=Math.hypot(player.position.x-target.x,player.position.z-target.z);if(d<bestDist){best=target;bestDist=d}}
    const prompt=$('paint-prompt'),btn=$('start-body-paint');
    prompt.classList.remove('hidden');
    if(best && bestDist<4.8) {
      state.nearbyTarget=best;
      $('nearby-title').textContent=best.label+'の近くにいる';
      $('nearby-detail').textContent='この物の色や模様を参考に、体へ直接描けます';
      btn.disabled=false;btn.textContent='この物に同化ペイント';
    } else {
      state.nearbyTarget=null;
      $('nearby-title').textContent='ペイントできる物を探そう';
      $('nearby-detail').textContent='植物・棚・机・木箱などの近くまで移動してください';
      btn.disabled=true;btn.textContent='物に近づくと描けます';
    }
  }
  function beginDirectPaint() {
    if(!state.nearbyTarget)return;
    state.painting=true;
    if(state.nearbyTarget.color)$('paint-color').value=state.nearbyTarget.color;
    document.querySelectorAll('#swatches button').forEach(b=>b.classList.toggle('active',b.dataset.color.toLowerCase()===$('paint-color').value.toLowerCase()));
    $('paint-clock').textContent=state.nearbyTarget.label;
    $('nearby-title').textContent=state.nearbyTarget.label+'に合わせてペイント中';
    ui.paint.classList.remove('hidden');
    ui.touch.classList.add('hidden');
    $('paint-prompt').classList.add('hidden');
    state.yaw=0;state.pitch=.10;setEyedropper(false);
    showToast('白い体を直接なぞってペイント！');
  }
  function endDirectPaint() {
    state.painting=false;state.eyedropper=false;setEyedropper(false);paintDrawing=false;ui.paint.classList.add('hidden');
    ui.touch.classList.remove('hidden');
    calculateCamouflage();showToast('ペイントを保存しました');
  }
  function applySelectedPose(name) {
    state.pose=name;applyPose(player,name);
    document.querySelectorAll('.pose-button').forEach(b=>b.classList.toggle('active',b.dataset.pose===name));
  }
  function collides(x,z) {
    if(Math.abs(x)>97.5||Math.abs(z)>97.5)return true;
    const py=player?player.position.y:0,ph=state.crouch?1.15:2.05;
    for(const c of colliders){
      if(c.baseY!==undefined&&py+ph<c.baseY+.04)continue;
      if(c.topY&&py>=c.topY-.48)continue;
      const nx=Math.max(c.x-c.hw,Math.min(x,c.x+c.hw)),nz=Math.max(c.z-c.hd,Math.min(z,c.z+c.hd));
      if((x-nx)*(x-nx)+(z-nz)*(z-nz)<.42*.42)return true;
    }
    return false;
  }
  function platformContains(p,x,z) {
    const dx=x-p.x,dz=z-p.z,a=p.angle||0;
    const lx=Math.cos(a)*dx-Math.sin(a)*dz;
    const lz=Math.sin(a)*dx+Math.cos(a)*dz;
    return Math.abs(lx)<=p.hw&&Math.abs(lz)<=p.hd;
  }
  function jumpPlayer() {
    if(!player||state.painting||!['paint','hide','hunt'].includes(state.phase)||!state.grounded)return;
    state.jumpVelocity=6.9;state.grounded=false;showToast('ジャンプ！');
  }
  function updateVertical(dt){
    if(!player)return;
    const oldY=player.position.y;
    if(state.grounded){
      const onPlatform=platforms.some(p=>Math.abs(oldY-p.topY)<.16&&platformContains(p,player.position.x,player.position.z));
      if(onPlatform)return;
      const rampY=rampHeightAt(player.position.x,player.position.z);
      if(rampY!==null){player.position.y=rampY;state.jumpVelocity=0;return;}
      if(oldY>.02){state.grounded=false;state.jumpVelocity=0;}
      else{player.position.y=0;return;}
    }
    state.jumpVelocity-=15.5*dt;player.position.y+=state.jumpVelocity*dt;
    if(state.jumpVelocity<=0){
      let landing=rampHeightAt(player.position.x,player.position.z);if(landing===null)landing=0;
      for(const p of platforms)if(oldY>=p.topY-.12&&player.position.y<=p.topY+.08&&platformContains(p,player.position.x,player.position.z))landing=Math.max(landing,p.topY);
      if(player.position.y<=landing+.08&&oldY>=landing-.12){player.position.y=landing;state.jumpVelocity=0;state.grounded=true;}
    }
    if(player.position.y<=0&&!state.grounded){player.position.y=0;state.jumpVelocity=0;state.grounded=true;}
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
    const inView = dist < stealthRange && Math.abs(THREE.MathUtils.euclideanModulo(direction-seeker.rotation.y+Math.PI,Math.PI*2)-Math.PI) < 1.05;
    const clearSight = inView && lineOfSight();
    if(inView&&!clearSight)state.overlookScore+=dt*8;
    else if(inView&&clearSight&&state.detection<.75&&state.camoScore>.18)state.overlookScore+=dt*2;
    $('overlook-points').textContent=Math.floor(state.overlookScore)+' pt';
    const sees = clearSight;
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
    if (!player || state.painting || !['paint','hide','hunt'].includes(state.phase)) return;
    let ix = state.moveX + (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0);
    let iz = state.moveZ + (keys.s || keys.arrowdown ? 1 : 0) - (keys.w || keys.arrowup ? 1 : 0);
    const length = Math.hypot(ix,iz);
    state.moving = length > 0.08;
    if (length > 1) { ix /= length; iz /= length; }
    const forwardX = Math.sin(state.yaw), forwardZ = Math.cos(state.yaw);
    const rightX = Math.cos(state.yaw), rightZ = -Math.sin(state.yaw);
    let dx = (rightX*ix + forwardX*(-iz)) * (state.crouch ? 2.05 : 3.65) * dt;
    let dz = (rightZ*ix + forwardZ*(-iz)) * (state.crouch ? 2.05 : 3.65) * dt;
    if (!collides(player.position.x+dx,player.position.z)) player.position.x += dx;
    if (!collides(player.position.x,player.position.z+dz)) player.position.z += dz;
    if (length > 0.08) player.rotation.y = Math.atan2(dx,dz);
    const scale=state.bodyScale||1;
    player.scale.x=THREE.MathUtils.lerp(player.scale.x,scale,Math.min(1,dt*8));
    player.scale.z=THREE.MathUtils.lerp(player.scale.z,scale,Math.min(1,dt*8));
    player.scale.y=THREE.MathUtils.lerp(player.scale.y,scale,Math.min(1,dt*8));
  }
  function updateCamera(dt) {
    if (!player) return;
    const distance = state.painting ? 3.45 : 7.4;
    const height = (state.painting ? 2.35 : (state.crouch ? 2.6 : 3.35)) + state.pitch * 2.5;
    const paintFront = state.painting ? 1 : -1;
    const target = new THREE.Vector3(
      player.position.x + Math.sin(state.yaw)*distance*paintFront,
      player.position.y + height,
      player.position.z + Math.cos(state.yaw)*distance*paintFront
    );
    camera.position.lerp(target,Math.min(1,dt*5));
    const look = player.position.clone().add(new THREE.Vector3(0,state.painting ? 1.18 : 1.25,0));
    if (state.painting) look.z += 0.18;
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
    state.caught = false; state.detection = 0; state.overlookScore=0; state.pathIndex = 0;
    state.painting=false;ui.paint.classList.add('hidden');$('paint-prompt').classList.add('hidden');
    setPhase('hide');
    state.phaseEnd = performance.now() + 25000;
    seeker.position.set(-28,0,-2); seeker.rotation.y = 0; seeker.visible = false;
    setPhase('hide'); showToast('25秒以内に隠れ場所へ！');
  }
  function startHunt() {
    state.huntStart = performance.now();
    setPhase('hunt');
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
    $('result-overlook').textContent=Math.floor(state.overlookScore||0);
    ui.result.classList.remove('hidden');
  }
  function enterPaint() {
    state.paused=false;state.painting=false;state.yaw=0;state.pitch=.14;state.overlookScore=0;state.bodyScale=Number($('body-size').value)||1;
    player.position.set(0,0,8);player.rotation.y=0;player.scale.set(1,1,1);state.jumpVelocity=0;state.grounded=true;
    seeker.visible=false;resetPaint();applySelectedPose('stand');player.scale.set(state.bodyScale,state.bodyScale,state.bodyScale);
    ui.title.classList.add('hidden');ui.result.classList.add('hidden');ui.pause.classList.add('hidden');
    ui.paint.classList.add('hidden');setPhase('paint');
    ui.touch.classList.remove('hidden');ui.top.classList.add('hidden');ui.desk.classList.add('hidden');
    $('paint-prompt').classList.remove('hidden');
    $('repaint-button').textContent='ペイント確認';
    showToast('物の近くまで移動してから、体に直接描こう');
  }
  function pauseGame() {
    if (state.paused || state.phase !== 'hide' && state.phase !== 'hunt' && state.phase !== 'paint') return;
    state.paused = true; state.pauseRemaining = Math.max(0,state.phaseEnd ? state.phaseEnd-performance.now() : 0);
    ui.pause.classList.remove('hidden');
  }
  function resumeGame() {
    if (!state.paused) return;
    state.paused = false; if(state.phaseEnd)state.phaseEnd = performance.now() + state.pauseRemaining;
    ui.pause.classList.add('hidden'); state.lastFrame = performance.now();
  }

  const keys = {};
  document.addEventListener('keydown', e => {
    keys[e.key.toLowerCase()] = true;
    if (['arrowup','arrowdown','arrowleft','arrowright',' '].includes(e.key.toLowerCase())) e.preventDefault();
    if (e.key === 'Escape') pauseGame();
    if (e.code === 'Space' && !e.repeat) jumpPlayer();
    if (e.key.toLowerCase() === 'shift') setCrouch(true);
  });
  document.addEventListener('keyup', e => {
    keys[e.key.toLowerCase()] = false;
    if (e.key.toLowerCase() === 'shift') setCrouch(false);
  });
  function setCrouch(on) {
    state.crouch = on;
    if(player)applyPose(player,on?'crouch':state.pose);
    $('crouch-button').classList.toggle('active',on);
  }

  // Pointer-drag camera control; controls on the left and lower-right do not rotate the view.
  const canvasHost = $('world');
  let draggingCamera = false, previousPointer = null;
  canvasHost.addEventListener('pointerdown', e => {
    if(state.painting&&state.eyedropper){e.preventDefault();e.stopPropagation();const sampled=sampleWorldColor(e);if(sampled){$('paint-color').value=sampled;brushMode='paint';$('eraser-button').classList.remove('active');setEyedropper(false);showToast('周囲の色を取得：'+sampled);}else showToast('色を取れる物に合わせてください');return;}
    if(state.painting){if(paintStart(e))return;draggingCamera=true;previousPointer={x:e.clientX,y:e.clientY};return;}
    if (state.phase === 'title' || state.phase === 'result' || e.target.closest('button') || e.target.closest('#touch-controls')) return;
    draggingCamera = true; previousPointer = {x:e.clientX,y:e.clientY};
    if (renderer.domElement.setPointerCapture) renderer.domElement.setPointerCapture(e.pointerId);
  });
  canvasHost.addEventListener('pointermove', e => {
    if(state.painting && paintDrawing){paintMove(e);return;}
    if (!draggingCamera || !previousPointer) return;
    if(state.painting)return;
    const dx = e.clientX - previousPointer.x, dy = e.clientY - previousPointer.y;
    state.yaw -= dx * 0.005;
    state.pitch = THREE.MathUtils.clamp(state.pitch + dy * 0.0015, -0.05, 0.46);
    previousPointer = {x:e.clientX,y:e.clientY};
  });
  ['pointerup','pointercancel','lostpointercapture'].forEach(ev => canvasHost.addEventListener(ev,e => { if(paintDrawing)paintEnd(e);draggingCamera = false; previousPointer = null; }));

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
  joy.addEventListener('pointerdown',e=>{e.preventDefault();joyPointer=e.pointerId;joy.setPointerCapture(e.pointerId);updateJoy(e)});
  joy.addEventListener('pointermove',e=>{if(joyPointer===e.pointerId)updateJoy(e)});
  function releaseJoy(){joyPointer=null;state.moveX=0;state.moveZ=0;knob.style.transform=''}
  ['pointerup','pointercancel','lostpointercapture'].forEach(ev=>joy.addEventListener(ev,releaseJoy));
  $('crouch-button').addEventListener('pointerdown',e=>{e.preventDefault();setCrouch(!state.crouch)});
  $('jump-button').addEventListener('pointerdown',e=>{e.preventDefault();jumpPlayer()});

  $('stage-select').value=state.stage;
  $('mode-select').value='basic';
  $('body-size').addEventListener('change',e=>{state.bodyScale=Number(e.target.value)||1;if(player)player.scale.set(state.bodyScale,state.bodyScale,state.bodyScale)});
  $('stage-select').addEventListener('change',e=>{localStorage.setItem('camo-stage',e.target.value);location.reload()});
  $('play-button').addEventListener('click',enterPaint);
  $('start-body-paint').addEventListener('click',beginDirectPaint);
  $('begin-hide').addEventListener('click',()=>{if(state.painting)endDirectPaint();startHide()});
  $('finish-paint').addEventListener('click',endDirectPaint);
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
  $('eyedropper-button').addEventListener('click',()=>{setEyedropper(!state.eyedropper);if(state.eyedropper)showToast('色を取りたい床・壁・家具をタップ');});
  document.querySelectorAll('.pose-button').forEach(b=>b.addEventListener('click',()=>applySelectedPose(b.dataset.pose)));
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
      updateVertical(dt);
      if(state.phase==='paint'&&!state.painting)updateNearbyPaintTarget();
      moveSeeker(dt);
      updateTimer();
    }
    updateCamera(dt);
    if (renderer) renderer.render(scene,camera);
  }
  function resize() {
    if (!camera || !renderer) return;
    camera.aspect = innerWidth/innerHeight; camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,state.mobile ? 1.05 : 1.8));
    renderer.setSize(innerWidth,innerHeight);
  }

  buildWorld(state.stage);
  initPaint();
  state.lastFrame = performance.now();
  requestAnimationFrame(animate);
  window.addEventListener('resize',resize);
  if(window.visualViewport)window.visualViewport.addEventListener('resize',resize);
  $('world').addEventListener('contextmenu',e=>e.preventDefault());
})();