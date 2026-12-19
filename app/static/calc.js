/* ============ Calculateur : gabarit aux couleurs de Ceph Assist ============ */
function calcView() {
  const v = document.getElementById("view");
  v.innerHTML = `
<div class="calc">
  <div class="row" style="align-items:center">
    <div><div class="sub" style="font-size:13px">Dimensionnement</div><h1>Calculateur Ceph pour Proxmox VE</h1></div>
    <div class="crow"><span class="s">Exemples</span><button class="b" data-pre="0">3 nœuds SSD</button><button class="b" data-pre="1">5 nœuds NVMe</button><button class="b" data-pre="2">NVMe + HDD</button>
      <button class="btnp" id="calcfrom" type="button">Partir de mon cluster</button></div>
  </div>
  <div class="cmain">
    <form class="ctl card" id="ctl">
      <div class="cseg"><button type="button" class="b" data-mode="hw">J'ai des disques</button><button type="button" class="b" data-mode="need">J'ai un besoin</button></div>
      <div id="needbox" class="cf" hidden><div class="two"><div class="cf"><label for="need">Données à stocker (To)</label><input id="need" type="number" min="0.1" step="any"></div><div class="cf"><label for="growth">Croissance par an (%)</label><input id="growth" type="number" min="0" max="200"></div></div>
        <div class="cf"><label for="years">Durée prévue (années)</label><input id="years" type="number" min="0" max="10"></div><p class="s" id="needmsg"></p></div>
      <div class="cf"><label for="N">Nombre de nœuds</label><div class="st"><button type="button" class="b" data-st="N,-1" aria-label="Un nœud de moins">−</button><input id="N" type="number" min="3" max="32"><button type="button" class="b" data-st="N,1" aria-label="Un nœud de plus">+</button></div></div>
      <div class="cf"><span class="l">Groupe de disques</span><div class="crow" id="tabs"></div></div>
      <div class="cf"><label for="type">Type de disque</label><select id="type"></select><p class="s" id="models"></p></div>
      <div class="two"><div class="cf"><label for="size">Taille</label><select id="size"></select></div>
        <div class="cf" id="dbox"><label for="d">Disques par nœud</label><div class="st"><button type="button" class="b" data-st="d,-1" aria-label="Un disque de moins">−</button><input id="d" type="number" min="1" max="60"><button type="button" class="b" data-st="d,1" aria-label="Un disque de plus">+</button></div></div></div>
      <div class="cf" id="cbox" hidden><label for="csize">Taille personnalisée (To)</label><input id="csize" type="number" min="0.1" step="any"></div>
      <div class="cf"><span class="l">Usage</span><div class="cseg"><button type="button" class="b" data-use="vm">VM et conteneurs</button><button type="button" class="b" data-use="file">Fichiers</button><button type="button" class="b" data-use="arch">Archives</button></div></div>
      <div class="cf"><label for="prot">Protection</label><select id="prot"></select></div>
      <details id="adv"><summary>Réglages avancés</summary>
        <div class="cf"><label for="dom">Domaine de panne</label><select id="dom"><option value="host">Nœud (recommandé)</option><option value="rack">Rack</option><option value="room">2 salles, réplication 4/2</option><option value="2h">2 fragments EC par nœud (expert)</option><option value="osd">Disque (labo uniquement)</option></select></div>
        <div class="cf" id="rbox" hidden><label for="racks">Nombre de racks</label><input id="racks" type="number" min="2" max="16"></div>
        <div class="cf"><label for="res">Espace gardé pour reconstruire après</label><select id="res"><option value="1">la perte d'un nœud (recommandé)</option><option value="2">la perte de deux nœuds</option><option value="d">la perte d'un disque</option><option value="0">rien : remplissage maximal</option></select></div>
        <div class="cf"><label for="net">Réseau Ceph par nœud</label><select id="net"><option value="1">1 Gbit/s</option><option value="10">10 Gbit/s</option><option value="25">25 Gbit/s</option><option value="40">40 Gbit/s</option><option value="50">2 × 25 Gbit/s</option><option value="100">100 Gbit/s</option><option value="200">2 × 100 Gbit/s</option></select></div>
        <div class="cf" id="ubox"><label for="uneven">Nœuds inégaux : disques par nœud</label><input id="uneven" placeholder="ex. 6, 6, 4, 4" inputmode="text"></div>
        <div class="two"><div class="cf"><label for="fill">Remplissage max (%)</label><input id="fill" type="number" min="40" max="85"></div><div class="cf"><label for="ov">Métadonnées (%)</label><input id="ov" type="number" min="0" max="15" step="any"></div></div>
        <div class="two"><div class="cf"><label for="comp">Compression (×)</label><input id="comp" type="number" min="1" max="4" step="any"></div><div class="cf"><label for="price">Prix d'un disque (€)</label><input id="price" type="number" min="0" step="any" placeholder="facultatif"></div></div>
        <div class="two"><div class="cf"><label for="opd">OSD par disque</label><select id="opd"><option>1</option><option>2</option></select></div><div class="cf"><label for="enc">Chiffrement</label><select id="enc"><option value="0">Non</option><option value="1">Oui</option></select></div></div>
        <div class="cf" id="dbbox"><label for="db">DB/WAL sur SSD séparé</label><select id="db"><option value="1">Oui (recommandé)</option><option value="0">Non</option></select></div>
        <div class="crow" style="margin-top:12px"><button type="button" class="b" id="reset">Tout réinitialiser</button></div>
      </details>
    </form>
    <section class="res card" aria-live="polite">
      <div class="big"><div><p id="lab" class="s"></p><div id="use"></div></div>
        <div><div class="kp" id="kp"></div><div class="crow" style="margin-top:10px"><button class="b" id="unit"></button><button class="b" id="copy">Copier le résumé</button></div></div></div>
      <div id="nodes"></div>
      <div class="lg"><span><i class="d1"></i>Données</span><span><i class="d2"></i>Redondance</span><span><i class="d3"></i>Réserve et marge</span></div>
      <div id="sim"></div>
      <p class="s" id="why" style="margin-top:12px"></p>
    </section>
  </div>

  <section class="card">
    <h2 id="cmph"></h2><p class="s">Même matériel, même réserve. Clique sur une protection pour l'appliquer. « Sans coupure » compte les nœuds perdus en même temps pendant que les VM continuent d'écrire.</p>
    <div style="overflow-x:auto"><table id="cmp"><thead><tr><th>Protection<th>Capacité utile<th class="r">Rendement<th class="r">Nœuds min.<th class="r">Sans coupure<th class="r">Sans perte<th>Avis</tr></thead><tbody></tbody></table></div>
    <form id="cust" class="crow" style="margin-top:16px"><label for="ck">Autre profil EC : k</label><input id="ck" class="in" type="number" min="2" max="20" value="5" style="width:80px"><label for="cm">m</label><input id="cm" class="in" type="number" min="1" max="8" value="2" style="width:80px"><button class="b">Appliquer</button></form>
  </section>

  <div class="cols">
    <section class="card"><h2>Matériel à prévoir par nœud</h2><p class="s">Pour Ceph seul, tous groupes de disques compris. Ajoute les besoins de tes VM et de Proxmox.</p><dl id="hw"></dl></section>
    <section class="card"><h2 id="chkh"></h2><ul id="chk"></ul></section>
  </div>

  <section class="card">
    <div class="row" style="align-items:center"><div><h2>Commandes pour créer ce cluster</h2><p class="s">Adapte réseaux et noms de disques. « osd create » efface le disque indiqué.</p></div>
      <div class="crow"><button class="b" id="copyc">Copier les commandes</button><button class="btnp" id="mkpool" type="button">Créer ce pool dans le cluster</button></div></div>
    <pre id="cmd" class="log" style="margin-top:12px"></pre>
  </section>

  <details class="card"><summary>Quelle protection selon le nombre de nœuds</summary>
    <div style="overflow-x:auto"><table class="scrollt"><thead><tr><th>Nœuds<th>VM et conteneurs<th>Fichiers<th>Archives<th>À savoir</tr></thead><tbody>
    <tr><td>3<td>3/2<td>3/2<td>3/2<td>Un nœud perdu : service maintenu, mais pas de reconstruction avant son retour.</tr>
    <tr><td>4<td>3/2<td>3/2<td>3/2<td>Premier palier où Ceph se répare seul après la perte d'un nœud.</tr>
    <tr><td>5<td>3/2<td>3/2<td>EC 2+2<td>5 MON possibles : le quorum survit à deux nœuds perdus.</tr>
    <tr><td>6<td>3/2<td>3/2<td>EC 3+2<td>EC 4+2 possible, sans nœud de secours.</tr>
    <tr><td>7 à 9<td>3/2<td>EC 4+2<td>EC 4+2<td>Bon équilibre : 67 % de rendement et un nœud de secours.</tr>
    <tr><td>10 et +<td>3/2<td>EC 4+2<td>EC 6+3<td>Même rendement que 4+2, avec un nœud perdu de plus toléré.</tr></tbody></table></div></details>
  <details class="card"><summary>Toutes les options Ceph et leur prise en charge dans Proxmox</summary>
    <div style="overflow-x:auto"><table class="scrollt"><thead><tr><th>Option<th>Dans Proxmox<th>Conseil</tr></thead><tbody>
    <tr><td>Réplication 2 à 7 copies<td>Interface et pveceph<td>3/2 par défaut. Ne mets jamais min_size à 1.</tr>
    <tr><td>Erasure coding ISA-L ou Jerasure<td>pveceph en ligne de commande<td>Pool de métadonnées répliqué créé avec. k et m ne changent plus ensuite.</tr>
    <tr><td>EC LRC, SHEC, CLAY<td>Profil Ceph créé à la main<td>Cas particuliers. Incompatibles avec FastEC.</tr>
    <tr><td>FastEC (Tentacle)<td>Activation manuelle par pool<td>Accélère l'EC, mais irréversible. Proxmox le juge encore trop jeune pour la production.</tr>
    <tr><td>Plusieurs fragments EC par nœud<td>Profil Ceph créé à la main (Squid ou plus récent)<td>Expert. Les conteneurs LXC passent par krbd : vérifie la compatibilité avant.</tr>
    <tr><td>Classes hdd, ssd, nvme<td>Interface et règles CRUSH<td>Un pool par classe. Applique une règle de classe à tous les pools, ou à aucun.</tr>
    <tr><td>Deux salles (stretch)<td>Configuration CRUSH manuelle<td>4/2, deux copies par salle, et un MON arbitre dans un troisième lieu.</tr>
    <tr><td>CephFS<td>Interface et pveceph<td>Métadonnées répliquées sur SSD, au moins 2 MDS.</tr>
    <tr><td>RGW (S3)<td>Non intégré à l'interface Proxmox<td>Géré dans Ceph Assist, écran Objet S3.</tr>
    <tr><td>Compression BlueStore<td>Commande ceph par pool<td>lz4 ou snappy. Ne compte pas dessus sans mesure.</tr>
    <tr><td>Cache tiering<td>Non conseillé<td>Déprécié par Ceph depuis Reef.</tr></tbody></table></div></details>
  <details class="card"><summary>Méthode de calcul et sources</summary><div style="max-width:72ch">
    <p>Capacité utile = le plus petit de ces deux volumes, multiplié par k ÷ (k+m), ou 1 ÷ copies :</p>
    <ul><li>espace plaçable × remplissage maximal (80 % par défaut) ;</li><li>espace plaçable après la panne choisie × 85 %, le seuil « nearfull » de Ceph.</li></ul>
    <p>L'espace plaçable respecte la règle d'un fragment par domaine de panne. Si la perte d'un nœud ne laisse pas assez de nœuds pour reconstruire, la réserve est calculée pour la perte d'un disque. On retire ensuite les métadonnées (2 % par défaut, estimation). 1 To = 10¹² octets, 1 Tio = 2⁴⁰ octets. La durée de reconstruction est un ordre de grandeur, calculé avec la moitié du débit réseau et disque.</p>
    <p style="margin-top:10px">Sources : <a href="https://pve.proxmox.com/pve-docs/chapter-pveceph.html" target="_blank" rel="noopener">Proxmox VE, chapitre Ceph</a>, <a href="https://docs.ceph.com/en/latest/rados/operations/erasure-code/" target="_blank" rel="noopener">Ceph, erasure coding</a>, <a href="https://docs.ceph.com/en/latest/rados/operations/placement-groups/" target="_blank" rel="noopener">Ceph, placement groups</a>, <a href="https://docs.ceph.com/en/latest/rados/configuration/bluestore-config-ref/" target="_blank" rel="noopener">Ceph, BlueStore</a>.</p></div></details>
  <div id="bar"><span id="bar1"></span><span id="bar2"></span></div>
</div>`;
  calcBoot(v.querySelector(".calc"));
}

