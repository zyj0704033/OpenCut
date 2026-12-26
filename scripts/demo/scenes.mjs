// 示例工程的画面素材：七段全部由着色器计算生成的镜头，不含任何实拍或第三方内容
const COMMON = /* glsl */ `#version 300 es
precision highp float; precision highp int;
#define BLUR __BLUR__
uniform vec2 R; uniform float T; uniform int AA;
out vec4 outColor;
const float PI = 3.14159265;
float h11(float p){ p = fract(p*.1031); p *= p+33.33; p *= p+p; return fract(p); }
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
vec2 h22(vec2 p){ vec3 q = fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); q += dot(q,q.yzx+33.33); return fract((q.xx+q.yz)*q.zy); }
float h31(vec3 p){ p = fract(p*.1031); p += dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float n2(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float n3(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z); }
const mat2 M2 = mat2(.8,.6,-.6,.8);
float fbm(vec2 p,int o){ float a=.5,s=0.; for(int i=0;i<o;i++){ s+=a*n2(p); p=M2*p*2.03; a*=.5; } return s; }
float fbm3(vec3 p,int o){ float a=.5,s=0.; for(int i=0;i<o;i++){ s+=a*n3(p); p=p.yzx*2.02+vec3(3.1,1.7,9.2); a*=.5; } return s; }
mat3 look(vec3 o,vec3 t,float roll){ vec3 f=normalize(t-o),r=normalize(cross(f,vec3(sin(roll),cos(roll),0))),u=cross(r,f); return mat3(r,u,f); }
vec3 aces(vec3 x){ x*=.72; return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
float stars(vec3 d,float n,float amount){ vec3 q=d*n; vec3 c=floor(q); float s=0.; vec3 r=vec3(h31(c),h31(c+17.),h31(c+41.)); float k=length(fract(q)-.5-(r-.5)*.6); if(r.x<amount) s=pow(r.y,6.)*smoothstep(.22,.0,k)*2.+.35*smoothstep(.1,.0,k); return s*(.75+.25*sin(T*3.+r.z*40.)); }
vec3 scene(vec2 uv,float t);
void main(){
  vec3 c=vec3(0); vec2 px=gl_FragCoord.xy; float n=float(AA);
  for(int i=0;i<AA;i++){
    float k=(float(i)+.5)/n; vec2 o=AA==1?vec2(0):vec2(k,fract(float(i)*.618+.31))-.5;
    c+=clamp(scene((2.*(px+o)-R)/R.y,T+(k-.5)*BLUR),0.,8.);
  }
  c=aces(c/n); c=pow(c,vec3(1./2.2)); vec2 q=px/R; c*=.88+.12*pow(16.*q.x*q.y*(1.-q.x)*(1.-q.y),.18);
  c+=(h21(px+fract(T)*61.)-.5)/255.*1.5; outColor=vec4(c,1);
}`;

/** 云海日出：山脊噪声地形，云层为体积步进 */
const clouds = /* glsl */ `
const vec3 SUN=normalize(vec3(.32,.115,1.));
float ridge(vec2 p,int o){ float a=.5,s=0.,w=1.; for(int i=0;i<o;i++){ float n=1.-abs(2.*n2(p)-1.); n*=n; s+=a*n*w; w=clamp(n*1.4,0.,1.); p=M2*p*2.07+7.3; a*=.5; } return s; }
float ground(vec2 p,int o){ float big=smoothstep(.30,.66,fbm(p*.085+3.7,2)); return ridge(p*.17+1.3,o)*5.2*(.25+big)-1.25+big*2.1; }
vec3 sky(vec3 d){ float s=max(dot(d,SUN),0.),h=max(d.y,0.); vec3 c=mix(vec3(1.05,.43,.18),vec3(.30,.33,.62),smoothstep(0.,.32,h)); c=mix(c,vec3(.10,.17,.42),smoothstep(.2,.85,h)); c+=vec3(1.3,.55,.18)*pow(s,7.)*.55+vec3(1.5,.85,.4)*pow(s,60.)*.9+vec3(9.,6.,3.4)*smoothstep(.99935,.99965,s);
  float w=fbm(vec2(d.x/(d.y+.18)*1.2,2.2/(d.y+.18))+vec2(T*.01,0),5); c+=vec3(1.1,.55,.42)*smoothstep(.5,.85,w)*.5*smoothstep(.02,.2,h)*(.4+s); return c; }
float dens(vec3 p,int o){ float top=1.05+.55*fbm(p.xz*.12+vec2(0,T*.02),2); float e=(top-p.y)*1.25; if(e<-.6) return 0.; vec3 q=p*vec3(.5,.85,.5)+vec3(T*.05,-T*.03,T*.02); return clamp(e+(fbm3(q,o)-.52)*2.6,0.,1.); }
vec3 scene(vec2 uv,float t){
  vec3 ro=vec3(-2.+t*.32,3.35+t*.045,-6.+t*.62); mat3 cam=look(ro,ro+vec3(.24,-.135,1.),-.015); vec3 rd=cam*normalize(vec3(uv,1.75));
  float d=.5,far=70.,hit=-1.; for(int i=0;i<110;i++){ vec3 p=ro+rd*d; float h=p.y-ground(p.xz,5); if(h<.004*d){ hit=d; break; } d+=max(.02,h*.42); if(d>far||p.y>7.5) break; }
  vec3 bg=sky(rd),col=bg; float end=far;
  if(hit>0.){ end=hit; vec3 p=ro+rd*hit; float e=.006*hit; vec3 n=normalize(vec3(ground(p.xz-vec2(e,0),8)-ground(p.xz+vec2(e,0),8),2.*e,ground(p.xz-vec2(0,e),8)-ground(p.xz+vec2(0,e),8)));
    float snow=smoothstep(.45,.75,n.y+.16*fbm(p.xz*3.,3))*smoothstep(1.6,2.7,p.y+fbm(p.xz*1.3,3)); vec3 rock=mix(vec3(.11,.085,.085),vec3(.2,.155,.13),fbm(p.xz*2.6+p.y*3.,4)); vec3 alb=mix(rock,vec3(.82,.84,.9),snow);
    float dif=max(dot(n,SUN),0.),sh=1.; float s=.12; for(int i=0;i<18;i++){ vec3 q=p+SUN*s; float h=q.y-ground(q.xz,4); sh=min(sh,9.*h/s); if(sh<.01) break; s+=clamp(h*.7,.08,.9); } sh=clamp(sh,0.,1.);
    col=alb*(dif*sh*vec3(3.6,1.95,1.05)+(.5+.5*n.y)*vec3(.20,.26,.46)+vec3(.35,.2,.16)*max(dot(n,normalize(vec3(-SUN.x,.1,-SUN.z))),0.)*.45); col=mix(col,bg*.9,1.-exp(-hit*.016)); }
  // 云海
  float a=1.; vec3 cl=vec3(0); float t0=rd.y<0.?max(.4,(1.95-ro.y)/rd.y):.4,t1=rd.y<0.?min(end,(-.6-ro.y)/rd.y):min(end,ro.y>1.95?0.:30.);
  if(t1>t0){ t1=min(t1,t0+34.); float steps=40.,st=(t1-t0)/steps,x=t0+st*h21(gl_FragCoord.xy+fract(T*7.13)*97.);
    for(int i=0;i<40;i++){ vec3 p=ro+rd*x; float q=dens(p,4); if(q>.01){ float l=1.5*dens(p+SUN*.55,3),lit=exp(-l*1.9)*(1.-.3*q); vec3 c=vec3(.17,.19,.36)*(.5+.5*smoothstep(-.4,1.5,p.y))+vec3(1.75,.86,.44)*lit*(.42+.95*pow(max(dot(rd,SUN),0.),4.)); c=mix(c,bg,1.-exp(-x*.021)); float k=1.-exp(-q*st*2.3); cl+=a*k*c; a*=1.-k; if(a<.01) break; } x+=st; } }
  col=col*a+cl; col+=vec3(1.2,.62,.3)*pow(max(dot(rd,SUN),0.),18.)*.22; return col*.95;
}`;

