// src/gfx/shaders.js — GLSL ES 3.00. All colour is linear HDR until the composite pass.

export const QUAD_VS = `#version 300 es
in vec2 a; out vec2 uv; void main(){ uv=a*.5+.5; gl_Position=vec4(a,0.,1.); }`;

const COMMON = `
precision highp float;
uniform sampler2D uNoise;
vec4 nz(vec2 p){ return texture(uNoise,p); }
float fbm(vec2 p){ float s=0.,a=.5; for(int i=0;i<5;i++){ s+=a*texture(uNoise,p).r; p=p*2.03+vec2(.137,.291); a*=.5; } return s; }
float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
`;

/* ================= The astral laboratory ================= */
export const BG_FS = `#version 300 es
${COMMON}
in vec2 uv; out vec4 o;
uniform vec2 uRes; uniform float uT; uniform vec3 uA,uB,uC; uniform float uDanger,uPulse; uniform vec2 uPar;
uniform sampler2D uSigil;
vec3 stars(vec2 p,float sc,float th){
  vec2 g=p*sc,i=floor(g),f=fract(g)-.5; float h=hash(i);
  if(h<th) return vec3(0.); vec2 off=vec2(hash(i+3.1),hash(i+7.7))-.5; vec2 d=f-off*.6; float r=length(d);
  float tw=.55+.45*sin(uT*(1.+h*2.)+h*90.); float m=(h-th)/(1.-th);
  float core=exp(-r*r*900.)*2.2; float cross=exp(-abs(d.x)*70.)*exp(-abs(d.y)*9.)+exp(-abs(d.y)*70.)*exp(-abs(d.x)*9.);
  return (core+cross*.35*m)*tw*mix(vec3(.7,.85,1.),vec3(1.,.8,.55),hash(i+1.7))*(.4+m);
}
void main(){
  float asp=uRes.x/uRes.y; vec2 p=vec2((uv.x-.5)*asp,uv.y-.5);
  // the sky
  vec2 q=p*.32+uPar*.03; float t=uT*.004;
  float w1=fbm(q+vec2(t,-t*.6)),w2=fbm(q*1.7+vec2(w1*.55-t,w1*.4));
  float w3=fbm(q*.8-vec2(w2*.3,t));
  float neb=smoothstep(.30,.95,w2*.6+w3*.45), fil=pow(max(0.,1.-abs(w2*2.-1.05)),9.);
  vec3 col=mix(uA*.10,uA*.62,smoothstep(.95,-.1,uv.y+w3*.25));
  col+=uB*neb*neb*.62; col+=mix(uC,uB,.35)*fil*neb*.10; col*=.45+.75*exp(-dot(p*vec2(.9,1.),p*vec2(.9,1.))*2.2);
  col+=stars(p+uPar*.02,11.,.86)+stars(p+uPar*.035+4.,23.,.9)*.6+stars(p+uPar*.05+9.,43.,.93)*.35;
  // the great seal, turning behind everything
  float sz=max(.62,min(asp,1.4)*.62); vec2 s=(p-vec2(0.,.07)+uPar*.04)/sz; float r=length(s);
  if(r<1.){ float a=uT*.018; mat2 m=mat2(cos(a),-sin(a),sin(a),cos(a)); vec2 e=s*m*.5+.5; vec2 e2=s*transpose(m)*1.55*.5+.5;
    float g=texture(uSigil,e).r; if(max(abs(e2.x-.5),abs(e2.y-.5))<.5) g=max(g*.8,texture(uSigil,e2).g);
    col+=mix(uC,uB,r)*g*(.10+.35*uPulse)*smoothstep(1.,.7,r); }
  // the floor circle, in perspective
  float hz=-.235; if(p.y<hz){ float d=hz-p.y; float z=.16/(d+.018); vec2 f=vec2(p.x*z*3.6,z*1.5-1.35)*mix(1.75,1.,smoothstep(.5,1.3,asp)); float a=-uT*.03; float fr=length(f);
    float fade=smoothstep(0.,.12,d);
    col=mix(col,uA*.10,fade*.8); float refl=fbm(vec2(p.x*.5,p.y*.12)+t); col+=uB*refl*.12*fade;
    if(fr<1.9){ mat2 m=mat2(cos(a),-sin(a),sin(a),cos(a)); vec2 e=(f/1.9)*m*.5+.5; float g=texture(uSigil,e,-.5).r;
      col+=uC*(g*.9+.13*exp(-fr*fr*1.8))*fade*(.55+uPulse*1.6)*smoothstep(1.9,1.3,fr); }
  }
  col+=uC*exp(-abs(p.y-hz)*34.)*.09*exp(-p.x*p.x*2.5);
  // light falling from above
  float sh=fbm(vec2((p.x-p.y*.28)*.6,uT*.006)); col+=mix(uC,vec3(1.,.85,.6),.4)*pow(sh,3.)*smoothstep(-.35,.55,p.y)*.24;
  col=mix(col,col*vec3(1.5,.45,.35)+vec3(.09,.005,0.)*(.6+.4*sin(uT*5.)),uDanger*.75);
  o=vec4(max(col,0.),1.);
}`;

