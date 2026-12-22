// Commande par QR code – serveur sans dépendance (Node >= 22.5)
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const ADMIN_PASSWORD=process.env.ADMIN_PASSWORD||'', TZ=Number(process.env.TZ_OFFSET_MIN??60); // Congo-Brazzaville = UTC+1
const PORT=process.env.PORT||process.env.ALWAYSDATA_HTTPD_PORT||3000, CREATE_KEY=process.env.CREATE_KEY||''; // si défini, requis pour créer un restaurant
const db=new DatabaseSync(process.env.DB_FILE||path.join(__dirname,'data.db'));
db.exec(`CREATE TABLE IF NOT EXISTS restaurants(slug TEXT PRIMARY KEY,dir TEXT,kit TEXT,created INTEGER,status TEXT DEFAULT 'pending',until INTEGER DEFAULT 0,phone TEXT DEFAULT '',note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS docs(r TEXT,c TEXT,id TEXT,data TEXT,ts INTEGER,PRIMARY KEY(r,c,id));
CREATE INDEX IF NOT EXISTS docs_rc ON docs(r,c,ts);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,r TEXT,role TEXT,exp INTEGER);`);
const CONTACT=process.env.CONTACT||''; // ex. « WhatsApp +242 06 000 00 00 » : affiché aux restaurants en attente ou expirés
const q=(s,...a)=>db.prepare(s).all(...a), one=(s,...a)=>db.prepare(s).get(...a), run=(s,...a)=>db.prepare(s).run(...a);
const hash=(p,salt=crypto.randomBytes(8).toString('hex'))=>salt+':'+crypto.scryptSync(String(p),salt,32).toString('hex');
const check=(p,h)=>{const [s]=h.split(':');const a=Buffer.from(hash(p,s)),b=Buffer.from(h);return a.length===b.length&&crypto.timingSafeEqual(a,b)};
// accès : pending (à valider) → approved + date de fin (until) → active / expired ; suspended (suspendu par l'administrateur)
const stateOf=r=>r.status==='suspended'?'suspended':r.status!=='approved'?'pending':(r.until>Date.now()?'active':'expired');
const eq=(a,b)=>{const h=s=>crypto.createHash('sha256').update(String(s)).digest();return crypto.timingSafeEqual(h(a),h(b))};
const pick=(v,l,d)=>l.includes(v)?v:d;
const uid=()=>Date.now().toString(36)+crypto.randomBytes(3).toString('hex');
const TEMPLATES={ // menus de départ selon le type d'établissement (le directeur les modifie ensuite)
 restaurant:[['Salade composée',2500,'Entrées'],['Brochettes',3000,'Entrées'],['Poulet braisé',4500,'Plats'],['Poisson braisé',6000,'Plats'],['Pâtes à la crème',4000,'Plats'],['Fruits de saison',1500,'Desserts'],['Gâteau du jour',2000,'Desserts'],['Eau minérale',500,'Boissons'],['Jus frais',1000,'Boissons'],['Soda',800,'Boissons']],
 cafe:[['Espresso',800,'Cafés'],['Cappuccino',1500,'Cafés'],['Café glacé',1800,'Cafés'],['Croissant',800,'Pâtisseries'],['Muffin',1200,'Pâtisseries'],['Gâteau du jour',2000,'Pâtisseries'],['Jus d’orange',1200,'Boissons fraîches'],['Thé glacé',1000,'Boissons fraîches'],['Eau minérale',500,'Boissons fraîches']],
 fastfood:[['Burger classique',3500,'Burgers'],['Cheeseburger',4000,'Burgers'],['Poulet croustillant',4500,'Burgers'],['Frites',1500,'Accompagnements'],['Salade',1200,'Accompagnements'],['Soda',800,'Boissons'],['Jus',1000,'Boissons'],['Eau minérale',500,'Boissons']],
 bar:[['Mojito',4000,'Cocktails'],['Piña colada',4500,'Cocktails'],['Bière locale',1500,'Bières'],['Bière premium',2000,'Bières'],['Soda',800,'Softs'],['Eau minérale',500,'Softs'],['Cacahuètes',1000,'À grignoter'],['Brochettes',3000,'À grignoter']],
 vide:[]};