/** 落日海面：多层尖峰波叠加，菲涅耳反射与碎金 */
const ocean = /* glsl */ `
const vec3 SUN=normalize(vec3(-.12,.085,1.));
float wave(vec2 p,int o,float t){ float s=0.,a=.62,f=.17,an=.35; vec2 q=p; for(int i=0;i<o;i++){ vec2 d=vec2(sin(an),cos(an)); float x=dot(d,q)*f+t*(.55+.36*float(i)*.6)+n2(q*f*.35+float(i)*7.)*3.1; float w=pow(.5+.5*sin(x),2.2+float(i)*.12); s+=a*w; q+=d*w*a*.35*cos(x); an+=2.399; f*=1.47; a*=.63; } return s; }
vec3 sky(vec3 d){ float s=max(dot(d,SUN),0.),h=max(d.y,0.); vec3 c=mix(vec3(1.25,.48,.15),vec3(.60,.27,.36),smoothstep(0.,.24,h)); c=mix(c,vec3(.12,.16,.40),smoothstep(.12,.75,h)); c+=vec3(1.6,.6,.16)*pow(s,10.)*.6+vec3(2.4,1.3,.5)*pow(s,120.);
  c+=vec3(16.,9.5,4.4)*smoothstep(.9987,.9992,s); vec2 q=vec2(d.x*1.3,1.)/(h+.12); float w=fbm(q*vec2(.9,.55)+vec2(T*.015,2.),6),e=fbm(q*vec2(.9,.55)+vec2(T*.015,2.)+vec2(-.05,-.16),6); float m=smoothstep(.46,.72,w)*smoothstep(.015,.12,h); vec3 lit=mix(vec3(.42,.2,.34),vec3(2.1,.92,.42),clamp((w-e)*3.2+.42+.5*s,0.,1.)); return mix(c,lit,m*.82); }
vec3 scene(vec2 uv,float t){
  float tt=t*1.15; vec3 ro=vec3(sin(t*.2)*.4,2.05+.13*sin(t*.9),t*1.35); mat3 cam=look(ro,ro+vec3(-.10+.015*sin(t*.35),-.105+.012*sin(t*.9+1.),1.),.018*sin(t*.55)); vec3 rd=cam*normalize(vec3(uv,1.7));
  vec3 col=sky(rd); if(rd.y<-.0015){
    float d=(ro.y-1.62)/-rd.y,lo=d,hi=(ro.y+.05)/-rd.y; d=max(0.,d); hi=min(hi,400.); bool ok=false; float prev=d; for(int i=0;i<44;i++){ vec3 p=ro+rd*d; float h=p.y-wave(p.xz,5,tt); if(h<.002*d){ ok=true; break; } prev=d; d+=max(h*.75,.004*d); if(d>hi) break; } d=min(d,hi);
    if(ok) for(int i=0;i<5;i++){ float m=.5*(prev+d); vec3 p=ro+rd*m; if(p.y<wave(p.xz,5,tt)) d=m; else prev=m; }
    vec3 p=ro+rd*d; float e=max(.012,.0022*d); int o=d<60.?13:9; float h0=wave(p.xz,o,tt); vec3 n=normalize(vec3(h0-wave(p.xz+vec2(e,0),o,tt),e,h0-wave(p.xz+vec2(0,e),o,tt))); n=normalize(mix(n,vec3(0,1,0),1.-exp(-d*.004)));
    vec3 r=reflect(rd,n); r.y=abs(r.y); float fr=.02+.98*pow(1.-max(dot(n,-rd),0.),5.); vec3 body=vec3(.012,.055,.075)+vec3(.02,.17,.16)*clamp(h0*.55-.28,0.,1.)*(1.+2.*pow(max(dot(rd,SUN),0.),3.));
    vec3 sk=sky(r); sk=min(sk,vec3(5.)); col=mix(body,sk*.95,clamp(fr,0.,1.)); col+=vec3(7.,3.8,1.6)*pow(max(dot(r,SUN),0.),260.)+vec3(1.2,.5,.2)*pow(max(dot(r,SUN),0.),24.)*.35;
    float foam=smoothstep(1.28,1.62,h0+.22*fbm(p.xz*4.,4))*smoothstep(.42,.62,fbm(p.xz*7.+tt*.15,4)); col=mix(col,vec3(1.25,.86,.68),foam*.65*exp(-d*.03)); vec3 far=sky(normalize(vec3(rd.x,.012,rd.z))); col=mix(col,far,1.-exp(-pow(d*.0062,1.6))); }
  col+=vec3(1.5,.7,.28)*pow(max(dot(rd,SUN),0.),30.)*.25; return col;
}`;

