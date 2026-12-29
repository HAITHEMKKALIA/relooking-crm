/* Fiche client et facture, présentées comme dans les captures de référence. */
(()=>{
const e=v=>String(v??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const n=v=>String(v||'').trim().toLowerCase(),num=v=>parseFloat(String(v||0).replace(/\s/g,'').replace(',','.'))||0,dt=v=>num(v).toFixed(2).replace('.',',')+' DT';
const fr=d=>d.split('-').reverse().join('/'),key=d=>d.split('/').reverse().join('');
const box=(t,h,rows)=>`<section class="p" style="margin:14px 0 0"><div class="ph">${t}</div><div style="overflow:auto"><table class="dpt" style="width:100%;margin:0"><thead><tr>${h.map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join('')}</tr>`).join('')||`<tr><td colspan="${h.length}">Aucune donnée</td></tr>`}</tbody></table></div></section>`;
let page=0,cur,NEW=[];
window.addEventListener('business-planning',ev=>{NEW=Array.isArray(ev.detail)?ev.detail:[];if(document.querySelector('#v-cfi.on'))fiche()});
const plain=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
/* Variantes d'un même libellé : « - [archive] », « 4 tailles 20 kg » / « 20 kg », « 08 » / « 8 ». */
const canon=v=>plain(v).replace(/( - \[archive\])+/g,'').replace(/cure minceur \d+ tailles? /,'cure minceur ').replace(/\b0+(?=\d)/g,'');
/* Prestations achetées (factures) comparées aux rendez-vous, comme dans le classeur Excel. */
function prestations(inv,client){
 const today=new Date().toLocaleDateString('sv-SE'),avoirs=new Set((DB.AV||[]).map(a=>String(a[2]))),rows=[];
 for(const f of inv){const ref=String(f[3]);if(avoirs.has(ref)||/facture annul/i.test(f[10]))continue;const used=new Set();
  const rdv=DB.RDV.filter(r=>String(r[12])===ref&&!/annul/i.test(r[11]+r[13]));
  const added=NEW.filter(q=>!q.sourceRef&&String(q.facn)===ref&&q.status!=='cancelled');
  for(const l of [...(DB.INVL?.[ref]||[])].sort((a,b)=>b[0].length-a[0].length)){
   const bought=num(l[1])*num(l[2]);if(!bought)continue;
   const match=p=>p&&canon(l[0]).endsWith(canon(p));
   const m=rdv.filter(r=>!used.has(r)&&match(r[6]));m.forEach(r=>used.add(r));
   const past=m.filter(r=>r[0]<=today&&!/pas venu/i.test(r[13])).length,fut=m.filter(r=>r[0]>today).length;
   const total=Math.max(past+fut,...m.map(r=>/^\s*(\d+)\s*\//.exec(r[11])?.[1]|0));
   const planned=fut+added.filter(q=>match(String(q.presta).replace(/ - \(.*\)$/,''))).length,done=total-fut,left=Math.max(0,bought-done-planned);
   rows.push([e(ref),e(l[0]),bought,done,planned,`<b>${left}</b>`,left?`<button type="button" data-fc-rdv="${e(ref)}" data-client="${e(client)}">Fixer un RDV</button>`:'']);
  }}
 return box('Prestations du client',['Facture','Prestation','Achetées','Faites','Prévues','À fixer','Action'],rows);
}
/* Historiques relevés sur les captures de l'ancien logiciel (factures 857 et 860). */
const J='JENDOUBI Raoua',M="Modification d'un montant",A="Ajout d'un paiement";
const HIST={
'857':{why:'avance',mod:[[0,'FAT Fat','15/09/2026 14:56:43',1000],[0,J,'26/09/2026 13:53:31',600],[0,J,'13/10/2026 18:18:56',300],[0,J,'29/10/2026 16:47:41',100],[1,J,'10/11/2026 16:28:26',0]],
 pay:[['10/11/2026 16:28:17',J,'0,00 DT','100,00 DT',M],['10/11/2026 16:28:08',J,'-','Espèce',A],['29/10/2026 16:47:33',J,'0,00 DT','200,00 DT',M],['13/10/2026 18:18:38',J,'0,00 DT','300,00 DT',M],['26/09/2026 13:53:26',J,'0,00 DT','400,00 DT',M],['26/09/2026 13:53:18',J,'-','Espèce',A]]},
'860':{why:'payée',mod:[[0,'FAT Fat','18/09/2026 14:00:39',200],[1,'FAT Fat','18/09/2026 14:01:37',0]],pay:[['18/09/2026 14:01:30','FAT Fat','-','Espèce',A]]}};
const st=document.createElement('style');st.textContent=`
#v-cfi.on{display:grid;grid-template-columns:minmax(0,41fr) minmax(0,59fr);column-gap:16px;align-content:start;align-items:start}
#v-cfi.on>*{grid-column:2;min-width:0}
#v-cfi.on>:first-child{grid-column:1/-1}
#v-cfi.on>:nth-child(2){grid-column:1;grid-row:2/span 6}
#v-cfi>:nth-child(2) .fr{display:grid;grid-template-columns:36% minmax(0,1fr);gap:0;padding:0;margin:0;min-height:26px;align-items:center}
#v-cfi>:nth-child(2) .fr>*{margin:0;padding:1px 6px}
#v-cfi>:nth-child(2) :is(input:not([type=radio],[type=checkbox]),select,textarea){width:100%;height:24px;min-height:0;box-sizing:border-box}
#v-cfi>:nth-child(6) {display:grid;grid-template-columns:1fr 1fr}
#v-cfi>:nth-child(6)>.ph{grid-column:1/-1}
#v-cfi>:nth-child(6)>.fr{display:grid;grid-template-columns:42% 1fr;align-items:center;margin:0;padding:2px 6px}
#v-cfi>:nth-child(6) select{width:100%}
#v-cfi .dpt{font-size:11px}
html[data-theme="light"] #v-cfi>:nth-child(2) .fd *{color:#333;opacity:1}
html[data-theme="light"] #hfac tbody td,html[data-theme="light"] #hrdv tbody td{background:#e3efdc}`;
document.head.appendChild(st);
function fiche(){
 const read=selector=>{const e=document.querySelector(selector);return e?(e.matches('input,textarea')?e.value:e.textContent)||'':''};
 const last=read('#v-cfi .cn'),first=read('#v-cfi .cp');
 const hf=document.getElementById('hfac'),hr=document.getElementById('hrdv');if(!last||!hf||!hr)return false;
 const who=n(last)+'|'+n(first);if(who!==cur){cur=who;page=0}
 const inv=DB.LF.filter(x=>n(x[5])===n(last)&&n(x[6])===n(first)).sort((a,b)=>key(b[1].slice(0,10)).localeCompare(key(a[1].slice(0,10))));
 const rdv=DB.RDV.filter(r=>n(r[4])===n(last)&&n(r[5])===n(first)&&!/annul/i.test(r[11]+r[13])).sort((a,b)=>(b[0]+b[2]).localeCompare(a[0]+a[2]));
 hf.innerHTML=box('Historique des factures',['Date','Employé','Réf N°','Articles','Total','Reste à payer','Commentaire','Action'],inv.map(x=>{const d=DB.NS.find(s=>String(s[1])===String(x[3]));return[e(x[1]),e(x[11]),e(x[3]),x[7].map(a=>'• '+e(a)).join('<br>'),dt(x[9]),dt(d?d[8]:0),e(x[10]),`<button type="button" data-fc-inv="${e(x[3])}">⌕</button>`]}));
 hf.innerHTML+=prestations(inv,last+' '+first);
 const pages=Math.max(1,Math.ceil(rdv.length/4));page=Math.min(page,pages-1);
 hr.innerHTML=box('Historique des RDV',['Date','Heure','Employé','Prestation','Séances','Cabine','Action'],rdv.slice(page*4,page*4+4).map(r=>[fr(r[0]),e(r[2].slice(0,5)),e(r[7]),e(r[6]),e(r[11]),e(r[10]),r[12]?`<button type="button" data-fc-inv="${e(r[12])}">€</button>`:'']))
  +`<div style="text-align:right;margin-top:6px"><button type="button" data-fc-page="-1">‹</button> ${page+1} / ${pages} <button type="button" data-fc-page="1">›</button></div>`;
 stats(inv,rdv);
 const srv=document.getElementById('hsolde');if(srv&&srv.dataset.client!==`${last} ${first||''}`.trim().toLocaleLowerCase())srv.remove();
 return true;
}
/* Statistiques propres à la cliente (le gabarit d'origine affiche des valeurs fixes). */
function stats(inv,rdv){
 const box=[...document.querySelectorAll('#v-cfi section')].find(s=>/^Statistiques/.test(s.firstElementChild?.textContent));if(!box)return;
 const today=new Date().toLocaleDateString('sv-SE'),year=today.slice(0,4),avoirs=new Set((DB.AV||[]).map(a=>String(a[2])));
 const done=rdv.filter(r=>r[0]<=today&&!/pas venu/i.test(r[13])),valid=inv.filter(x=>!avoirs.has(String(x[3]))&&!/facture annul/i.test(x[10]));
 const sum=list=>dt(list.reduce((t,x)=>t+num(x[9]),0)),last=done.map(r=>r[0]).sort().pop();
 box.firstElementChild.textContent='Statistiques '+year;
 /* Le nombre de produits n'est pas déductible des données : on n'affiche pas de faux zéro. */
 ['—',done.length,last?fr(last):'—',sum(valid.filter(x=>x[1].slice(6,10)===year)),sum(valid)].forEach((v,i)=>{const b=box.querySelectorAll('.sr .bd')[i];if(b)b.textContent=v});
}
function facture(ref){
 const invoice=window.FXR?.inv(ref);if(invoice?.official)return;
 const side=document.querySelector('#v-fxv .inv2-side');if(!side)return;
 const count={},live=(window.RelookingBusiness?.state?.appointments||[]).filter(r=>String(r.facn||r.invoiceNumber||'')===String(ref)&&r.status!=='cancelled').sort((a,b)=>(String(a.date)+String(a.start)).localeCompare(String(b.date)+String(b.start))).map((r,index)=>{const minutes=Number(r.start)||0,time=String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');return[r.sessionIndex||index+1,e(r.presta),fr(r.date)+' '+time,e(r.cab)]});
 const se=live.length?live:DB.RDV.filter(r=>String(r[12])===String(ref)&&!/annul/i.test(r[11]+r[13])).sort((a,b)=>(a[0]+a[2]).localeCompare(b[0]+b[2])).map(r=>{count[r[6]]=(count[r[6]]||0)+1;return[parseInt(r[11])||count[r[6]],e(r[6]),fr(r[0])+' - '+e(r[2].slice(0,5)),e(r[10])]});
 side.firstElementChild.outerHTML=box('Séances correspondantes à cette facture',['N°','Libellé','Date et heure','Cabine'],se);
 /* Règlements réels, extraits des factures PDF. */
 const x=DB.LF.find(f=>String(f[3])===String(ref)),R=window.REGLEMENTS?.[ref];
 const names=v=>String(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().split(/\s+/).filter(Boolean).sort().join(' ');
 if(x&&R?.p.length&&names(x[5]+' '+x[6])===R.c)side.insertAdjacentHTML('afterbegin',box(`Paiement en ${R.p.length} fois`,['Règlement','Type de paiement','Date','Montant'],R.p.map((r,i)=>[`Facture ${e(ref)} - Règlement n° ${i+1}`,e(r[2]),r[0],dt(r[1])])));
 const mine=n(x?.[5])==='abdennadher';
 const h=HIST[ref];if(!mine||!h)return;
 const [mod,pay]=[...side.children].slice(-2);
 pay.outerHTML=box('Historique de modification des paiements — justification : '+h.why,['Date','Modifier par','Mode','Ancienne donnée','Nouvelle donnée','Donnée modifiée'],h.pay.map(r=>[r[0],r[1],'Espèce',r[2],r[3],r[4]]));
 mod.outerHTML=box('Historique de modification de cette facture',['Soldé','Modifié par','Dernière modification','Net à payer'],h.mod.map(r=>[r[0]?'✔':'⊗',r[1],r[2],dt(r[3])]));
}
document.addEventListener('click',ev=>{
 const t=ev.target,i=t.closest('[data-fc-inv]'),p=t.closest('[data-fc-page]'),c=t.closest('#v-cli .cv-client-cell');
 const f=t.closest('[data-fc-rdv]');
 if(f)window.ouvrirRdv?.({client:f.dataset.client,cq:f.dataset.client,fac:'Oui',facn:f.dataset.fcRdv});
 else if(i&&FXR)FXR.view(i.dataset.fcInv);
 else if(p){page=Math.max(0,page+Number(p.dataset.fcPage));fiche()}
 else if(t.closest('#v-cli [data-a="fi"]'))setTimeout(fiche,60);
 else if(c&&!t.closest('button')){const k=[...c.parentNode.children],x=k.indexOf(c);k[x-x%10+2]?.click()}
},true);
window.RelookingFiche={fiche,facture};
})();
/* Planning journée : créneaux resserrés comme sur la capture de référence. */
document.head.insertAdjacentHTML('beforeend','<style>#v-pj .hr{font-size:11px}#v-pj .rv{font-size:11px;line-height:13px}#v-pj .rv .ri{margin:2px 0}#v-pj .rv .ri s{width:22px;height:22px}</style>');