const put=(r,c,id,d)=>run('INSERT OR REPLACE INTO docs VALUES(?,?,?,?,?)',r,c,id,JSON.stringify(d),d.ts||Date.now());
const list=(r,c)=>q('SELECT id,data FROM docs WHERE r=? AND c=? ORDER BY ts',r,c).map(x=>({...JSON.parse(x.data),id:x.id}));
// temps réel (SSE)
const streams=new Map();
const notify=(r,c)=>(streams.get(r)||new Set()).forEach(res=>res.write(`event: change\ndata: ${c}\n\n`));
// limitation simple de débit
const hits=new Map();const limited=(ip,max)=>{const k=ip,n=Date.now(),a=(hits.get(k)||[]).filter(t=>n-t<60000);a.push(n);hits.set(k,a);return a.length>max};
const body=req=>new Promise((ok,ko)=>{let b='';req.on('data',c=>{b+=c;if(b.length>600000){req.destroy();ko()}});req.on('end',()=>{try{ok(b?JSON.parse(b):{})}catch(e){ko(e)}})});
const send=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(obj))};
const role=(req,u,r)=>{const t=(req.headers.authorization||'').slice(7)||u.searchParams.get('token')||'';const s=one('SELECT * FROM sessions WHERE token=? AND r=? AND exp>?',t,r,Date.now());return s?s.role:null};
const staff=x=>x==='directeur'||x==='cuisine';
// statistiques de la plateforme (espace administrateur)
function stats(){
  const off=TZ*60000,now=Date.now(),T=Math.floor((now+off)/864e5)*864e5-off,W=T-6*864e5,s=l=>l.reduce((a,x)=>a+(x.total||0),0);
  const ords={},names={};
  q("SELECT r,data FROM docs WHERE c='orders'").forEach(x=>(ords[x.r]=ords[x.r]||[]).push(JSON.parse(x.data)));
  q("SELECT r,data FROM docs WHERE c='settings' AND id='main'").forEach(x=>names[x.r]=JSON.parse(x.data).name);
  return q('SELECT * FROM restaurants').map(R=>{const {slug,created}=R;
    const o=ords[slug]||[],td=o.filter(x=>x.ts>=T),top={};td.forEach(x=>x.items.forEach(i=>top[i.name]=(top[i.name]||0)+i.qty));const t1=Object.entries(top).sort((a,b)=>b[1]-a[1])[0];
    return{slug,name:names[slug]||slug,created,ordersToday:td.length,salesToday:s(td),cashToday:s(td.filter(x=>x.pay==='cash')),momoToday:s(td.filter(x=>x.pay==='momo')),unpaidToday:s(td.filter(x=>!x.pay)),sales7:s(o.filter(x=>x.ts>=W)),salesTotal:s(o),top:t1?t1[0]:'',last:o.reduce((m,x)=>Math.max(m,x.ts),0),state:stateOf(R),until:R.until||0,phone:R.phone||'',note:R.note||''};
  });
}
const html=fs.readFileSync(path.join(__dirname,'public','app.html'));