/** 霓虹夜行：网格步进楼群，湿滑路面二次反射，车灯与路灯 */
const city = /* glsl */ `
const float SP=13.;
vec3 neon(float k){ return k<.25?vec3(1.,.08,.42):k<.5?vec3(.05,.75,1.):k<.72?vec3(.55,.16,1.):k<.88?vec3(1.,.42,.08):vec3(.1,1.,.62); }
vec3 sky(vec3 d){ float h=max(d.y,0.); vec3 c=mix(vec3(.040,.028,.085),vec3(.008,.012,.036),smoothstep(0.,.40,h)); c+=vec3(.40,.09,.20)*exp(-h*7.)*.55; return c+stars(d,90.,.12)*smoothstep(.12,.5,h)*.5; }
// 街区：道路居中，两侧每 7 米一栋
float tall(vec2 c){ float a=h21(c*1.7+3.1); return 7.+pow(a,2.2)*34.+step(2.5,abs(c.x))*6.; }
vec3 facade(vec3 p,vec3 n,vec2 c,float h,float d){
  bool side=abs(n.x)>.5; vec2 q=side?p.zy:p.xy; float id=h21(c+9.7); vec2 g=q/vec2(.42+.34*id,.62+.26*h21(c+2.)); vec2 w=floor(g),f=fract(g); float r=h21(w+c*13.); float lit=step(.58+.18*id,r); float m=smoothstep(.08,.14,f.x)*smoothstep(.92,.86,f.x)*smoothstep(.16,.24,f.y)*smoothstep(.86,.78,f.y); vec3 warm=mix(vec3(1.,.62,.28),vec3(.45,.72,1.),step(.72,h21(w*3.+c)));
  float lod=exp(-d*.012); vec3 col=vec3(.018,.02,.035)+warm*warm*lit*mix(.13,m,lod)*(.10+.95*pow(h21(w+4.4),2.))*(.75+.25*f.y); col+=vec3(.05,.07,.11)*smoothstep(.96,1.,f.x)*lod;
  // 立面灯带与竖向招牌
  vec3 nc=neon(h21(c*2.3+1.1)); float edge=min(abs(fract(q.x/7.)-.5)*7.,9.); if(id>.42) col+=nc*2.6*smoothstep(.09,.03,abs(p.y-(h-1.1-2.2*floor(id*3.)))); 
  if(side){ float zc=(c.y+.5)*7.; float u=(p.z-zc+1.6)/1.15,v=(p.y-3.2)/(3.5+4.*id); if(u>0.&&u<1.&&v>0.&&v<1.&&h21(c+31.)>.22){ float rows=floor(3.+5.*id); vec2 k=vec2(u*5.,fract(v*rows)*6.); float gl=step(.4,h21(floor(k)+floor(v*rows)*7.+c*5.)); gl*=step(.6,k.x)*step(k.x,4.4)*step(.8,k.y)*step(k.y,5.2); float fr=max(smoothstep(.09,.04,min(u,1.-u)),smoothstep(.025,.01,min(v,1.-v))); float fl=.8+.2*step(.06,fract(T*1.3+id*9.)); col=mix(col*.3,nc*(gl*2.6+fr*2.4+.06),.96)*fl; } }
  if(p.y<2.7){ float sh=step(.12,fract(p.z/3.5))*smoothstep(2.7,2.4,p.y); float k=h21(vec2(floor(p.z/3.5),c.x)); vec3 sc=mix(vec3(1.,.50,.18),neon(k),step(.45,h11(k*37.))); float in_=smoothstep(.0,.25,fract(p.z/3.5)-.12)*smoothstep(1.,.8,fract(p.z/3.5)); vec2 it=vec2(p.z*3.1,p.y*2.4); float goods=.35+.65*step(.35,h21(floor(it)+c*3.))*step(.12,fract(it.x))*step(.15,fract(it.y)); vec3 shop=sc*sc*(.10+.55*in_*goods*smoothstep(.2,2.1,p.y))+sc*1.9*smoothstep(.10,.03,abs(p.y-2.25))*in_; col=mix(col,shop,sh); }
  return col;
}
// 返回颜色与距离
vec4 trace(vec3 ro,vec3 rd,float t,bool second){
  float best=1e5; vec3 col=sky(rd); float ground=rd.y<0.?-ro.y/rd.y:1e5; vec2 S=vec2(7.); vec2 c=floor(ro.xz/S),st=sign(rd.xz),inv=1./max(abs(rd.xz),1e-5); vec2 sd=((c+max(st,0.))*S-ro.xz)*st*inv; int n=second?26:46;
  for(int i=0;i<n;i++){ if(c.x<-1.5||c.x>.5){ float h=tall(c); vec2 mid=(c+.5)*S; vec2 hs=vec2(3.38,3.2); if(abs(c.x+.5)<1.6) hs.x=3.1; vec3 b0=vec3(mid.x-hs.x,0.,mid.y-hs.y),b1=vec3(mid.x+hs.x,h,mid.y+hs.y); vec3 a=(b0-ro)/rd,b=(b1-ro)/rd,lo=min(a,b),hi=max(a,b); float t0=max(max(lo.x,lo.y),lo.z),t1=min(min(hi.x,hi.y),hi.z); if(t0<t1&&t0>0.){ best=t0; vec3 p=ro+rd*t0,nn=-sign(rd)*step(lo.yzx,lo.xyz)*step(lo.zxy,lo.xyz); col=abs(nn.y)>.5?vec3(.02):facade(p,nn,c,h,t0); break; } }
    if(sd.x<sd.y){ c.x+=st.x; sd.x+=S.x*inv.x; } else { c.y+=st.y; sd.y+=S.y*inv.y; } if(min(sd.x,sd.y)>260.) break; }
  if(ground<best){ best=ground; col=vec3(-1); }
  return vec4(col,best);
}
vec3 glow(vec3 ro,vec3 rd,float end,float t){
  vec3 c=vec3(0); float z0=floor(ro.z/9.);
  for(int i=0;i<12;i++) for(int s=0;s<2;s++){ vec3 p=vec3(s==0?-6.1:6.1,5.2,(z0+float(i)+.5)*9.); float d=max(dot(p-ro,rd),0.); if(d>end+1.||d<=0.) continue; vec3 q=ro+rd*d-p; float r2=dot(q,q); c+=vec3(1.,.55,.26)*(.012/(r2+.004*(1.+d*.05)))*exp(-d*.018); }
  // 同向车尾灯与对向头灯
  for(int i=0;i<7;i++){ float k=float(i),lane=mod(k,2.)<.5?2.:3.9; float za=ro.z+4.+mod(k*17.3-t*(SP*.32+2.*h11(k)),96.); float zb=ro.z+2.+mod(k*23.1-t*(SP+15.),120.);
    for(int s=0;s<2;s++){ float o=s==0?-.62:.62; vec3 p=vec3(lane+o,.72,za); float d=max(dot(p-ro,rd),0.); vec3 q=ro+rd*d-p; if(d>0.&&d<end+.6) c+=vec3(1.,.05,.04)*.011/(dot(q*vec3(1,1.6,1),q*vec3(1,1.6,1))+.0016*(1.+d*.1))*exp(-d*.012); p=vec3(-lane-.4+o,.7,zb); d=max(dot(p-ro,rd),0.); q=ro+rd*d-p; if(d>0.&&d<end+.6) c+=vec3(1.,.9,.74)*.017/(dot(q,q)+.002*(1.+d*.1))*exp(-d*.012); } }
  return c;
}
vec3 scene(vec2 uv,float t){
  vec3 ro=vec3(1.1+.35*sin(t*.5),1.75+.1*sin(t*.8),t*SP); mat3 cam=look(ro,ro+vec3(-.07+.05*sin(t*.42),.135+.02*sin(t*.6),1.),.03*sin(t*.5)); vec3 rd=cam*normalize(vec3(uv,1.32));
  vec4 h=trace(ro,rd,t,false); vec3 col=h.rgb; float d=h.w; vec3 fogc=vec3(.044,.032,.082);
  if(col.r<0.){ vec3 p=ro+rd*d; float wet=smoothstep(.36,.62,fbm(p.xz*.45,4)); vec2 b=vec2(n2(p.xz*vec2(9.,3.)),n2(p.xz*vec2(9.,3.)+31.))-.5; vec3 n=normalize(vec3(b.x*.05*(1.4-wet),1.,b.y*.09*(1.4-wet))); vec3 r=reflect(rd,n); vec4 q=trace(p+n*.01,r,t,true); vec3 rf=q.r<0.?vec3(.02):mix(q.rgb,fogc,1.-exp(-q.w*.012)); rf+=glow(p,r,q.w,t)*.8; float fr=mix(.16,.5,wet)+.5*pow(1.-max(-rd.y,0.),6.);
    float asphalt=.012+.012*n2(p.xz*28.); col=vec3(asphalt)*vec3(1.,.95,1.2)+rf*fr; float dash=step(abs(p.x),.07)+step(abs(abs(p.x)-3.),.055)*step(fract(p.z/6.),.45); col+=vec3(.32,.3,.28)*dash*(.35+.65*n2(p.xz*7.)); float kerb=step(5.05,abs(p.x)); col=mix(col,vec3(.045,.04,.055)+rf*.13,kerb); }
  col=mix(col,fogc,1.-exp(-pow(min(d,300.)*.0105,1.35))); col+=glow(ro,rd,d,t); return col*1.45;
}`;

