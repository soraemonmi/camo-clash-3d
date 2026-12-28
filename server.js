'use strict';

const path = require('path');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: false },
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e6
});

const PORT = Number(process.env.PORT) || 3000;
const MAX_PLAYERS = 10;
const MAX_SPECTATORS = 8;
const MAX_ROOM_MEMBERS = MAX_PLAYERS + MAX_SPECTATORS;
const PLAYER_COLLISION_RADIUS = .34;
const MAP_IDS = new Set(['alley','school','home','mall','sewer','museum','warehouse','mansion','hotel','backrooms','aquarium']);
const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/healthz', (_req, res) => res.status(200).json({ ok: true, rooms: rooms.size }));
app.get('/health', (_req, res) => res.status(200).json({ ok: true, rooms: rooms.size }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanName(value) {
  const name = String(value || 'プレイヤー').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 12);
  return name || 'プレイヤー';
}

function finite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function normalizeAngle(value, fallback = 0) {
  const angle = finite(value, fallback);
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function validStair(raw) {
  if(!raw||typeof raw!=='object'||raw.axis!=='x')return null;
  const startX=finite(raw.startX,NaN),endX=finite(raw.endX,NaN);
  const startZ=finite(raw.startZ,NaN),endZ=finite(raw.endZ,NaN);
  const width=finite(raw.width,NaN),startY=finite(raw.startY,0),endY=finite(raw.endY,NaN);
  if(![startX,endX,startZ,endZ,width,startY,endY].every(Number.isFinite))return null;
  if(Math.abs(startX)>52||Math.abs(endX)>52||Math.abs(startZ)>52||Math.abs(endZ)>52||
     Math.abs(endX-startX)<2||Math.abs(endZ-startZ)>.05||width<1||width>5||
     startY<0||endY<1||endY>4)return null;
  return {axis:'x',startX,endX,startZ,endZ,width,startY,endY};
}
function stairHeightAt(room,x,z) {
  let highest=0;
  for(const stair of room.stairs||[]) {
    if(Math.abs(z-stair.startZ)>stair.width/2)continue;
    const t=(x-stair.startX)/(stair.endX-stair.startX);
    if(t>=0&&t<=1)highest=Math.max(highest,stair.startY+(stair.endY-stair.startY)*t);
  }
  return highest;
}
function validCollider(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const minX=finite(raw.minX,NaN), maxX=finite(raw.maxX,NaN), minZ=finite(raw.minZ,NaN), maxZ=finite(raw.maxZ,NaN);
  const minY=finite(raw.minY,0), top=finite(raw.top,NaN);
  if (![minX,maxX,minZ,maxZ,minY,top].every(Number.isFinite)) return null;
  if (minX < -61 || maxX > 61 || minZ < -61 || maxZ > 61 || maxX <= minX || maxZ <= minZ || top <= minY || top > 8 || minY < -2) return null;
  const shape=raw.shape==='cylinder'?'cylinder':raw.shape==='obb'?'obb':'box';
  const centerX=shape==='cylinder'||shape==='obb'?finite(raw.centerX,(minX+maxX)/2):undefined;
  const centerZ=shape==='cylinder'||shape==='obb'?finite(raw.centerZ,(minZ+maxZ)/2):undefined;
  const radius=shape==='cylinder'?clamp(finite(raw.radius,Math.min(maxX-minX,maxZ-minZ)/2),.01,20):undefined;
  const halfWidth=shape==='obb'?finite(raw.halfWidth,(maxX-minX)/2):undefined;
  const halfDepth=shape==='obb'?finite(raw.halfDepth,(maxZ-minZ)/2):undefined;
  const rotationY=shape==='obb'?finite(raw.rotationY,0):undefined;
  if(shape==='obb'&&(!Number.isFinite(halfWidth)||!Number.isFinite(halfDepth)||halfWidth<=0||halfDepth<=0||halfWidth>30||halfDepth>30||Math.abs(rotationY)>Math.PI*8))return null;
  return {minX,maxX,minZ,maxZ,minY,top,platform:!!raw.platform,climbable:!!raw.climbable,name:String(raw.name||'object').slice(0,48),shape,centerX,centerZ,radius,halfWidth,halfDepth,rotationY};
}
function colliderLocalPoint(x,z,b) {
  const dx=x-b.centerX,dz=z-b.centerZ,c=Math.cos(b.rotationY||0),s=Math.sin(b.rotationY||0);
  return {x:dx*c-dz*s,z:dx*s+dz*c};
}
function insideRect(x,z,b,r=0) { return x >= b.minX-r && x <= b.maxX+r && z >= b.minZ-r && z <= b.maxZ+r; }
function insideCollider(x,z,b,r=0) {
  if(b.shape==='cylinder')return Math.hypot(x-b.centerX,z-b.centerZ)<=b.radius+r;
  if(b.shape==='obb'){const p=colliderLocalPoint(x,z,b);return Math.abs(p.x)<=b.halfWidth+r&&Math.abs(p.z)<=b.halfDepth+r;}
  return insideRect(x,z,b,r);
}
function colliderDistanceXZ(x,z,b) {
  if(b.shape==='cylinder')return Math.max(0,Math.hypot(x-b.centerX,z-b.centerZ)-b.radius);
  let px=x,pz=z,minX=b.minX,maxX=b.maxX,minZ=b.minZ,maxZ=b.maxZ;
  if(b.shape==='obb'){const p=colliderLocalPoint(x,z,b);px=p.x;pz=p.z;minX=-b.halfWidth;maxX=b.halfWidth;minZ=-b.halfDepth;maxZ=b.halfDepth;}
  const nx=clamp(px,minX,maxX),nz=clamp(pz,minZ,maxZ);
  return Math.hypot(px-nx,pz-nz);
}
function circleOverlapsRect(x,z,b,radius) {
  if(b.shape==='cylinder'){const dx=x-b.centerX,dz=z-b.centerZ,total=radius+b.radius;return dx*dx+dz*dz<total*total;}
  let px=x,pz=z,minX=b.minX,maxX=b.maxX,minZ=b.minZ,maxZ=b.maxZ;
  if(b.shape==='obb'){const p=colliderLocalPoint(x,z,b);px=p.x;pz=p.z;minX=-b.halfWidth;maxX=b.halfWidth;minZ=-b.halfDepth;maxZ=b.halfDepth;}
  const nx=clamp(px,minX,maxX),nz=clamp(pz,minZ,maxZ),dx=px-nx,dz=pz-nz;
  return dx*dx+dz*dz<radius*radius;
}
function scaleOf(p) { const size=p.bodySize==='small'?.7:p.bodySize==='large'?1.4:1; const teamScale=p.team==='hider'?.24:.60; return size*teamScale; }
function heightOf(p) { const pose=p.pose; const height=['crouch','squat'].includes(pose)?1.28:pose==='lie'?.62:['sit','crossSit'].includes(pose)?1.14:1.88; return height*scaleOf(p); }
function groundAt(room,x,z,feetY=0) {
  let y=0;
  for(const b of room.colliders||[]) {
    if(!b.platform||!insideCollider(x,z,b)||b.top>3.2)continue;
    if((b.minY??0)>=2.5&&feetY<b.minY-.12)continue;
    if(feetY<b.top-.18)continue;
    y=Math.max(y,b.top);
  }
  y=Math.max(y,stairHeightAt(room,x,z));
  return y;
}
function boxBlocks(box,x,z,feet,height,radius,permitBox) {
  if(permitBox===box)return false;
  if(box.platform&&feet>=box.top-.18)return false;
  if(!circleOverlapsRect(x,z,box,radius))return false;
  if(feet>=box.top-.12||feet+height<=box.minY+.02)return false;
  return true;
}
function segmentHitsBox(from,to,b) {
  if(b.shape==='cylinder') {
    let lo=0,hi=1;const dy=to.y-from.y;
    if(Math.abs(dy)<1e-8){if(from.y<b.minY||from.y>b.top)return false;}
    else {
      let a=(b.minY-from.y)/dy,c=(b.top-from.y)/dy;if(a>c)[a,c]=[c,a];
      lo=Math.max(lo,a);hi=Math.min(hi,c);if(lo>hi)return false;
    }
    const dx=to.x-from.x,dz=to.z-from.z,den=dx*dx+dz*dz;
    const t=den>1e-10?clamp(((b.centerX-from.x)*dx+(b.centerZ-from.z)*dz)/den,lo,hi):lo;
    const px=from.x+dx*t-b.centerX,pz=from.z+dz*t-b.centerZ;
    return px*px+pz*pz<=b.radius*b.radius;
  }
  let fromX=from.x,fromZ=from.z,toX=to.x,toZ=to.z,minX=b.minX,maxX=b.maxX,minZ=b.minZ,maxZ=b.maxZ;
  if(b.shape==='obb') {
    const p1=colliderLocalPoint(from.x,from.z,b),p2=colliderLocalPoint(to.x,to.z,b);
    fromX=p1.x;fromZ=p1.z;toX=p2.x;toZ=p2.z;
    minX=-b.halfWidth;maxX=b.halfWidth;minZ=-b.halfDepth;maxZ=b.halfDepth;
  }
  let lo=0,hi=1;
  for(const [o,d,mx,Mx] of [[fromX,toX-fromX,minX,maxX],[from.y,to.y-from.y,b.minY,b.top],[fromZ,toZ-fromZ,minZ,maxZ]]){
    if(Math.abs(d)<1e-8){if(o<mx||o>Mx)return false;continue;}
    let a=(mx-o)/d,c=(Mx-o)/d;if(a>c)[a,c]=[c,a];lo=Math.max(lo,a);hi=Math.min(hi,c);if(lo>hi)return false;
  }
  return hi>=0&&lo<=1;
}
function hasServerLineOfSight(room,seeker,target) {
  if(!room.collidersReady||!room.colliders?.length)return true;
  const from={x:seeker.position.x,y:seeker.position.y+1.05*scaleOf(seeker),z:seeker.position.z};
  const to={x:target.position.x,y:target.position.y+.95*scaleOf(target),z:target.position.z};
  for(const b of room.colliders){if(b.top<Math.min(from.y,to.y)-.1)continue;if(segmentHitsBox(from,to,b))return false;}
  return true;
}
function findClimbPermit(room,player,payload) {
  const x=finite(payload.x,player.position.x),z=finite(payload.z,player.position.z);
  const bodySizeScale=player.bodySize==='small'?.7:player.bodySize==='large'?1.4:1;
  const reach=3.05*bodySizeScale;
  if(Math.hypot(x-player.position.x,z-player.position.z)>1.85)return null;
  for(const b of room.colliders||[]){
    if(!b.climbable)continue;
    const d=colliderDistanceXZ(x,z,b);
    if(d<=1.65&&Date.now()-(player.lastJumpAt||0)<2300&&b.top>=player.position.y+.24&&b.top<=player.position.y+reach+1.45)
      return {box:b,expiresAt:Date.now()+2800};
  }
  for(const l of room.ladders||[]){
    if(Math.hypot(x-l.x,z-l.z)<=Math.min(2.45,l.radius+.25))
      return {ladder:l,expiresAt:Date.now()+3000};
  }
  return null;
}
function movementBlocked(room,player,from,to,pose) {
  const scale=scaleOf(player),radius=PLAYER_COLLISION_RADIUS*scale,height=heightOf({...player,pose}),dist=Math.hypot(to.x-from.x,to.z-from.z),steps=Math.max(1,Math.ceil(dist/.16));
  const permit=player.climbPermit&&player.climbPermit.expiresAt>=Date.now()?player.climbPermit:null;
  if(pose==='climb'&&permit){const top=permit.box?.top??permit.ladder?.top??3.2;if(to.y>top+.95||to.y<-.05)return true;if(permit.box&&!insideCollider(to.x,to.z,permit.box,1.15))return true;if(permit.ladder&&Math.hypot(to.x-permit.ladder.x,to.z-permit.ladder.z)>2.55)return true;}
  for(let i=1;i<=steps;i++){
    const t=i/steps,x=from.x+(to.x-from.x)*t,z=from.z+(to.z-from.z)*t;
    const feet=from.y+(to.y-from.y)*t;
    for(const b of room.colliders||[])if(boxBlocks(b,x,z,feet,height,radius,pose==='climb'&&permit?.box===b?b:null))return true;
  }
  const support=groundAt(room,to.x,to.z,to.y);if(pose!=='climb'&&to.y>support+1.8*scale)return true;
  return false;
}

function pickSpawnPosition(room, player, reserved = []) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const candidate = {
      x: (Math.random() - 0.5) * 90,
      y: 0,
      z: (Math.random() - 0.5) * 90
    };
    if (Math.hypot(candidate.x, candidate.z - 9) < 7.0) continue;
    // The aquarium's main tank is a sealed display; never place a player inside it.
    if (room.mapId === 'aquarium' && candidate.x > 19 && candidate.x < 43 && candidate.z > -40 && candidate.z < -15) continue;
    if (reserved.some(p => Math.hypot(candidate.x - p.x, candidate.z - p.z) < 4.2)) continue;
    if (movementBlocked(room, player, candidate, candidate, 'stand')) continue;
    return candidate;
  }
  return room.mapId === 'aquarium' ? { x: 0, y: 0, z: 20 } : { x: 0, y: 0, z: 22 };
}

