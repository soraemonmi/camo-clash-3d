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
    yaw:0,pitch:.12,moveX:0,moveZ:0,crouch:false,running:false,jumpHeld:false,climbing:false,climbTarget:null,bodyType:'normal',cameraDistance:7.4,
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
  state.painting=false;state.pose='chokkiritsu';state.nearbyTarget=null;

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
    if(options.collider)colliders.push({x,z,hw:w/2,hd:d/2,baseY:y-h/2,topY:options.platformTop||(y+h/2),angle:options.rotation?options.rotation[1]:0});
    if(options.platformTop)platforms.push({x,z,hw:w/2,hd:d/2,topY:options.platformTop,angle:options.rotation?options.rotation[1]:0});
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
    if(options.collider)colliders.push({x,z,hw:Math.max(rt,rb),hd:Math.max(rt,rb),baseY:y-h/2,topY:y+h/2});
    if(options.platformTop)platforms.push({x,z,hw:Math.max(rt,rb),hd:Math.max(rt,rb),topY:options.platformTop,angle:0});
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
    const pot=addCylinder(x,.36*scale,z,.42*scale,.31*scale,.72*scale,0x9a6948,12,{block:true,collider:true,platformTop:.72*scale});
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
    colliders.push({x,z,hw:1.22,hd:.48,baseY:0,topY:.81,angle});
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
    colliders.push({x,z,hw:width/2+.12,hd:.42,baseY:0,topY:2.9,angle});
    platforms.push({x,z,hw:width/2,hd:.34,topY:2.9,angle});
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
    colliders.push({x,z,hw:.9,hd:.42,baseY:0,topY:2.2,angle});
    platforms.push({x,z,hw:.78,hd:.32,topY:2.2,angle});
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
    const centerY=startY+(zStart-centerZ)*Math.sin(angleX)-thickness*.5*Math.cos(angleX);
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


  function addFurnitureTable(x,z,angle=0,color=0x8b6949,label='テーブル'){
    const g=new THREE.Group(),wood=new THREE.MeshStandardMaterial({map:createWoodTexture(),color,roughness:.9}),metal=makeMat(0x4e514c);
    const top=new THREE.Mesh(new THREE.BoxGeometry(3.4,.16,1.8),wood);top.position.y=.88;g.add(top);
    for(const sx of [-1.42,1.42])for(const sz of [-.68,.68]){
      const leg=new THREE.Mesh(new THREE.BoxGeometry(.13,.84,.13),metal);leg.position.set(sx,.42,sz);g.add(leg);
    }
    const apron=new THREE.Mesh(new THREE.BoxGeometry(2.9,.16,1.35),makeMat(color));apron.position.y=.72;g.add(apron);
    g.position.set(x,0,z);g.rotation.y=angle;scene.add(g);worldObjects.push(g);
    g.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;blockers.push(o);}});
    colliders.push({x,z,hw:1.72,hd:.92,baseY:0,topY:.96,angle});
    platforms.push({x,z,hw:1.62,hd:.82,topY:.96,angle});
    registerPaintTarget(x,z,label,'#'+color.toString(16).padStart(6,'0'));
  }
  function addFurnitureChair(x,z,angle=0,color=0x77634d){
    const g=new THREE.Group(),seatMat=makeMat(color),frame=makeMat(0x4c514c);
    const seat=new THREE.Mesh(new THREE.BoxGeometry(.92,.14,.88),seatMat);seat.position.y=.56;g.add(seat);
    const back=new THREE.Mesh(new THREE.BoxGeometry(.92,.92,.13),seatMat);back.position.set(0,1.02,-.38);g.add(back);
    for(const sx of [-.36,.36])for(const sz of [-.32,.32]){
      const leg=new THREE.Mesh(new THREE.BoxGeometry(.09,.54,.09),frame);leg.position.set(sx,.27,sz);g.add(leg);
    }
    g.position.set(x,0,z);g.rotation.y=angle;scene.add(g);worldObjects.push(g);
    g.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;blockers.push(o);}});
    colliders.push({x,z,hw:.49,hd:.48,baseY:0,topY:.63,angle});
    platforms.push({x,z,hw:.43,hd:.4,topY:.63,angle});
    registerPaintTarget(x,z,'いす','#'+color.toString(16).padStart(6,'0'));
  }
  function addFurnitureSofa(x,z,angle=0,color=0x65594d){
    const g=new THREE.Group(),fabric=makeMat(color,.98),base=makeMat(0x50483f);
    const seat=new THREE.Mesh(new THREE.BoxGeometry(3.2,.52,1.12),fabric);seat.position.y=.58;g.add(seat);
    const back=new THREE.Mesh(new THREE.BoxGeometry(3.2,1.25,.28),fabric);back.position.set(0,1.23,-.43);g.add(back);
    for(const sx of [-1.52,1.52]){
      const arm=new THREE.Mesh(new THREE.BoxGeometry(.25,.82,1.12),fabric);arm.position.set(sx,.83,.02);g.add(arm);
      const foot=new THREE.Mesh(new THREE.BoxGeometry(.18,.24,.18),base);foot.position.set(sx,.12,.35);g.add(foot);
    }
    g.position.set(x,0,z);g.rotation.y=angle;scene.add(g);worldObjects.push(g);
    g.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;blockers.push(o);}});
    colliders.push({x,z,hw:1.65,hd:.62,baseY:0,topY:.86,angle});
    platforms.push({x,z,hw:1.5,hd:.48,topY:.86,angle});
    registerPaintTarget(x,z,'ソファ','#'+color.toString(16).padStart(6,'0'));
  }
  function addFurnitureCounter(x,z,angle=0,color=0x80715c){
    const g=new THREE.Group(),wood=makeMat(color),dark=makeMat(0x4b4e48);
    const body=new THREE.Mesh(new THREE.BoxGeometry(2.8,1.75,.9),wood);body.position.y=.88;g.add(body);
    const top=new THREE.Mesh(new THREE.BoxGeometry(2.96,.14,1.02),dark);top.position.y=1.82;g.add(top);
    for(const sx of [-.8,0,.8]){
      const panel=new THREE.Mesh(new THREE.BoxGeometry(.58,.72,.035),makeMat(0x66533f));panel.position.set(sx,.92,.47);g.add(panel);
      const knob=new THREE.Mesh(new THREE.SphereGeometry(.045,8,6),makeMat(0xc5b58b));knob.position.set(sx+.2,.95,.51);g.add(knob);
    }
    g.position.set(x,0,z);g.rotation.y=angle;scene.add(g);worldObjects.push(g);
    g.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;blockers.push(o);}});
    colliders.push({x,z,hw:1.48,hd:.52,baseY:0,topY:1.96,angle});
    platforms.push({x,z,hw:1.38,hd:.46,topY:1.96,angle});
    registerPaintTarget(x,z,'カウンター','#'+color.toString(16).padStart(6,'0'));
  }
  function addFurnitureBin(x,z,color=0x68746e){
    const bin=addCylinder(x,.55,z,.48,.43,1.1,color,14,{block:true,collider:true,platformTop:1.1});
    const rim=addCylinder(x,1.12,z,.49,.49,.1,0x454e4c,14,{block:false});
    const lid=addCylinder(x,1.2,z,.38,.38,.08,0x7b8580,14,{block:false});
    registerPaintTarget(x,z,'ゴミ箱','#'+color.toString(16).padStart(6,'0'));
    return bin;
  }
  function addDisplayStand(x,z,color=0x9a9386){
    addBox(x,.58,z,1.7,1.16,1.7,color,{collider:true,platformTop:1.16});
    addBox(x,1.2,z,1.52,.08,1.52,0xc2bba8,{block:false});
    const obj=new THREE.Mesh(new THREE.SphereGeometry(.38,14,12),makeMat(0x778b86,.72));
    obj.position.set(x,1.68,z);obj.scale.set(.76,1.08,.76);obj.castShadow=true;scene.add(obj);worldObjects.push(obj);blockers.push(obj);
    registerPaintTarget(x,z,'展示台','#'+color.toString(16).padStart(6,'0'));
  }
  function addExtraFurniture(stageId){
    const sets={
      greenhouse:[
        [-58,-14,0,0x8a704e],[-58,14,Math.PI,0x967b55],[58,-14,0,0x846b4c],[58,14,Math.PI,0x987b55],
        [-22,-58,Math.PI/2,0x8b714d],[22,58,-Math.PI/2,0x8b714d]
      ],
      school:[
        [-58,8,0,0xb29a72],[58,8,Math.PI,0x9e8762],[-58,50,0,0xa89168],[58,50,Math.PI,0xb59b70],
        [-22,72,Math.PI/2,0x967c5e],[22,72,-Math.PI/2,0x967c5e]
      ],
      warehouse:[
        [-60,4,0,0x8d7658],[60,4,Math.PI,0x7c8581],[-30,72,Math.PI/2,0x927b5d],
        [30,72,-Math.PI/2,0x856e53],[0,-74,0,0x7b8585],[0,74,Math.PI,0x947c5c]
      ],
      museum:[
        [-76,-18,0,0x9a9184],[76,-18,Math.PI,0x8e887b],[-76,18,0,0x9c9488],
        [76,18,Math.PI,0x938b80],[0,72,Math.PI/2,0x9d9486],[0,-72,-Math.PI/2,0x93897a]
      ],
      park:[
        [-54,-34,0,0x90704d],[54,-34,Math.PI,0x98784f],[-54,34,0,0x8d714d],
        [54,34,Math.PI,0x96744b],[-18,72,Math.PI/2,0x90704d],[18,-72,-Math.PI/2,0x98784f]
      ]
    };
    const colors={
      greenhouse:[0x6d8053,0x7d8c68,0x5e7654,0x9b7852],
      school:[0xb29a72,0x9a8668,0x7c8b8f,0x957b5c],
      warehouse:[0x66757b,0x8d704d,0x7d8581,0x927653],
      museum:[0x948e83,0xaaa395,0x7b827c,0x9a8870],
      park:[0x66834f,0x7b684a,0x92734d,0x54764b]
    }[stageId]||[0x8b7659,0x7b826c,0x967b58,0x6e795e];
    (sets[stageId]||sets.greenhouse).forEach(([x,z,a,c],i)=>{
      addFurnitureTable(x,z,a,c,'家具テーブル');
      const side=Math.cos(a)*2.55,forward=Math.sin(a)*2.55;
      addFurnitureChair(x-side,z-forward,a+Math.PI,colors[i%colors.length]);
      addFurnitureChair(x+side,z+forward,a,colors[(i+1)%colors.length]);
      addFurnitureChair(x-side*.65-Math.sin(a)*1.45,z-forward*.65+Math.cos(a)*1.45,a+Math.PI/2,colors[(i+2)%colors.length]);
      addFurnitureChair(x+side*.65+Math.sin(a)*1.45,z+forward*.65-Math.cos(a)*1.45,a-Math.PI/2,colors[(i+3)%colors.length]);
    });
    const sofas={
      greenhouse:[[-72,35,0],[72,-35,Math.PI]],
      school:[[-70,70,0],[70,70,Math.PI]],
      warehouse:[[-72,-28,Math.PI/2],[72,28,-Math.PI/2]],
      museum:[[-70,-54,0],[70,54,Math.PI],[-70,54,0],[70,-54,Math.PI]],
      park:[[-72,-50,0],[72,50,Math.PI]]
    }[stageId]||[];
    sofas.forEach(([x,z,a],i)=>addFurnitureSofa(x,z,a,colors[i%colors.length]));
    const counters={
      greenhouse:[[-78,0,Math.PI/2],[78,0,-Math.PI/2]],
      school:[[-78,-28,Math.PI/2],[78,-28,-Math.PI/2]],
      warehouse:[[-72,52,0],[72,-52,Math.PI]],
      museum:[[-78,0,Math.PI/2],[78,0,-Math.PI/2]],
      park:[[-72,0,Math.PI/2],[72,0,-Math.PI/2]]
    }[stageId]||[];
    counters.forEach(([x,z,a],i)=>addFurnitureCounter(x,z,a,colors[i%colors.length]));
    const bins={
      greenhouse:[[-72,-24],[72,24],[-42,70],[42,-70]],
      school:[[-72,0],[72,0],[-32,70],[32,70]],
      warehouse:[[-78,20],[78,-20],[-50,76],[50,76]],
      museum:[[-70,-35],[70,35],[-36,76],[36,-76]],
      park:[[-70,-24],[70,24],[-32,72],[32,-72]]
    }[stageId]||[];
    bins.forEach(([x,z],i)=>addFurnitureBin(x,z,[0x69766e,0x7c7463,0x687c84,0x8a806f][i%4]));
    if(stageId==='museum'){
      for(const [x,z] of [[-45,-58],[-15,-58],[15,58],[45,58],[-45,58],[45,-58]])addDisplayStand(x,z,0x999387);
    }else if(stageId==='greenhouse'){
      for(const [x,z] of [[-36,-70],[-12,-70],[12,70],[36,70]]){addPlant(x,z,1.15,0x587e4b);addCrate(x+2.5,z,1.05,0x92734b);}
    }else if(stageId==='school'){
      for(const [x,z] of [[-35,-72],[35,-72],[-35,72],[35,72]]){addShelf(x,z,x<0?Math.PI/2:-Math.PI/2,3.6);addBench(x,z+3,0);}
    }else if(stageId==='warehouse'){
      for(const [x,z] of [[-52,-68],[-38,-68],[38,68],[52,68],[-52,68],[52,-68]])addCrate(x,z,1.65,0x8c704c);
    }else{
      for(const [x,z] of [[-38,-72],[38,-72],[-38,72],[38,72]]){addBench(x,z,0);addPlant(x+2,z+2,.9,0x4f7b45);}
    }
  }

  function buildWorld(stageId='greenhouse'){
    state.stage=stageId;
    blockers.length=0;colliders.length=0;platforms.length=0;ramps.length=0;
    worldObjects.length=0;paintTargets.length=0;seekerPath.length=0;
    scene=new THREE.Scene();
    const themes={
      greenhouse:{sky:0x8aa99b,fog:0x8aa99b,wall:0x475c4a,roof:0x9cc8c2,frame:0x34483b,floor:'#69745c',light:0xfff1d8},
      school:{sky:0x8997a0,fog:0x8997a0,wall:0x72777a,roof:0x555d63,frame:0x3f4c50,floor:'#8c8273',light:0xffeed0},
      warehouse:{sky:0x737e84,fog:0x737e84,wall:0x566168,roof:0x424d52,frame:0x303b40,floor:'#666c6c',light:0xffe8c6},
      museum:{sky:0xa7a49a,fog:0xa7a49a,wall:0x8d887c,roof:0x665e54,frame:0x51473d,floor:'#ada38e',light:0xfff0d7},
      park:{sky:0x8fbaa4,fog:0x8fbaa4,wall:0x58704d,roof:0x9bc8be,frame:0x405a43,floor:'#637c53',light:0xfff4d9}
    };
    const t=themes[stageId]||themes.greenhouse;
    scene.background=new THREE.Color(t.sky);
    scene.fog=new THREE.Fog(t.fog,115,285);
    camera=new THREE.PerspectiveCamera(64,innerWidth/innerHeight,.1,340);
    camera.position.set(0,5,-12);
    renderer=new THREE.WebGLRenderer({antialias:!state.mobile,alpha:false,powerPreference:'high-performance'});
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,state.mobile?1.05:1.7));
    renderer.setSize(innerWidth,innerHeight);
    renderer.shadowMap.enabled=!state.mobile;
    renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    renderer.outputColorSpace=THREE.SRGBColorSpace;
    renderer.toneMapping=THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure=1.05;
    $('world').appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xeaf5e7,0x586254,stageId==='warehouse'?1.35:1.75));
    const sun=new THREE.DirectionalLight(t.light,stageId==='warehouse'?1.45:2.0);
    sun.position.set(-35,42,-28);sun.castShadow=!state.mobile;
    sun.shadow.mapSize.set(state.mobile?512:1536,state.mobile?512:1536);
    sun.shadow.camera.left=-104;sun.shadow.camera.right=104;
    sun.shadow.camera.top=104;sun.shadow.camera.bottom=-104;
    sun.shadow.bias=-.00025;scene.add(sun);

    const floorTex=createFloorTexture(stageId);
    const floor=new THREE.Mesh(new THREE.PlaneGeometry(180,180),new THREE.MeshStandardMaterial({map:floorTex,roughness:.96}));
    floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;scene.add(floor);worldObjects.push(floor);

    const wallH=11.2,wallC=t.wall;
    const wall=(x,z,w,d,color=wallC,h=wallH)=>addBox(x,h/2,z,w,h,d,color,{collider:true});
    const wallZ=(x1,x2,z,doors=[],color=wallC,h=wallH)=>{
      let parts=[[x1,x2]];
      for(const door of doors){
        const [center,width]=Array.isArray(door)?door:[door,5],next=[];
        for(const [a,b] of parts){
          if(center-width/2>a+.2)next.push([a,center-width/2]);
          if(center+width/2<b-.2)next.push([center+width/2,b]);
        }
        parts=next;
      }
      for(const [a,b] of parts)if(b-a>.5)wall((a+b)/2,z,b-a,.55,color,h);
      for(const door of doors){
        const [center,width]=Array.isArray(door)?door:[door,5];
        addBox(center,h-.55,z,width,.45,.62,color,{block:false});
      }
    };
    const wallX=(z1,z2,x,doors=[],color=wallC,h=wallH)=>{
      let parts=[[z1,z2]];
      for(const door of doors){
        const [center,width]=Array.isArray(door)?door:[door,5],next=[];
        for(const [a,b] of parts){
          if(center-width/2>a+.2)next.push([a,center-width/2]);
          if(center+width/2<b-.2)next.push([center+width/2,b]);
        }
        parts=next;
      }
      for(const [a,b] of parts)if(b-a>.5)wall(x,(a+b)/2,.55,b-a,color,h);
      for(const door of doors){
        const [center,width]=Array.isArray(door)?door:[door,5];
        addBox(x,h-.55,center,.62,.45,width,color,{block:false});
      }
    };
    wall(0,90,180,.8,wallC);wall(0,-90,180,.8,wallC);
    wall(-90,0,.8,180,wallC);wall(90,0,.8,180,wallC);

    const glass=stageId==='greenhouse'||stageId==='park';
    const roofMat=new THREE.MeshStandardMaterial({
      color:glass?t.roof:0xffffff,roughness:glass?.25:.94,
      metalness:glass?.12:0,transparent:glass,opacity:glass?.30:1,
      side:THREE.DoubleSide
    });
    const roof=new THREE.Mesh(new THREE.BoxGeometry(180,.32,180),roofMat);
    roof.position.y=11.35;roof.receiveShadow=true;scene.add(roof);worldObjects.push(roof);
    for(let x=-80;x<=80;x+=20)addBox(x,11.12,0,.32,.34,180,t.frame,{block:false});
    for(let z=-80;z<=80;z+=20)addBox(0,11.12,z,180,.34,.32,t.frame,{block:false});

    wallZ(-78,78,-42,[[-54,7],[0,9],[54,7]]);
    wallZ(-78,78,42,[[-54,7],[0,9],[54,7]]);
    wallX(-78,78,-42,[[-55,7],[0,9],[55,7]]);
    wallX(-78,78,42,[[-55,7],[0,9],[55,7]]);

    function ceilingLight(x,z,color=0xfff0d1){
      const mat=new THREE.MeshStandardMaterial({color,emissive:color,emissiveIntensity:.24,roughness:.35});
      addBox(x,10.82,z,3.6,.12,1.25,color,{block:false,material:mat});
      if(!state.mobile){const p=new THREE.PointLight(color,.28,24);p.position.set(x,9.9,z);scene.add(p);}
    }
    for(const x of [-64,-32,0,32,64])for(const z of [-64,-32,0,32,64])ceilingLight(x,z,stageId==='warehouse'?0xdce8ed:0xfff0d1);

    function platformBox(x,z,w,h,d,color,label='家具'){
      addBox(x,h/2,z,w,h,d,color,{collider:true,platformTop:h});
      registerPaintTarget(x,z,label,'#'+color.toString(16).padStart(6,'0'));
    }
    function wallPicture(x,z,color,w=4,h=2.8,side='north'){
      const mat=makeMat(color,.8);
      if(side==='north'||side==='south'){
        addBox(x,4.7,z,w,h,.16,0x4b3d31,{block:false});
        addBox(x,4.7,z+(side==='north'?.10:-.10),w-.28,h-.28,.035,color,{block:false,material:mat});
      }else{
        addBox(x,4.7,z,.16,h,w,0x4b3d31,{block:false});
        addBox(x+(side==='west'?.10:-.10),4.7,z,.035,h-.28,w-.28,color,{block:false,material:mat});
      }
    }
    function lowArch(x,z,span=9,color=wallC){
      for(const sx of [-1,1])addBox(x+sx*span/2,2.5,z,.42,5,.52,color,{collider:true});
      addBox(x,5,z,span,.5,.52,color,{block:false});
    }

    if(stageId==='greenhouse'){
      wallZ(-78,78,-68,[[-42,10],[42,10]],0x56694f);
      wallX(-78,78,-70,[[-42,9],[42,9]],0x56694f);
      for(const z of [-62,-26,26,62])for(const x of [-66,-46,-26,26,46,66])addPlant(x,z,.95,0x557d50);
      for(const z of [-46,46])for(const x of [-58,-38,-18,18,38,58]){
        platformBox(x,z,10,.72,3.2,0x846f4d,'植木台');
        addBox(x,.82,z,9.6,.16,2.8,0x493c2c,{block:false});
        for(const px of [-3,-1,1,3])addPlant(x+px,z,.48,0x567d46);
      }
      for(const x of [-70,-48,48,70]){addShelf(x,0,Math.PI/2,4.6);addCabinet(x,18,0x6e7c66,Math.PI/2);}
      for(const x of [-28,-14,14,28]){addBench(x,-8,0);addBench(x,10,Math.PI);}
      for(const [x,z] of [[-35,-12],[-20,20],[20,-20],[35,12],[-58,15],[58,-15]])addCrate(x,z,1.7,0x96724d);
      for(const x of [-60,-30,0,30,60]){
        addBox(x,8.7,0,.12,.18,150,0x486447,{block:false});
        for(const z of [-55,-35,35,55])addBox(x,7.8,z,.18,1.3,.18,0x594832,{block:false});
      }
      for(let i=0;i<10;i++){
        const x=-72+i*16,z=(i%2?-12:12);
        addCylinder(x,9.3,z,.05,.05,1.7,0x4e5940,8);
        const hanger=new THREE.Mesh(new THREE.SphereGeometry(.36,12,10),makeMat(0x5f824a));
        hanger.position.set(x,8.45,z);hanger.scale.set(1,1.35,1);scene.add(hanger);worldObjects.push(hanger);
      }
      addRug(0,0,18,8,'#718064','#d7bd8b');
    }else if(stageId==='school'){
      wallZ(-78,78,-67,[[-30,11],[34,11]],0x747d80);
      wallX(-78,78,-68,[[-48,9],[0,9],[48,9]],0x747d80);
      addBox(0,4.8,-88,30,5,.24,0x293c42,{block:false});
      addBox(0,4.8,-87.82,28,4.4,.08,0x31574f,{block:false});
      for(const x of [-70,-48,-24,0,24,48,70])addWindow(x,6,-89.45,7,3.7);
      for(let row=0;row<3;row++)for(let col=0;col<8;col++){
        const x=-62+col*17.5,z=-58+row*13;
        addDesk(x,z,(row+col)%2*.05,[0xb39a70,0x9b805e,0xc0a67c][(row+col)%3]);
      }
      for(const x of [-73,-58,-43,-28,28,43,58,73])addCabinet(x,26,0x697780,Math.PI);
      for(const z of [-50,-32,-14,14,32,50]){addShelf(-78,z,Math.PI/2,4.8);addShelf(78,z,-Math.PI/2,4.8);}
      for(const x of [-64,-44,44,64]){addBench(x,58,0);addPlant(x,68,.9,0x557d50);}
      for(const [x,z] of [[-52,6],[-34,6],[34,6],[52,6],[-52,50],[52,50]])addCrate(x,z,1.4,0x9c815b);
      for(const [x,z,c] of [[-54,-4,0x9b725f],[-18,-4,0x70866d],[18,-4,0x7e8ea1],[54,-4,0xb49b66]])wallPicture(x,z,c,4,3,'south');
      addBox(0,1.05,30,12,.18,3.6,0x93704f,{collider:true,platformTop:1.14});
      for(const x of [-6,6])addBox(x,.5,30,.18,1,.18,0x485258,{block:false});
      addRug(0,48,22,9,'#687c83','#d4c39c');
    }else if(stageId==='warehouse'){
      for(const x of [-68,-36,0,36,68]){addShelf(x,-60,0,7.2);addShelf(x,60,Math.PI,7.2);}
      for(const z of [-48,-24,0,24,48]){addShelf(-78,z,Math.PI/2,6);addShelf(78,z,-Math.PI/2,6);}
      for(let row=0;row<5;row++)for(let col=0;col<6;col++){
        const x=-58+col*23,z=-48+row*22;
        if(Math.abs(x)<20&&Math.abs(z)<26)continue;
        const size=1.8+((row+col)%3)*.25;
        addCrate(x,z,size,[0x9a7048,0x6f8185,0x88724e,0x7a6254][(row+col)%4]);
        if((row+col)%2===0)addCrate(x+2.8,z+.2,1.2,0xa17b50);
      }
      for(const [x,z,c] of [[-32,-8,0x526b73],[32,-8,0x6b7779],[-32,30,0x7b6959],[32,30,0x6c7770]]){
        platformBox(x,z,8,3.2,4,c,'輸送コンテナ');
        addBox(x,3.28,z,8.1,.14,4.1,0x3e4a4d,{block:false});
      }
      for(const x of [-66,-46,46,66])for(const z of [-16,16])addCylinder(x,.85,z,.7,.7,1.7,[0x7d8584,0x9c7852,0x6a777a][Math.abs(x)%3],16,{block:true,collider:true});
      for(const x of [-60,-30,30,60]){addBench(x,73,0);addCabinet(x,78,0x778185,0);}
      for(let x=-30;x<=30;x+=15)platformBox(x,78,5,.3,4,0x8d7352,'パレット');
      addShelf(-12,0,0,8);addShelf(12,0,Math.PI,8);
    }else if(stageId==='museum'){
      wallZ(-78,78,-68,[[-48,9],[0,12],[48,9]],0x938d80);
      wallX(-78,78,-68,[[-48,9],[0,12],[48,9]],0x938d80);
      for(const x of [-72,-48,-24,0,24,48,72]){
        wallPicture(x,-88,[0x86644f,0x617b77,0x8f7e61,0x6f7d91][Math.abs(x/24)%4],6,4,'north');
        wallPicture(x,88,[0x617b77,0x8f7e61,0x6f7d91,0x9a8466][Math.abs(x/24)%4],6,4,'south');
      }
      for(const x of [-64,-38,-12,12,38,64])for(const z of [-48,0,48]){
        platformBox(x,z,3.8,1.15,3.8,0x969184,'展示台');
        const form=new THREE.Mesh(new THREE.SphereGeometry(.72,18,14),makeMat([0x8d948f,0xb3a68f,0x6c7a7b,0x9a7d67][Math.abs(x+z)%4],.7));
        form.position.set(x,2.0,z);form.scale.set(.7,1.1,.7);form.castShadow=true;scene.add(form);worldObjects.push(form);blockers.push(form);
      }
      for(const x of [-70,-42,-14,14,42,70]){addBench(x,-24,0);addBench(x,24,Math.PI);}
      for(const z of [-52,-26,26,52]){addShelf(-82,z,Math.PI/2,4.2);addShelf(82,z,-Math.PI/2,4.2);}
      for(const [x,z] of [[-55,-8],[55,-8],[-55,8],[55,8]])addCabinet(x,z,0x7c7b70,Math.PI/2);
      lowArch(-38,0,10,0x8a8375);lowArch(38,0,10,0x8a8375);
      addRug(0,0,24,13,'#786c61','#d5c5a7');
    }else{
      wallZ(-78,78,-68,[[-42,10],[42,10]],0x617a54);
      wallX(-78,78,-68,[[-42,9],[42,9]],0x617a54);
      for(const [x,z] of [[-70,-62],[70,-62],[-70,62],[70,62],[-70,0],[70,0]]){
        addCylinder(x,2.0,z,.55,.78,4,0x75563d,12,{block:true,collider:true});
        addSphere(x,5.2,z,2.4,2.6,2.3,0x4c8248,{block:true});
        addSphere(x-1.2,4.7,z+.3,1.7,1.8,1.8,0x5e914e,{block:true});
        registerPaintTarget(x,z,'木の幹','#75563d');
      }
      for(const x of [-54,-36,-18,18,36,54])for(const z of [-46,46])addPlant(x,z,1.3,0x4d7c42);
      for(const z of [-34,-12,12,34])for(const x of [-62,62]){
        addBox(x,.9,z,3.8,1.8,.9,0x547c43,{collider:true,platformTop:1.8});
        registerPaintTarget(x,z,'生け垣','#547c43');
      }
      addCylinder(0,.28,0,8.5,8.8,.56,0x8b8f83,32,{block:true,collider:true});
      const water=new THREE.Mesh(new THREE.CylinderGeometry(8.1,8.1,.07,40),new THREE.MeshStandardMaterial({color:0x6ca4b2,roughness:.2,metalness:.16}));
      water.position.set(0,.61,0);scene.add(water);worldObjects.push(water);
      for(const [x,z] of [[-17,-18],[17,-18],[-17,18],[17,18]])addBench(x,z,0);
      for(const a of [0,Math.PI/2,Math.PI,Math.PI*1.5]){const x=Math.cos(a)*11,z=Math.sin(a)*11;addPlant(x,z,.85,0x6b8c4d);}
      for(const x of [35,51])for(const z of [-8,8])addBox(x,2.7,z,.35,5.4,.35,0x76583b,{collider:true});
      addBox(43,5.5,0,17,.55,19,0x806346,{block:false});
      addBench(43,0,Math.PI/2);
      for(const [x,z] of [[-35,-25],[-25,30],[28,32],[58,-32],[-60,20]])addCrate(x,z,1.5,0x8a7049);
      addRug(-42,0,20,9,'#657b52','#c5b98c');
    }

    addExtraFurniture(stageId);
    const deckX=-56,deckZ=-2,deckW=32,deckD=66,deckY=5.05;
    const deckMat=makeMat(stageId==='school'?0x8b7960:stageId==='museum'?0x9c9485:stageId==='warehouse'?0x59656a:0x61745a);
    const deck=new THREE.Mesh(new THREE.BoxGeometry(deckW,.42,deckD),deckMat);
    deck.position.set(deckX,deckY-.21,deckZ);deck.castShadow=true;deck.receiveShadow=true;scene.add(deck);
    worldObjects.push(deck);blockers.push(deck);
    platforms.push({x:deckX,z:deckZ,hw:deckW/2,hd:deckD/2,topY:deckY,angle:0});
    for(const x of [deckX-deckW/2+.2,deckX+deckW/2-.2])for(const z of [deckZ-deckD/2+1,deckZ+deckD/2-1])addBox(x,deckY/2,z,.45,deckY,.45,0x4e564b,{collider:true});
    const rampEntryZ=deckZ-deckD/2,railGap=8.5,railSideW=(deckW-railGap)/2;
    addBox(deckX-deckW/2+railSideW/2,deckY+.55,rampEntryZ,railSideW,.14,.18,0x4d594c,{block:false,collider:true});
    addBox(deckX+deckW/2-railSideW/2,deckY+.55,rampEntryZ,railSideW,.14,.18,0x4d594c,{block:false,collider:true});
    addBox(deckX,deckY+.55,deckZ+deckD/2,deckW,.14,.18,0x4d594c,{block:false,collider:true});
    addBox(deckX-deckW/2,deckY+.55,deckZ,.14,.14,deckD,0x4d594c,{block:false,collider:true});
    addBox(deckX+deckW/2,deckY+.55,deckZ,.14,.14,deckD,0x4d594c,{block:false,collider:true});
    addRampZ(deckX,-82,-35,7,0,deckY,stageId==='school'?0x8f7658:0x806b4e);
    for(const [x,z,c] of [[-66,-20,0x98734d],[-46,-20,0x6b7d6d],[-66,12,0x7d6952],[-46,12,0x8c806d]]){
      addBox(x,deckY+.75,z,3,1.5,2.4,c,{collider:true,platformTop:deckY+1.5});
      registerPaintTarget(x,z,'上階の家具','#'+c.toString(16).padStart(6,'0'));
    }
    for(const [x,z] of [[-72,-25],[-40,-25],[-72,22],[-40,22]])addBench(x,z,0);
    for(const [x,z,w,d,h,c] of [[62,-62,8,7,1.4,0x8b795f],[68,22,7,7,2.0,0x85745b],[-12,62,8,7,1.2,0x8a7758],[28,-12,7,7,1.6,0x927b5d]])platformBox(x,z,w,h,d,c,'段差の台');
    seekerPath.push(new THREE.Vector3(-78,0,-76),new THREE.Vector3(-78,0,0),new THREE.Vector3(-76,0,76),new THREE.Vector3(0,0,78),new THREE.Vector3(76,0,76),new THREE.Vector3(78,0,0),new THREE.Vector3(76,0,-76),new THREE.Vector3(0,0,-78));
  }
  function buildCharacter(isSeeker=false){
    const group=new THREE.Group(),material=isSeeker?makeMat(0xc65d4b,.72):bodyMaterial;
    let torsoGeometry;
    if(state.bodyType==='square')torsoGeometry=new THREE.BoxGeometry(.66,.88,.48);
    else if(state.bodyType==='plump')torsoGeometry=new THREE.SphereGeometry(1,22,18);
    else torsoGeometry=new THREE.CapsuleGeometry(.29,.55,6,14);
    const torso=new THREE.Mesh(torsoGeometry,material);
    torso.position.set(0,1.02,0);if(state.bodyType==='plump')torso.scale.set(.42,.50,.35);group.add(torso);
    const head=new THREE.Mesh(new THREE.SphereGeometry(.255,24,18),material);
    head.position.set(0,1.72,0);head.scale.set(1.02,1.04,.98);group.add(head);
    const arms=[],legs=[],feet=[];
    const armGeo=new THREE.CapsuleGeometry(.125,.43,5,10),legGeo=new THREE.CapsuleGeometry(.135,.36,5,10);
    for(const side of [-1,1]){
      const arm=new THREE.Mesh(armGeo,material);arm.position.set(side*.39,1.04,0);arm.rotation.z=side*-.12;group.add(arm);arms.push(arm);
      const leg=new THREE.Mesh(legGeo,material);leg.position.set(side*.16,.32,0);group.add(leg);legs.push(leg);
      const foot=new THREE.Mesh(new THREE.SphereGeometry(.135,12,10),material);foot.scale.set(1,.55,1.28);foot.position.set(side*.16,.085,.035);group.add(foot);feet.push(foot);
    }
    if(isSeeker){
      const cap=new THREE.Mesh(new THREE.CylinderGeometry(.22,.24,.11,14),makeMat(0x334c43));cap.position.y=2.04;group.add(cap);
      const badge=new THREE.Mesh(new THREE.SphereGeometry(.06,8,8),makeMat(0xf5d36e));badge.position.set(.14,1.1,.25);group.add(badge);
    }
    const paintMeshes=[];
    group.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;if(!isSeeker&&o.material===bodyMaterial)paintMeshes.push(o);}});
    group.userData.parts={torso,head,arms,legs,feet};group.userData.paintMeshes=paintMeshes;return group;
  }
  function applyBodyType(type){
    state.bodyType=['normal','square','plump'].includes(type)?type:'normal';
    if(!player||!player.userData.parts)return;
    const torso=player.userData.parts.torso;torso.geometry.dispose();
    if(state.bodyType==='square')torso.geometry=new THREE.BoxGeometry(.66,.88,.48);
    else if(state.bodyType==='plump')torso.geometry=new THREE.SphereGeometry(1,22,18);
    else torso.geometry=new THREE.CapsuleGeometry(.29,.55,6,14);
    applyPose(player,state.pose||'chokkiritsu');
  }
  function applyPose(character,poseName){
    if(!character||!character.userData.parts)return;
    const p=character.userData.parts;
    p.torso.position.set(0,1.02,0);p.torso.rotation.set(0,0,0);
    if(state.bodyType==='plump')p.torso.scale.set(.42,.50,.35);else p.torso.scale.set(1,1,1);
    p.head.position.set(0,1.72,0);p.head.rotation.set(0,0,0);
    p.arms.forEach((a,i)=>{const side=i===0?-1:1;a.position.set(side*.39,1.04,0);a.rotation.set(0,0,side*-.12);});
    p.legs.forEach((l,i)=>{const side=i===0?-1:1;l.position.set(side*.16,.32,0);l.rotation.set(0,0,0);});
    p.feet.forEach((f,i)=>{const side=i===0?-1:1;f.position.set(side*.16,.085,.035);f.rotation.set(0,0,0);});
    if(poseName==='dainoji'){
      p.arms.forEach((a,i)=>{a.rotation.z=i===0?1.52:-1.52;});p.legs.forEach((l,i)=>{l.rotation.z=i===0?.28:-.28;});
    }else if(poseName==='kousan'){
      p.arms.forEach((a,i)=>{a.rotation.z=i===0?-.55:.55;a.rotation.x=i===0?-.18:.18;});
    }else if(poseName==='saboten'){
      p.arms.forEach((a,i)=>{a.rotation.z=i===0?1.8:-1.8;a.rotation.x=.18;});
    }else if(poseName==='osuwari'){
      p.torso.position.y=.82;p.head.position.y=1.48;p.arms.forEach((a,i)=>{a.position.y=.88;a.rotation.z=i===0?.55:-.55;});
      p.legs.forEach(l=>{l.position.y=.31;l.position.z=.28;l.rotation.x=1.28;});p.feet.forEach(f=>{f.position.y=.13;f.position.z=.63;});
    }else if(poseName==='katamari'){
      p.torso.position.y=.70;p.torso.scale.multiplyScalar(1.08);p.head.position.set(0,1.22,.20);
      p.arms.forEach((a,i)=>{a.position.set(i===0?-.22:.22,.76,.24);a.rotation.z=i===0?1.0:-1.0;a.rotation.x=-.7;});
      p.legs.forEach((l,i)=>{l.position.set(i===0?-.18:.18,.23,.28);l.rotation.x=1.15;l.rotation.z=i===0?.5:-.5;});
      p.feet.forEach(f=>{f.position.y=.12;f.position.z=.53;});
    }else if(poseName==='nekorobi'){
      p.torso.position.set(0,.72,0);p.torso.rotation.z=Math.PI/2;p.head.position.set(.55,.85,0);
      p.arms.forEach((a,i)=>{a.position.set(i===0?-.1:.1,.72,.26);a.rotation.z=i===0?1.4:-1.4;});
      p.legs.forEach((l,i)=>{l.position.set(i===0?-.15:.15,.32,-.35);l.rotation.x=1.45;});
      p.feet.forEach((f,i)=>{f.position.set(i===0?-.15:.15,.22,-.68);});
    }else if(poseName==='crouch'){
      p.torso.position.y=.76;p.torso.scale.y*=.84;p.head.position.y=1.36;
      p.arms.forEach((a,i)=>{a.position.y=.76;a.rotation.z=i===0?.72:-.72;});p.legs.forEach(l=>{l.position.y=.25;l.rotation.x=-.5;});
      p.feet.forEach(f=>{f.position.y=.07;f.position.z=.18;});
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
    colliders.push({x,z,hw:1.05,hd:1.25,baseY:0,topY:.99,angle});platforms.push({x,z,hw:.95,hd:.62,topY:.99,angle});worldObjects.push(g);registerPaintTarget(x,z,'学校の机','#b39a70');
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
    player=buildCharacter(false);player.position.set(0,0,70);scene.add(player);applyPose(player,state.pose||'chokkiritsu');
    seeker=buildCharacter(true);seeker.position.set(-78,0,-76);seeker.visible=false;scene.add(seeker);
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
    $('paint-clock').textContent='どこからでもスポイトできます';bodyTexture.needsUpdate=true;
  }
  function registerPaintTarget(x,z,label,color) {
    paintTargets.push({x,z,label,color});
  }
  function updateNearbyPaintTarget(){
    if(state.phase!=='paint'||state.painting||!player)return;
    let best=null,bestDist=Infinity;
    for(const target of paintTargets){
      const d=Math.hypot(player.position.x-target.x,player.position.z-target.z);
      if(d<bestDist){best=target;bestDist=d;}
    }
    const prompt=$('paint-prompt'),btn=$('start-body-paint');
    prompt.classList.remove('hidden');
    state.nearbyTarget=best&&bestDist<4.8?best:null;
    if(state.nearbyTarget){
      $('nearby-title').textContent=state.nearbyTarget.label+'の色を参考にできる';
      $('nearby-detail').textContent='近づかなくても、画面に見えている床・壁・家具からスポイトできます';
    }else{
      $('nearby-title').textContent='どこからでもペイント開始';
      $('nearby-detail').textContent='遠くに見える家具や床も、スポイトで色を取れます';
    }
    btn.disabled=false;btn.textContent='ペイントを開始';
  }
  function beginDirectPaint(){
    state.painting=true;
    if(state.nearbyTarget&&state.nearbyTarget.color)$('paint-color').value=state.nearbyTarget.color;
    document.querySelectorAll('#swatches button').forEach(b=>b.classList.toggle('active',b.dataset.color.toLowerCase()===$('paint-color').value.toLowerCase()));
    $('paint-clock').textContent=state.nearbyTarget?state.nearbyTarget.label:'フリーペイント';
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
  function collides(x,z){
    if(Math.abs(x)>88.9||Math.abs(z)>88.9)return true;
    const py=player?player.position.y:0,ph=(state.crouch?1.15:2.05)*(state.bodyScale||1);
    for(const c of colliders){
      if(c.baseY!==undefined&&py+ph<c.baseY+.04)continue;
      if(c.topY&&py>=c.topY-.48)continue;
      const dx=x-c.x,dz=z-c.z,a=c.angle||0;
      const lx=Math.cos(a)*dx-Math.sin(a)*dz,lz=Math.sin(a)*dx+Math.cos(a)*dz;
      const nx=Math.max(-c.hw,Math.min(lx,c.hw)),nz=Math.max(-c.hd,Math.min(lz,c.hd));
      const radius=.42*(state.bodyScale||1);
      if((lx-nx)*(lx-nx)+(lz-nz)*(lz-nz)<radius*radius)return true;
    }
    return false;
  }
  function platformContains(p,x,z) {
    const dx=x-p.x,dz=z-p.z,a=p.angle||0;
    const lx=Math.cos(a)*dx-Math.sin(a)*dz;
    const lz=Math.sin(a)*dx+Math.cos(a)*dz;
    return Math.abs(lx)<=p.hw&&Math.abs(lz)<=p.hd;
  }
  function nearestClimbPlatform(){
    if(!player)return null;
    let best=null,bestDistance=.9;
    for(const p of platforms){
      if(p.topY<=player.position.y+.45)continue;
      const nx=Math.max(p.x-p.hw,Math.min(player.position.x,p.x+p.hw));
      const nz=Math.max(p.z-p.hd,Math.min(player.position.z,p.z+p.hd));
      const d=Math.hypot(player.position.x-nx,player.position.z-nz);
      if(d<bestDistance){best=p;bestDistance=d;}
    }
    return best;
  }
  function jumpPlayer(){
    if(!player||state.painting||!['paint','hide','hunt'].includes(state.phase))return;
    const ledge=nearestClimbPlatform();
    if(ledge){state.climbing=true;state.climbTarget=ledge;state.jumpVelocity=0;state.grounded=false;return;}
    if(!state.grounded)return;
    state.jumpVelocity=6.4;state.grounded=false;
  }
  function updateVertical(dt){
    if(!player)return;
    const oldY=player.position.y;
    if(state.jumpHeld){
      const ledge=state.climbTarget||nearestClimbPlatform();
      if(ledge&&ledge.topY>player.position.y+.35){
        state.climbing=true;state.climbTarget=ledge;
        player.position.y=Math.min(ledge.topY,player.position.y+3.1*dt);
        state.jumpVelocity=0;
        if(player.position.y>=ledge.topY-.03){
          const inset=.45;
          player.position.x=THREE.MathUtils.clamp(player.position.x,ledge.x-ledge.hw+inset,ledge.x+ledge.hw-inset);
          player.position.z=THREE.MathUtils.clamp(player.position.z,ledge.z-ledge.hd+inset,ledge.z+ledge.hd-inset);
          player.position.y=ledge.topY;state.grounded=true;state.climbing=false;state.climbTarget=null;
        }
        return;
      }
    }
    state.climbing=false;state.climbTarget=null;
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
  function setPlayerMovement(dt){
    if(!player||state.painting||!['paint','hide','hunt'].includes(state.phase))return;
    let ix=-state.moveX+(keys.d||keys.arrowright?1:0)-(keys.a||keys.arrowleft?1:0);
    let iz=state.moveZ+(keys.s||keys.arrowdown?1:0)-(keys.w||keys.arrowup?1:0);
    const length=Math.hypot(ix,iz);
    if(length>1){ix/=length;iz/=length;}
    const forwardX=Math.sin(state.yaw),forwardZ=Math.cos(state.yaw);
    const rightX=Math.cos(state.yaw),rightZ=-Math.sin(state.yaw);
    const speed=state.crouch?1.9:(state.running||keys.shift?5.6:3.55);
    const dx=(rightX*ix+forwardX*(-iz))*speed*dt;
    const dz=(rightZ*ix+forwardZ*(-iz))*speed*dt;
    let movedX=0,movedZ=0;
    if(!collides(player.position.x+dx,player.position.z)){player.position.x+=dx;movedX=dx;}
    if(!collides(player.position.x,player.position.z+dz)){player.position.z+=dz;movedZ=dz;}
    state.moving=Math.hypot(movedX,movedZ)>dt*.12;
    if(state.moving)player.rotation.y=Math.atan2(movedX,movedZ);
    const scale=state.bodyScale||1;
    player.scale.set(
      THREE.MathUtils.lerp(player.scale.x,scale,Math.min(1,dt*8)),
      THREE.MathUtils.lerp(player.scale.y,scale,Math.min(1,dt*8)),
      THREE.MathUtils.lerp(player.scale.z,scale,Math.min(1,dt*8))
    );
  }

  function updateLocomotion(dt){
    if(!player||!player.userData.parts)return;
    const p=player.userData.parts;
    const walking=state.moving&&state.grounded&&!state.crouch&&state.pose==='chokkiritsu'&&!state.painting;
    if(walking){
      const sprint=state.running||keys.shift;
      state.walkPhase=(state.walkPhase||0)+dt*(sprint?13.5:8.2);
      const swing=Math.sin(state.walkPhase)*(sprint?.72:.46);
      p.legs[0].rotation.x=swing;
      p.legs[1].rotation.x=-swing;
      p.feet[0].rotation.x=swing*.25;
      p.feet[1].rotation.x=-swing*.25;
      p.arms[0].rotation.x=-swing*.58;
      p.arms[1].rotation.x=swing*.58;
      p.torso.position.y=1.02+Math.abs(Math.sin(state.walkPhase*2))*(sprint?.075:.035);
    }else if(state.pose==='chokkiritsu'&&!state.crouch){
      p.legs.forEach(l=>{l.rotation.x=THREE.MathUtils.lerp(l.rotation.x,0,Math.min(1,dt*12));});
      p.feet.forEach(f=>{f.rotation.x=THREE.MathUtils.lerp(f.rotation.x,0,Math.min(1,dt*12));});
      p.arms.forEach(a=>{a.rotation.x=THREE.MathUtils.lerp(a.rotation.x,0,Math.min(1,dt*12));});
      p.torso.position.y=THREE.MathUtils.lerp(p.torso.position.y,1.02,Math.min(1,dt*12));
    }
  }

  function updateCamera(dt){
    if(!player)return;
    const distance=state.painting?3.15:THREE.MathUtils.clamp(state.cameraDistance||7.4,4.6,12);
    const height=(state.painting?2.0:(state.crouch?2.55:3.05))*(state.bodyScale||1)+state.pitch*2.5;
    const side=state.painting?1:-1;
    const target=new THREE.Vector3(
      player.position.x+Math.sin(state.yaw)*distance*side,
      player.position.y+height,
      player.position.z+Math.cos(state.yaw)*distance*side
    );
    camera.position.lerp(target,Math.min(1,dt*7));
    const look=player.position.clone().add(new THREE.Vector3(0,1.1*(state.bodyScale||1),0));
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
    seeker.position.set(-78,0,-76);seeker.rotation.y=0;seeker.visible=false;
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
    state.paused=false;state.painting=false;state.yaw=0;state.pitch=.12;state.overlookScore=0;state.bodyScale=Number($('body-size').value)||1;state.cameraDistance=7.4;state.bodyType=$('body-type').value||'normal';
    applyBodyType(state.bodyType);player.position.set(0,0,70);player.rotation.y=0;player.scale.setScalar(state.bodyScale);state.jumpVelocity=0;state.grounded=true;state.climbing=false;state.jumpHeld=false;
    seeker.visible=false;resetPaint();applySelectedPose('chokkiritsu');player.scale.setScalar(state.bodyScale);
    ui.title.classList.add('hidden');ui.result.classList.add('hidden');ui.pause.classList.add('hidden');
    ui.paint.classList.add('hidden');setPhase('paint');
    ui.touch.classList.remove('hidden');ui.top.classList.add('hidden');ui.desk.classList.add('hidden');
    $('paint-prompt').classList.remove('hidden');
    $('repaint-button').textContent='ペイント確認';
    showToast('好きな場所からペイントを開始できます');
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

  const keys={};
  document.addEventListener('keydown',e=>{
    const key=e.key.toLowerCase();keys[key]=true;
    if(['arrowup','arrowdown','arrowleft','arrowright',' '].includes(key))e.preventDefault();
    if(e.key==='Escape')pauseGame();
    if(e.code==='Space'&&!e.repeat){state.jumpHeld=true;jumpPlayer();}
    if(key==='c'&&!e.repeat)setCrouch(!state.crouch);
  });
  document.addEventListener('keyup',e=>{
    const key=e.key.toLowerCase();keys[key]=false;
    if(e.code==='Space'){state.jumpHeld=false;state.climbing=false;state.climbTarget=null;}
  });
  function setCrouch(on){
    state.crouch=!!on;
    if(player)applyPose(player,state.crouch?'crouch':state.pose);
    $('crouch-button').classList.toggle('active',state.crouch);
  }

  // Pointer-drag camera control; controls on the left and lower-right do not rotate the view.
  const canvasHost = $('world');
  let draggingCamera = false, previousPointer = null;
  canvasHost.addEventListener('pointerdown', e => {
    if(state.painting&&state.eyedropper){e.preventDefault();e.stopPropagation();const sampled=sampleWorldColor(e);if(sampled){$('paint-color').value=sampled;brushMode='paint';$('eraser-button').classList.remove('active');setEyedropper(false);showToast('周囲の色を取得：'+sampled);}else showToast('色を取れる物に合わせてください');return;}
    if(state.painting){if(paintStart(e))return;draggingCamera=true;previousPointer={x:e.clientX,y:e.clientY};return;}
    if(state.phase==='title'||state.phase==='result'||e.target.closest('button')||e.target.closest('#touch-controls'))return;
    if(state.mobile&&e.clientX<innerWidth*.44)return;
    draggingCamera=true;previousPointer={x:e.clientX,y:e.clientY};
    if (renderer.domElement.setPointerCapture) renderer.domElement.setPointerCapture(e.pointerId);
  });
  canvasHost.addEventListener('pointermove', e => {
    if(state.painting && paintDrawing){paintMove(e);return;}
    if (!draggingCamera || !previousPointer) return;
    if(state.painting)return;
    const dx = e.clientX - previousPointer.x, dy = e.clientY - previousPointer.y;
    state.yaw += dx * 0.005;
    state.pitch = THREE.MathUtils.clamp(state.pitch + dy * 0.0015, -0.05, 0.46);
    previousPointer = {x:e.clientX,y:e.clientY};
  });
  ['pointerup','pointercancel','lostpointercapture'].forEach(ev => canvasHost.addEventListener(ev,e => { if(paintDrawing)paintEnd(e);draggingCamera = false; previousPointer = null; }));

  // Independent left MOVE stick and right LOOK stick.
  const joy=$('joystick'),knob=$('joystick-knob');
  let joyPointer=null;
  function updateJoy(e){
    const r=joy.getBoundingClientRect(),dx=e.clientX-(r.left+r.width/2),dy=e.clientY-(r.top+r.height/2);
    const len=Math.max(1,Math.hypot(dx,dy)),radius=r.width*.30,amount=Math.min(radius,len);
    state.moveX=dx/len*(amount/radius);state.moveZ=dy/len*(amount/radius);
    knob.style.transform='translate('+state.moveX*radius+'px,'+state.moveZ*radius+'px)';
  }
  joy.addEventListener('pointerdown',e=>{e.preventDefault();joyPointer=e.pointerId;joy.setPointerCapture(e.pointerId);updateJoy(e);});
  joy.addEventListener('pointermove',e=>{if(joyPointer===e.pointerId)updateJoy(e);});
  function releaseJoy(){joyPointer=null;state.moveX=0;state.moveZ=0;knob.style.transform='';}
  ['pointerup','pointercancel','lostpointercapture'].forEach(ev=>joy.addEventListener(ev,releaseJoy));

  $('crouch-button').addEventListener('pointerdown',e=>{e.preventDefault();setCrouch(!state.crouch);});
  const jumpBtn=$('jump-button');
  jumpBtn.addEventListener('pointerdown',e=>{e.preventDefault();jumpBtn.setPointerCapture(e.pointerId);state.jumpHeld=true;jumpPlayer();jumpBtn.classList.add('active');});
  function releaseJump(){state.jumpHeld=false;state.climbing=false;state.climbTarget=null;jumpBtn.classList.remove('active');}
  ['pointerup','pointercancel','lostpointercapture'].forEach(ev=>jumpBtn.addEventListener(ev,releaseJump));
  const runBtn=$('run-button');
  runBtn.addEventListener('pointerdown',e=>{e.preventDefault();runBtn.setPointerCapture(e.pointerId);state.running=true;runBtn.classList.add('active');});
  function releaseRun(){state.running=false;runBtn.classList.remove('active');}
  ['pointerup','pointercancel','lostpointercapture'].forEach(ev=>runBtn.addEventListener(ev,releaseRun));
  $('world').addEventListener('wheel',e=>{state.cameraDistance=THREE.MathUtils.clamp((state.cameraDistance||7.4)+Math.sign(e.deltaY)*.5,4.6,12);e.preventDefault();},{passive:false});


  $('stage-select').value=state.stage;
  $('mode-select').value='basic';$('body-size').value='1';$('body-type').value='normal';
  $('body-size').addEventListener('change',e=>{state.bodyScale=Number(e.target.value)||1;if(player)player.scale.setScalar(state.bodyScale);});
  $('body-type').addEventListener('change',e=>applyBodyType(e.target.value));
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
      updateLocomotion(dt);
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