/** 极光：高空幕帘逐层积分，雪山与湖面倒影 */
const aurora = /* glsl */ `
float curtain(vec2 p,float t){ vec2 w=vec2(fbm(p*.32+vec2(t*.035,1.7),3),fbm(p*.32+vec2(5.2,t*.028),3)); float a=p.y*.62+p.x*.13+w.x*5.2+t*.05,b=p.y*.41-p.x*.2+w.y*4.6-t*.04; float r=exp(-abs(sin(a))*8.5)+.75*exp(-abs(sin(b+1.3))*10.); float ray=.42+.9*n2(vec2(p.x*3.1+w.y*9.+t*.35,w.x*4.))*n2(vec2(p.x*7.3-t*.5,w.y*5.)); return r*(.35+1.5*ray*ray)*smoothstep(.22,.62,n2(p*.16+vec2(t*.04,3.))+.22); }
vec3 lights(vec3 d,float t){ if(d.y<.02) return vec3(0); vec3 c=vec3(0); float j=h21(gl_FragCoord.xy+fract(T*3.7)*53.); for(int i=0;i<30;i++){ float k=(float(i)+j)/30.,h=.75+k*1.75; vec2 p=d.xz*(h/(d.y+.09)); float q=curtain(p*1.05,t); vec3 col=mix(vec3(.10,1.,.42),vec3(.16,.75,.9),smoothstep(.12,.45,k)); col=mix(col,vec3(.75,.16,.95),smoothstep(.38,.9,k)); c+=col*q*exp(-k*2.7)*smoothstep(0.,.05,k); } return c*.18*smoothstep(.02,.16,d.y); }
float line(float x,float s,float a,float b){ return a+b*(fbm(vec2(x*s,s*3.1),7)-.5)+b*.35*(1.-abs(2.*n2(vec2(x*s*1.7,s))-1.)); }
vec3 above(vec3 d,float t){ vec3 c=mix(vec3(.018,.05,.085),vec3(.006,.012,.035),smoothstep(0.,.6,d.y))+vec3(.02,.09,.075)*exp(-max(d.y,0.)*5.); float b=dot(d,normalize(vec3(.75,.55,-.35))); c+=vec3(.05,.06,.11)*exp(-b*b*22.)*fbm3(d*5.,4)*1.5; vec3 au=lights(d,t); c+=(stars(d,75.,.22)+stars(d.zxy,150.,.2)*.5)*vec3(.85,.92,1.)*smoothstep(0.,.12,d.y)*(1.-min(.7,au.g)); return c+au; }
vec3 land(vec3 d,vec3 sky){ float x=atan(d.x,d.z),y=d.y/length(d.xz); vec3 c=sky;
  for(int k=0;k<3;k++){ float K=float(k),s=2.2+K*1.5,a=.125-K*.043,b=.21-K*.05,h=line(x+K*4.1,s,a,b); if(y<h){ float e=.0035,sl=(line(x+K*4.1+e,s,a,b)-h)/e; float rel=(h-y)/b; vec2 q=vec2(x*s,y*4.2); q+=.35*vec2(fbm(q*3.+K,3),fbm(q*3.+7.,3)); float tx=1.-abs(2.*fbm(vec2(q.x*5.+q.y*3.4,q.y*3.-q.x*2.)+K*5.,6)-1.),ty=1.-abs(2.*fbm(vec2(q.x*5.+.05+q.y*3.4,q.y*3.-q.x*2.-.03)+K*5.,6)-1.); float l=clamp(.42+(tx-ty)*3.2+sl*.22,0.,1.); float snow=smoothstep(.30,.72,tx+.32-rel*.75); vec3 m=mix(vec3(.006,.011,.019),vec3(.055,.125,.15)*(.16+1.25*l)+vec3(.0,.035,.022)*l,snow*(1.-K*.4)); c=mix(m,vec3(.016,.055,.062),.46-.2*K); } }
  float tr=.012+.022*n2(vec2(x*46.,1.))+.018*pow(abs(fract(x*31.+n2(vec2(x*8.,4.)))-.5)*2.,2.)*n2(vec2(floor(x*31.),2.)); if(y<tr) c=vec3(.004,.009,.012); return c; }
vec3 scene(vec2 uv,float t){
  vec3 ro=vec3(0); float yaw=-.12+t*.022; mat3 cam=look(ro,vec3(sin(yaw),.235,cos(yaw)),0.); vec3 rd=cam*normalize(vec3(uv,1.18)); vec3 col;
  if(rd.y>0.) col=land(rd,above(rd,t)); else { float d=.32/-rd.y; vec2 p=rd.xz*d+vec2(0,t*.05); float a=.011+.02*smoothstep(1.,.0,d*.08); vec2 g=vec2(fbm(p*vec2(3.,9.)+t*.22,3)-.44,fbm(p*vec2(4.,11.)-t*.18+9.,3)-.44); vec3 r=normalize(vec3(rd.x+g.x*a,-rd.y+abs(g.y)*a*2.2,rd.z)); col=land(r,above(r,t))*vec3(.62,.74,.8)*(.55+.4*pow(1.+rd.y,3.)); col+=vec3(.0,.012,.014); }
  return col*1.55;
}`;

