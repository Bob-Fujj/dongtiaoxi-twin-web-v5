import type { CustomLayerInterface, Map as GLMap } from 'maplibre-gl';
import type { InjectionKey, ShallowRef } from 'vue';
import type { InundationHourlyStat } from './types';
import { DEPTH_BINS } from './mapRegistry';

export type InundationMode = 'all' | 'hourly' | 'hmax';
export interface DepthDisplay {
  taskId: string;
  available: boolean;
  mode: InundationMode;
  stat?: InundationHourlyStat;
}
export const depthDisplayKey: InjectionKey<ShallowRef<DepthDisplay | null>> = Symbol('depthDisplay');
const base = `${import.meta.env.BASE_URL}api/v4/model/depth/`;
const originX = (119.77 + 180) / 360;
const mercY = (lat: number) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
const originY = mercY(30.87);
const bins = DEPTH_BINS.map(({color}) => parseInt(color.slice(1),16));

async function readGrid() {
  const res = await fetch(base + 'grid/b447c1a2e7e159c6');
  if (!res.ok) throw Error('无三角网底座');
  const raw = await res.arrayBuffer();
  const [v,n] = new Uint32Array(raw,0,2);
  if (raw.byteLength !== 8+4*v+12*n || n !== 322176) throw Error('底座尺寸不匹配');
  const xy = new Uint16Array(raw,8,v*2);
  const points = new Float32Array(xy.length);
  for (let i=0; i<xy.length; i+=2) {
    points[i] = xy[i] / 65535 * .36 / 360;
    points[i+1] = mercY(30.24 + xy[i+1] / 65535 * .63) - originY;
  }
  return {points, triangles:new Uint32Array(raw,8+4*v)};
}
let grid: ReturnType<typeof readGrid> | undefined;
function sharedGrid() {
  return grid ??= readGrid().catch(e => {grid = undefined; throw e});
}

async function getDepth(key:string, signal:AbortSignal) {
  for (;;) {
    const res = await fetch(base + key, { signal });
    if (res.status === 202) {
      await new Promise(resolve => setTimeout(resolve, 450));
      continue;
    }
    if (!res.ok) throw Error('无原始水深');
    const raw = await res.arrayBuffer();
    const n = (raw.byteLength-72)/6;
    if (!Number.isInteger(n) || n<0 || n>322176) throw Error('水深包不完整');
    const view = new DataView(raw);
    const groups = [0,36].map(i => ({ count:view.getUint32(i,true), area:view.getFloat64(i+4,true),
      peak:view.getFloat64(i+12,true), nh:view.getFloat64(i+20,true), bh:view.getFloat64(i+28,true) }));
    if (groups[0].count+groups[1].count !== n) throw Error('水深单元数不一致');
    return {groups,ids:new Uint32Array(raw,72,n),cm:new Uint16Array(raw,72+4*n,n)};
  }
}
type Packet = Awaited<ReturnType<typeof getDepth>>;
const frames = new Map<string, Packet>();