export const COPY_FS = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D uTex; void main(){ o=texture(uTex,uv); }`;

/* ================= Shelf ================= */
export const RECT_VS = `#version 300 es
in vec2 a; out vec2 q; uniform vec4 uRect; uniform vec2 uView;
void main(){ q=a*.5+.5; vec2 s=uRect.xy+q*uRect.zw; vec2 c=s/uView*2.-1.; gl_Position=vec4(c.x,-c.y,0.,1.); }`;
export const SHELF_FS = `#version 300 es
${COMMON}
in vec2 q; out vec4 o; uniform vec4 uRect; uniform vec3 uC; uniform float uN; uniform vec4 uGlow[14]; uniform float uGX[14]; uniform float uCell; uniform float uT;
void main(){
  vec2 px=q*uRect.zw; float ends=smoothstep(0.,60.,px.x)*smoothstep(0.,60.,uRect.z-px.x);
  float edge=20.; // top surface above the edge, brass lip below
  vec3 c=vec3(0.); float a=0.;
  if(px.y<edge){ float d=px.y/edge; float gr=fbm(px*vec2(.0016,.02)); c=mix(vec3(.012,.018,.035),vec3(.05,.06,.09),gr)*(.6+d*.6); a=.82*smoothstep(0.,.35,d);
    for(int i=0;i<int(uN);i++){ float dx=(px.x-uGX[i])/(uCell*.42); float dy=(px.y-edge*.42)/(edge*.55); float g=exp(-(dx*dx+dy*dy)*1.6); c+=uGlow[i].rgb*g*uGlow[i].a; c*=1.-.75*exp(-(dx*dx*5.+dy*dy*2.5)); c+=uGlow[i].rgb*g*uGlow[i].a*.6; } }
  else { float d=(px.y-edge); if(d<5.){ float v=d/5.; vec3 brass=mix(vec3(1.15,.72,.28),vec3(.22,.11,.035),v); float sp=.6+.4*sin(px.x*.012+uT*.35); c=brass*(.45+.8*pow(sp,6.)); a=1.; for(int i=0;i<int(uN);i++){ float dx=(px.x-uGX[i])/(uCell*.5); c+=uGlow[i].rgb*exp(-dx*dx*2.)*uGlow[i].a*.35; } }
    else { float v=(d-5.)/22.; a=(1.-smoothstep(0.,1.,v))*.6; } }
  o=vec4(c*a*ends,a*ends);
}`;

/* ================= Vessels ================= */
// Local space: x∈[-.5,.5]·, y 0 (base) → 1 (lip), one unit = vessel height.
export const VESSEL_VS = `#version 300 es
in vec2 a; out vec2 p; uniform vec2 uBase,uView; uniform float uH,uAng,uFlip; uniform vec2 uScale;
void main(){ vec2 l=vec2(a.x*.36,a.y*.70+.52); p=l; vec2 s=l*uScale; float c=cos(uAng),n=sin(uAng);
  vec2 r=vec2(s.x*c+s.y*n,-(s.y*c-s.x*n)*uFlip); vec2 v=(uBase+r*uH)/uView*2.-1.; gl_Position=vec4(v.x,-v.y,0.,1.); }`;

export const VESSEL_FS = `#version 300 es
${COMMON}
#define ML 7
in vec2 p; out vec4 o;
uniform sampler2D uScene,uAtlas; uniform vec2 uRes; uniform float uT,uH,uAng,uSeed,uFlip,uDpr;
uniform int uN; uniform float uLev[ML]; uniform float uBot; uniform vec3 uCol[ML]; uniform float uRole[ML],uSym[ML],uHid[ML];
uniform vec2 uUp; uniform float uWave,uSel,uDone,uLock,uStage,uFlash,uGlyph,uHint;
uniform vec3 uAccent;
float smin(float a,float b,float k){ float h=clamp(.5+.5*(b-a)/k,0.,1.); return mix(b,a,h)-k*h*(1.-h); }
float rbox(vec2 q,vec2 c,vec2 b,float r){ vec2 d=abs(q-c)-b+r; return min(max(d.x,d.y),0.)+length(max(d,0.))-r; }
float body(vec2 q){ return rbox(q,vec2(0.,.40),vec2(.142,.40),.062); }
float shape(vec2 q){ float n=rbox(q,vec2(0.,.87),vec2(.082,.10),.01); float d=smin(body(q),n,.075); return min(d,rbox(q,vec2(0.,.965),vec2(.100,.020),.016)); }
float inner(vec2 q){ float n=rbox(q,vec2(0.,.90),vec2(.066,.14),.004); return smin(rbox(q,vec2(0.,.405),vec2(.126,.385),.05),n,.075); }
vec3 bg(vec2 off){ return texture(uScene,gl_FragCoord.xy/uRes+off*vec2(1.,uRes.x/uRes.y)).rgb; }
float glyph(float id,vec2 q){ if(abs(q.x)>.5||abs(q.y)>.5) return 0.; vec2 c=vec2(mod(id,8.),floor(id/8.)); return textureLod(uAtlas,(c+vec2(q.x+.5,.5-q.y))/vec2(8.,4.),clamp(log2(900./(uH*uDpr)),0.,3.)).a; }