/** 环带行星：带状大气、行星环与互相投影，星云背景 */
const planet = /* glsl */ `
const vec3 L=normalize(vec3(-.78,.34,-.42)); const vec3 AX=normalize(vec3(.33,.91,.24));
vec3 back(vec3 d){ vec3 q=d*2.3+vec3(1.3,0,4.); float w=fbm3(q,5),v=fbm3(q*1.9+w*2.2+7.,5); vec3 c=vec3(.006,.007,.018)+vec3(.36,.08,.42)*pow(smoothstep(.44,.90,v),2.)*.6+vec3(.03,.19,.46)*pow(smoothstep(.42,.86,w),2.)*.55+vec3(.9,.42,.22)*pow(smoothstep(.62,.9,v*w*2.1),2.)*.5; return c+stars(d,60.,.2)*1.4+stars(d.yzx,120.,.25)*.8+stars(d.zxy,210.,.3)*.45; }
float ringD(float r){ if(r<1.42||r>2.55) return 0.; float a=.55+.45*n2(vec2(r*26.,1.)); a*=.35+.8*n2(vec2(r*88.,4.)); a*=.6+.4*n2(vec2(r*260.,7.)); a*=smoothstep(1.42,1.5,r)*smoothstep(2.55,2.44,r); a*=1.-.93*smoothstep(.035,.02,abs(r-2.08)); a*=1.-.6*smoothstep(.02,.008,abs(r-2.33)); return clamp(a*1.25,0.,1.); }
vec2 sph(vec3 o,vec3 d,float r){ float b=dot(o,d),c=dot(o,o)-r*r,h=b*b-c; if(h<0.) return vec2(-1); h=sqrt(h); return vec2(-b-h,-b+h); }
vec3 surface(vec3 n,float t){ vec3 e=normalize(cross(AX,vec3(0,0,1))),f=cross(AX,e); float lat=dot(n,AX),lon=atan(dot(n,f),dot(n,e))+t*.05; vec3 q=vec3(cos(lon),lat*3.4,sin(lon)); float w=fbm3(q*vec3(2.4,3.,2.4),5),v=fbm3(q*vec3(5.,8.,5.)+w*2.6,5); float b=lat*8.5+(w-.5)*1.5+(v-.5)*.6; float s=.5+.5*sin(b),u=.5+.5*sin(b*2.3+1.7); vec3 c=mix(vec3(.80,.42,.22),vec3(.98,.82,.62),s); c=mix(c,vec3(.45,.17,.16),smoothstep(.55,.95,u)*.7); c=mix(c,vec3(.36,.55,.70),smoothstep(.55,1.,abs(lat))*.75); vec2 sp=vec2(mod(lon+PI-1.1,2.*PI)-PI,lat+.30)*vec2(1.,2.0); float g=length(sp+(v-.5)*.12); c=mix(c,vec3(.92,.30,.17)*(.7+.6*v),smoothstep(.33,.20,g)); return c*(.75+.5*v); }
vec3 scene(vec2 uv,float t){
  float a=.55-t*.045; vec3 ro=vec3(sin(a)*4.9-.0,.72+t*.03,-cos(a)*4.9)*(.93-t*.018); mat3 cam=look(ro,vec3(-.35,.02,0.),.10); vec3 rd=cam*normalize(vec3(uv,1.62)); vec3 col=back(rd); float end=1e5; vec2 h=sph(ro,rd,1.);
  // 远处的卫星
  vec3 mo=vec3(cos(t*.10+2.2)*3.3,.42,sin(t*.10+2.2)*3.3); vec2 m=sph(ro-mo,rd,.15);
  if(h.x>0.){ vec3 n=ro+rd*h.x; end=h.x; float mu=dot(n,L),dif=smoothstep(-.10,.55,mu)*max(mu+.1,0.); float k=dot(-n,AX)/dot(L,AX); float sh=1.; if(k>0.){ float r=length(n+L*k); sh=1.-.82*ringD(r); } col=surface(n,t)*(dif*sh*vec3(2.5,2.25,1.95)+.006); float rim=pow(1.-max(dot(n,-rd),0.),3.2); col+=vec3(.95,.55,.32)*rim*smoothstep(-.25,.5,mu)*1.5; }
  else { float b=length(cross(ro,rd)); vec3 q=ro-rd*dot(ro,rd); col+=vec3(1.,.5,.26)*exp(-(b-1.)*26.)*smoothstep(-.35,.7,dot(normalize(q),L))*.9; }
  if(m.x>0.&&m.x<end){ vec3 n=normalize(ro+rd*m.x-mo); col=vec3(.55,.52,.5)*(.55+.7*fbm3(n*7.,5))*max(dot(n,L),0.)*2.3+.004; end=m.x; }
  float d=-dot(ro,AX)/dot(rd,AX); if(d>0.&&d<end){ vec3 p=ro+rd*d; float r=length(p),q=ringD(r); if(q>0.){ vec2 s=sph(p,L,1.); float sh=s.y>0.&&dot(p,L)<0.?0.:1.; vec2 s2=sph(p,L,1.03); if(s2.y>0.&&dot(p,L)<0.) sh=min(sh,smoothstep(1.,1.03,length(cross(p,L)))); vec3 c=mix(vec3(.75,.58,.44),vec3(.95,.88,.78),n2(vec2(r*14.,3.))); float fw=.5+1.5*pow(max(dot(rd,L),0.),4.); col=mix(col,c*(.05+1.55*sh)*(.72+.35*fw),q*.94); } }
  float fl=max(dot(rd,L),0.); col+=vec3(1.,.8,.6)*pow(fl,40.)*.6; return col;
}`;

