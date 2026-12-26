// Commande par QR code – serveur sans dépendance (Node >= 22.5)
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const ADMIN_PASSWORD=process.env.ADMIN_PASSWORD||'', TZ=Number(process.env.TZ_OFFSET_MIN??60); // Congo-Brazzaville = UTC+1
const PORT=process.env.PORT||process.env.ALWAYSDATA_HTTPD_PORT||3000, CREATE_KEY=process.env.CREATE_KEY||''; // si défini, requis pour créer un restaurant
const db=new DatabaseSync(process.env.DB_FILE||path.join(__dirname,'data.db'));
db.exec(`CREATE TABLE IF NOT EXISTS restaurants(slug TEXT PRIMARY KEY,dir TEXT,kit TEXT,created INTEGER,cai TEXT DEFAULT '',status TEXT DEFAULT 'pending',until INTEGER DEFAULT 0,phone TEXT DEFAULT '',note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS docs(r TEXT,c TEXT,id TEXT,data TEXT,ts INTEGER,PRIMARY KEY(r,c,id));
CREATE INDEX IF NOT EXISTS docs_rc ON docs(r,c,ts);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,r TEXT,role TEXT,exp INTEGER);
CREATE TABLE IF NOT EXISTS qr_codes(token TEXT PRIMARY KEY,r TEXT,table_num TEXT,status TEXT DEFAULT 'active',created INTEGER,updated INTEGER);
CREATE INDEX IF NOT EXISTS qr_r_table ON qr_codes(r,table_num);
CREATE TABLE IF NOT EXISTS qr_history(id INTEGER PRIMARY KEY AUTOINCREMENT,r TEXT,table_num TEXT,old_token TEXT,new_token TEXT,action TEXT,actor TEXT,ts INTEGER);
CREATE TABLE IF NOT EXISTS staff_accounts(id TEXT PRIMARY KEY,r TEXT,username TEXT,pass_hash TEXT,role TEXT,nom TEXT,prenom TEXT,photo TEXT DEFAULT '',dob TEXT DEFAULT '',sex TEXT DEFAULT '',phone TEXT DEFAULT '',email TEXT DEFAULT '',address TEXT DEFAULT '',hired_at TEXT DEFAULT '',status TEXT DEFAULT 'active',created INTEGER,updated INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS staff_r_user ON staff_accounts(r,username);
CREATE TABLE IF NOT EXISTS qr_scans(id INTEGER PRIMARY KEY AUTOINCREMENT,r TEXT,table_num TEXT,qr_token TEXT,visitor_id TEXT,event TEXT DEFAULT 'scan',ts INTEGER);
CREATE INDEX IF NOT EXISTS scans_r_ts ON qr_scans(r,ts);
CREATE TABLE IF NOT EXISTS platform_config(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS backups_log(id TEXT PRIMARY KEY,type TEXT,size_bytes INTEGER,status TEXT,location TEXT,ts INTEGER);`);
const BACKUP_DIR=process.env.BACKUP_DIR||path.join(path.dirname(process.env.DB_FILE||path.join(__dirname,'data.db')),'backups');
try{fs.mkdirSync(BACKUP_DIR,{recursive:true})}catch(e){}
function createBackupSnapshot(type='auto'){
  try{
    const dump={app:'RESTIK ONLINE',exportedAt:new Date().toISOString(),restaurants:q('SELECT * FROM restaurants'),docs:q('SELECT * FROM docs'),qr_codes:q('SELECT * FROM qr_codes'),qr_history:q('SELECT * FROM qr_history'),qr_scans:q('SELECT * FROM qr_scans'),staff_accounts:q('SELECT * FROM staff_accounts'),platform_config:q('SELECT * FROM platform_config')};
    const raw=JSON.stringify(dump),bid='bk_'+Date.now();
    const fpath=path.join(BACKUP_DIR,bid+'.json');
    fs.writeFileSync(fpath,raw,'utf8');
    run('INSERT INTO backups_log(id,type,size_bytes,status,location,ts) VALUES(?,?,?,?,?,?)',bid,type,Buffer.byteLength(raw,'utf8'),'ok',fpath,Date.now());
    return {id:bid,size:Buffer.byteLength(raw,'utf8'),status:'ok',path:fpath};
  }catch(e){
    const bid='bk_err_'+Date.now();
    try{run('INSERT INTO backups_log(id,type,size_bytes,status,location,ts) VALUES(?,?,?,?,?,?)',bid,type,0,'failed',String(e.message||e).slice(0,120),Date.now())}catch(_){}
    return {id:bid,status:'failed',error:String(e.message||e)};
  }
}
// Sauvegarde automatique quotidienne (toutes les 24h)
setInterval(()=>createBackupSnapshot('daily-auto'),24*3600e3).unref();
const CONTACT=process.env.CONTACT||''; // ex. « WhatsApp +242 06 000 00 00 » : affiché aux restaurants en attente ou expirés
const q=(s,...a)=>db.prepare(s).all(...a), one=(s,...a)=>db.prepare(s).get(...a), run=(s,...a)=>db.prepare(s).run(...a);
for(const [n,t] of [['status',"TEXT DEFAULT 'pending'"],['until','INTEGER DEFAULT 0'],['phone',"TEXT DEFAULT ''"],['note',"TEXT DEFAULT ''"],['cai',"TEXT DEFAULT ''"]])if(!q('PRAGMA table_info(restaurants)').some(c=>c.name===n))db.exec(`ALTER TABLE restaurants ADD COLUMN ${n} ${t}`); // mise à jour d'une ancienne base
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
const hits=new Map();
setInterval(()=>{const n=Date.now();for(const [k,a] of hits){const f=a.filter(t=>n-t<60000);if(f.length)hits.set(k,f);else hits.delete(k)}},300000).unref();
const limited=(ip,max)=>{const k=ip,n=Date.now(),a=(hits.get(k)||[]).filter(t=>n-t<60000);a.push(n);hits.set(k,a);return a.length>max};
const body=req=>new Promise((ok,ko)=>{let b='';req.on('data',c=>{b+=c;if(b.length>600000){req.destroy();ko()}});req.on('end',()=>{try{ok(b?JSON.parse(b):{})}catch(e){ko(e)}})});
const SEC_HEADERS={'X-Content-Type-Options':'nosniff','X-Frame-Options':'SAMEORIGIN','Referrer-Policy':'strict-origin-when-cross-origin'};
const send=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json',...SEC_HEADERS});res.end(JSON.stringify(obj))};
const role=(req,u,r)=>{const t=(req.headers.authorization||'').slice(7)||u.searchParams.get('token')||'';const s=one('SELECT * FROM sessions WHERE token=? AND r=? AND exp>?',t,r,Date.now());return s?s.role:null};
const staff=x=>['directeur','cuisine','caisse'].includes(x);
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
    if(p[0]==='healthz'||p[0]==='health'){return send(res,200,{ok:true,uptime:Math.round(process.uptime()),supabaseUrlSet:Boolean(process.env.SUPABASE_URL),supabaseKeySet:Boolean(process.env.SUPABASE_KEY),lastPush:globalThis.__sbLastPush||'never',lastPull:globalThis.__sbLastPull||'never'})}
    if(!p[0]||p[0]==='r'||p[0]==='admin'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8',...SEC_HEADERS});return res.end(html)}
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
      run('INSERT INTO restaurants(slug,dir,kit,cai,created,status,until,phone,note) VALUES(?,?,?,?,?,?,?,?,?)',slug,hash(b.dirPassword),crypto.randomBytes(8).toString('hex'),crypto.randomBytes(8).toString('hex'),Date.now(),'pending',0,String(b.phone).trim().slice(0,30),'');
      put(slug,'settings','main',{name:String(b.name||slug).slice(0,60),tagline:'',color:'#c2410c',logo:'',momo:'',currency:'FCFA',lang:'fr',font:'system',size:'md',theme:'auto'});
      (TEMPLATES[b.type]||TEMPLATES.restaurant).forEach((x,i)=>put(slug,'menu','s'+i,{name:x[0],price:x[1],cat:x[2],desc:'',img:'',avail:true,ts:i}));
      if(typeof supabasePush==='function')supabasePush();return send(res,201,{slug,contact:CONTACT});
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
        notify(sl,'settings');if(typeof supabasePush==='function')supabasePush();return send(res,200,{ok:1});
      }
      if(p[2]==='stats'){const t=(req.headers.authorization||'').slice(7);if(!one('SELECT 1 FROM sessions WHERE token=? AND r=? AND exp>?',t,'*',Date.now()))return send(res,401,{error:'Non autorisé'});return send(res,200,stats())}
      if(p[2]==='config'&&req.method==='POST'){
        const t=(req.headers.authorization||'').slice(7);if(!one('SELECT 1 FROM sessions WHERE token=? AND r=? AND exp>?',t,'*',Date.now()))return send(res,401,{error:'Non autorisé'});
        const b=await body(req);
        for(const k of ['admin_name','admin_id','admin_phone']){if(b[k]!==undefined)run('INSERT OR REPLACE INTO platform_config(k,v) VALUES(?,?)',k,String(b[k]).trim().slice(0,80))}
        return send(res,200,{ok:1});
      }
      if(p[2]==='backups'&&req.method==='GET'){
        const t=(req.headers.authorization||'').slice(7);if(!one('SELECT 1 FROM sessions WHERE token=? AND r=? AND exp>?',t,'*',Date.now()))return send(res,401,{error:'Non autorisé'});
        return send(res,200,{dir:BACKUP_DIR,logs:q('SELECT * FROM backups_log ORDER BY ts DESC LIMIT 50')});
      }
      if(p[2]==='backup'&&req.method==='POST'){
        const t=(req.headers.authorization||'').slice(7);if(!one('SELECT 1 FROM sessions WHERE token=? AND r=? AND exp>?',t,'*',Date.now()))return send(res,401,{error:'Non autorisé'});
        return send(res,200,createBackupSnapshot('manual'));
      }
      if(p[2]==='restore'&&req.method==='POST'){
        const t=(req.headers.authorization||'').slice(7);if(!one('SELECT 1 FROM sessions WHERE token=? AND r=? AND exp>?',t,'*',Date.now()))return send(res,401,{error:'Non autorisé'});
        const b=await body(req);
        if(!b||!Array.isArray(b.restaurants))return send(res,400,{error:'Fichier de sauvegarde invalide'});
        createBackupSnapshot('pre-restore');
        db.exec('BEGIN');
        try{
          for(const r of b.restaurants)run('INSERT OR REPLACE INTO restaurants(slug,dir,kit,created,cai,status,until,phone,note) VALUES(?,?,?,?,?,?,?,?,?)',r.slug,r.dir,r.kit,r.created,r.cai||'',r.status||'pending',r.until||0,r.phone||'',r.note||'');
          if(Array.isArray(b.docs))for(const d of b.docs)run('INSERT OR REPLACE INTO docs(r,c,id,data,ts) VALUES(?,?,?,?,?)',d.r,d.c,d.id,d.data,d.ts||Date.now());
          if(Array.isArray(b.qr_codes))for(const qr of b.qr_codes)run('INSERT OR REPLACE INTO qr_codes(token,r,table_num,status,created,updated) VALUES(?,?,?,?,?,?)',qr.token,qr.r,qr.table_num,qr.status,qr.created,qr.updated);
          if(Array.isArray(b.qr_history))for(const h of b.qr_history)run('INSERT OR IGNORE INTO qr_history(r,table_num,old_token,new_token,action,actor,ts) VALUES(?,?,?,?,?,?,?)',h.r,h.table_num,h.old_token,h.new_token,h.action,h.actor,h.ts);
          if(Array.isArray(b.qr_scans))for(const s of b.qr_scans)run('INSERT OR IGNORE INTO qr_scans(r,table_num,qr_token,visitor_id,event,ts) VALUES(?,?,?,?,?,?)',s.r,s.table_num,s.qr_token,s.visitor_id,s.event,s.ts);
          if(Array.isArray(b.staff_accounts))for(const st of b.staff_accounts)if(st.pass_hash)run('INSERT OR REPLACE INTO staff_accounts(id,r,username,pass_hash,role,nom,prenom,photo,dob,sex,phone,email,address,hired_at,status,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',st.id,st.r,st.username,st.pass_hash,st.role,st.nom||'',st.prenom||'',st.photo||'',st.dob||'',st.sex||'',st.phone||'',st.email||'',st.address||'',st.hired_at||'',st.status||'active',st.created,st.updated);
          if(Array.isArray(b.platform_config))for(const pc of b.platform_config)run('INSERT OR REPLACE INTO platform_config(k,v) VALUES(?,?)',pc.k,pc.v);
          db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e}
        return send(res,200,{ok:1,restoredRestaurants:b.restaurants.length});
      }
      if(p[2]==='backup'&&req.method==='GET'){
        const t=(req.headers.authorization||'').slice(7);if(!one('SELECT 1 FROM sessions WHERE token=? AND r=? AND exp>?',t,'*',Date.now()))return send(res,401,{error:'Non autorisé'});
        const dump={app:'RESTIK ONLINE',exportedAt:new Date().toISOString(),restaurants:q('SELECT * FROM restaurants'),docs:q('SELECT * FROM docs'),qr_codes:q('SELECT * FROM qr_codes'),qr_history:q('SELECT * FROM qr_history'),qr_scans:q('SELECT * FROM qr_scans'),staff_accounts:q('SELECT id,r,username,role,nom,prenom,phone,email,status,created,updated FROM staff_accounts'),platform_config:q('SELECT * FROM platform_config')};
        res.writeHead(200,{'Content-Type':'application/json','Content-Disposition':'attachment; filename="restik-online-backup-'+new Date().toISOString().slice(0,10)+'.json"',...SEC_HEADERS});
        return res.end(JSON.stringify(dump,null,2));
      }
      return send(res,404,{error:'introuvable'});
    }
    if(p[1]==='public'&&p[2]==='footer'&&req.method==='GET'){
      const cfg={};q('SELECT k,v FROM platform_config').forEach(x=>cfg[x.k]=x.v);
      return send(res,200,{admin_name:cfg.admin_name||'',admin_id:cfg.admin_id||'',admin_phone:cfg.admin_phone||CONTACT});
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
      const b=await body(req),row=one('SELECT * FROM restaurants WHERE slug=?',r);
      const uname=String(b.username||'').trim().toLowerCase();
      if(uname){
        const acc=one('SELECT * FROM staff_accounts WHERE r=? AND username=?',r,uname);
        if(!acc||!check(b.secret||'',acc.pass_hash))return send(res,401,{error:'Identifiant ou mot de passe incorrect'});
        if(acc.status!=='active')return send(res,403,{error:'Ce compte a été désactivé par le directeur'});
        const token=crypto.randomBytes(24).toString('hex');run('DELETE FROM sessions WHERE exp<?',Date.now());
        run('INSERT INTO sessions VALUES(?,?,?,?)',token,r,acc.role,Date.now()+12*3600e3);
        return send(res,200,{token,role:acc.role,staffName:(acc.prenom+' '+acc.nom).trim()||acc.username,username:acc.username});
      }
      const rl=b.role==='directeur'?'directeur':b.role==='caisse'?'caisse':'cuisine',key=rl==='caisse'?row.cai:row.kit;
      if(!(rl==='directeur'?check(b.secret||'',row.dir):(!!key&&eq(b.secret||'',key))))return send(res,401,{error:'Code incorrect'});
      const token=crypto.randomBytes(24).toString('hex');run('DELETE FROM sessions WHERE exp<?',Date.now());
      run('INSERT INTO sessions VALUES(?,?,?,?)',token,r,rl,Date.now()+12*3600e3);return send(res,200,{token,role:rl});
    }
    if(p[3]==='me')return send(res,200,{role:who});
    if(p[3]==='keys'){ // liens privés de la cuisine et de la caisse (visibles seulement par le directeur)
      if(who!=='directeur')return send(res,403,{error:'Accès refusé'});
      let kr=one('SELECT kit,cai FROM restaurants WHERE slug=?',r);
      if(!kr.cai){const k=crypto.randomBytes(8).toString('hex');run('UPDATE restaurants SET cai=? WHERE slug=?',k,r);kr.cai=k}
      if(req.method==='POST'&&p[4]==='reset'){const bb=await body(req),cs=bb.role==='caisse',k=crypto.randomBytes(8).toString('hex');
        run(`UPDATE restaurants SET ${cs?'cai':'kit'}=? WHERE slug=?`,k,r);run('DELETE FROM sessions WHERE r=? AND role=?',r,cs?'caisse':'cuisine');kr=one('SELECT kit,cai FROM restaurants WHERE slug=?',r)}
      return send(res,200,{cuisine:kr.kit,caisse:kr.cai});
    }
    // Gestion complète du personnel & comptes Caissier / Cuisine (Directeur uniquement)
    if(p[3]==='staff'){
      if(who!=='directeur')return send(res,403,{error:'Accès réservé au directeur'});
      const sid=p[4];
      if(req.method==='GET'){
        const rows=q('SELECT id,r,username,role,nom,prenom,photo,dob,sex,phone,email,address,hired_at,status,created,updated FROM staff_accounts WHERE r=? ORDER BY created DESC',r);
        return send(res,200,rows);
      }
      if(req.method==='POST'){
        const b=await body(req),now=Date.now();
        const roleType=b.role==='caisse'?'caisse':'cuisine';
        const username=String(b.username||'').trim().toLowerCase();
        if(!/^[a-z0-9._-]{3,32}$/.test(username))return send(res,400,{error:'Identifiant : 3 à 32 caractères (lettres, chiffres, . _ -)'});
        if(String(b.password||'').length<6)return send(res,400,{error:'Mot de passe : 6 caractères minimum'});
        if(one('SELECT 1 FROM staff_accounts WHERE r=? AND username=?',r,username))return send(res,409,{error:'Cet identifiant est déjà utilisé'});
        if(b.photo&&(!/^data:image\//.test(b.photo)||b.photo.length>150000))return send(res,400,{error:'Photo invalide ou trop lourde'});
        const nid=uid();
        run('INSERT INTO staff_accounts(id,r,username,pass_hash,role,nom,prenom,photo,dob,sex,phone,email,address,hired_at,status,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          nid,r,username,hash(b.password),roleType,String(b.nom||'').trim().slice(0,60),String(b.prenom||'').trim().slice(0,60),b.photo||'',String(b.dob||'').slice(0,20),String(b.sex||'').slice(0,20),String(b.phone||'').trim().slice(0,30),String(b.email||'').trim().slice(0,80),String(b.address||'').trim().slice(0,120),String(b.hired_at||'').slice(0,20),'active',now,now);
        if(typeof supabasePush==='function')supabasePush();return send(res,201,{id:nid,username,role:roleType,status:'active',created:now});
      }
      if(sid&&req.method==='PUT'){
        const ex=one('SELECT * FROM staff_accounts WHERE id=? AND r=?',sid,r);
        if(!ex)return send(res,404,{error:'Compte introuvable'});
        const b=await body(req),now=Date.now();
        const newU=b.username!==undefined?String(b.username).trim().toLowerCase():ex.username;
        if(!/^[a-z0-9._-]{3,32}$/.test(newU))return send(res,400,{error:'Identifiant invalide'});
        if(newU!==ex.username&&one('SELECT 1 FROM staff_accounts WHERE r=? AND username=?',r,newU))return send(res,409,{error:'Cet identifiant est déjà pris'});
        if(b.photo&&(!/^data:image\//.test(b.photo)||b.photo.length>150000))return send(res,400,{error:'Photo invalide ou trop lourde'});
        const newHash=b.password?(String(b.password).length>=6?hash(b.password):null):ex.pass_hash;
        if(b.password&&!newHash)return send(res,400,{error:'Mot de passe : 6 caractères minimum'});
        const newStatus=b.status==='disabled'?'disabled':(b.status==='active'?'active':ex.status);
        run('UPDATE staff_accounts SET username=?,pass_hash=?,nom=?,prenom=?,photo=?,dob=?,sex=?,phone=?,email=?,address=?,hired_at=?,status=?,updated=? WHERE id=? AND r=?',
          newU,newHash,b.nom!==undefined?String(b.nom).trim().slice(0,60):ex.nom,b.prenom!==undefined?String(b.prenom).trim().slice(0,60):ex.prenom,b.photo!==undefined?b.photo:ex.photo,b.dob!==undefined?String(b.dob).slice(0,20):ex.dob,b.sex!==undefined?String(b.sex).slice(0,20):ex.sex,b.phone!==undefined?String(b.phone).trim().slice(0,30):ex.phone,b.email!==undefined?String(b.email).trim().slice(0,80):ex.email,b.address!==undefined?String(b.address).trim().slice(0,120):ex.address,b.hired_at!==undefined?String(b.hired_at).slice(0,20):ex.hired_at,newStatus,now,sid,r);
        if(newStatus==='disabled')run('DELETE FROM sessions WHERE r=? AND role=?',r,ex.role);
        if(typeof supabasePush==='function')supabasePush();return send(res,200,{ok:1,status:newStatus});
      }
      if(sid&&req.method==='DELETE'){
        const ex=one('SELECT * FROM staff_accounts WHERE id=? AND r=?',sid,r);
        if(!ex)return send(res,404,{error:'Compte introuvable'});
        run('DELETE FROM staff_accounts WHERE id=? AND r=?',sid,r);
        return send(res,200,{ok:1});
      }
    }
    // Validation publique d'un QR code sécurisé (client)
    if(p[3]==='qr'&&p[4]&&req.method==='GET'){
      const qrow=one('SELECT * FROM qr_codes WHERE token=? AND r=?',p[4],r);
      if(!qrow)return send(res,404,{valid:false,error:'Ce QR code n’est plus valide ou n’existe pas. Veuillez scanner le nouveau QR code de votre table.'});
      if(qrow.status!=='active')return send(res,410,{valid:false,error:'Ce QR code a été désactivé ou remplacé. Veuillez scanner le nouveau QR code de votre table.'});
      const vid=String(u.searchParams.get('vid')||'').slice(0,40)||('v_'+crypto.createHash('sha256').update(ip+String(req.headers['user-agent']||'')).digest('hex').slice(0,12));
      run('INSERT INTO qr_scans(r,table_num,qr_token,visitor_id,event,ts) VALUES(?,?,?,?,?,?)',r,qrow.table_num,qrow.token,vid,'scan',Date.now());
      return send(res,200,{valid:true,table:qrow.table_num,token:qrow.token,vid});
    }
    // Gestion complète des QR codes par le Directeur (créer, lister, régénérer, désactiver, historique)
    if(p[3]==='qrs'){
      if(who!=='directeur')return send(res,403,{error:'Accès réservé au directeur'});
      if(req.method==='GET'){
        const codes=q('SELECT * FROM qr_codes WHERE r=? ORDER BY CAST(table_num AS INTEGER), table_num, created DESC',r);
        const hist=q('SELECT * FROM qr_history WHERE r=? ORDER BY ts DESC LIMIT 100',r);
        return send(res,200,{codes,history:hist});
      }
      if(req.method==='POST'){
        const b=await body(req);
        const tableNum=String(b.table||'').trim().slice(0,12);
        if(!tableNum)return send(res,400,{error:'Numéro de table requis'});
        const now=Date.now();
        if(b.action==='create'){
          const ex=one("SELECT * FROM qr_codes WHERE r=? AND table_num=? AND status='active'",r,tableNum);
          if(ex)return send(res,409,{error:'Un QR code actif existe déjà pour la table '+tableNum+'. Utilisez Régénérer.'});
          const tok=crypto.randomBytes(12).toString('hex');
          run('INSERT INTO qr_codes(token,r,table_num,status,created,updated) VALUES(?,?,?,?,?,?)',tok,r,tableNum,'active',now,now);
          run('INSERT INTO qr_history(r,table_num,old_token,new_token,action,actor,ts) VALUES(?,?,?,?,?,?,?)',r,tableNum,'',tok,'create','directeur',now);
          if(typeof supabasePush==='function')supabasePush();return send(res,201,{token:tok,table:tableNum,status:'active',created:now});
        }
        if(b.action==='regenerate'){
          const old=one("SELECT * FROM qr_codes WHERE r=? AND table_num=? AND status='active'",r,tableNum);
          const tok=crypto.randomBytes(12).toString('hex');
          db.exec('BEGIN');
          try{
            run("UPDATE qr_codes SET status='disabled', updated=? WHERE r=? AND table_num=? AND status='active'",now,r,tableNum);
            run('INSERT INTO qr_codes(token,r,table_num,status,created,updated) VALUES(?,?,?,?,?,?)',tok,r,tableNum,'active',now,now);
            run('INSERT INTO qr_history(r,table_num,old_token,new_token,action,actor,ts) VALUES(?,?,?,?,?,?,?)',r,tableNum,old?old.token:'',tok,'regenerate','directeur',now);
            db.exec('COMMIT');
          }catch(e){db.exec('ROLLBACK');throw e}
          if(typeof supabasePush==='function')supabasePush();return send(res,200,{token:tok,table:tableNum,oldToken:old?old.token:'',status:'active'});
        }
        if(b.action==='disable'){
          const old=one("SELECT * FROM qr_codes WHERE r=? AND table_num=? AND status='active'",r,tableNum);
          run("UPDATE qr_codes SET status='disabled', updated=? WHERE r=? AND table_num=? AND status='active'",now,r,tableNum);
          run('INSERT INTO qr_history(r,table_num,old_token,new_token,action,actor,ts) VALUES(?,?,?,?,?,?,?)',r,tableNum,old?old.token:'','','disable','directeur',now);
          return send(res,200,{ok:1});
        }
        return send(res,400,{error:'Action QR inconnue'});
      }
    }
    // Statistiques des scans QR codes et fréquentation (Directeur uniquement)
    if(p[3]==='qr-stats'&&req.method==='GET'){
      if(who!=='directeur')return send(res,403,{error:'Accès réservé au directeur'});
      const off=TZ*60000,now=Date.now(),todayStart=Math.floor((now+off)/864e5)*864e5-off;
      const yestStart=todayStart-864e5,weekStart=todayStart-6*864e5,monthStart=todayStart-29*864e5;
      const rows=q('SELECT table_num,qr_token,visitor_id,event,ts FROM qr_scans WHERE r=?',r);
      const countVis=l=>new Set(l.map(x=>x.visitor_id)).size;
      const byTable={};rows.forEach(x=>{byTable[x.table_num]=(byTable[x.table_num]||0)+1});
      const todayRows=rows.filter(x=>x.ts>=todayStart);
      const yestRows=rows.filter(x=>x.ts>=yestStart&&x.ts<todayStart);
      const weekRows=rows.filter(x=>x.ts>=weekStart);
      const monthRows=rows.filter(x=>x.ts>=monthStart);
      return send(res,200,{total:rows.length,today:todayRows.length,yesterday:yestRows.length,week:weekRows.length,month:monthRows.length,uniqueTotal:countVis(rows),uniqueToday:countVis(todayRows),uniqueWeek:countVis(weekRows),byTable});
    }
    if(p[3]==='stream'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache',Connection:'keep-alive'});res.write('retry: 3000\n\n');
      if(!streams.has(r))streams.set(r,new Set());streams.get(r).add(res);
      const ka=setInterval(()=>res.write(': ka\n\n'),25000);req.on('close',()=>{clearInterval(ka);streams.get(r).delete(res)});return;
    }
    const c=p[3],id=p[4];
    if(!['menu','orders','settings','employees'].includes(c))return send(res,404,{error:'introuvable'});
    if(req.method==='GET'){
      if(c==='employees'){if(who!=='directeur')return send(res,403,{error:'Accès refusé'});return send(res,200,list(r,'employees'))}
      if(c!=='orders')return send(res,200,list(r,c));
      if(staff(who))return send(res,200,list(r,'orders'));
      const ids=(u.searchParams.get('ids')||'').split(',').filter(Boolean).slice(0,30);
      return send(res,200,list(r,'orders').filter(o=>ids.includes(o.id)).map(o=>({...o})));
    }
    if(req.method==='DELETE'){if(who!=='directeur'||!['menu','employees'].includes(c))return send(res,403,{error:'Accès refusé'});run('DELETE FROM docs WHERE r=? AND c=? AND id=?',r,c,id);notify(r,c);return send(res,200,{ok:1})}
    if(req.method==='PUT'){
      const b=await body(req);
      if(c==='employees'){
        if(who!=='directeur')return send(res,403,{error:'Accès refusé'});
        if(!b.nom&&!b.prenom)return send(res,400,{error:'Nom ou prénom requis'});
        if(b.photo&&(!/^data:image\//.test(b.photo)||b.photo.length>150000))return send(res,400,{error:'Photo invalide ou trop lourde'});
        const ex0=one('SELECT data FROM docs WHERE r=? AND c=? AND id=?',r,'employees',id);
        put(r,'employees',id,{nom:String(b.nom||'').trim().slice(0,60),prenom:String(b.prenom||'').trim().slice(0,60),phone:String(b.phone||'').trim().slice(0,30),role:String(b.role||'Serveur').trim().slice(0,40),photo:b.photo||'',hiredAt:String(b.hiredAt||'').slice(0,20),salary:String(b.salary||'').slice(0,30),ts:ex0?JSON.parse(ex0.data).ts:Date.now()});
        notify(r,'employees');if(typeof supabasePush==='function')supabasePush();return send(res,200,{ok:1});
      }
      if(c==='menu'||c==='settings'){
        if(who!=='directeur')return send(res,403,{error:'Accès refusé'});
        if(c==='menu'){if(!b.name||!(Number(b.price)>=0))return send(res,400,{error:'plat invalide'});if(b.img&&(!/^data:image\//.test(b.img)||b.img.length>90000))return send(res,400,{error:'Photo invalide ou trop lourde'});
          const ex0=one('SELECT data FROM docs WHERE r=? AND c=? AND id=?',r,'menu',id);
          put(r,c,id,{name:String(b.name).slice(0,80),price:Math.round(b.price),cat:String(b.cat||'Plats').slice(0,40),desc:String(b.desc||'').slice(0,140),img:b.img||'',avail:b.avail!==false,ts:ex0?JSON.parse(ex0.data).ts:Date.now()})}
        else{if(!/^#[0-9a-f]{6}$/i.test(b.color||'')||String(b.logo||'').length>250000||(b.logo&&!/^data:image\//.test(b.logo)))return send(res,400,{error:'réglages invalides'});
          put(r,c,'main',{name:String(b.name||'').slice(0,60)||r,tagline:String(b.tagline||'').slice(0,80),color:b.color,logo:b.logo||'',momo:String(b.momo||'').slice(0,100),currency:String(b.currency||'FCFA').slice(0,8),lang:pick(b.lang,['fr','en'],'fr'),font:pick(b.font,['system','inter','poppins','montserrat','nunito','playfair','lora'],'system'),size:pick(b.size,['sm','md','lg','xl'],'md'),theme:pick(b.theme,['auto','light','dark'],'auto')})}
        notify(r,c);if(typeof supabasePush==='function')supabasePush();return send(res,200,{ok:1});
      }
      const ex=one('SELECT data FROM docs WHERE r=? AND c=? AND id=?',r,'orders',id);
      if(ex){ // changement de statut : cuisine ou directeur
        if(!staff(who))return send(res,403,{error:'Accès refusé'});
        const o=JSON.parse(ex.data);
        if(b.status!==undefined){if(!['new','prep','ready','served'].includes(b.status))return send(res,400,{error:'statut invalide'});
          if(!({directeur:['new','prep','ready','served'],cuisine:['prep','ready'],caisse:['served']}[who]||[]).includes(b.status))return send(res,403,{error:'Accès refusé pour votre rôle'});o.status=b.status}
        if(b.pay!==undefined||b.payAmount!==undefined){
          if(who==='cuisine')return send(res,403,{error:'Accès refusé pour votre rôle'});
          const method=String(b.pay||'cash');
          if(!['cash','momo','card','other'].includes(method))return send(res,400,{error:'Mode de paiement invalide'});
          const prevPaid=Number(o.paidAmount||0);
          const addAmt=b.payAmount!==undefined?Math.max(0,Math.round(Number(b.payAmount))):Math.max(0,o.total-prevPaid);
          const newPaid=Math.min(o.total,prevPaid+addAmt);
          o.paidAmount=newPaid;
          o.pay=method;
          o.payStatus=newPaid>=o.total?'paid':(newPaid>0?'partial':'unpaid');
          o.paidAt=Date.now();
          o.payRef=String(b.payRef||'').slice(0,60);
          o.payNote=String(b.payNote||'').slice(0,120);
          o.payments=Array.isArray(o.payments)?o.payments:[];
          o.payments.push({amount:addAmt,method,ref:o.payRef,note:o.payNote,ts:Date.now()});
        }
        put(r,'orders',id,o);
      }else{ // nouvelle commande : public, prix recalculés côté serveur
        if(limited(ip,30))return send(res,429,{error:'Trop de commandes, patientez'});
        const menu=Object.fromEntries(list(r,'menu').map(m=>[m.id,m]));
        const lines=(Array.isArray(b.items)?b.items:[]).slice(0,40).filter(i=>menu[i.id]&&menu[i.id].avail!==false&&Number.isInteger(i.qty)&&i.qty>0&&i.qty<=50).map(i=>({name:menu[i.id].name,qty:i.qty,price:menu[i.id].price}));
        let table=String(b.table||'').trim().slice(0,12);
        if(b.qrToken){
          const qrow=one('SELECT * FROM qr_codes WHERE token=? AND r=?',String(b.qrToken),r);
          if(!qrow||qrow.status!=='active')return send(res,403,{error:'Ce QR code n’est plus valide. Veuillez scanner le nouveau QR code de votre table.'});
          table=qrow.table_num;
        }
        const note=String(b.note||'').trim().slice(0,160);
        if(!lines.length||!table)return send(res,400,{error:'Commande invalide'});
        put(r,'orders',id,{table,items:lines,note,total:lines.reduce((a,l)=>a+l.qty*l.price,0),status:'new',ts:Date.now(),qrToken:b.qrToken?String(b.qrToken):''});
      }
      notify(r,'orders');if(typeof supabasePush==='function')supabasePush();return send(res,200,{ok:1});
    }
    send(res,405,{error:'méthode non permise'});
  }catch(e){try{send(res,500,{error:'erreur serveur'})}catch(x){}}
}).listen(PORT,process.env.IP||process.env.ALWAYSDATA_HTTPD_IP||undefined,()=>console.log('Serveur prêt, port '+PORT)); // IP : fournie par certains hébergeurs (alwaysdata)

// Arrêt propre (SIGINT / SIGTERM) pour sauvegarder la base SQLite
for(const sig of ['SIGINT','SIGTERM']){
  process.on(sig,()=>{try{db.close()}catch(e){}process.exit(0)});
}

// ==================== SYNCHRONISATION AUTOMATIQUE SUPABASE ====================
const SUPABASE_URL=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
const SUPABASE_KEY=process.env.SUPABASE_KEY||'';
function buildDump(){
  return {app:'RESTIK ONLINE',exportedAt:new Date().toISOString(),restaurants:q('SELECT * FROM restaurants'),docs:q('SELECT * FROM docs'),qr_codes:q('SELECT * FROM qr_codes'),qr_history:q('SELECT * FROM qr_history'),qr_scans:q('SELECT * FROM qr_scans'),staff_accounts:q('SELECT * FROM staff_accounts'),platform_config:q('SELECT * FROM platform_config')};
}
function applyDump(b){
  if(!b||!Array.isArray(b.restaurants))return 0;
  db.exec('BEGIN');
  try{
    for(const r of b.restaurants)run('INSERT OR REPLACE INTO restaurants(slug,dir,kit,created,cai,status,until,phone,note) VALUES(?,?,?,?,?,?,?,?,?)',r.slug,r.dir,r.kit,r.created,r.cai||'',r.status||'pending',r.until||0,r.phone||'',r.note||'');
    if(Array.isArray(b.docs))for(const d of b.docs)run('INSERT OR REPLACE INTO docs(r,c,id,data,ts) VALUES(?,?,?,?,?)',d.r,d.c,d.id,d.data,d.ts||Date.now());
    if(Array.isArray(b.qr_codes))for(const qr of b.qr_codes)run('INSERT OR REPLACE INTO qr_codes(token,r,table_num,status,created,updated) VALUES(?,?,?,?,?,?)',qr.token,qr.r,qr.table_num,qr.status,qr.created,qr.updated);
    if(Array.isArray(b.qr_history))for(const h of b.qr_history)run('INSERT OR IGNORE INTO qr_history(r,table_num,old_token,new_token,action,actor,ts) VALUES(?,?,?,?,?,?,?)',h.r,h.table_num,h.old_token,h.new_token,h.action,h.actor,h.ts);
    if(Array.isArray(b.qr_scans))for(const s of b.qr_scans)run('INSERT OR IGNORE INTO qr_scans(r,table_num,qr_token,visitor_id,event,ts) VALUES(?,?,?,?,?,?)',s.r,s.table_num,s.qr_token,s.visitor_id,s.event,s.ts);
    if(Array.isArray(b.staff_accounts))for(const st of b.staff_accounts)if(st.pass_hash)run('INSERT OR REPLACE INTO staff_accounts(id,r,username,pass_hash,role,nom,prenom,photo,dob,sex,phone,email,address,hired_at,status,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',st.id,st.r,st.username,st.pass_hash,st.role,st.nom||'',st.prenom||'',st.photo||'',st.dob||'',st.sex||'',st.phone||'',st.email||'',st.address||'',st.hired_at||'',st.status||'active',st.created,st.updated);
    if(Array.isArray(b.platform_config))for(const pc of b.platform_config)run('INSERT OR REPLACE INTO platform_config(k,v) VALUES(?,?)',pc.k,pc.v);
    db.exec('COMMIT');
    return b.restaurants.length;
  }catch(e){db.exec('ROLLBACK');console.error('[Supabase] Erreur restauration:',e.message);return 0}
}
async function supabasePull(){
  if(!SUPABASE_URL||!SUPABASE_KEY)return;
  try{
    const res=await fetch(SUPABASE_URL+'/rest/v1/restik_backups?id=eq.latest&select=data',{headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+SUPABASE_KEY}});
    if(!res.ok){globalThis.__sbLastPull='err:'+res.status;return console.error('[Supabase] Pull HTTP',res.status);}
    const rows=await res.json();
    if(rows&&rows[0]&&rows[0].data){const n=applyDump(rows[0].data);globalThis.__sbLastPull='ok:'+n;console.log('[Supabase] Données restaurées au démarrage : '+n+' restaurant(s)')}
  }catch(e){console.error('[Supabase] Erreur pull:',e.message)}
}
async function supabasePush(){
  if(!SUPABASE_URL||!SUPABASE_KEY)return;
  try{
    const payload={id:'latest',data:buildDump(),updated_at:new Date().toISOString()};
    const res=await fetch(SUPABASE_URL+'/rest/v1/restik_backups',{method:'POST',headers:{'Content-Type':'application/json',apikey:SUPABASE_KEY,Authorization:'Bearer '+SUPABASE_KEY,Prefer:'resolution=merge-duplicates'},body:JSON.stringify(payload)});
    if(!res.ok){globalThis.__sbLastPush='err:'+res.status;console.error('[Supabase] Push HTTP',res.status,await res.text().catch(()=>''))}else{globalThis.__sbLastPush='ok:'+payload.data.restaurants.length;console.log('[Supabase] Sauvegarde OK ('+payload.data.restaurants.length+' resto(s))')}
  }catch(e){console.error('[Supabase] Erreur push:',e.message)}
}
if(SUPABASE_URL&&SUPABASE_KEY){
  supabasePull().then(()=>{setInterval(supabasePush,30000).unref();});
  for(const sig of ['SIGINT','SIGTERM']){process.on(sig,async()=>{try{await supabasePush()}catch(e){}})}
}