/* ============ Calculateur (interface reprise du calculateur d'origine, limitée à cet écran) ============ */
function calcBoot(root){
{const $=i=>document.getElementById(i),fr=(x,d=1)=>x.toLocaleString('fr-FR',{maximumFractionDigits:d});
const T=o=>({type:'nvme',size:3.84,custom:false,d:4,use:'vm',prot:'auto',dom:'host',racks:4,res:'1',uneven:null,ut:'',fill:80,ov:2,comp:1,price:0,opd:1,enc:0,db:1,...o});
const PRE=[{N:3,net:10,tiers:[T({type:'sata',size:1.92})]},{N:5,net:25,tiers:[T({d:6})]},{N:7,net:25,tiers:[T({}),T({type:'hdd',size:16,d:8,use:'arch'})]}];
const fresh=i=>({mode:'hw',need:40,growth:15,years:3,unit:'To',act:0,...structuredClone(PRE[i])});
let g=fresh(1),down=new Set();
try{const s=JSON.parse(localStorage.getItem('cephcalc1'));if(s&&s.tiers&&s.tiers.length&&s.N>=3)g=s}catch(e){}
const t=()=>g.tiers[g.act],pid=x=>x.prot=='auto'?reco(g,x):x.prot;
const vol=x=>{const b=g.unit=='Tio';if(b)x/=1.099511627776;return x>=(b?1024:1000)?fr(x/(b?1024:1000),2)+(b?' Pio':' Po'):fr(x,x<100?1:0)+' '+g.unit};
const target=()=>g.need*(1+g.growth/100)**g.years;
$('type').innerHTML=Object.entries(TYPES).map(([k,v])=>`<option value="${k}">${v.n}</option>`).join('');
root.querySelectorAll('.scrollt').forEach(b=>[...b.tBodies[0].rows].forEach(r=>[...r.cells].forEach((c,i)=>c.dataset.l=b.rows[0].cells[i].textContent.trim())));
const set=(i,v)=>{if(document.activeElement!==$(i))$(i).value=v};
function render(){const x=t(),y=TYPES[x.type],u=g.unit;let miss=false;
 if(g.mode=='need'){const d=disksFor(g,x,target(),pid(x));miss=!d;x.d=d||60;x.uneven=null;x.ut='';
  $('needmsg').textContent=d?`À terme : ${fr(target())} To. Il faut ${d} disque${d>1?'s':''} de ${fr(x.size,2)} To par nœud.`:'Plus de 60 disques par nœud seraient nécessaires, ou la protection est impossible. Prenez des disques plus grands ou ajoutez des nœuds.'}
 const id=pid(x),c=calc(g,x,id),pr=c.pr,use=c.use*x.comp,v=verdict(g,x,c);
 // réglages
 for(const b of root.querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',b.dataset.mode==g.mode);
 for(const b of root.querySelectorAll('[data-use]'))b.setAttribute('aria-pressed',b.dataset.use==x.use);
 $('needbox').hidden=g.mode!='need';$('dbox').hidden=$('ubox').hidden=g.mode=='need';$('cbox').hidden=!x.custom;$('rbox').hidden=x.dom!='rack';$('dbbox').hidden=y.c!='hdd';
 ['need','growth','years','N','net'].forEach(k=>set(k,g[k]));['type','d','dom','racks','res','fill','ov','comp','opd','enc','db'].forEach(k=>set(k,x[k]));
 set('price',x.price||'');set('uneven',x.ut);set('csize',x.size);
 $('size').innerHTML=y.s.map(s=>`<option value="${s}">${s<1?fr(s*1000,0)+' Go':fr(s,2)+' To'}</option>`).join('')+'<option value="c">Autre…</option>';$('size').value=x.custom?'c':x.size;
 $('models').textContent=(y.s.length&&x.type!='h10'?'Ex. ':'')+y.m;
 $('tabs').innerHTML=g.tiers.map((q,i)=>`<button type="button" class="b" data-tab="${i}" aria-pressed="${i==g.act}">${TYPES[q.type].c.toUpperCase()} ${fr(q.size,2)} To</button>`).join('')+(g.tiers.length<3?'<button type="button" class="b" data-add>+ Ajouter</button>':'')+(g.tiers.length>1?'<button type="button" class="b" data-del>Retirer</button>':'');
 const list=PROTS.includes(id)?PROTS:[...PROTS,id],R=reco(g,x);
 $('prot').innerHTML=`<option value="auto">Automatique : ${P(R).n}</option>`+list.map(i=>{const q=calc(g,x,i);return`<option value="${i}"${q.full?'':' disabled'}>${P(i).n}${q.full?'':` (${q.need>g.N?q.need+' nœuds min.':'impossible'})`}</option>`}).join('');$('prot').value=x.prot;
 // résultat
 $('lab').textContent=g.tiers.length>1?`Capacité utile conseillée, groupe ${y.c.toUpperCase()}`:'Capacité utile conseillée';
 $('use').textContent=c.full?vol(use):'Impossible';
 $('unit').textContent=u=='To'?'Afficher en Tio':'Afficher en To';
 const cost=x.price*c.osds;
 $('kp').innerHTML=[['Brut',vol(c.raw)],['Protection',pr.n.replace('Réplication','Répl.')],cost&&use?['Coût par To utile',fr(cost/use,0)+' €']:['Utile / brut',fr(use/c.raw*100,0)+' %']].map(a=>`<div><span class="s">${a[0]}</span><b>${a[1]}</b></div>`).join('');
 $('bar1').textContent=c.full?vol(use)+' utiles':'Impossible';$('bar2').textContent=pr.n;
 // nœuds et panne
 down=new Set([...down].filter(i=>i<g.N));
 const left=c.hosts.filter(h=>!down.has(h.i)),nd=down.size,e2=nd?eff(left,x,pr):c.full;
 let L=c.lost(nd);if(c.dom=='rack')L=new Set([...down].map(i=>i%x.racks)).size;
 const monOk=nd<=c.mon&&nd<=c.q,dead=L>pr.w-pr.k,stop=L>pr.w-pr.min||!monOk;
 const lr=left.reduce((a,h)=>a+h.d,0)*x.size,healed=nd&&e2>0&&!dead&&monOk,over=healed&&c.cap>e2*.9;
 const f=healed&&!over?Math.min(1,c.cap/lr):c.full?c.cap/c.raw:0,mx=Math.max(...c.hosts.map(h=>h.d)),H=g.N>14?96:innerWidth>820?270:170;
 $('nodes').innerHTML=c.hosts.map(h=>`<div class="nw"><button class="nd${down.has(h.i)?' off':''}" style="height:${H*(.35+.65*h.d/mx)}px;--d:${h.d}" data-n="${h.i}" aria-pressed="${down.has(h.i)}" aria-label="Nœud ${h.i+1}, ${h.d} disques, simuler une panne"><i class="d3" style="height:${100-f*100}%"></i><i class="d2" style="height:${f*100*(1-c.ratio)}%"></i><i class="d1" style="height:${f*100*c.ratio}%"></i></button>${down.has(h.i)?'panne':h.i+1}</div>`).join('');
 const S=$('sim'),pl=nd>1?`${nd} nœuds perdus`:'1 nœud perdu';S.className=nd&&(dead||stop)||!c.full?'bad':'';
 S.innerHTML=!c.full?`<b>${v[1]}</b>Changez la protection ou le nombre de nœuds.`:!nd?`<b>Cliquez sur un nœud pour simuler sa panne</b>Cette configuration supporte ${c.io} nœud${c.io>1?'s':''} perdu${c.io>1?'s':''} sans coupure.`
 :dead?`<b>${pl} : perte de données possible</b>Il peut manquer plus de fragments que la protection n'en tolère.`
 :stop?`<b>${pl} : écritures bloquées, données intactes</b>${monOk?`Certains blocs passent sous min_size ${pr.min}.`:'Le quorum Proxmox ou MON peut être perdu.'} Le service reprend au retour d'un nœud.`
 :!healed?`<b>${pl} : le service continue, sans reconstruction</b>Pas assez de nœuds pour recréer les copies manquantes. Réparez vite.`
 :over?`<b>${pl} : le service continue, reconstruction incomplète</b>Les disques restants dépasseraient 90 % et Ceph arrêterait la reconstruction.`
 :`<b>${pl} : le service continue et Ceph se répare</b>Les nœuds restants montent à ${fr(c.cap/e2*100,0)} % de remplissage utile.`;
 const W={fill:`Le plafond de remplissage de ${x.fill} % fixe la limite.`,1:`La limite vient de la place gardée pour reconstruire un nœud perdu.`,2:`La limite vient de la place gardée pour reconstruire deux nœuds perdus.`,d:`La limite vient de la place gardée pour reconstruire un disque perdu sur son propre nœud.`};
 $('why').textContent=c.full?`${W[c.why]} Plafond théorique à 100 % : ${vol(c.full*c.ratio)}, à ne jamais viser.${c.raw-c.full>.01*c.raw?` ${vol(c.raw-c.full)} bruts restent inutilisables car les nœuds ou racks sont inégaux.`:''}`:'';
 // comparaison
 const all=list.map(i=>{const q=calc(g,x,i);return{i,q,v:verdict(g,x,q)}}),top=Math.max(...all.map(a=>a.q.use))||1,ord={rec:0,ok:1,warn:2,no:3};
 $('cmph').textContent=`Les protections possibles avec ${g.N} nœuds`;
 all.sort((a,b)=>ord[a.v[0]]-ord[b.v[0]]);
 $('cmp').tBodies[0].innerHTML=all.map(({i,q,v})=>`<tr class="${i==id?'sel ':''}${v[0]}"><td><button class="b" data-p="${i}"${q.full?'':' disabled'}>${q.pr.n.replace('Réplication','Répl.')}</button><td><span class="n">${q.full?vol(q.use*x.comp):'–'}</span><div class="m"><i style="width:${q.use/top*100}%"></i></div><td class="r" data-l="Rendement">${fr(q.ratio*100,0)} %<td class="r" data-l="Nœuds min.">${q.need}<td class="r" data-l="Sans coupure">${q.full?q.io:'–'}<td class="r" data-l="Sans perte">${q.full?q.safe:'–'}<td><span class="v ${v[0]}">${v[1]}</span></tr>`).join('');
 // matériel
 let os=0,lo=2,hi=2,dbs=[],flash=0;for(const q of g.tiers){const n=(q.uneven?Math.max(...q.uneven):q.d)*q.opd,z=TYPES[q.type];os+=n;lo+=n*z.t[0];hi+=n*z.t[1];if(z.c=='hdd'&&q.db)dbs.push([n,q.size/q.opd]);if(z.c=='nvme')flash+=n/q.opd}
 const fs=g.tiers.some(q=>q.use!='vm'),ram=os*8+8+(fs?8:0),rn=flash?25:10,ideal=flash>4?100:flash?25:os>8||g.tiers.some(q=>q.type=='sas')?25:10;
 if(fs){lo++;hi++}
 const lostTB=c.heal1?c.cap/g.N:c.cap/c.osds,recv=c.heal1?g.N-1:1,dk=c.heal1?mx:Math.max(1,mx-1),sp=Math.min(g.net*125*.5/(pr.ec?pr.k:1),dk*y.w*.5)*recv,hrs=lostTB*1e6/sp/3600;
 const pg=pgs(c.osds*x.opd,pr.w),dt=h=>h<1?`${Math.max(1,Math.round(h*60))} min`:h<48?fr(h,0)+' h':fr(h/24,0)+' jours';
 $('hw').innerHTML=[['OSD par nœud',os],['RAM pour Ceph',ram+' Gio'],['Threads CPU pour Ceph',lo==hi?lo:`${lo} à ${hi}`],['Réseau Ceph dédié',ideal>rn?`${rn} Gbit/s min., ${ideal} idéal`:rn+' Gbit/s ou plus'],...dbs.map(a=>['DB/WAL sur SSD',`${a[0]} × ${Math.ceil(a[1]*25)} Go`]),['Moniteurs (MON)',g.N>=5?'5, sur 5 nœuds':'3, sur 3 nœuds'],['Managers (MGR)','2 ou plus'],...(fs?[['Serveurs CephFS (MDS)','2 ou plus']]:[]),[`PG du pool principal (${y.c})`,pg],[c.heal1?"Reconstruction d'un nœud":"Reconstruction d'un disque",c.full&&(c.heal1||c.hd)?'environ '+dt(hrs):'impossible']].map(a=>`<div><dt>${a[0]}</dt><dd>${a[1]}</dd></div>`).join('');
 // contrôles
 const K=[],A=(b,s)=>K.push([1,b,s]),O=(b,s)=>K.push([0,b,s]);
 if(miss)A('Besoin non couvert','Même 60 disques par nœud ne suffisent pas avec ce choix.');
 if(v[0]=='warn'||v[0]=='no')A(`${pr.n} : ${v[1].toLowerCase()}`,`Préférez ${P(R).n} avec ${g.N} nœuds pour cet usage.`);
 if(x.ut&&!x.uneven)A('Nœuds inégaux : saisie ignorée',`Indiquez ${g.N} nombres séparés par des virgules.`);
 if(c.full&&!c.heal1)A('Pas de réparation automatique après la perte d\'un nœud',`Ajoutez un nœud, ou prévoyez une pièce de rechange. ${pr.n} n'a aucun emplacement libre.`);
 if(c.full&&!c.hd)A('Pas de réparation automatique après la perte d\'un disque','Mettez au moins 2 disques par nœud, 4 de préférence.');
 if(mx<4)A(`Seulement ${mx} disque${mx>1?'s':''} par nœud`,'Avec 4 disques ou plus, une panne remplit moins les disques restants.');
 if(c.osds<12)A(`${c.osds} disques au total`,'Proxmox conseille au moins 12 OSD répartis également sur 3 nœuds ou plus.');
 if(g.net<rn)A(`Réseau ${g.net} Gbit/s trop lent`,`Visez ${rn} Gbit/s. Le réseau limitera les écritures et la reconstruction.`);
 else if(g.net<ideal)O(`Réseau ${g.net} Gbit/s correct, ${ideal} Gbit/s idéal`,'Vos disques peuvent fournir plus que ce que le réseau transporte.');
 if(hrs>24&&c.full)A(`Reconstruction longue : environ ${dt(hrs)}`,'Le cluster reste fragile pendant ce temps. Prenez plus de disques, plus petits, ou un réseau plus rapide.');
 if(x.uneven&&new Set(x.uneven).size>1)A('Nœuds inégaux','Ceph travaille mieux avec des nœuds et des disques identiques.');
 if(x.res=='0')A('Aucune réserve de reconstruction','Une panne peut remplir les disques restants et bloquer les écritures.');
 if(y.c=='hdd'&&x.use=='vm')A('HDD pour des VM','Latence élevée. Réservez les HDD aux fichiers et archives.');
 if(y.c=='hdd'&&!x.db)A('HDD sans DB/WAL sur SSD','Un SSD séparé accélère nettement les petites écritures.');
 if(x.type=='qlc'&&x.use=='vm')A('QLC pour des VM','Endurance et écritures aléatoires limitées. Préférez du TLC.');
 if(x.comp>1)A(`Compression ×${fr(x.comp,2)} comptée dans le résultat`,'Le gain dépend des données. Des fichiers déjà compressés ou chiffrés ne gagnent rien.');
 if(x.dom=='room')A('Deux salles : arbitre obligatoire','Placez un MON et un vote corosync dans un troisième lieu. Les nœuds impairs et pairs sont supposés dans des salles opposées.');
 if(g.N%2==0&&x.dom!='room')O('Nombre pair de nœuds','Un QDevice externe évite de perdre le quorum si le cluster se coupe en deux.');
 if(dbs.length)O('Protégez le SSD de DB/WAL','Sa panne fait perdre tous les OSD qui en dépendent. Répartissez les HDD sur au moins deux SSD.');
 O('SSD professionnels avec protection contre la coupure (PLP)','Les SSD grand public s\'effondrent en écriture synchrone et s\'usent vite.');
 O('Contrôleur HBA, pas de RAID','Ceph doit voir chaque disque directement.');
 O('Ceph n\'est pas une sauvegarde','Gardez une copie hors du cluster, par exemple avec Proxmox Backup Server.');
 const na=K.filter(k=>k[0]).length;$('chkh').textContent=na?`${na} point${na>1?'s':''} à corriger ou à vérifier`:'Configuration saine';
 $('chk').innerHTML=K.map(k=>`<li class="${k[0]?'a':''}"><b>${k[1]}</b><span>${k[2]}</span></li>`).join('');
 $('cmd').textContent=cmds();
 try{localStorage.setItem('cephcalc1',JSON.stringify(g))}catch(e){}}
function cmds(){const o=['# Sur chaque nœud (no-subscription si vous n\'avez pas d\'abonnement)','pveceph install --repository enterprise --version tentacle','','# Sur le premier nœud uniquement','pveceph init --network 10.10.10.0/24 --cluster-network 10.10.20.0/24','',`# Sur ${g.N>=5?5:3} nœuds`,'pveceph mon create','# Sur 2 nœuds ou plus (le premier MON crée déjà un MGR)','pveceph mgr create'];
 if(g.tiers.some(q=>q.use!='vm'))o.push('# Sur 2 nœuds','pveceph mds create');
 let fsDone=false;g.tiers.forEach((q,i)=>{const z=TYPES[q.type],c=calc(g,q,pid(q)),pr=c.pr,s=z.c+(i?i+1:''),cl=z.c,dom=c.dom=='rack'?'rack':c.dom=='osd'?'osd':'host';
 o.push('',`# ${z.n} : une fois par disque, sur chaque nœud`,`pveceph osd create /dev/DISQUE --crush-device-class ${cl}`+(cl=='hdd'&&q.db?` --db_dev /dev/SSD_DB --db_size ${Math.ceil(q.size/q.opd*25/1.0737)}`:'')+(q.opd>1&&!(cl=='hdd'&&q.db)?` --osds-per-device ${q.opd}`:'')+(+q.enc?' --encrypted 1':''));
 if(!c.full){o.push('# Protection impossible avec ce nombre de nœuds');return}
 const pg=pgs(c.osds*q.opd,pr.w),name=q.use=='vm'?'vm-'+s:'ec-'+s,rule='repl-'+s;
 if(dom=='rack')o.push('','# Déclarez d\'abord les racks, puis rangez-y chaque nœud','ceph osd crush add-bucket rack1 rack','ceph osd crush move rack1 root=default','ceph osd crush move NOM_DU_NOEUD rack=rack1');
 if(c.dom=='room'){o.push('','# Deux salles : créez d\'abord la règle CRUSH « stretch » (2 copies par salle)','# à la main avec crushtool, puis utilisez-la ci-dessous à la place de '+rule)}
 else o.push('',`ceph osd crush rule create-replicated ${rule} default ${pr.ec&&dom=='rack'?'host':dom} ${cl}`);
 const prof=`ceph osd erasure-code-profile set prof-${s} k=${pr.k} m=${pr.m} crush-failure-domain=${dom} crush-device-class=${cl}`+(c.dom=='2h'?` crush-osds-per-failure-domain=2 crush-num-failure-domains=${c.need}`:'');
 if(q.use=='vm'){if(!pr.ec)o.push(`pveceph pool create ${name} --size ${pr.w} --min_size ${pr.min} --crush_rule ${rule} --pg_num ${pg} --pg_autoscale_mode on --add_storages 1`);
  else{if(c.dom=='2h')o.push(prof);o.push(`pveceph pool create ${name} --erasure-coding k=${pr.k},m=${pr.m},${c.dom=='2h'?`profile=prof-${s}`:`failure-domain=${dom},device-class=${cl}`} --crush_rule ${rule} --pg_num ${pg} --pg_autoscale_mode on --add_storages 1`)}}
 else{if(!fsDone){fsDone=true;o.push(`pveceph fs create --name cephfs --pg_num ${pr.ec?32:pg} --add-storage 1`,`ceph osd pool set cephfs_data crush_rule ${rule}`,`ceph osd pool set cephfs_metadata crush_rule ${rule}`+(cl=='hdd'?'   # mieux : une règle ssd ou nvme':''));if(!pr.ec)o.push(`ceph osd pool set cephfs_data size ${pr.w}`,`ceph osd pool set cephfs_data min_size ${pr.min}`)}
  else if(!pr.ec)o.push(`ceph osd pool create data-${s} ${pg} ${pg} replicated ${rule}`,`ceph osd pool set data-${s} size ${pr.w}`,`ceph osd pool set data-${s} min_size ${pr.min}`,`ceph fs add_data_pool cephfs data-${s}`,`setfattr -n ceph.dir.layout.pool -v data-${s} /mnt/pve/cephfs/DOSSIER`);
  if(pr.ec)o.push(prof,`ceph osd pool create ${name} ${pg} ${pg} erasure prof-${s}`,`ceph osd pool set ${name} allow_ec_overwrites true`,`ceph fs add_data_pool cephfs ${name}`,`setfattr -n ceph.dir.layout.pool -v ${name} /mnt/pve/cephfs/DOSSIER`)}});
 return o.join('\n')}
const cl=(v,a,b)=>Math.min(b,Math.max(a,v));
$('ctl').addEventListener('submit',e=>e.preventDefault());
$('ctl').addEventListener('input',e=>{const k=e.target.id,x=t(),v=e.target.value,n=parseFloat(v);
 if(k=='type'){x.type=v;x.custom=false;const s=TYPES[v].s;x.size=s.reduce((a,b)=>Math.abs(b-x.size)<Math.abs(a-x.size)?b:a);x.opd=1}
 else if(k=='size'){x.custom=v=='c';if(!x.custom)x.size=n}
 else if(k=='csize'){if(n>0)x.size=n}
 else if(['prot','dom','res'].includes(k)){x[k]=v;if(k=='dom'){x.prot='auto';if(v=='room'&&g.N<4)g.N=4}if(k=='prot'&&(v[0]=='r'&&x.dom=='2h'||v!='r:4:2'&&v!='auto'&&x.dom=='room'))x.dom='host'}
 else if(k=='uneven'){x.ut=v;const a=v.split(/[\s,;]+/).filter(Boolean).map(Number);x.uneven=a.length==g.N&&a.every(q=>Number.isInteger(q)&&q>0&&q<=60)?a:null}
 else if(k=='price')x.price=n>0?n:0;
 else if(isNaN(n))return;
 else if(k=='N'){if(n<3)return;g.N=cl(Math.round(n),3,32);x.uneven=null;g.tiers.forEach(q=>{q.uneven=null;q.ut=''})}
 else if(k=='net')g.net=n;else if(k=='need'){if(n>0)g.need=n}else if(k=='growth')g.growth=cl(n,0,200);else if(k=='years')g.years=cl(n,0,10);
 else{const lim={d:[1,60],racks:[2,16],fill:[40,85],ov:[0,15],comp:[1,4],opd:[1,2],enc:[0,1],db:[0,1]}[k];if(!lim||n<lim[0])return;x[k]=cl(k=='d'||k=='racks'?Math.round(n):n,...lim);if(k=='d'){x.uneven=null;x.ut=''}}
 render()});
$('ctl').addEventListener('focusout',()=>setTimeout(()=>{['N','need','growth','years'].forEach(k=>set(k,g[k]));['d','racks','fill','ov','comp'].forEach(k=>set(k,t()[k]))}));
root.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;const D=b.dataset,x=t();
 if(D.mode)g.mode=D.mode;else if(D.use){x.use=D.use}else if(D.pre){g={...fresh(+D.pre),unit:g.unit};down.clear()}
 else if(D.st){const[k,s]=D.st.split(',');if(k=='N'){g.N=cl(g.N+ +s,3,32);g.tiers.forEach(q=>{q.uneven=null;q.ut=''})}else{x.d=cl(x.d+ +s,1,60);x.uneven=null;x.ut=''}}
 else if(D.tab)g.act=+D.tab;else if('add'in D){g.tiers.push(T({type:'hdd',size:16,d:6,use:'arch'}));g.act=g.tiers.length-1}
 else if('del'in D){g.tiers.splice(g.act,1);g.act=0}
 else if(D.p){x.prot=D.p;if(D.p[0]=='r'&&x.dom=='2h'||D.p!='r:4:2'&&x.dom=='room')x.dom='host'}
 else if(D.n){const i=+D.n;down.has(i)?down.delete(i):down.add(i);render();root.querySelector(`[data-n="${i}"]`).focus();return}
 else if(b.id=='unit')g.unit=g.unit=='To'?'Tio':'To';else if(b.id=='reset'){g=fresh(1);down.clear()}
 else if(b.id=='copyc')return copy(b,$('cmd').textContent);
 else if(b.id=='copy')return copy(b,`Cluster Proxmox VE / Ceph : ${g.N} nœuds\n`+g.tiers.map(q=>{const c=calc(g,q,pid(q));return`- ${TYPES[q.type].n} : ${c.osds} × ${fr(q.size,2)} To, ${c.pr.n}, brut ${vol(c.raw)}, utile conseillé ${vol(c.use*q.comp)}, ${c.io} nœud(s) perdu(s) sans coupure`}).join('\n')+'\nPar nœud, pour Ceph : '+[...$('hw').children].slice(0,4).map(d=>d.children[0].textContent+' '+d.children[1].textContent).join(', '));
 else return;render()});
function copy(b,s){const o=b.textContent,d=m=>{b.textContent=m;setTimeout(()=>b.textContent=o,1600)};try{navigator.clipboard.writeText(s).then(()=>d('Copié'),()=>d('Copie refusée'))}catch(e){d('Copie refusée')}}
$('cust').addEventListener('submit',e=>{e.preventDefault();const k=cl(parseInt($('ck').value)||4,2,20),m=cl(parseInt($('cm').value)||2,1,8),x=t();x.prot=`e:${k}:${m}`;if(x.dom=='room')x.dom='host';render()});

 // --- liens avec Ceph Assist ---
 root.querySelector('#calcfrom').onclick=async e=>{const b=e.currentTarget,o=b.textContent;b.textContent='Lecture du cluster…';
  try{const c=await api('/api/crush');const hs=[];const w=n=>{if(n.type=='host')hs.push(n);(n.children||[]).forEach(k=>k.type!='osd'&&w(k))};c.roots.forEach(w);
   const osds=hs.flatMap(h=>h.children.filter(k=>k.type=='osd'));if(!osds.length)throw new Error('aucun OSD dans la CRUSH map');
   const cls={};osds.forEach(o=>cls[o.class]=(cls[o.class]||0)+1);const main=Object.entries(cls).sort((a,b)=>b[1]-a[1])[0][0];
   const sel=osds.filter(o=>o.class==main),avg=sel.reduce((a,o)=>a+o.weight,0)/sel.length*1.099511627776;
   const counts=hs.map(h=>h.children.filter(k=>k.type=='osd'&&k.class==main).length);
   g.N=Math.max(3,hs.length);const x=t();x.type=main=='nvme'?'nvme':main=='ssd'?'sas':'hdd';x.custom=true;x.size=Math.round(avg*100)/100;
   x.d=Math.max(1,...counts);if(hs.length>=3&&new Set(counts).size>1){x.uneven=counts;x.ut=counts.join(', ')}else{x.uneven=null;x.ut=''}
   g.mode='hw';down.clear();render();b.textContent=`${hs.length} nœuds · ${sel.length} OSD ${main} chargés`;setTimeout(()=>b.textContent=o,2500)}
  catch(err){b.textContent='Lecture impossible : '+err.message;setTimeout(()=>b.textContent=o,3500)}};
 root.querySelector('#mkpool').onclick=()=>{const x=t(),pr=P(pid(x)),cl=TYPES[x.type].c;
  const p={name:(x.use=='vm'?'vm-':x.use=='file'?'files-':'archive-')+cl,application:'rbd',add_storage:true,pg_autoscale:'on'};
  if(pr.ec)Object.assign(p,{protection:'ec',k:pr.k,m:pr.m,device_class:cl});else Object.assign(p,{protection:'rep',size:pr.w,min_size:pr.min,rule:'replicated_rule'});
  openAction('pool_create',p)};
 render()}
}