/** 绿幕纸鹤：折面逐三角求交，扇翅滑翔 */
const crane = /* glsl */ `
vec3 V[14];
void pose(float t){
  float f=sin(t*5.2),g=sin(t*5.2-.9); float up=.42+.62*f,tip=.62+.78*g; float b=.05*sin(t*5.2+2.6);
  V[0]=vec3(0,.02+b,.42); V[1]=vec3(0,.05+b,-.46); V[2]=vec3(0,-.34+b,.0); V[3]=vec3(0,.36+b,-.02);
  for(int s=0;s<2;s++){ float k=s==0?1.:-1.; vec3 e=vec3(k*.52*cos(up),.10+b+.52*sin(up),.02),w=e+vec3(k*.72*cos(tip),.72*sin(tip),-.20); V[4+s*2]=e; V[5+s*2]=w; V[8+s]=vec3(k*.13,-.02+b,.02); }
  V[10]=vec3(0,.70+b+.03*g,.98); V[11]=vec3(0,.52+b+.03*g,1.24); V[12]=vec3(0,.74+b-.05*g,-1.12); V[13]=vec3(0,.60+b+.03*g,.90);
}
float tri(vec3 o,vec3 d,vec3 a,vec3 b,vec3 c,inout vec3 n,inout vec2 q,float best){ vec3 e=b-a,f=c-a,p=cross(d,f); float t=dot(e,p); if(abs(t)<1e-6) return best; t=1./t; vec3 s=o-a; float u=dot(s,p)*t; if(u<0.||u>1.) return best; vec3 r=cross(s,e); float v=dot(d,r)*t; if(v<0.||u+v>1.) return best; float k=dot(f,r)*t; if(k<=0.||k>=best) return best; n=normalize(cross(e,f)); q=vec2(u,v); return k; }
vec3 scene(vec2 uv,float t){
  float yaw=.72+.2*sin(t*.8),pitch=-.42+.10*sin(t*.63+1.),roll=.16*sin(t*.9+.6); vec3 rd=normalize(vec3(uv-vec2(.02,.0),2.35)),ro=vec3(0,.12,-4.3);
  vec3 green=vec3(0.,.42,.06); { float b=dot(ro,rd),c=dot(ro,ro)-2.1; if(b*b<c) return green; } pose(t);
  mat3 Y=mat3(cos(yaw),0,-sin(yaw),0,1,0,sin(yaw),0,cos(yaw)),X=mat3(1,0,0,0,cos(pitch),sin(pitch),0,-sin(pitch),cos(pitch)),Z=mat3(cos(roll),sin(roll),0,-sin(roll),cos(roll),0,0,0,1); mat3 W=Y*X*Z; vec3 o=transpose(W)*ro,d=transpose(W)*rd,n=vec3(0); vec2 q=vec2(0); float best=1e5;
  for(int s=0;s<2;s++){ vec3 m=V[8+s],e=V[4+s*2],w=V[5+s*2]; best=tri(o,d,V[0],V[2],m,n,q,best); best=tri(o,d,V[1],V[2],m,n,q,best); best=tri(o,d,V[0],V[3],m,n,q,best); best=tri(o,d,V[1],V[3],m,n,q,best); vec3 a=V[0]*.72+vec3(0,.03,0),z=V[1]*.72+vec3(0,.03,0),ea=e+vec3(0,0,.27),ez=e+vec3(0,0,-.30); best=tri(o,d,a,ea,e,n,q,best); best=tri(o,d,a,e,z,n,q,best); best=tri(o,d,z,e,ez,n,q,best); best=tri(o,d,ea,w,e,n,q,best); best=tri(o,d,ez,e,w,n,q,best);
    float k=s==0?1.:-1.; vec3 off=vec3(k*.055,0,0); best=tri(o,d,V[0]*.9+off,V[2]*.35+off,V[10],n,q,best); best=tri(o,d,V[0]*.9+off,V[3]*.5+V[0]*.45,V[10],n,q,best); best=tri(o,d,V[10],V[11],V[13]+off*.7,n,q,best); best=tri(o,d,V[1]*.85+off,V[2]*.35+off,V[12],n,q,best); best=tri(o,d,V[1]*.85+off,V[3]*.45+V[1]*.45,V[12],n,q,best); }
  if(best>1e4) return green*1.;
  n=W*n; if(dot(n,rd)>0.) n=-n; vec3 L=normalize(vec3(-.55,.85,-.5)); float dif=.5+.5*dot(n,L); vec3 c=mix(vec3(.36,.030,.035),vec3(1.45,.27,.11),dif*dif)*1.1; c+=vec3(.55,.34,.24)*pow(max(dot(reflect(rd,n),L),0.),9.); c*=.93+.07*smoothstep(.0,.03,min(min(q.x,q.y),1.-q.x-q.y)); vec3 p=W*(o+d*best); c*=.97+.06*n2(p.xy*60.); return c;
}`;

