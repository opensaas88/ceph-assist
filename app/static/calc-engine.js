/* Moteur du calculateur Ceph pour Proxmox VE (repris tel quel du calculateur d'origine). */
const TYPES={
 nvme:{n:'SSD NVMe TLC',c:'nvme',s:[.96,1.6,1.92,3.2,3.84,6.4,7.68,12.8,15.36,30.72],m:'Samsung PM9D3a, Micron 7500, Kioxia CD8P, Solidigm D7-P5520',w:900,t:[4,6]},
 qlc:{n:'SSD NVMe QLC (grande capacité)',c:'nvme',s:[7.68,15.36,30.72,61.44,122.88,245.76],m:'Solidigm D5-P5336, Micron 6600 ION',w:500,t:[4,6]},
 sas:{n:'SSD SAS',c:'ssd',s:[.96,1.6,1.92,3.2,3.84,6.4,7.68,15.36,30.72],m:'Samsung PM1653, Kioxia PM7',w:400,t:[2,3]},
 sata:{n:'SSD SATA',c:'ssd',s:[.48,.96,1.92,3.84,7.68],m:'Samsung PM893, Micron 5400, Solidigm D3-S4520',w:200,t:[1,2]},
 hdd:{n:'HDD 7 200 tr/min (CMR)',c:'hdd',s:[2,4,6,8,10,12,14,16,18,20,22,24,26,28,30,32],m:'Seagate Exos, Toshiba MG, WD Ultrastar. Évitez les modèles SMR.',w:60,t:[1,1]},
 h10:{n:'HDD SAS 10 000 tr/min',c:'hdd',s:[.6,1.2,1.8,2.4],m:'Gamme en fin de vie : un SSD SATA est préférable.',w:60,t:[1,1]}};
const PROTS=['r:3:2','r:4:2','r:2:2','r:2:1','e:2:1','e:2:2','e:3:2','e:3:3','e:4:2','e:4:3','e:5:3','e:6:2','e:6:3','e:8:2','e:8:3','e:8:4'];
const P=id=>{const[a,x,y]=id.split(':');const k=+x,m=+y;return a=='r'?{id,ec:0,k:1,w:k,min:m,n:`Réplication ${k}/${m}`}:{id,ec:1,k,m,w:k+m,min:m>1?k+1:k,n:`EC ${k}+${m}`}};
// plus grand X (volume par fragment) tel que somme des places >= w·X ; renvoie w·X
function solve(units,w,p,size){let lo=0,hi=units.reduce((a,u)=>a+u,0)*size/w;
 for(let i=0;i<60;i++){const X=(lo+hi)/2;const s=units.reduce((a,u)=>a+Math.min(u*Math.min(size,X),p*X),0);s>=w*X*(1-1e-12)?lo=X:hi=X}return lo*w}
const domOf=(t,pr)=>t.dom=='2h'&&!pr.ec||t.dom=='room'&&pr.id!='r:4:2'?'host':t.dom;
// hosts : [{i,d}] ; renvoie l'espace brut plaçable (0 si impossible)
function eff(hosts,t,pr){const dom=domOf(t,pr),z=t.size,h=hosts.filter(x=>x.d>0);
 if(dom=='room'){const a=[0,1].map(r=>{const u=h.filter(x=>x.i%2==r).map(x=>x.d);return u.length<2?0:solve(u,2,1,z)});return 2*Math.min(...a)}
 if(dom=='osd'){const n=h.reduce((a,x)=>a+x.d,0);return n<pr.w?0:n*z}
 if(dom=='rack'){const u={};h.forEach(x=>u[x.i%t.racks]=(u[x.i%t.racks]||0)+x.d);const v=Object.values(u);return v.length<pr.w?0:solve(v,pr.w,1,z)}
 const p=dom=='2h'?2:1;if(h.reduce((a,x)=>a+Math.min(x.d,p),0)<pr.w)return 0;
 return solve(h.map(x=>x.d),pr.w,p,z)}