// Seven roles, seven temperaments. s: along the surface, y: up, both gravity-aligned.
vec3 temperament(float role,vec2 s,vec3 c,float t){
  if(role<.5){ float w=fbm(s*1.5+vec2(t*.012,0.)); float v=fbm(s*vec2(2.6,2.2)+w*.8-t*.008); return c*(.66+.62*smoothstep(.3,.75,v))+c*pow(smoothstep(.5,.8,v),2.)*.35; }           // foundational: pearl
  if(role<1.5){ vec2 g=s*13.; g.x+=.5*mod(floor(g.y),2.); vec2 i=floor(g),f=fract(g); float m=9.,m2=9.,id=0.; for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ vec2 k=vec2(x,y); vec2 r=k+.5+.38*sin(6.28*vec2(hash(i+k),hash(i+k+9.))+t*.25)-f; float d=dot(r,r); if(d<m){m2=m;m=d;id=hash(i+k+3.);}else m2=min(m2,d);} float e=sqrt(m2)-sqrt(m); return c*(.68+.55*id)+c*smoothstep(.09,0.,e)*.55; } // structural: crystal
  if(role<2.5){ vec2 g=s*vec2(44.,5.); g.y-=t*1.5*(.6+hash(vec2(floor(g.x),1.))); float h=hash(floor(g)); vec2 f=fract(g)-.5; float k=step(.72,h)*exp(-f.x*f.x*22.)*smoothstep(.5,-.1,abs(f.y)); return c*.86+(c+.35)*k*1.5; }                    // catalyst: sparks
  if(role<3.5){ float v=sin((s.y-abs(fract(s.x*7.+.5)-.5)*.13)*62.-t*3.); return c*(.86+.32*smoothstep(.1,1.,v)); }                              // transmission: chevrons
  if(role<4.5){ vec2 g=s*12.; g.y-=t*.35; vec2 i=floor(g),f=fract(g)-.5; float h=hash(i); f-=(vec2(h,hash(i+5.))-.5)*.4; float r=.16+.2*h,d=length(f); float ring=smoothstep(.06,0.,abs(d-r)); return c*(.84+.25*ring*2.)+ring*.12+exp(-dot(f-r*.4,f-r*.4)*90.)*.35; } // conversion: bubbles
  if(role<5.5){ float v=s.y*46.+sin(s.x*24.+t*.3)*.7; float b=smoothstep(.0,1.,sin(v)); return c*(.76+.36*b)+.05*b; }                        // stabilizer: strata
  float a=fbm(vec2(s.x*2.6,s.y*1.3-t*.055)); float b=fbm(vec2(s.x*3.6+a*.7,s.y*1.7-t*.1)); float f=smoothstep(.36,.68,b); return mix(c*.52,c*1.5+vec3(.22,.12,.02),f*f);                                                    // volatile: fire
}
void main(){
  float d=shape(p); float px=1./(uH*uDpr);
  float aa=smoothstep(px,-px,d);
  // halo around selected / hinted / keystone vessels, drawn outside the glass
  vec3 halo=vec3(0.); float outd=max(d,0.);
  halo+=uAccent*uSel*(exp(-outd*46.)*.5+exp(-outd*13.)*.16);
  halo+=vec3(1.,.72,.25)*uHint*(.6+.4*sin(uT*5.))*(exp(-outd*40.)*.8+exp(-outd*12.)*.2);
  halo+=vec3(1.,.13,.04)*smoothstep(.5,3.,uStage)*(.5+.5*sin(uT*(4.+uStage*3.)))*exp(-outd*18.)*.7;
  halo+=(uN>0?uCol[0]:uAccent)*(uDone*.16+uFlash*1.6)*exp(-outd*15.);
  float topFade=smoothstep(1.2,1.03,p.y);
  if(aa<=0.){ o=vec4(halo*topFade,0.); return; }

  float R=.142; float hw=p.y<.80?R:mix(R,.082,smoothstep(.78,.85,p.y)); if(p.y>.945) hw=.100;
  float nx=clamp(p.x/hw,-1.,1.),nzz=sqrt(max(0.,1.-nx*nx));
  float e=smoothstep(-.045,0.,d); vec2 refr=vec2(nx*abs(nx)*.02+e*nx*.03,0.)*uFlip;
  vec3 back=bg(refr);
  float din=inner(p); float inA=smoothstep(px,-px,din);
  vec3 col=back*mix(vec3(.80,.86,.93),vec3(.42,.5,.62),e*e);
  col+=uAccent*.012;

  // ---------- liquid ----------
  if(inA>0. && uN>0){
    vec2 u=normalize(uUp),ut=vec2(u.y,-u.x); vec2 c0=vec2(0.,.4); float h=dot(p-c0,u),s=dot(p-c0,ut);
    float wob=uWave*(sin(s*34.+uT*11.)+.6*sin(s*57.-uT*15.))*.006;
    float RI=.126; float sx=clamp(p.x/(p.y<.8?RI:mix(RI,.066,smoothstep(.79,.86,p.y))),-1.,1.); float bow=sqrt(max(0.,1.-sx*sx)); float tilt=abs(u.x);
    float ell=.017*(1.-tilt*.85);
    float surf=uLev[uN-1]+wob; float front=surf-ell*bow, backE=surf+ell*bow;
    float ih=h; int k=-1; float lo=uBot;
    for(int i=0;i<uN;i++){ float b=uLev[i]+(i==uN-1?wob:0.)-ell*bow; if(ih<b){ k=i; lo=i==0?uBot:uLev[i-1]; break; } }
    if(k>=0){
      vec3 c=uCol[k]; float hi=uLev[k]; float hid=uHid[k];
      vec2 sp=vec2(sx*.15*(1.+.35*(1.-bow)),h)+uSeed*vec2(.37,.11);
      vec3 L=temperament(uRole[k],sp,c,uT+uSeed*7.);
      // depth through a round column: dense edges, luminous core, light coming from behind-left
      float core=bow; float lit=.13+.74*pow(core,.9)+.30*exp(-pow((sx+.36)*2.3,2.));
      L*=lit; L+=c*c*.20*core*core;
      L=mix(L,back*c*1.6+c*.2,.10);
      // where two elements meet, a thin bright boundary
      float seamT=(hi-ell*bow)-ih; if(k<uN-1) L+=c*.55*exp(-seamT*seamT*42000.)*core;
      float seamB=ih-(lo-(k>0?ell*bow:0.)); L*=1.-.38*exp(-max(seamB,0.)*75.)*(k>0?1.:.5);
      // rising micro-bubbles
      vec2 g=vec2(sx*3.,h*11.); g.y+=hash(vec2(floor(g.x),uSeed))*9.-uT*(.3+.35*hash(vec2(floor(g.x),2.))); float bh=hash(floor(g)+floor(uSeed*31.)); vec2 bf=fract(g)-.5; bf.x-=(bh-.5)*.5; bf*=vec2(1.,2.2); L+=(c+.3)*step(.78,bh)*exp(-dot(bf,bf)*240.)*.55;
      if(hid>.5){ float m=fbm(vec2(sx*.45,h*1.4)+vec2(uT*.011,uSeed)); float m2=fbm(vec2(sx*.7-m,h*2.2-uT*.02)); vec3 v=mix(vec3(.010,.012,.028),vec3(.060,.050,.115),smoothstep(.35,.8,m2)); v*=.45+.7*core; float mid=(hi+lo)*.5-ell*.7; float q=glyph(30.,vec2(s,h-mid)/.115); v+=mix(uAccent,vec3(.8,.75,1.),.6)*q*(.34+.1*sin(uT*1.3+uSeed*9.+h*8.)); L=mix(L,v,hid); }
      else { float mid=(max(lo,uBot)+hi)*.5-ell*.7; float room=smoothstep(.055,.10,hi-lo); float q=glyph(uSym[k],vec2(s,h-mid)/.135); float lum=dot(c,vec3(.3,.59,.11)); vec3 ink=lum>.34?c*.025:c*.9+.62; L=mix(L,ink,q*room*uGlyph*(1.-tilt)*.96); }
      if(uHid[k]<-.5) { float pu=.5+.5*sin(uT*4.6); L=L*(.85+.75*pu)+c*pu*.35*core+vec3(.9,.25,.04)*pow(1.-core,2.)*(.25+.6*pu); } // the reagent that is about to turn
      L*=1.+uDone*(.22+.10*sin(uT*1.7+uSeed*8.))+uFlash*2.4;
      col=mix(col,L,inA);
    } else if(ih<backE && uN>0){
      // the visible disc of the surface itself
      vec3 c=uHid[uN-1]>.5?vec3(.16,.15,.26):uCol[uN-1]; float rim=smoothstep(.0,1.,(ih-front)/max(backE-front,1e-4));
      vec3 S=c*(.80+.5*rim)+.05; S+=pow(max(0.,1.-abs(sx+.3)*1.7),3.)*.25; S*=1.+uDone*.25+uFlash*2.4;
      col=mix(col,S,inA);
    } else { // light from the liquid climbing the empty glass
      col+=uCol[uN-1]*exp(-(ih-backE)*26.)*.10*inA; }
    col+=uCol[0]*(1.-inA)*exp(-max(p.y,0.)*22.)*.55; // base glass catches the colour
  }

  // ---------- glass ----------
  float wall=(1.-inA);
  float fres=pow(abs(nx),5.); vec3 sky=mix(vec3(.55,.72,1.),uAccent,.35);
  col+=sky*fres*.17; col+=sky*wall*.035;
  float inBody=smoothstep(.035,.09,p.y)*smoothstep(.83,.74,p.y);
  float soft=exp(-pow((nx+.62)*8.5,2.))*inBody; float thin=exp(-pow((nx-.70)*17.,2.))*smoothstep(.12,.22,p.y)*smoothstep(.70,.55,p.y);
  col+=vec3(.92,.97,1.)*(soft*.42+thin*.28);
  col+=vec3(.9,.96,1.)*exp(-pow((p.y-.795-.03*nzz)*46.,2.))*exp(-pow((nx+.35)*2.6,2.))*.33; // shoulder catch-light
  float lip=smoothstep(.942,.948,p.y); col+=lip*(vec3(.10,.13,.19)*(.2+.8*nzz)*(.6+.8*smoothstep(.945,.985,p.y))+vec3(.9,.96,1.)*(exp(-pow((nx+.5)*6.,2.))*.6+exp(-pow((nx-.62)*11.,2.))*.25));
  col+=vec3(.7,.8,1.)*exp(-pow((p.y-.013)*110.,2.))*nzz*.30;
  col*=mix(1.,.55,smoothstep(-.010,0.,d));                        // a crisp dark contour
  col+=sky*exp(-pow((d+.006)*320.,2.))*(.10+.12*smoothstep(-.4,.9,-nx));

  // ---------- states ----------
  if(uStage>0.){ vec2 c=p*vec2(5.,5.)+uSeed*3.; float a=texture(uNoise,c*.09).g,b=texture(uNoise,c*.21+a*.12).b; float crack=smoothstep(.028*uStage,.0,abs(a-b)); col+=vec3(1.7,.42,.12)*crack*(.25+.35*uStage)*(.6+.4*sin(uT*(5.+3.*uStage)))*step(p.y,.82); }
  if(uLock>0.){ // wax-sealed: cork, wax and a dead stillness
    float g=dot(col,vec3(.3,.59,.11)); col=mix(col,vec3(g)*vec3(.62,.68,.85)*.62,uLock*.72);
  }
  o=vec4(col*aa+halo*(1.-aa)*topFade,aa);
}`;

// Stoppers are their own small shape so they can pop, drop and glow independently.
export const STOPPER_FS = `#version 300 es
${COMMON}
in vec2 p; out vec4 o; uniform float uT,uH,uDpr,uKind,uDrop,uFlash,uSeed,uSym; uniform vec3 uTint; uniform sampler2D uAtlas;
float rbox(vec2 q,vec2 c,vec2 b,float r){ vec2 d=abs(q-c)-b+r; return min(max(d.x,d.y),0.)+length(max(d,0.))-r; }
float glyph(float id,vec2 q){ if(abs(q.x)>.5||abs(q.y)>.5) return 0.; vec2 c=vec2(mod(id,8.),floor(id/8.)); return textureLod(uAtlas,(c+vec2(q.x+.5,.5-q.y))/vec2(8.,4.),clamp(log2(900./(uH*uDpr)),0.,3.)).a; }
void main(){ vec2 q=p-vec2(0.,uDrop); float px=1./(uH*uDpr); vec3 c; float d;
  if(uKind<.5){ // gold and gem: this one is finished
    float neck=rbox(q,vec2(0.,.972),vec2(.074,.030),.01),cap=rbox(q,vec2(0.,1.012),vec2(.094,.016),.012); vec2 g=q-vec2(0.,1.062); float gem=max(abs(g.x)*.86+abs(g.y)*.72,abs(g.y))-.040; d=min(min(neck,cap),gem);
    float nx=clamp(q.x/.094,-1.,1.); vec3 gold=mix(vec3(.30,.14,.03),vec3(1.25,.80,.30),pow(sqrt(max(0.,1.-nx*nx)),1.4)); gold+=vec3(1.4,1.1,.7)*exp(-pow((nx+.45)*6.,2.)); gold*=.75+.35*step(.5,fract(q.y*70.));
    float fac=step(0.,g.x*g.y)*.5+step(g.x,0.)*.35; c=gem<min(neck,cap)?uTint*(.7+fac)*(1.1+.35*sin(uT*2.+uSeed*7.))+.12:gold; c*=1.+uFlash*2.;
  } else { // cork under poured wax, stamped shut
    float ck=rbox(q,vec2(0.,1.03),vec2(.070,.045),.012); float drip=.018*sin(q.x*70.+uSeed*9.)+.012*sin(q.x*131.); float wax=max(rbox(q,vec2(0.,.955),vec2(.112,.056),.02),-(q.y-.915-drip*.9)); float seal=length((q-vec2(0.,.90))*vec2(1.,1.))-.052; d=min(min(ck,wax),seal);
    float nx=clamp(q.x/.11,-1.,1.),s=sqrt(max(0.,1.-nx*nx)); float n=texture(uNoise,q*vec2(1.6,2.8)).r;
    c=ck<min(wax,seal)?mix(vec3(.20,.10,.045),vec3(.55,.33,.16),s)*(.7+.6*n):mix(vec3(.10,.006,.012),vec3(.52,.035,.05),s)+exp(-pow((nx+.4)*6.,2.))*vec3(.5,.25,.25);
    if(seal<0.){ float r=length(q-vec2(0.,.90))/.052; c=vec3(.46,.03,.045)*(.75+.35*(q.y-.86)/.08)*(1.-.45*smoothstep(.72,.8,r)*smoothstep(.92,.84,r)); c+=vec3(1.1,.62,.25)*glyph(uSym,(q-vec2(0.,.90))/.082)*.8; }
  }
  float a=smoothstep(px,-px,d); o=vec4(c*a,a);
}`;

/* ================= Falling liquid ================= */
export const STREAM_VS = `#version 300 es
in vec3 a; out vec2 q; uniform vec2 uView; void main(){ q=vec2(a.z,0.); vec2 c=a.xy/uView*2.-1.; gl_Position=vec4(c.x,-c.y,0.,1.); }`;
export const STREAM_FS = `#version 300 es
${COMMON}
in vec2 q; out vec4 o; uniform vec3 uCol; uniform float uT;
void main(){ float n=q.x; float z=sqrt(max(0.,1.-n*n)); float fl=texture(uNoise,vec2(n*.1,gl_FragCoord.y*.0016+uT*1.4)).r; vec3 c=uCol*(.35+.95*z)*(.8+.5*fl); c+=exp(-pow((n+.38)*5.,2.))*.65; float a=smoothstep(1.,.82,abs(n)); o=vec4(c*a,a); }`;

/* ================= Particles ================= */
export const PART_VS = `#version 300 es
in vec2 a; in vec4 i0; in vec4 i1; in vec2 i2; out vec2 q; out vec4 c; flat out float kind; uniform vec2 uView;
void main(){ q=a; c=i1; kind=i2.x; float s=sin(i0.w),k=cos(i0.w); vec2 e=a*i0.z; e.x*=i2.y; e=vec2(e.x*k-e.y*s,e.x*s+e.y*k); vec2 v=(i0.xy+e)/uView*2.-1.; gl_Position=vec4(v.x,-v.y,0.,1.); }`;
export const PART_FS = `#version 300 es
precision highp float; in vec2 q; in vec4 c; flat in float kind; out vec4 o;
void main(){ float r=length(q); float a;
  if(kind<.5){ a=exp(-r*r*4.5); o=vec4(c.rgb*a*c.a,0.); }               // glow (additive)
  else if(kind<1.5){ a=smoothstep(1.,.8,r); float h=exp(-dot(q+vec2(.3,.35),q+vec2(.3,.35))*9.); o=vec4((c.rgb*(1.1-r*.55)+h*.8)*a*c.a,a*c.a); } // droplet
  else if(kind<2.5){ a=smoothstep(.12,0.,abs(r-.86))*smoothstep(1.,.9,r); o=vec4(c.rgb*a*c.a,0.); } // ring
  else if(kind<3.5){ a=step(abs(q.x)+abs(q.y)*.7,.9); o=vec4((c.rgb*.6+vec3(.6,.75,.9)*(q.x*.4+.4))*a*c.a,a*c.a*.8); } // shard
  else { a=exp(-abs(q.y)*9.)*exp(-abs(q.x)*2.6)+exp(-abs(q.x)*9.)*exp(-abs(q.y)*2.6); o=vec4(c.rgb*a*c.a,0.); } // star
}`;

/* ================= Post ================= */
export const DOWN_FS = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx; uniform float uFirst;
vec3 s(vec2 d){ return texture(uTex,uv+d*uPx).rgb; }
void main(){ vec3 c=s(vec2(0.))*.25+(s(vec2(-1.,-1.))+s(vec2(1.,-1.))+s(vec2(-1.,1.))+s(vec2(1.,1.)))*.125+(s(vec2(-2.,0.))+s(vec2(2.,0.))+s(vec2(0.,-2.))+s(vec2(0.,2.)))*.0625;
  if(uFirst>.5){ float l=max(c.r,max(c.g,c.b)); float k=max(0.,l-.72); c*=k*k/(k+.35)/max(l,1e-4); c=min(c,vec3(6.)); } o=vec4(c,1.); }`;