function activePlayerCount(room) { return [...room.players.values()].filter(p => !p.spectator).length; }
function spectatorCount(room) { return [...room.players.values()].filter(p => p.spectator).length; }
function publicRoomList() {
  return [...rooms.values()]
    .filter(room => room.mode === 'public' && room.phase !== 'ended' && room.players.size < MAX_ROOM_MEMBERS && (room.phase !== 'lobby' || activePlayerCount(room) < MAX_PLAYERS))
    .map(room => ({
      code: room.code,
      host: room.players.get(room.hostId)?.name || 'ホスト',
      count: [...room.players.values()].filter(p => p.connected !== false && !p.spectator).length,
      spectators: [...room.players.values()].filter(p => p.connected !== false && p.spectator).length,
      reserved: [...room.players.values()].filter(p => p.connected === false).length,
      max: MAX_PLAYERS, maxSpectators: MAX_SPECTATORS, mapId: room.mapId, phase: room.phase,
      canJoin: room.phase === 'lobby' && activePlayerCount(room) < MAX_PLAYERS,
      canSpectate: room.phase === 'prep' || room.phase === 'search'
    }))
    .sort((a, b) => b.count - a.count);
}

function broadcastRoomList() {
  io.emit('rooms:list', publicRoomList());
}

function packPlayer(player) {
  return {
    id: player.id,
    name: player.name,
    connected: player.connected !== false,
    team: player.team,
    found: player.found,
    score: player.score || 0,
    position: { ...player.position },
    yaw: player.yaw,
    viewYaw: Number.isFinite(player.viewYaw) ? player.viewYaw : player.yaw,
    pose: player.pose,
    moving: player.moving,
    sprinting: player.sprinting,
    bodyType: player.bodyType,
    bodySize: player.bodySize,
    metalness: player.metalness,
    roughness: player.roughness,
    strokes: player.strokes,
    spectator: !!player.spectator
  };
}

function packRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    mode: room.mode,
    mapId: room.mapId,
    phase: room.phase,
    phaseEndsAt: room.phaseEndsAt,
    result: room.result,
    players: [...room.players.values()].map(packPlayer)
  };
}

function emitRoom(room) {
  io.to(room.code).emit('room:state', packRoom(room));
  broadcastRoomList();
}

function clearRoomTimer(room) {
  if (room.timer) clearTimeout(room.timer);
  if (room.hintTimer) clearInterval(room.hintTimer);
  room.timer = null;
  room.hintTimer = null;
}

function finishRound(room, winner) {
  clearRoomTimer(room);
  room.pendingScans?.clear();
  room.phase = 'ended';
  room.phaseEndsAt = 0;
  room.result = winner;
  emitRoom(room);
}

function beginSearch(room) {
  if (!rooms.has(room.code) || room.phase !== 'prep') return;
  room.phase = 'search';
  room.phaseEndsAt = Date.now() + 120000;
  emitRoom(room);
  room.timer = setTimeout(() => {
    if (room.phase === 'search') finishRound(room, 'hiders');
  }, 120000);
  // A short, occasional directional clue gives seekers a hint without revealing a player's exact location.
  room.hintTimer = setInterval(() => {
    if (room.phase !== 'search') return;
    const seekers = [...room.players.values()].filter(p => p.team === 'seeker');
    const hiders = [...room.players.values()].filter(p => !p.spectator && p.team === 'hider' && !p.found);
    if (!seekers.length || !hiders.length) return;
    const target = hiders[Math.floor(Math.random() * hiders.length)];
    for (const seeker of seekers) {
      const dx = target.position.x - seeker.position.x;
      const dz = target.position.z - seeker.position.z;
      const angle = Math.atan2(dx, -dz);
      let relative = angle - (Number.isFinite(seeker.viewYaw) ? seeker.viewYaw : seeker.yaw);
      while (relative > Math.PI) relative -= Math.PI * 2;
      while (relative < -Math.PI) relative += Math.PI * 2;
      const direction = Math.abs(relative) < Math.PI / 4 ? '前' : Math.abs(relative) > Math.PI * 3 / 4 ? '後ろ' : relative > 0 ? '右' : '左';
      io.to(seeker.id).emit('hider:whistle', { direction });
    }
  }, 30000);
}