const lose=(h,n)=>{const s=[...h].sort((a,b)=>b.d-a.d);return s.slice(n)};
const loseDisk=h=>{const s=[...h].sort((a,b)=>a.d-b.d);return s.map((x,i)=>i?x:{...x,d:x.d-1})};
function calc(g,t,id){const pr=P(id),dom=domOf(t,pr),counts=t.uneven&&t.uneven.length==g.N?t.uneven:Array(g.N).fill(t.d);
 const hosts=counts.map((d,i)=>({i,d})),raw=counts.reduce((a,b)=>a+b,0)*t.size,full=eff(hosts,t,pr);
 const p=dom=='2h'?2:1,need=dom=='room'?4:dom=='osd'?1:dom=='rack'?pr.w:Math.ceil(pr.w/p);
 const heal1=eff(lose(hosts,1),t,pr)>0,heal2=eff(lose(hosts,2),t,pr)>0,hd=eff(loseDisk(hosts),t,pr);
 let cap=full*t.fill/100,why='fill';
 const lim=(e,w)=>{if(e*.85<cap){cap=e*.85;why=w}};
 if(t.res=='2'&&heal2)lim(eff(lose(hosts,2),t,pr),'2');
 else if(t.res!='0'&&t.res!='d'&&heal1)lim(eff(lose(hosts,1),t,pr),'1');
 else if(t.res!='0'&&hd>0)lim(hd,'d');
 const q=Math.floor((g.N-1)/2),mon=g.N>=5?2:1;
 const big=Math.max(...counts);
 const lost=n=>dom=='osd'?Math.min(pr.w,n*big):n*p;
 const tol=x=>{let n=0;while(n<g.N&&lost(n+1)<=x)n++;return n};
 const io=full?Math.min(tol(pr.w-pr.min),q,mon):0,safe=full?tol(pr.w-pr.k):0;
 const used=cap*1;return{pr,dom,hosts,raw,full,p,need,heal1,heal2,hd,cap:used,why,use:used*(1-t.ov/100)*pr.k/pr.w,io,safe,lost,q,mon,ratio:pr.k/pr.w,osds:counts.reduce((a,b)=>a+b,0)}}
function reco(g,t){const n=t.dom=='rack'?Math.min(t.racks,g.N):g.N;
 if(t.dom=='room')return'r:4:2';if(t.dom=='2h')return g.N>=4?'e:5:3':'e:3:3';
 if(t.dom=='osd'||t.use=='vm')return'r:3:2';
 if(t.use=='file')return n>=7?'e:4:2':'r:3:2';
 return n>=10?'e:6:3':n>=7?'e:4:2':n==6?'e:3:2':n==5?'e:2:2':'r:3:2'}
function verdict(g,t,c){const pr=c.pr;if(!c.full)return['no',c.need>g.N||c.dom=='rack'?`Impossible : il faut ${c.need} ${c.dom=='rack'?'racks':'nœuds'}`:'Impossible avec ces disques'];
 if(pr.id=='r:2:1')return['warn','Dangereux : perte de données possible'];
 if(pr.id=='r:2:2')return['warn','Déconseillé : arrêt dès une panne'];
 if(pr.ec&&pr.m==1)return['warn','Déconseillé : une seule panne tolérée'];
 if(c.dom=='osd')return['warn','Labo : un nœud perdu peut tout bloquer'];
 if(c.io<1)return['warn','Un nœud perdu arrête les écritures'];
 if(pr.id==reco(g,t))return['rec','Recommandé'];
 if(pr.ec&&(pr.m>3||pr.k>8))return['warn','Déconseillé par Ceph : profil trop large'];
 if(c.dom=='2h'&&pr.ec)return['ok','Expert : règle CRUSH spécifique'];
 if(pr.ec&&t.use=='vm')return['ok',TYPES[t.type].c=='hdd'?'Trop lent pour des VM sur HDD':'Possible, plus lent que 3/2 pour des VM'];
 if(!c.heal1)return['ok','Possible, sans nœud de secours'];
 if(pr.id=='r:4:2')return['ok','Très sûr, coûteux en espace'];
 return['ok','Adapté']}
function disksFor(g,t,target,id){for(let d=1;d<=60;d++){if(calc(g,{...t,d,uneven:null},id).use*t.comp>=target)return d}return 0}
function pgs(osds,w){return Math.max(32,2**Math.round(Math.log2(osds*100/w)))}
