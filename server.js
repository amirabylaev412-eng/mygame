/* Bears War: game server without any libraries. Serves the game and passes players' positions to each other. */
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000,MAX_PLAYERS=10,MAX_MESSAGE=4096;
const page=fs.readFileSync(path.join(__dirname,'index.html'));
const rooms=new Map();

const server=http.createServer((req,res)=>{
  const url=req.url.split('?')[0];
  if(url!=='/'&&url!=='/index.html'){res.writeHead(404);return res.end('Not found')}
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'});res.end(page);
});

function frame(opcode,data){
  const n=data.length,head=n<126?Buffer.from([128|opcode,n]):n<65536?Buffer.from([128|opcode,126,n>>8,n&255]):null;
  if(head)return Buffer.concat([head,data]);
  const big=Buffer.alloc(10);big[0]=128|opcode;big[1]=127;big.writeUInt32BE(n,6);return Buffer.concat([big,data]);
}
const send=(c,msg)=>{if(!c.socket.destroyed&&c.socket.writableLength<262144)c.socket.write(frame(1,Buffer.from(JSON.stringify(msg))))};
const others=(c,msg)=>{for(const o of rooms.get(c.room)||[])if(o!==c)send(o,msg)};

function leave(c){
  const set=rooms.get(c.room);if(!set||!set.delete(c))return;
  if(!set.size)rooms.delete(c.room);else others(c,{left:c.id});
  c.socket.destroy();
}
function onText(c,text){
  let m;try{m=JSON.parse(text)}catch(_){return}
  if(!m||typeof m!=='object'||!('bw' in m))return;
  c.p=m.bw&&typeof m.bw==='object'?{bw:m.bw}:{};c.at=Date.now();
  others(c,{peer:c.id,p:c.p});
}
function onData(c,chunk){
  c.buf=Buffer.concat([c.buf,chunk]);c.alive=Date.now();
  while(c.buf.length>=2){
    const opcode=c.buf[0]&15,masked=c.buf[1]&128;let len=c.buf[1]&127,at=2;
    if(!masked||len===127||!(c.buf[0]&128))return leave(c);
    if(len===126){if(c.buf.length<4)return;len=c.buf.readUInt16BE(2);at=4}
    if(len>MAX_MESSAGE)return leave(c);
    if(c.buf.length<at+4+len)return;
    const mask=c.buf.subarray(at,at+4),data=Buffer.from(c.buf.subarray(at+4,at+4+len));
    for(let i=0;i<len;i++)data[i]^=mask[i&3];
    c.buf=c.buf.subarray(at+4+len);
    if(opcode===8)return leave(c);
    if(opcode===9)c.socket.write(frame(10,data));
    else if(opcode===1)onText(c,data.toString('utf8'));
  }
}

server.on('upgrade',(req,socket)=>{
  const url=new URL(req.url,'http://x'),key=req.headers['sec-websocket-key'];
  if(url.pathname!=='/ws'||!key)return socket.destroy();
  const room=(url.searchParams.get('room')||'main').slice(0,24),set=rooms.get(room)||new Set();
  if(set.size>=MAX_PLAYERS)return socket.destroy();
  const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
  socket.setNoDelay(true);
  const c={id:crypto.randomBytes(8).toString('hex'),socket,room,p:{},at:0,alive:Date.now(),buf:Buffer.alloc(0)};
  rooms.set(room,set);
  send(c,{you:c.id});for(const o of set){send(c,{peer:o.id,p:o.p});send(o,{peer:c.id,p:{}})}
  set.add(c);
  socket.on('data',d=>onData(c,d));socket.on('close',()=>leave(c));socket.on('error',()=>leave(c));
});

/* drop silent connections and take players who stopped sending out of the fight */
setInterval(()=>{const now=Date.now();
  for(const set of rooms.values())for(const c of set){
    if(now-c.alive>60000){leave(c);continue}
    if(c.p.bw&&now-c.at>5000){c.p={};others(c,{peer:c.id,p:{}})}
    c.socket.write(frame(9,Buffer.alloc(0)));
  }
},5000).unref();

server.listen(PORT,'0.0.0.0',()=>console.log('Bears War: http://localhost:'+PORT));