/** 时长、每像素采样数、运动模糊跨度（秒） */
/** 太阳黑子：先贴近看一颗大黑子，说到「装得下」时再推近一倍，随后拉远露出整片日面。平行投影，黑子与地球的大小按真实比例 */
const SUN_POSE = { axis: 0.12, spin: 0.012, spot: [0.745, 0.225, 0.628], spotRadius: 0.052, /** 推近：从哪一刻到哪一刻、退回到哪一刻，放大几倍，以画面里哪一点为中心 */ push: { from: 3.3, to: 4.45, hold: 5, back: 6.3, zoom: 2.1, at: [-0.62, 0.45] } };
const sun = /* glsl */ `
vec4 pose(float t){ float k=smoothstep(5.0,7.4,t); float R=exp(mix(log(3.7+t*.05),log(1.52-(t-5.)*.012),k)); vec2 c=vec2(mix(-3.42-t*.045,-1.74+t*.010,k),mix(-.86-t*.012,-.36,k)),f=vec2(${SUN_POSE.push.at.map((v) => v.toFixed(3))}); float m=pow(${SUN_POSE.push.zoom.toFixed(2)},smoothstep(${SUN_POSE.push.from.toFixed(2)},${SUN_POSE.push.to.toFixed(2)},t)*(1.-smoothstep(${SUN_POSE.push.hold.toFixed(2)},${SUN_POSE.push.back.toFixed(2)},t))); return vec4(f+(c-f)*m,R*m,k); }
vec3 turn(vec3 n,float t){ float a=${SUN_POSE.axis},b=t*${SUN_POSE.spin}; n.xy=vec2(n.x*cos(a)+n.y*sin(a),-n.x*sin(a)+n.y*cos(a)); n.xz=vec2(n.x*cos(b)-n.z*sin(b),n.x*sin(b)+n.z*cos(b)); return n; }
// 本影全黑，半影是向外散开的细丝。返回 x 本影 y 半影
vec2 spot(vec3 q,vec3 c,float r,float seed){ vec3 u=normalize(cross(c,vec3(0,1,0))),v=cross(u,c),d=q-c; vec2 p=vec2(dot(d,u),dot(d,v))/r; float l=length(p); if(l>1.6||dot(q,c)<0.) return vec2(0); float a=atan(p.y,p.x); vec2 g=vec2(cos(a),sin(a)); float w=fbm(g*1.7+seed,3)-.5,f=n2(vec2(a*26.+seed*9.,l*2.2+seed)); f=mix(f,n2(vec2(a*61.,l*3.+seed)),.45); float e=l+w*.5; return vec2(smoothstep(.50,.36,e+(f-.5)*.10),smoothstep(1.08,.80,e+(f-.5)*.24)*(.30+.95*f)*(.55+.55*smoothstep(.35,1.,l))); }
vec3 scene(vec2 uv,float t){
  vec4 P=pose(t); vec2 p=(uv-P.xy)/P.z; float r=length(p); vec3 c=vec3(0);
  if(r<1.){
    float z=sqrt(1.-r*r); vec3 q=turn(vec3(p,z),t); vec3 warp=vec3(fbm3(q*7.,3),fbm3(q*7.+9.,3),fbm3(q*7.+21.,3))-.45; float big=fbm3(q*5.+warp*1.6,5),net=1.-abs(2.*fbm3(q*17.+warp*4.,4)-1.),grain=fbm3(q*150.+warp*8.+vec3(0,t*.25,0),3),cell=fbm3(q*52.+warp*6.+vec3(t*.08),4);
    float h=.30+.52*big+.30*(cell-.45)+.34*(grain-.45)*smoothstep(1.2,3.,P.z)+.16*(grain-.45); h+=.30*pow(net,5.)*smoothstep(.35,.7,big);
    // 暗条：蜿蜒的细长暗纹
    float fil=1.-abs(2.*fbm3(q*3.1+warp*.9+4.,4)-1.); h-=.22*smoothstep(.93,.99,fil)*smoothstep(.4,.6,fbm3(q*4.+31.,2));
    float um=0.,pe=0.,fa=0.; vec3 m=normalize(vec3(${SUN_POSE.spot}));
    #define S(C,A,N) { vec3 k=normalize(C); vec2 s=spot(q,k,A,N); um=max(um,s.x); pe=max(pe,s.y); fa=max(fa,exp(-pow(length(q-k)/(A*3.2),2.))); }
    S(m,${SUN_POSE.spotRadius.toFixed(3)},1.) S(m+vec3(-.075,-.045,.08),.018,2.) S(m+vec3(-.105,-.03,.10),.012,3.) S(m+vec3(-.05,-.075,.06),.009,4.) S(m+vec3(.05,.055,-.07),.010,5.)
    S(vec3(.33,-.30,.90),.034,6.) S(vec3(.26,-.31,.92),.017,7.) S(vec3(.29,-.26,.93),.011,8.) S(vec3(.10,.34,.93),.030,9.) S(vec3(.17,.36,.92),.016,10.) S(vec3(.60,-.42,.68),.024,11.) S(vec3(.55,-.44,.70),.013,12.) S(vec3(.42,.42,.80),.020,13.) S(vec3(.88,-.12,.45),.026,14.) S(vec3(-.12,-.24,.96),.026,15.)
    h+=fa*(.16+.55*pow(net,3.)*.6); float mu=pow(z,.55); h*=mix(.42,1.,mu);
    c=mix(vec3(.42,.045,.004),vec3(1.02,.215,.016),smoothstep(.12,.66,h)); c=mix(c,vec3(1.95,.80,.13),smoothstep(.60,1.12,h));
    c=mix(c,vec3(.62,.15,.016)*(.12+1.15*pe),smoothstep(0.,.16,pe)*.94); c=mix(c,vec3(.030,.008,.004),um); c*=mix(.62,1.12,mu);
  }
  // 日冕与日珥
  if(r<.99) return c*1.05;
  float a=atan(p.y,p.x),o=max(r-1.,0.); vec2 g=vec2(cos(a),sin(a)); float ray=fbm(g*5.+3.,5),fine=fbm(g*26.+o*3.,4);
  vec3 glow=vec3(1.5,.42,.07)*(exp(-o*P.z*26.)*.8+exp(-o*P.z*4.2)*.17*(.45+1.1*ray)+exp(-o*P.z*1.3)*.035*(.3+1.6*ray*fine*2.));
  float pr=fbm(vec2(a*20.,o*22.-t*.05)+fbm(vec2(a*30.,o*30.+t*.06),3)*1.4,5); float hgt=.075*smoothstep(.56,.80,n2(vec2(a*5.3+2.,1.))); glow+=vec3(1.1,.17,.03)*smoothstep(.42,.80,pr)*smoothstep(hgt,hgt*.25,o)*step(.001,hgt);
  float outside=smoothstep(1.-.7/(360.*P.z),1.+.7/(360.*P.z),r); c=mix(c,glow+stars(normalize(vec3(uv,2.4)),70.,.14)*.35*smoothstep(.05,.5,o),outside); return c*1.05;
}`;
/** 大黑子在画面里的位置与大小（0..1，左上角为原点），与着色器同一套算式 */
export function sunspotAt(t) {
  const smooth = (a, b, x) => { const v = Math.min(1, Math.max(0, (x - a) / (b - a))); return v * v * (3 - 2 * v); }, mix = (a, b, k) => a + (b - a) * k;
  const { axis, spin, spot, spotRadius, push } = SUN_POSE, k = smooth(5, 7.4, t), m = push.zoom ** (smooth(push.from, push.to, t) * (1 - smooth(push.hold, push.back, t))), zoom = (c, i) => push.at[i] + (c - push.at[i]) * m;
  const R = m * Math.exp(mix(Math.log(3.7 + t * 0.05), Math.log(1.52 - (t - 5) * 0.012), k)), cx = zoom(mix(-3.42 - t * 0.045, -1.74 + t * 0.01, k), 0), cy = zoom(mix(-0.86 - t * 0.012, -0.36, k), 1);
  const len = Math.hypot(...spot), [X, Y, Z] = spot.map((v) => v / len), b = t * spin;
  // turn 的逆：先绕 y 转回，再绕 z 转回
  const x1 = X * Math.cos(b) + Z * Math.sin(b), z = -X * Math.sin(b) + Z * Math.cos(b), x = x1 * Math.cos(axis) - Y * Math.sin(axis), y = x1 * Math.sin(axis) + Y * Math.cos(axis);
  // 靠近日面边缘时，沿半径方向被压扁
  const flat = Math.hypot(x, y), px = (cx + x * R) / (16 / 9) / 2 + 0.5, py = 0.5 - (cy + y * R) / 2, size = spotRadius * R, w = size * Math.hypot((x / flat) * z, y / flat), h = size * Math.hypot((y / flat) * z, x / flat);
  return { x: px, y: py, w: (w * 2) / (16 / 9) / 2, h, /** 同一比例下地球的直径，占画面高 */ earth: R / 109 };
}

export const SCENES = {
  clouds: { source: clouds, seconds: 6, samples: 1 }, ocean: { source: ocean, seconds: 6, samples: 1 }, city: { source: city, seconds: 6.5, samples: 3, blur: 0.022 },
  aurora: { source: aurora, seconds: 6, samples: 1 }, planet: { source: planet, seconds: 7, samples: 3 }, crane: { source: crane, seconds: 6, samples: 5, blur: 0.012 },
  sun: { source: sun, seconds: 11.6, samples: 1, crf: 24 },
};

export const fragment = (name) => COMMON.replace('__BLUR__', (SCENES[name].blur ?? 0).toFixed(3)) + SCENES[name].source;