function addPlayerToRoom(socket, room, payload = {}) {
  const allowedBodyTypes = new Set(['standard', 'plump', 'cube']);
  const allowedBodySizes = new Set(['small', 'normal', 'large']);
  const player = {
    id: socket.id,
    name: cleanName(payload.name),
    team: payload.spectator ? 'spectator' : null,
    spectator: !!payload.spectator,
    found: false,
    score: 0,
    position: { x: (Math.random() - 0.5) * 4, y: 0, z: (Math.random() - 0.5) * 4 },
    yaw: Math.random() * Math.PI * 2,
    viewYaw: 0,
    pose: 'stand',
    moving: false,
    sprinting: false,
    bodyType: allowedBodyTypes.has(payload.bodyType) ? payload.bodyType : 'standard',
    bodySize: allowedBodySizes.has(payload.bodySize) ? payload.bodySize : 'normal',
    metalness: 0,
    roughness: .88,
    strokes: [],
    connected: true,
    reconnectToken: crypto.randomBytes(24).toString('hex'),
    disconnectTimer: null,
    lastMoveAt: Date.now(),
    lastJumpAt: 0,
    lastWhistleAt: 0
  };
  player.viewYaw = player.yaw;
  room.players.set(socket.id, player);
  socket.join(room.code);
  if (player.spectator) socket.join(`${room.code}:spectators`);
  socket.data.roomCode = room.code;
  return player;
}

function purgePlayerEphemera(room, playerId) {
  room.pendingScans?.delete(playerId);
  if (room.pendingScans) {
    for (const [seekerId, scan] of room.pendingScans) {
      if (scan.targetId === playerId) room.pendingScans.delete(seekerId);
    }
  }
  room.lastScan?.delete(playerId);
  room.lastPaint?.delete(playerId);
  room.lastChat?.delete(playerId);
  if (room.lastExposure) {
    for (const key of room.lastExposure.keys()) {
      if (key.startsWith(`${playerId}:`) || key.endsWith(`:${playerId}`)) room.lastExposure.delete(key);
    }
  }
}

function removePlayerFromRoom(room, playerId) {
  const player = room.players.get(playerId);
  if (!player) return;
  if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
  room.players.delete(playerId);
  purgePlayerEphemera(room, playerId);
  if (room.players.size === 0) {
    clearRoomTimer(room);
    rooms.delete(room.code);
    broadcastRoomList();
    return;
  }

  if (room.hostId === playerId) {
    const nextHost = [...room.players.entries()].find(([, p]) => p.connected !== false && !p.spectator)?.[0]
      || [...room.players.entries()].find(([, p]) => p.connected !== false)?.[0]
      || room.players.keys().next().value;
    room.hostId = nextHost;
    io.to(room.code).emit('system:message', 'ホストが退出したため、新しいホストに引き継ぎました。');
  }

  if (room.phase === 'prep' || room.phase === 'search') {
    const seekers = [...room.players.values()].filter(p => !p.spectator && p.team === 'seeker' && p.connected !== false);
    const hiders = [...room.players.values()].filter(p => !p.spectator && p.team === 'hider' && !p.found);
    if (seekers.length === 0) finishRound(room, 'hiders');
    else if (hiders.length === 0) finishRound(room, 'seekers');
    else emitRoom(room);
  } else {
    emitRoom(room);
  }
}

function leaveCurrentRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.leave(code);
  socket.leave(`${code}:spectators`);
  socket.data.roomCode = null;
  if (!room) return;
  removePlayerFromRoom(room, socket.id);
}

function suspendCurrentRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.data.roomCode = null;
  const player = room?.players.get(socket.id);
  if (!room || !player) return;
  player.connected = false;
  room.pendingScans?.delete(socket.id);
  player.moving = false;
  player.sprinting = false;
  player.lastMoveAt = Date.now();
  player.disconnectedAt = Date.now();
  player.disconnectTimer = setTimeout(() => {
    const stillThere = room.players.get(socket.id);
    if (stillThere && stillThere.reconnectToken === player.reconnectToken && stillThere.connected === false) {
      removePlayerFromRoom(room, socket.id);
      io.to(code).emit('system:message', `${player.name} の復帰待ち時間が終了しました。`);
    }
  }, 45000);

  if (room.hostId === socket.id) {
    const nextHost = [...room.players.entries()].find(([id, p]) => id !== socket.id && p.connected !== false && !p.spectator)?.[0]
      || [...room.players.entries()].find(([id, p]) => id !== socket.id && p.connected !== false)?.[0];
    if (nextHost) room.hostId = nextHost;
  }
  io.to(code).emit('system:message', `${player.name} の通信復帰を45秒間待っています。`);
  emitRoom(room);
}

function isInSeekerArc(seeker, target, minDot = 0.28) {
  const dx = target.position.x - seeker.position.x;
  const dz = target.position.z - seeker.position.z;
  const length = Math.hypot(dx, dz);
  if (length < 0.001) return true;
  const facing = normalizeAngle(seeker.viewYaw, seeker.yaw || 0);
  const forwardX = Math.sin(facing);
  const forwardZ = -Math.cos(facing);
  return (dx * forwardX + dz * forwardZ) / length >= minDot;
}