export const UP_FS = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx;
void main(){ vec3 c=vec3(0.); for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ float w=(2.-abs(float(x)))*(2.-abs(float(y)))/16.; c+=texture(uTex,uv+vec2(x,y)*uPx).rgb*w; } o=vec4(c,1.); }`;
export const FINAL_FS = `#version 300 es
${COMMON}
in vec2 uv; out vec4 o; uniform sampler2D uScene,uBloom,uBlur; uniform vec2 uRes; uniform float uT,uFocus,uFade; uniform vec4 uWave; uniform vec2 uShake;
vec3 aces(vec3 x){ return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
void main(){ vec2 p=uv+uShake; vec2 asp=vec2(uRes.x/uRes.y,1.);
  vec2 d=(p-uWave.xy)*asp; float r=length(d); float w=uWave.z>0.?exp(-pow((r-uWave.z)*16.,2.))*uWave.w:0.; p-=normalize(d+1e-5)*w*.028/asp;
  vec2 v=uv-.5; float ca=dot(v,v)*.0030+w*.006;
  vec3 c=vec3(texture(uScene,p+v*ca).r,texture(uScene,p).g,texture(uScene,p-v*ca).b);
  vec3 bl=texture(uBloom,p).rgb; c+=bl*.42;
  if(uFocus>0.){ vec3 f=texture(uBlur,p).rgb; c=mix(c,f*.42,uFocus*.93); }
  c+=w*vec3(.25,.3,.4); c*=1.-.55*pow(length(v*vec2(.95,1.))*1.35,2.8);
  c=aces(c*1.08); c=pow(c,vec3(1./2.2)); c+=(hash(gl_FragCoord.xy+fract(uT)*91.)-.5)*.018; o=vec4(c*uFade,1.); }`;

/* ================= The Marketing Alchemist ================= */
export const MA_VS = `#version 300 es
in vec2 a; out vec2 q; uniform vec4 uRect; uniform vec2 uView; uniform float uLean;
void main(){ q=a*.5+.5; q.y=1.-q.y; vec2 s=uRect.xy+vec2(q.x,q.y)*uRect.zw; s.x+=uLean*(1.-q.y)*uRect.w; vec2 c=s/uView*2.-1.; gl_Position=vec4(c.x,-c.y,0.,1.); }`;
export const MA_FS = `#version 300 es
precision highp float; in vec2 q; out vec4 o; uniform sampler2D uTex,uPrev; uniform float uMix,uT,uTalk,uAlpha,uTemper; uniform vec3 uRim;
// A drawing, breathing: chest swell, drifting hair, a nod when he speaks.
vec2 live(vec2 p){ float br=sin(uT*1.55); vec2 m=p;
  float chest=exp(-pow((p.y-.56)*4.2,2.)); m.x+=(p.x-.5)*-.012*br*chest; m.y+=.0045*br*smoothstep(1.,.25,p.y);
  float head=smoothstep(.47,.34,p.y); float nod=uTalk*(sin(uT*9.)*.0032+sin(uT*5.3)*.0024); m.y+=nod*head; m.x+=sin(uT*.8)*.0035*head;
  float hair=smoothstep(.17,.01,p.y)+smoothstep(.13,.24,abs(p.x-.52))*smoothstep(.36,.22,p.y)*.6; m.x+=(sin(uT*1.9+p.x*17.+p.y*9.)*.0040+sin(uT*3.1+p.y*31.)*.0018)*hair*(1.+uTemper*2.); m.y+=sin(uT*2.3+p.x*23.)*.0022*hair;
  m.x+=(fract(sin(floor(uT*40.)*12.98)*4375.)-.5)*.004*uTemper; return m; }
void main(){ vec2 p=live(q); vec4 c=mix(texture(uPrev,p),texture(uTex,p),uMix); vec2 e=vec2(.007,.0);
  float a1=mix(texture(uPrev,p-e).a,texture(uTex,p-e).a,uMix),a2=mix(texture(uPrev,p+e).a,texture(uTex,p+e).a,uMix);
  vec3 col=c.rgb; col+=uRim*max(0.,c.a-a2)*.75+vec3(1.,.72,.35)*max(0.,c.a-a1)*.35; col=mix(col,col*uRim*1.15+col*.25,.10); 
  float gl=smoothstep(.02,.0,abs(q.x-q.y*.6-fract(uT*.11)*3.+.6)); float goggle=smoothstep(.0,.25,c.g-max(c.r,c.b)); col+=gl*goggle*.6;
  float f=smoothstep(1.,.80,q.y)*uAlpha; o=vec4(col*c.a*f,c.a*f); }`;