http.createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,'http://x'),p=u.pathname.split('/').filter(Boolean),ip=(process.env.TRUST_PROXY!=='0'&&String(req.headers['x-forwarded-for']||'').split(',')[0].trim())||req.socket.remoteAddress; // derrière un proxy (HTTPS), l'IP du client est dans X-Forwarded-For;
    if(!p[0]||p[0]==='r'||p[0]==='admin'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(html)}
    if(p[0]!=='api')return send(res,404,{error:'introuvable'});
    // création d'un restaurant
    if(p[1]==='restaurants'&&req.method==='POST'){
      if(limited(ip,10))return send(res,429,{error:'trop de demandes'});
      const b=await body(req);
      if(CREATE_KEY&&b.key!==CREATE_KEY)return send(res,403,{error:'clé de création invalide'});
      const slug=String(b.slug||'').toLowerCase();
      if(!/^[a-z0-9-]{3,30}$/.test(slug))return send(res,400,{error:'Lien : 3 à 30 lettres minuscules, chiffres ou tirets'});
      if(String(b.dirPassword||'').length<6)return send(res,400,{error:'Mot de passe directeur : 6 caractères minimum'});
      if(String(b.phone||'').trim().length<6)return send(res,400,{error:'Indiquez un numéro de téléphone pour que nous puissions vous contacter'});
      if(one('SELECT 1 FROM restaurants WHERE slug=?',slug))return send(res,409,{error:'Ce lien est déjà pris'});
      run('INSERT INTO restaurants(slug,dir,kit,created,status,until,phone,note) VALUES(?,?,?,?,?,?,?,?)',slug,hash(b.dirPassword),crypto.randomBytes(8).toString('hex'),Date.now(),'pending',0,String(b.phone).trim().slice(0,30),'');
      put(slug,'settings','main',{name:String(b.name||slug).slice(0,60),tagline:'',color:'#c2410c',logo:'',momo:'',currency:'FCFA',lang:'fr',font:'system',size:'md',theme:'auto'});
      (TEMPLATES[b.type]||TEMPLATES.restaurant).forEach((x,i)=>put(slug,'menu','s'+i,{name:x[0],price:x[1],cat:x[2],desc:'',img:'',avail:true,ts:i}));
      return send(res,201,{slug,contact:CONTACT});
    }
    if(p[1]==='admin'){
      if(!ADMIN_PASSWORD)return send(res,503,{error:'Espace administrateur désactivé : définissez ADMIN_PASSWORD'});
      if(p[2]==='login'&&req.method==='POST'){
        if(limited(ip,10))return send(res,429,{error:'Trop d’essais, patientez une minute'});
        const b=await body(req),h=s=>crypto.createHash('sha256').update(String(s)).digest();
        if(!crypto.timingSafeEqual(h(b.secret||''),h(ADMIN_PASSWORD)))return send(res,401,{error:'Mot de passe incorrect'});
        const token=crypto.randomBytes(24).toString('hex');run('INSERT INTO sessions VALUES(?,?,?,?)',token,'*','admin',Date.now()+12*3600e3);return send(res,200,{token});
      }
      if(p[2]==='restaurants'&&p[3]&&req.method==='POST'){ // actions de l'administrateur sur un restaurant
        const t=(req.headers.authorization||'').slice(7);if(!one('SELECT 1 FROM sessions WHERE token=? AND r=? AND exp>?',t,'*',Date.now()))return send(res,401,{error:'Non autorisé'});
        const b=await body(req),sl=p[3],row=one('SELECT * FROM restaurants WHERE slug=?',sl);if(!row)return send(res,404,{error:'Restaurant introuvable'});
        const d=Math.round(Number(b.days));
        if(b.action==='approve'||b.action==='extend'){
          if(!(d>=1&&d<=3650))return send(res,400,{error:'Durée invalide (1 à 3650 jours)'});
          const base=(row.status==='approved'&&row.until>Date.now())?row.until:Date.now();
          run('UPDATE restaurants SET status=?,until=? WHERE slug=?','approved',base+d*864e5,sl);
        }else if(b.action==='suspend')run("UPDATE restaurants SET status='suspended' WHERE slug=?",sl);
        else if(b.action==='reactivate')run("UPDATE restaurants SET status='approved' WHERE slug=?",sl);
        else if(b.action==='note')run('UPDATE restaurants SET note=? WHERE slug=?',String(b.note||'').slice(0,300),sl);
        else if(b.action==='delete'){run('DELETE FROM docs WHERE r=?',sl);run('DELETE FROM sessions WHERE r=?',sl);run('DELETE FROM restaurants WHERE slug=?',sl)}
        else return send(res,400,{error:'Action inconnue'});
        notify(sl,'settings');return send(res,200,{ok:1});
      }
      if(p[2]==='stats'){const t=(req.headers.authorization||'').slice(7);if(!one('SELECT 1 FROM sessions WHERE token=? AND r=? AND exp>?',t,'*',Date.now()))return send(res,401,{error:'Non autorisé'});return send(res,200,stats())}
      return send(res,404,{error:'introuvable'});
    }
    if(p[1]!=='r'||!p[2])return send(res,404,{error:'introuvable'});
    const r=p[2];
    const row0=one('SELECT * FROM restaurants WHERE slug=?',r);
    if(!row0)return send(res,404,{error:'Restaurant introuvable'});
    const st0=stateOf(row0);
    if(p[3]==='status'){const sm=one("SELECT data FROM docs WHERE r=? AND c='settings' AND id='main'",r),m=sm?JSON.parse(sm.data):{};return send(res,200,{state:st0,name:m.name||r,color:m.color||'#c2410c',until:row0.until||0,contact:CONTACT})}
    if(st0!=='active')return send(res,403,{error:'Service indisponible',state:st0,contact:CONTACT}); // tout est bloqué tant que l'accès n'est pas validé
    const who=role(req,u,r);
    if(p[3]==='login'&&req.method==='POST'){
      if(limited(ip,15))return send(res,429,{error:'Trop d’essais, patientez une minute'});
      const b=await body(req),row=one('SELECT * FROM restaurants WHERE slug=?',r),rl=b.role==='directeur'?'directeur':'cuisine';
      if(!(rl==='directeur'?check(b.secret||'',row.dir):eq(b.secret||'',row.kit)))return send(res,401,{error:'Code incorrect'});
      const token=crypto.randomBytes(24).toString('hex');run('DELETE FROM sessions WHERE exp<?',Date.now());
      run('INSERT INTO sessions VALUES(?,?,?,?)',token,r,rl,Date.now()+12*3600e3);return send(res,200,{token,role:rl});
    }
    if(p[3]==='me')return send(res,200,{role:who});
    if(p[3]==='kitchen-key'){ // lien privé de la cuisine (visible seulement par le directeur)
      if(who!=='directeur')return send(res,403,{error:'Accès refusé'});
      if(req.method==='POST'&&p[4]==='reset'){const k=crypto.randomBytes(8).toString('hex');run('UPDATE restaurants SET kit=? WHERE slug=?',k,r);run("DELETE FROM sessions WHERE r=? AND role='cuisine'",r);return send(res,200,{key:k})}
      return send(res,200,{key:one('SELECT kit FROM restaurants WHERE slug=?',r).kit});
    }
    if(p[3]==='stream'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache',Connection:'keep-alive'});res.write('retry: 3000\n\n');
      if(!streams.has(r))streams.set(r,new Set());streams.get(r).add(res);
      const ka=setInterval(()=>res.write(': ka\n\n'),25000);req.on('close',()=>{clearInterval(ka);streams.get(r).delete(res)});return;
    }
    const c=p[3],id=p[4];
    if(!['menu','orders','settings'].includes(c))return send(res,404,{error:'introuvable'});
    if(req.method==='GET'){
      if(c!=='orders')return send(res,200,list(r,c));
      if(staff(who))return send(res,200,list(r,'orders'));
      const ids=(u.searchParams.get('ids')||'').split(',').filter(Boolean).slice(0,30);
      return send(res,200,list(r,'orders').filter(o=>ids.includes(o.id)).map(o=>({...o})));
    }
    if(req.method==='DELETE'){if(who!=='directeur'||c!=='menu')return send(res,403,{error:'Accès refusé'});run('DELETE FROM docs WHERE r=? AND c=? AND id=?',r,c,id);notify(r,c);return send(res,200,{ok:1})}
    if(req.method==='PUT'){
      const b=await body(req);
      if(c==='menu'||c==='settings'){
        if(who!=='directeur')return send(res,403,{error:'Accès refusé'});
        if(c==='menu'){if(!b.name||!(Number(b.price)>=0))return send(res,400,{error:'plat invalide'});if(b.img&&(!/^data:image\//.test(b.img)||b.img.length>90000))return send(res,400,{error:'Photo invalide ou trop lourde'});
          const ex0=one('SELECT data FROM docs WHERE r=? AND c=? AND id=?',r,'menu',id);
          put(r,c,id,{name:String(b.name).slice(0,80),price:Math.round(b.price),cat:String(b.cat||'Plats').slice(0,40),desc:String(b.desc||'').slice(0,140),img:b.img||'',avail:b.avail!==false,ts:ex0?JSON.parse(ex0.data).ts:Date.now()})}
        else{if(!/^#[0-9a-f]{6}$/i.test(b.color||'')||String(b.logo||'').length>250000||(b.logo&&!/^data:image\//.test(b.logo)))return send(res,400,{error:'réglages invalides'});
          put(r,c,'main',{name:String(b.name||'').slice(0,60)||r,tagline:String(b.tagline||'').slice(0,80),color:b.color,logo:b.logo||'',momo:String(b.momo||'').slice(0,100),currency:String(b.currency||'FCFA').slice(0,8),lang:pick(b.lang,['fr','en'],'fr'),font:pick(b.font,['system','inter','poppins','montserrat','nunito','playfair','lora'],'system'),size:pick(b.size,['sm','md','lg','xl'],'md'),theme:pick(b.theme,['auto','light','dark'],'auto')})}
        notify(r,c);return send(res,200,{ok:1});
      }
      const ex=one('SELECT data FROM docs WHERE r=? AND c=? AND id=?',r,'orders',id);
      if(ex){ // changement de statut : cuisine ou directeur
        if(!staff(who))return send(res,403,{error:'Accès refusé'});
        const o=JSON.parse(ex.data);
        if(b.status!==undefined){if(!['new','prep','ready','served'].includes(b.status))return send(res,400,{error:'statut invalide'});o.status=b.status}
        if(b.pay!==undefined){if(!['cash','momo'].includes(b.pay))return send(res,400,{error:'paiement invalide'});o.pay=b.pay;o.paidAt=Date.now()}
        put(r,'orders',id,o);
      }else{ // nouvelle commande : public, prix recalculés côté serveur
        if(limited(ip,30))return send(res,429,{error:'Trop de commandes, patientez'});
        const menu=Object.fromEntries(list(r,'menu').map(m=>[m.id,m]));
        const lines=(Array.isArray(b.items)?b.items:[]).slice(0,40).filter(i=>menu[i.id]&&menu[i.id].avail!==false&&Number.isInteger(i.qty)&&i.qty>0&&i.qty<=50).map(i=>({name:menu[i.id].name,qty:i.qty,price:menu[i.id].price}));
        const table=String(b.table||'').trim().slice(0,10);
        if(!lines.length||!table)return send(res,400,{error:'Commande invalide'});
        put(r,'orders',id,{table,items:lines,total:lines.reduce((a,l)=>a+l.qty*l.price,0),status:'new',ts:Date.now()});
      }
      notify(r,'orders');return send(res,200,{ok:1});
    }
    send(res,405,{error:'méthode non permise'});
  }catch(e){try{send(res,500,{error:'erreur serveur'})}catch(x){}}
}).listen(PORT,process.env.IP||process.env.ALWAYSDATA_HTTPD_IP||undefined,()=>console.log('Serveur prêt, port '+PORT)); // IP : fournie par certains hébergeurs (alwaysdata)