io.on('connection', socket => {
  socket.emit('rooms:list', publicRoomList());

  socket.on('rooms:request', () => socket.emit('rooms:list', publicRoomList()));

  socket.on('room:create', (payload = {}, ack = () => {}) => {
    if (socket.data.roomCode) leaveCurrentRoom(socket);
    const code = makeCode();
    const room = {
      code,
      hostId: socket.id,
      mode: payload.mode === 'public' ? 'public' : 'private',
      mapId: MAP_IDS.has(String(payload.mapId || '')) ? String(payload.mapId) : 'school',
      phase: 'lobby',
      phaseEndsAt: 0,
      result: null,
      players: new Map(),
      colliders: [], ladders: [], stairs: [], collidersReady: false,
      timer: null,
      lastChat: new Map(),
      lastPaint: new Map(),
      lastScan: new Map(),
      pendingScans: new Map(),
      lastExposure: new Map()
    };
    rooms.set(code, room);
    const player = addPlayerToRoom(socket, room, payload);
    emitRoom(room);
    ack({ ok: true, room: packRoom(room), resumeToken: player.reconnectToken });
  });

  socket.on('room:join', (payload = {}, ack = () => {}) => {
    const code = String(payload.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: 'ルームが見つかりません。コードを確認してください。' });
    const wantsSpectator = !!payload.spectator;
    if (room.phase !== 'lobby' && !wantsSpectator) return ack({ ok: false, error: 'ゲーム中のルームには観戦として参加してください。' });
    if (wantsSpectator && spectatorCount(room) >= MAX_SPECTATORS) return ack({ ok: false, error: '観戦枠が満員です。' });
    if (!wantsSpectator && activePlayerCount(room) >= MAX_PLAYERS) return ack({ ok: false, error: 'プレイヤー枠が満員です。' });
    if (room.players.size >= MAX_ROOM_MEMBERS) return ack({ ok: false, error: 'このルームは満員です。' });
    if (socket.data.roomCode) leaveCurrentRoom(socket);
    const player = addPlayerToRoom(socket, room, { ...payload, spectator: wantsSpectator });
    emitRoom(room);
    ack({ ok: true, room: packRoom(room), resumeToken: player.reconnectToken });
  });

  socket.on('room:resume', (payload = {}, ack = () => {}) => {
    const code = String(payload.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    const token = String(payload.token || '').slice(0, 128);
    const room = rooms.get(code);
    if (!room || !token) return ack({ ok: false, error: '復帰できるルームが見つかりません。' });
    const match = [...room.players.entries()].find(([, p]) => p.reconnectToken === token && p.connected === false);
    if (!match) return ack({ ok: false, error: '復帰期限が切れたか、別の接続で使用されています。' });
    const [oldId, player] = match;
    purgePlayerEphemera(room, oldId);
    if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
    room.players.delete(oldId);
    player.id = socket.id;
    player.connected = true;
    player.disconnectedAt = null;
    player.disconnectTimer = null;
    player.lastMoveAt = Date.now();
    player.moving = false;
    player.sprinting = false;
    room.players.set(socket.id, player);
    if (room.hostId === oldId) room.hostId = socket.id;
    socket.join(room.code);
    if (player.spectator) socket.join(`${room.code}:spectators`);
    socket.data.roomCode = room.code;
    emitRoom(room);
    ack({ ok: true, room: packRoom(room), resumeToken: player.reconnectToken });
  });

  socket.on('room:leave', () => leaveCurrentRoom(socket));

  socket.on('game:start', (ack = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return ack({ ok: false, error: 'ルームに参加していません。' });
    if (room.hostId !== socket.id) return ack({ ok: false, error: 'ゲーム開始はホストのみできます。' });
    if (room.phase !== 'lobby') return ack({ ok: false, error: '現在ゲームを開始できません。' });
    const activePlayers = [...room.players.values()].filter(player => !player.spectator);
    if (activePlayers.length < 2) return ack({ ok: false, error: 'プレイヤー2人以上が必要です（観戦者は含みません）。' });
    if (activePlayers.some(player => player.connected === false)) return ack({ ok: false, error: '通信復帰待ちのプレイヤーがいます。復帰または退出を待ってください。' });
    if (!room.collidersReady) return ack({ ok: false, error: 'ステージの当たり判定を準備中です。もう一度開始してください。' });

    clearRoomTimer(room);
    room.pendingScans.clear();
    room.result = null;
    const players = [...room.players.values()];
    const playingPlayers = players.filter(player => !player.spectator);
    const seekerIndex = Math.floor(Math.random() * playingPlayers.length);
    const reservedSpawns = [{ x: 0, z: 9 }];
    playingPlayers.forEach((player, index) => {
      player.team = index === seekerIndex ? 'seeker' : 'hider';
      player.found = false; player.score = 0; player.strokes = [];
      player.pose = 'stand'; player.moving = false; player.sprinting = false; player.climbPermit = null;
      if (index === seekerIndex) {
        player.position = { x: 0, y: 0, z: 9 };
      } else {
        player.position = pickSpawnPosition(room, player, reservedSpawns);
        reservedSpawns.push(player.position);
      }
      player.yaw = Math.random() * Math.PI * 2; player.viewYaw = player.yaw;
    });
    for (const p of players.filter(player => player.spectator)) { p.team='spectator'; p.found=false; p.moving=false; p.sprinting=false; }
    room.phase = 'prep';
    room.phaseEndsAt = Date.now() + 25000;
    emitRoom(room);
    room.timer = setTimeout(() => beginSearch(room), 25000);
    ack({ ok: true });
  });

  socket.on('game:restart', (ack = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return ack({ ok: false, error: 'ルームに参加していません。' });
    if (room.hostId !== socket.id) return ack({ ok: false, error: '再戦できるのはホストのみです。' });
    if (room.phase !== 'ended') return ack({ ok: false, error: 'ラウンド終了後に再戦できます。' });
    clearRoomTimer(room);
    room.pendingScans.clear();
    room.phase = 'lobby';
    room.phaseEndsAt = 0;
    room.result = null;
    for (const player of room.players.values()) {
      player.team = player.spectator ? 'spectator' : null;
      player.found = false;
      player.score = 0;
      player.position = { x: (Math.random() - 0.5) * 4, y: 0, z: (Math.random() - 0.5) * 4 };
      player.pose = 'stand';
      player.moving = false;
      player.sprinting = false;
      player.lastWhistleAt = 0;
      player.strokes = [];
    }
    emitRoom(room);
    ack({ ok: true });
  });

  socket.on('map:colliders', (payload = {}, ack = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return ack({ ok:false, error:'ステージ情報を登録できるのはホストだけです。' });
    if (String(payload.mapId || '') !== room.mapId) return ack({ ok:false, error:'ステージ情報が一致しません。' });
    if (!Array.isArray(payload.boxes) || payload.boxes.length > 2600) return ack({ ok:false, error:'当たり判定データが不正です。' });
    const boxes = payload.boxes.map(validCollider).filter(Boolean);
    if (boxes.length < 4) return ack({ ok:false, error:'当たり判定データが不足しています。' });
    const ladders = Array.isArray(payload.ladders) ? payload.ladders.slice(0,60).map(raw=>({x:clamp(finite(raw?.x),-47,47),z:clamp(finite(raw?.z),-47,47),top:clamp(finite(raw?.top,2.5),.5,6),radius:clamp(finite(raw?.radius,1.7),.5,3)})) : [];
    const stairs = Array.isArray(payload.stairs) ? payload.stairs.slice(0,16).map(validStair).filter(Boolean) : [];
    room.colliders=boxes; room.ladders=ladders; room.stairs=stairs; room.collidersReady=true;
    io.to(room.code).emit('map:colliders-ready',{code:room.code,mapId:room.mapId,count:boxes.length});
    ack({ok:true,count:boxes.length});
  });

  socket.on('player:climb-start', (payload = {}, ack = () => {}) => {
    const room=rooms.get(socket.data.roomCode), player=room?.players.get(socket.id);
    if(!room||!player||player.spectator||!['prep','search'].includes(room.phase))return ack({ok:false});
    const permit=findClimbPermit(room,player,payload);
    if(!permit)return ack({ok:false,error:'登れる場所に届いていません。'});
    player.climbPermit=permit; ack({ok:true});
  });

  socket.on('player:move', (payload = {}) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || player.spectator) return;
    if (room.phase === 'search' && player.team === 'hider' && player.found) return;
    if (room.phase === 'prep' && player.team === 'seeker') return;
    if (room.phase === 'ended') return;
    const x = clamp(finite(payload.x, player.position.x), -51, 51);
    const y = clamp(finite(payload.y, player.position.y), 0, 4.5);
    const z = clamp(finite(payload.z, player.position.z), -51, 51);
    const now = Date.now();
    const elapsed = clamp((now - (player.lastMoveAt || now)) / 1000, 0.04, 0.4);
    const dx = x - player.position.x;
    const dy = y - player.position.y;
    const dz = z - player.position.z;
    const horizontalDistance = Math.hypot(dx, dz);
    const allowedPoses = new Set(['stand','crouch','lie','sit','crossSit','tpose','squat','scan','climb']);
    const nextPose = allowedPoses.has(payload.pose) ? payload.pose : player.pose;
    const maxHorizontal = nextPose === 'climb' && player.climbPermit?.ladder ? 2.5 : 7.2 * elapsed + 0.45;
    const maxVertical = 9.0 * elapsed + 0.48;
    const nextYaw = normalizeAngle(payload.yaw, player.yaw);
    const nextViewYaw = normalizeAngle(payload.viewYaw, player.viewYaw ?? player.yaw);
    const pendingScan = room.pendingScans.get(socket.id);
    const viewTurn = Math.abs(normalizeAngle(nextViewYaw - (player.viewYaw ?? player.yaw)));
    const scanMoved = pendingScan && (horizontalDistance > 0.12 || Math.abs(dy) > 0.12 || viewTurn > 0.12);
    const climbPermitInvalid = nextPose === 'climb' && (!player.climbPermit || player.climbPermit.expiresAt < now);
    const blockedByWorld = room.collidersReady && movementBlocked(room, player, { ...player.position }, { x, y, z }, nextPose);
    if (horizontalDistance > maxHorizontal || Math.abs(dy) > maxVertical || scanMoved || climbPermitInvalid || blockedByWorld) {
      if(now-(player.lastCorrectionAt||0)>180){
        socket.emit('player:position-corrected',{position:{...player.position},yaw:player.yaw,viewYaw:player.viewYaw,blocked:!!blockedByWorld});
        player.lastCorrectionAt=now;
      }
      player.lastMoveAt=now;
      return;
    }
    player.lastMoveAt = now;
    if (dy > 0.07 && player.pose !== 'climb') player.lastJumpAt = now;
    player.position = { x, y, z };
    player.yaw = nextYaw;
    player.viewYaw = nextViewYaw;
    player.moving = !!payload.moving;
    player.sprinting = player.moving && !!payload.sprinting;
    player.pose = nextPose;
    if (player.pose !== 'climb') player.climbPermit = null;
    socket.to(room.code).emit('player:moved', {
      id: player.id,
      position: player.position,
      yaw: player.yaw,
      viewYaw: player.viewYaw,
      pose: player.pose,
      moving: player.moving,
      sprinting: player.sprinting
    });
  });

  socket.on('player:spectate', (ack = () => {}) => {
    const room=rooms.get(socket.data.roomCode), player=room?.players.get(socket.id);
    if(!room||!player||room.phase!=='search'||!player.found||player.spectator)return ack({ok:false,error:'発見されたプレイヤーだけ観戦に切り替えられます。'});
    player.spectator=true; player.team='spectator'; player.moving=false; player.sprinting=false; player.climbPermit=null;
    room.pendingScans.delete(socket.id); socket.join(`${room.code}:spectators`);
    if(room.hostId===socket.id){const next=[...room.players.entries()].find(([id,p])=>id!==socket.id&&!p.spectator&&p.connected!==false)?.[0];if(next)room.hostId=next;}
    emitRoom(room); ack({ok:true});
  });

  socket.on('player:paint', (payload = {}) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || player.spectator) return;
    if (room.phase !== 'lobby' && !(room.phase === 'prep' && player.team === 'hider')) return;
    const now = Date.now();
    const last = room.lastPaint.get(socket.id) || 0;
    if (now - last < 6) return;
    room.lastPaint.set(socket.id, now);
    const part = String(payload.part || '').slice(0, 24);
    const u = clamp(finite(payload.u), 0, 1);
    const v = clamp(finite(payload.v), 0, 1);
    const color = /^#[0-9a-fA-F]{6}$/.test(payload.color) ? payload.color : '#ffffff';
    const size = clamp(finite(payload.size, 0.04), 0.004, 0.18);
    const fromU = clamp(finite(payload.fromU, u), 0, 1);
    const fromV = clamp(finite(payload.fromV, v), 0, 1);
    const strokeId = String(payload.strokeId || `legacy_${now}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    if (!/^[a-z0-9_-]+$/i.test(part)) return;
    const stroke = { part, u, v, fromU, fromV, color, size, strokeId };
    player.strokes.push(stroke);
    if (player.strokes.length > 900) player.strokes.splice(0, player.strokes.length - 900);
    socket.to(room.code).emit('player:painted', { id: player.id, stroke });
  });

  socket.on('player:material', (payload = {}) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || player.spectator) return;
    if (room.phase !== 'lobby' && !(room.phase === 'prep' && player.team === 'hider')) return;
    player.metalness = clamp(finite(payload.metalness, player.metalness), 0, 1);
    player.roughness = clamp(finite(payload.roughness, player.roughness), 0, 1);
    io.to(room.code).emit('player:material-changed', {
      id: player.id,
      metalness: player.metalness,
      roughness: player.roughness
    });
  });

  socket.on('player:paint-undo', (ack = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || player.spectator) return ack({ ok: false, error: 'ルームに参加していません。' });
    if (room.phase !== 'lobby' && !(room.phase === 'prep' && player.team === 'hider')) {
      return ack({ ok: false, error: '今はペイントを戻せません。' });
    }
    const latest = player.strokes[player.strokes.length - 1];
    if (!latest) return ack({ ok: false, error: '戻せるペイントがありません。' });
    const strokeId = latest.strokeId;
    if (strokeId) {
      player.strokes = player.strokes.filter(stroke => stroke.strokeId !== strokeId);
    } else {
      player.strokes.pop();
    }
    io.to(room.code).emit('player:paint-undone', { id: player.id, strokeId: strokeId || null, legacyLast: !strokeId });
    ack({ ok: true });
  });

  socket.on('player:whistle', (payload = {}, ack = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const hider = room?.players.get(socket.id);
    if (!room || !hider || room.phase !== 'search' || hider.team !== 'hider' || hider.found || hider.spectator || hider.connected === false) {
      return ack({ ok: false, error: '口笛は探索中の隠れ側だけ使えます。' });
    }
    const now = Date.now();
    const cooldownMs = 8000;
    const remaining = cooldownMs - (now - (hider.lastWhistleAt || 0));
    if (remaining > 0) return ack({ ok: false, remainingMs: remaining, cooldownMs, error: `口笛はあと${Math.ceil(remaining / 1000)}秒で使えます。` });
    hider.lastWhistleAt = now;
    let heardBy = 0;
    const hearingRadius = 22;
    const seekers = [...room.players.values()].filter(p => !p.spectator && p.team === 'seeker' && p.connected !== false);
    for (const seeker of seekers) {
      const dx = hider.position.x - seeker.position.x;
      const dz = hider.position.z - seeker.position.z;
      const distance = Math.hypot(dx, dz);
      if (distance > hearingRadius) continue;
      const angle = Math.atan2(dx, -dz);
      let relative = angle - (Number.isFinite(seeker.viewYaw) ? seeker.viewYaw : seeker.yaw);
      while (relative > Math.PI) relative -= Math.PI * 2;
      while (relative < -Math.PI) relative += Math.PI * 2;
      const direction = Math.abs(relative) < Math.PI / 4 ? '前' : Math.abs(relative) > Math.PI * 3 / 4 ? '後ろ' : relative > 0 ? '右' : '左';
      const distanceBand = distance < 6 ? '近い' : distance < 13 ? '中距離' : '遠い';
      io.to(seeker.id).emit('hider:whistle', { direction, distance: distanceBand, manual: true });
      heardBy++;
    }
    ack({ ok: true, heardBy, cooldownMs });
  });

  socket.on('player:exposure', (payload = {}) => {
    const room = rooms.get(socket.data.roomCode);
    const seeker = room?.players.get(socket.id);
    const target = room?.players.get(String(payload.targetId || ''));
    if (!room || !seeker || !target || room.phase !== 'search') return;
    if (seeker.team !== 'seeker' || target.team !== 'hider' || target.found) return;
    const dx = target.position.x - seeker.position.x;
    const dy = target.position.y - seeker.position.y;
    const dz = target.position.z - seeker.position.z;
    if (target.connected === false || Math.sqrt(dx*dx + dy*dy + dz*dz) > 15) return;
    if (!isInSeekerArc(seeker, target, 0.24) || !hasServerLineOfSight(room,seeker,target)) return;
    const key = `${seeker.id}:${target.id}`;
    const now = Date.now();
    const last = room.lastExposure.get(key) || 0;
    if (now - last < 900) return;
    room.lastExposure.set(key, now);
    target.score = (target.score || 0) + 1;
    io.to(room.code).emit('player:score', { id: target.id, score: target.score });
  });

  socket.on('player:scan-start', (payload = {}, ack = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const seeker = room?.players.get(socket.id);
    const target = room?.players.get(String(payload.targetId || ''));
    if (!room || !seeker || !target || room.phase !== 'search') return ack({ ok: false, error: '今はスキャンできません。' });
    if (seeker.team !== 'seeker' || target.team !== 'hider' || target.found || target.connected === false) return ack({ ok: false, error: '対象のプレイヤーがいません。' });
    const dx = target.position.x - seeker.position.x;
    const dy = target.position.y - seeker.position.y;
    const dz = target.position.z - seeker.position.z;
    if (Math.sqrt(dx*dx + dy*dy + dz*dz) > 6.2) return ack({ ok: false, error: 'もう少し近づいてください。' });
    if (!isInSeekerArc(seeker, target, 0.24)) return ack({ ok: false, error: '対象に正面を向けてください。' });
    if (!hasServerLineOfSight(room,seeker,target)) return ack({ok:false,error:'家具や壁に遮られています。'});
    const now = Date.now();
    const lastScan = room.lastScan.get(socket.id) || 0;
    if (now - lastScan < 1250) return ack({ ok: false, error: 'スキャンの再使用まで少し待ってください。' });
    room.lastScan.set(socket.id, now);
    room.pendingScans.set(socket.id, { targetId: target.id, startedAt: now, position: { ...seeker.position }, viewYaw: seeker.viewYaw ?? seeker.yaw });
    ack({ ok: true });
  });

  socket.on('player:scan-cancel', () => {
    const room = rooms.get(socket.data.roomCode);
    if (room) room.pendingScans.delete(socket.id);
  });

  socket.on('player:found', (payload = {}, ack = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const seeker = room?.players.get(socket.id);
    const target = room?.players.get(String(payload.targetId || ''));
    if (!room || !seeker || !target) return ack({ ok: false, error: '対象のプレイヤーがいません。' });
    if (room.phase !== 'search' || seeker.team !== 'seeker') return ack({ ok: false, error: '今は見つけられません。' });
    if (target.team !== 'hider' || target.found || target.connected === false) return ack({ ok: false, error: 'そのプレイヤーは対象外です。' });
    const scan = room.pendingScans.get(socket.id);
    const age = scan ? Date.now() - scan.startedAt : 0;
    if (!scan || scan.targetId !== target.id || age < 430 || age > 2200) {
      if (scan) room.pendingScans.delete(socket.id);
      return ack({ ok: false, error: 'スキャンを最初からやり直してください。' });
    }
    const scanDrift = Math.hypot(seeker.position.x - scan.position.x, seeker.position.z - scan.position.z);
    const scanTurn = Math.abs(normalizeAngle((seeker.viewYaw ?? seeker.yaw) - scan.viewYaw));
    if (scanDrift > 0.12 || Math.abs(seeker.position.y - scan.position.y) > 0.12 || scanTurn > 0.12) {
      room.pendingScans.delete(socket.id);
      return ack({ ok: false, error: 'スキャン中に動いたため、もう一度試してください。' });
    }
    const dx = seeker.position.x - target.position.x;
    const dy = seeker.position.y - target.position.y;
    const dz = seeker.position.z - target.position.z;
    if (Math.sqrt(dx * dx + dy * dy + dz * dz) > 6.2) {
      room.pendingScans.delete(socket.id);
      return ack({ ok: false, error: '対象が離れました。' });
    }
    if (!isInSeekerArc(seeker, target, 0.24) || !hasServerLineOfSight(room,seeker,target)) {
      room.pendingScans.delete(socket.id);
      return ack({ ok: false, error: '対象を正面から確認できませんでした。' });
    }
    room.pendingScans.delete(socket.id);
    target.found = true;
    io.to(room.code).emit('player:was-found', { id: target.id, by: seeker.id, name: target.name });
    const remaining = [...room.players.values()].filter(p => !p.spectator && p.team === 'hider' && !p.found).length;
    if (remaining === 0) finishRound(room, 'seekers');
    else emitRoom(room);
    ack({ ok: true });
  });

  socket.on('chat:send', (payload = {}) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player) return;
    const now = Date.now();
    const last = room.lastChat.get(socket.id) || 0;
    if (now - last < 900) return;
    room.lastChat.set(socket.id, now);
    const message = String(payload.message || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 120);
    if (!message) return;
    const chatRoom = player.spectator && room.phase !== 'lobby' ? `${room.code}:spectators` : room.code;
    io.to(chatRoom).emit('chat:message', { name:player.name, message, time:now, spectator:!!player.spectator });
  });

  socket.on('disconnect', () => suspendCurrentRoom(socket));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Chameleon Hide server listening on ${PORT}`);
});