/** One layer per map. Only the geometry and bounded immutable frame cache are shared. */
export function createDepthLayer() {
  let program:WebGLProgram | null=null, buffer:WebGLBuffer | null=null;
  let vertices = new Float32Array(0), dirty=false;
  const inFlight = new Map<string,{controller:AbortController,promise:Promise<Packet>}>();
  function load(key:string) {
    const hit = frames.get(key);
    if (hit) return Promise.resolve(hit);
    const pending = inFlight.get(key);
    if (pending) return pending.promise;
    const controller = new AbortController();
    const promise = getDepth(key,controller.signal).then(frame => {
      if (!controller.signal.aborted) {
        frames.set(key,frame);
        if (frames.size>8) frames.delete(frames.keys().next().value!);
      }
      return frame;
    }).finally(()=>{if(inFlight.get(key)?.controller===controller) inFlight.delete(key)});
    inFlight.set(key,{controller,promise});
    return promise;
  }
  function cancelExcept(keys:string[] = []) {
    for(const [key, req] of inFlight) if(!keys.includes(key)) {
      req.controller.abort();inFlight.delete(key);
    }
  }
  const layer:CustomLayerInterface = {
    id:'native-depth', type:'custom', renderingMode:'2d',
    onAdd(_,gl) {
      program=gl.createProgram()!;
      function attach(type:number, code:string) {
        const shader=gl.createShader(type)!;
        gl.shaderSource(shader,code); gl.compileShader(shader);
        if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader) || 'shader');
        gl.attachShader(program!,shader); gl.deleteShader(shader);
      }
      attach(gl.VERTEX_SHADER,`attribute vec2 xy; attribute vec3 rgb; uniform mat4 matrix; varying vec3 color;
        void main(){gl_Position=matrix*vec4(xy,0.,1.);color=rgb;}`);
      attach(gl.FRAGMENT_SHADER,`precision mediump float; varying vec3 color;
        void main(){gl_FragColor=vec4(color*.93,.93);}`);
      gl.bindAttribLocation(program,0,'xy');gl.bindAttribLocation(program,1,'rgb');gl.linkProgram(program);
      if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error('WebGL 水深图层不可用');
      buffer=gl.createBuffer();dirty=true;
    },
    render(gl,matrix) {
      if (!vertices.length || !program || !buffer) return;
      // Translate before casting to float32 to avoid jitter at high zoom.
      const m=new Float32Array(matrix);
      for(let i=0;i<4;i++)m[12+i]=matrix[12+i]+originX*matrix[i]+originY*matrix[4+i];
      gl.useProgram(program);gl.uniformMatrix4fv(gl.getUniformLocation(program,'matrix'),false,m);
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      if(dirty){gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.DYNAMIC_DRAW);dirty=false}
      gl.enableVertexAttribArray(0);gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(0,2,gl.FLOAT,false,20,0);gl.vertexAttribPointer(1,3,gl.FLOAT,false,20,8);
      gl.drawArrays(gl.TRIANGLES,0,vertices.length/5);
      gl.disableVertexAttribArray(1);gl.disableVertexAttribArray(0);
    },
    onRemove(_,gl){gl.deleteBuffer(buffer);gl.deleteProgram(program);buffer=null;program=null;cancelExcept()},
  };
  function clear(map:GLMap|null) {
    if(vertices.length){vertices=new Float32Array(0);map?.triggerRepaint()}
  }
  function probe(lon:number, lat:number) {
    const x=(lon+180)/360-originX,y=mercY(lat)-originY;
    for(let i=0;i<vertices.length;i+=15){
      let neg=false,pos=false;
      for(let j=0;j<3;j++){
        const a=i+j*5,b=i+((j+1)%3)*5;
        const d=(vertices[a]-x)*(vertices[b+1]-y)-(vertices[b]-x)*(vertices[a+1]-y);
        neg ||= d<0;pos ||= d>0;
      }
      if(!neg || !pos)return depths[i/15]/100;
    }
    return 0;
  }
  let depths=new Uint16Array(0);
  async function show(map:GLMap,tid:string,mode:InundationMode,hour:number,total:number,current:()=>boolean) {
    const prefix=encodeURIComponent(tid)+'/';
    const key=prefix+(mode==='hmax'?'max':Math.max(1,hour));
    cancelExcept([key,prefix+(hour+1)]);
    const [{points,triangles},frame]=await Promise.all([sharedGrid(),load(key)]);
    if(!current())return;
    if(!map.getLayer(layer.id))map.addLayer(layer,'rsv-line');
    if(mode!=='hmax' && hour<1){clear(map);return}
    const all=mode==='all';
    const [a,b]=frame.groups;
    const stat:InundationHourlyStat={hour,wetCells:a.count+(all?b.count:0),inundatedAreaKm2:a.area+(all?b.area:0),
      maxDepthM:all?Math.max(a.peak,b.peak):a.peak,nhVolumeWm3:a.nh+(all?b.nh:0),bhVolumeWm3:a.bh+(all?b.bh:0)};
    vertices=new Float32Array(stat.wetCells*15);depths=new Uint16Array(stat.wetCells);
    let ptr=0;
    for(let i=0;i<frame.ids.length;i++) {
      const id=frame.ids[i];if(!all && id>>>31)continue;
      const c=(id&0x7fffffff)*3,cm=frame.cm[i];depths[ptr/15]=cm;
      let bin=0;while(bin+1<bins.length && cm>=DEPTH_BINS[bin+1].min*100)bin++;
      const rgb=bins[bin];
      for(let k=c;k<c+3;k++){
        const v=triangles[k]*2;vertices[ptr++]=points[v];vertices[ptr++]=points[v+1];
        vertices[ptr++]=(rgb>>16)/255;vertices[ptr++]=((rgb>>8)&255)/255;vertices[ptr++]=(rgb&255)/255;
      }
    }
    dirty=true;map.triggerRepaint();
    if(mode!=='hmax' && hour<total)void load(prefix+(hour+1)).catch(()=>{});
    return stat;
  }
  return {show,clear,probe,cancel:cancelExcept};
}
