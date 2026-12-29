const express = require('express');
const compression = require('compression');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const business = require('./business');
const PERMS = require('./permissions');

const app = express();
const cliArgs = process.argv.slice(2);
const cliOption = (name, fallback) => {
  const index = cliArgs.indexOf(`--${name}`);
  return index >= 0 && cliArgs[index + 1] ? cliArgs[index + 1] : fallback;
};
const PORT = Number(process.env.PORT || cliOption('port', 3000));
const HOST = cliOption('host', '0.0.0.0');
const ROOT = __dirname;
const STATE_FILE = path.join(ROOT, 'data', '.runtime-state.json');
const RUNTIME_AUTH_FILE = path.join(ROOT, 'data', '.runtime-auth.json');
const OFFICIAL_FILE = process.env.CRM_OFFICIAL_FILE ? path.resolve(ROOT, process.env.CRM_OFFICIAL_FILE) : path.join(ROOT, 'data', 'official-db.json');
const stateFallback = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
const RUNTIME_AUTH = String(process.env.RELOOKING_RUNTIME_AUTH || '').toLowerCase() === 'true' || !process.env.DATABASE_URL;
let runtimeAuth = {};
try { if (RUNTIME_AUTH && fs.existsSync(RUNTIME_AUTH_FILE)) runtimeAuth = JSON.parse(fs.readFileSync(RUNTIME_AUTH_FILE, 'utf8')); } catch { runtimeAuth = {}; }
function saveRuntimeAuth() {
  if (!RUNTIME_AUTH) return;
  fs.writeFileSync(RUNTIME_AUTH_FILE, JSON.stringify(runtimeAuth, null, 2) + '\n', { mode: 0o600 });
}
function saveRuntimeAdminHash(passwordHash) { runtimeAuth.adminPasswordHash = passwordHash; saveRuntimeAuth(); }
const hasDatabase = Boolean(process.env.DATABASE_URL);
const PUBLIC_ACCESS = String(process.env.RELOOKING_PUBLIC_ACCESS || '').toLowerCase() === 'true';
const ADMIN_PASSWORD = process.env.RELOOKING_ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.RELOOKING_SESSION_SECRET || runtimeAuth.sessionSecret || (RUNTIME_AUTH ? crypto.randomBytes(32).toString('hex') : '');
if (RUNTIME_AUTH && !process.env.RELOOKING_SESSION_SECRET && !runtimeAuth.sessionSecret) { runtimeAuth.sessionSecret = SESSION_SECRET; saveRuntimeAuth(); }
const PUBLIC_USER = { id:'public-anonymous', login:'public', displayName:'Accès public', employeeName:'Accès public', role:'admin', color:'#1a2fa0', mustSetPassword:false, legacyRole:'Administrateur', permissions:{planning:true,billing:true,charts:true,onlineSale:true} };
const sessions = new Map();
const fallbackUsers = new Map();
/* Comptes (sans base MySQL) : sauvegardés sur disque pour survivre aux redémarrages et être retrouvés
   par tous les appareils qui utilisent ce serveur. Seuls des hachages de mots de passe sont stockés. */
const USERS_FILE = process.env.RELOOKING_USERS_FILE ? path.resolve(process.env.RELOOKING_USERS_FILE) : path.join(ROOT, 'data', '.runtime-users.json');
function persistFallbackUsers() {
  if (hasDatabase) return;
  try {
    fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
    const tmp = USERS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, users: [...fallbackUsers.values()] }, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, USERS_FILE);
  } catch (e) { console.error('Impossible de sauvegarder les comptes :', e.message); }
}
function loadFallbackUsers() {
  try {
    if (!fs.existsSync(USERS_FILE)) return;
    const data = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    if (!Array.isArray(data.users)) return;
    const admin = fallbackUsers.get('fat');
    fallbackUsers.clear();
    for (const u of data.users) if (u && u.id && u.login) fallbackUsers.set(normalizeLogin(u.login), u);
    if (admin) fallbackUsers.set('fat', admin);
  } catch (e) { console.error('Lecture des comptes impossible :', e.message); }
}

app.disable('x-powered-by');
app.use(compression());
app.use(express.json({ limit: '20mb' }));

let pool = null;
let ready = false;
let initError = null;

function databaseConfig() {
  const url = new URL(process.env.DATABASE_URL);
  return { host:url.hostname, port:Number(url.port||3306), user:decodeURIComponent(url.username), password:decodeURIComponent(url.password), database:decodeURIComponent(url.pathname.replace(/^\//,'')), ssl:{rejectUnauthorized:false}, dateStrings:true, waitForConnections:true, connectionLimit:8, maxIdle:3, idleTimeout:240000, enableKeepAlive:true };
}
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return new Promise((resolve, reject) => crypto.scrypt(String(password), salt, 64, { N: 16384, r: 8, p: 1 }, (e, key) => e ? reject(e) : resolve(`${salt}:${key.toString('hex')}`)));
}
async function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, expected] = stored.split(':');
  const actual = await hashPassword(password, salt);
  return crypto.timingSafeEqual(Buffer.from(actual.split(':')[1], 'hex'), Buffer.from(expected, 'hex'));
}
function normalizeLogin(v) { return String(v || '').trim().toLowerCase(); }
function safeUser(row) { return { id:row.id, login:row.login, displayName:row.display_name, role:row.role, employeeName:row.employee_name, color:row.color||'#1a2fa0', sex:row.sex||'', mustSetPassword:!row.password_hash, legacyRole:row.legacy_role||row.role, permissions:PERMS.resolve(row), contractEnd:row.contract_end||'' }; }
const employeePermissions = {
  somai:{role:'admin',legacyRole:'Administrateur',color:'#068799',can_schedule:1,can_bill:1,can_chart:1,can_online_sale:0,contract_end:null},
  mezghenni:{role:'employee',legacyRole:'Employé',color:'#1c80f5',can_schedule:1,can_bill:0,can_chart:0,can_online_sale:0,contract_end:null},
  jendoubi:{role:'employee',legacyRole:'Employé',color:'#761178',can_schedule:1,can_bill:1,can_chart:0,can_online_sale:0,contract_end:null},
  zarai:{role:'employee',legacyRole:'Employé',color:'#e6749d',can_schedule:1,can_bill:1,can_chart:0,can_online_sale:0,contract_end:'2026-08-04'},
  kalia:{role:'employee',legacyRole:'Marketing',color:'#202bd5',can_schedule:1,can_bill:1,can_chart:1,can_online_sale:1,contract_end:'2027-08-06'}
};
async function ensureSchema() {
  if (!PUBLIC_ACCESS && ((!ADMIN_PASSWORD && !runtimeAuth.adminPasswordHash) || !SESSION_SECRET)) throw new Error('Required application secrets are not configured');
  if (!hasDatabase) {
    const adminHash = runtimeAuth.adminPasswordHash || await hashPassword(ADMIN_PASSWORD);
    saveRuntimeAdminHash(adminHash);
    fallbackUsers.set('fat', { id:'admin-fat', login:'fat', display_name:'FAT Fat', employee_name:'FAT Fat', role:'admin', legacy_role:'Administrateur', can_schedule:1, can_bill:1, can_chart:1, can_online_sale:1, password_hash:adminHash });
    for (const [id, name, login] of [['somai','SOMAI Myriam','Myriam'],['mezghenni','MEZGHENNI Oumayma','mezghenni'],['jendoubi','JENDOUBI Raoua','Raoua'],['zarai','ZARAI Nour','Relook'],['kalia','KALIA Haithem','Haithem']]) { const x=employeePermissions[id]; const normalizedLogin=login.toLowerCase(); fallbackUsers.set(normalizedLogin, { id, login:normalizedLogin, display_name:name, employee_name:name, role:x.role, legacy_role:x.legacyRole || (x.role==='admin'?'Administrateur':'Employé'), can_schedule:x.can_schedule, can_bill:x.can_bill, can_chart:x.can_chart, can_online_sale:x.can_online_sale, contract_end:x.contract_end || null, color:x.color || '#1a2fa0', password_hash:runtimeAuth.employeePasswordHashes?.[normalizedLogin] || null }); }
    loadFallbackUsers(); persistFallbackUsers();
    return;
  }
  pool = mysql.createPool(databaseConfig());
  await pool.query(`CREATE TABLE IF NOT EXISTS relooking_state (state_key VARCHAR(120) NOT NULL PRIMARY KEY,state_json LONGTEXT NOT NULL,updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await pool.query(`CREATE TABLE IF NOT EXISTS relooking_official (dataset_key VARCHAR(80) NOT NULL PRIMARY KEY,dataset_json LONGTEXT NOT NULL,imported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await pool.query(`CREATE TABLE IF NOT EXISTS relooking_auth_users (id VARCHAR(80) PRIMARY KEY,login VARCHAR(100) NOT NULL UNIQUE,display_name VARCHAR(160) NOT NULL,employee_name VARCHAR(160) NOT NULL,role VARCHAR(30) NOT NULL DEFAULT 'employee',legacy_role VARCHAR(40) NOT NULL DEFAULT 'Employé',can_schedule TINYINT(1) NOT NULL DEFAULT 1,can_bill TINYINT(1) NOT NULL DEFAULT 0,can_chart TINYINT(1) NOT NULL DEFAULT 0,can_online_sale TINYINT(1) NOT NULL DEFAULT 0,contract_end DATE NULL,password_hash VARCHAR(220) NULL,active TINYINT(1) NOT NULL DEFAULT 1,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  for (const sql of ["ALTER TABLE relooking_auth_users ADD COLUMN legacy_role VARCHAR(40) NOT NULL DEFAULT 'Employé'",'ALTER TABLE relooking_auth_users ADD COLUMN can_schedule TINYINT(1) NOT NULL DEFAULT 1','ALTER TABLE relooking_auth_users ADD COLUMN can_bill TINYINT(1) NOT NULL DEFAULT 0','ALTER TABLE relooking_auth_users ADD COLUMN can_chart TINYINT(1) NOT NULL DEFAULT 0','ALTER TABLE relooking_auth_users ADD COLUMN can_online_sale TINYINT(1) NOT NULL DEFAULT 0','ALTER TABLE relooking_auth_users ADD COLUMN contract_end DATE NULL',"ALTER TABLE relooking_auth_users ADD COLUMN color VARCHAR(30) NOT NULL DEFAULT '#1a2fa0'",'ALTER TABLE relooking_auth_users ADD COLUMN perms_json TEXT NULL',"ALTER TABLE relooking_auth_users ADD COLUMN sex VARCHAR(10) NOT NULL DEFAULT \'\'" ]) { try { await pool.query(sql); } catch (e) { if (!/Duplicate column/i.test(e.message)) throw e; } }
  const [official] = await pool.query('SELECT dataset_key FROM relooking_official WHERE dataset_key=?',['official-db-v1']);
  if (!official.length && fs.existsSync(OFFICIAL_FILE)) await pool.query('INSERT INTO relooking_official(dataset_key,dataset_json) VALUES(?,?)',['official-db-v1',fs.readFileSync(OFFICIAL_FILE,'utf8')]);
  const adminHash = runtimeAuth.adminPasswordHash || await hashPassword(ADMIN_PASSWORD);
  await pool.query(`INSERT INTO relooking_auth_users(id,login,display_name,employee_name,role,legacy_role,can_schedule,can_bill,can_chart,can_online_sale,color,password_hash) VALUES('admin-fat','fat','FAT Fat','FAT Fat','admin','Administrateur',1,1,1,1,'#5fa189',?) ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),role='admin',legacy_role='Administrateur',can_schedule=1,can_bill=1,can_chart=1,can_online_sale=1,password_hash=IF(password_hash IS NULL OR password_hash='',VALUES(password_hash),password_hash)`,[adminHash]);
  const employees=[['somai','myriam','SOMAI Myriam'],['mezghenni','mezghenni','MEZGHENNI Oumayma'],['jendoubi','raoua','JENDOUBI Raoua'],['zarai','relook','ZARAI Nour'],['kalia','haithem','KALIA Haithem']];
  for (const [id,login,name] of employees) { const x=employeePermissions[id]; await pool.query(`INSERT INTO relooking_auth_users(id,login,display_name,employee_name,role,legacy_role,can_schedule,can_bill,can_chart,can_online_sale,contract_end,color,password_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL) ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),employee_name=VALUES(employee_name),legacy_role=VALUES(legacy_role),can_schedule=VALUES(can_schedule),can_bill=VALUES(can_bill),can_chart=VALUES(can_chart),can_online_sale=VALUES(can_online_sale),contract_end=VALUES(contract_end)`,[id,login,name,name,x.role,x.legacyRole,x.can_schedule,x.can_bill,x.can_chart,x.can_online_sale,x.contract_end,x.color]); }
}
async function findUser(login) { if (!pool) return fallbackUsers.get(normalizeLogin(login)); const [rows]=await pool.query('SELECT * FROM relooking_auth_users WHERE login=? AND active=1',[normalizeLogin(login)]); return rows[0] || null; }
async function listUsers() { if (!pool) return [...fallbackUsers.values()]; const [rows]=await pool.query('SELECT * FROM relooking_auth_users WHERE active=1 ORDER BY role DESC,display_name'); return rows; }
async function setUserPassword(id,password) { const h=await hashPassword(password); if (!pool) { const u=[...fallbackUsers.values()].find(x=>x.id===id); if (!u) return false; u.password_hash=h; if(id==='admin-fat') runtimeAuth.adminPasswordHash=h; else runtimeAuth.employeePasswordHashes={...(runtimeAuth.employeePasswordHashes||{}),[u.login]:h}; saveRuntimeAuth(); persistFallbackUsers(); return true; } const [r]=await pool.query('UPDATE relooking_auth_users SET password_hash=? WHERE id=? AND active=1',[h,id]); return r.affectedRows>0; }
function contractDate(v) { const s=String(v||'').trim(); if (!s) return null; const m=s.match(/^(\d{2})[\/-](\d{2})[\/-](\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : s; }
async function createUser(data) {
  const login=normalizeLogin(data.login), name=String(data.name||'').trim(), password=String(data.password||'');
  if (!name || !login || password.length<8) return {error:'invalid_user_fields'};
  const id=`employee-${crypto.randomBytes(8).toString('hex')}`, legacyRole=String(data.role||'Employé').trim(), role=/^(?:admin|administrateur)$/i.test(String(data.role||'').trim())?'admin':'employee', hash=await hashPassword(password);
  const p={can_schedule:data.planning?1:0,can_bill:data.billing?1:0,can_chart:data.charts?1:0,can_online_sale:data.online?1:0,contract_end:contractDate(data.end),color:String(data.color||'#1a2fa0').slice(0,30),sex:['Homme','Femme'].includes(data.sex)?data.sex:''};
  { const extra=PERMS.fromInput(data); if (extra) Object.assign(p,extra); }
  if (!pool) { if (fallbackUsers.has(login)) return {error:'login_exists'}; fallbackUsers.set(login,{id,login,display_name:name,employee_name:name,role,legacy_role:legacyRole,password_hash:hash,...p}); persistFallbackUsers(); return {user:fallbackUsers.get(login)}; }
  try { await pool.query('INSERT INTO relooking_auth_users(id,login,display_name,employee_name,role,legacy_role,can_schedule,can_bill,can_chart,can_online_sale,contract_end,color,sex,password_hash,perms_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[id,login,name,name,role,legacyRole,p.can_schedule,p.can_bill,p.can_chart,p.can_online_sale,p.contract_end,p.color,p.sex,hash,p.perms_json||null]); return {user:(await pool.query('SELECT * FROM relooking_auth_users WHERE id=?',[id]))[0][0]}; } catch(e) { if (e.code==='ER_DUP_ENTRY') return {error:'login_exists'}; throw e; }
}
async function updateUser(id,data) { const name=String(data.name||'').trim(),login=normalizeLogin(data.login),legacyRole=String(data.role||'Employé').trim(),role=/^(?:admin|administrateur)$/i.test(String(data.role||'').trim())?'admin':'employee',p={can_schedule:data.planning?1:0,can_bill:data.billing?1:0,can_chart:data.charts?1:0,can_online_sale:data.online?1:0,contract_end:contractDate(data.end),color:String(data.color||'#1a2fa0').slice(0,30),sex:['Homme','Femme'].includes(data.sex)?data.sex:''}; { const extra=PERMS.fromInput(data); if (extra) Object.assign(p,extra); } if (!name||!login) return false; if (!pool) { const u=[...fallbackUsers.values()].find(x=>x.id===id); if(!u)return false; if(login!==u.login&&fallbackUsers.has(login))return false; fallbackUsers.delete(u.login); Object.assign(u,{login,display_name:name,employee_name:name,role,legacy_role:legacyRole,...p}); fallbackUsers.set(login,u); persistFallbackUsers(); return true; } try { const [r]=await pool.query('UPDATE relooking_auth_users SET login=?,display_name=?,employee_name=?,role=?,legacy_role=?,can_schedule=?,can_bill=?,can_chart=?,can_online_sale=?,contract_end=?,color=?,sex=?,perms_json=COALESCE(?,perms_json) WHERE id=? AND active=1',[login,name,name,role,legacyRole,p.can_schedule,p.can_bill,p.can_chart,p.can_online_sale,p.contract_end,p.color,p.sex,p.perms_json||null,id]); return r.affectedRows>0; } catch(e) { if(e.code==='ER_DUP_ENTRY')return false; throw e; } }
async function deleteUser(id) { if(!pool) { const u=[...fallbackUsers.values()].find(x=>x.id===id); if(!u||u.id==='admin-fat')return false; const ok=fallbackUsers.delete(u.login); persistFallbackUsers(); return ok; } const [r]=await pool.query("UPDATE relooking_auth_users SET active=0 WHERE id=? AND id<>'admin-fat'",[id]); return r.affectedRows>0; }
 function sessionSecret() { if (!SESSION_SECRET) throw new Error('Session secret is not configured'); return SESSION_SECRET; }
function sessionToken(user) { const session={...user,exp:Date.now()+8*60*60*1000}; const payload=Buffer.from(JSON.stringify(session)).toString('base64url'); const sig=crypto.createHmac('sha256',sessionSecret()).update(payload).digest('base64url'); const token=`${payload}.${sig}`; sessions.set(token,session); return token; }
function requestToken(req) { return req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1] || req.headers.cookie?.match(/(?:^|; )relooking_session=([^;]+)/)?.[1] || req.query?.session_token; }
 function sessionUser(req) { const token=requestToken(req); if (!token) return null; const cached=sessions.get(token); if (cached) return cached.exp&&cached.exp<Date.now()?null:cached; const [payload,sig]=token.split('.'); if (!payload||!sig) return null; const expected=crypto.createHmac('sha256',sessionSecret()).update(payload).digest('base64url'); if (sig.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(expected))) return null; try { const user=JSON.parse(Buffer.from(payload,'base64url').toString('utf8')); if (!user?.id||!user?.role||(user.exp&&user.exp<Date.now())) return null; sessions.set(token,user); return user; } catch { return null; } }
 function publicHttps(req) { const forwardedProto=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim().toLowerCase(); const forwardedHost=String(req.headers['x-forwarded-host']||'').split(',')[0].trim().toLowerCase(); const host=String(req.headers.host||'').toLowerCase(); return process.env.NODE_ENV === 'production' || forwardedProto === 'https' || forwardedHost.endsWith('.manus.computer') || forwardedHost.endsWith('.manus.space') || host.endsWith('.manus.computer') || host.endsWith('.manus.space'); }
function setSessionCookie(res, sid, maxAge=28800) { const crossSite=publicHttps(res.req); res.setHeader('Set-Cookie', `relooking_session=${sid}; Path=/; HttpOnly; SameSite=${crossSite?'None':'Lax'}${crossSite?'; Secure':''}; Max-Age=${maxAge}`); }
 async function activeSessionUser(req) { if(PUBLIC_ACCESS)return PUBLIC_USER; const tokenUser=sessionUser(req); if(!tokenUser)return null; const row=await findUser(tokenUser.login); return row&&row.id===tokenUser.id?safeUser(row):null; }
 function requireAuth(req,res,next) { if(PUBLIC_ACCESS){req.user=PUBLIC_USER;return next();} const tokenUser=sessionUser(req); if (!tokenUser) return res.status(401).json({error:'authentication_required'}); Promise.resolve(findUser(tokenUser.login)).then(row=>{ if(!row||row.id!==tokenUser.id) return res.status(401).json({error:'authentication_required'}); req.user=safeUser(row); next(); }).catch(()=>res.status(503).json({error:'auth_unavailable'})); }
 function requireAdmin(req,res,next) { if(PUBLIC_ACCESS){req.user=PUBLIC_USER;return next();} requireAuth(req,res,()=>req.user.role==='admin'?next():res.status(403).json({error:'admin_required'})); }
async function readState() { if (!pool) { if(hasDatabase) throw Error('managed_database_unavailable'); const result={...stateFallback}; delete result.relooking_session_token; return result; } const [rows]=await pool.query('SELECT state_key,state_json FROM relooking_state'); const result={}; for(const row of rows){if(row.state_key==='relooking_session_token')continue;try{result[row.state_key]=JSON.parse(row.state_json)}catch{result[row.state_key]=null}} return result; }
async function writeState(key,value){const s=JSON.stringify(value??null);if(!pool){if(hasDatabase)throw Error('managed_database_unavailable');stateFallback[key]=value??null;fs.writeFileSync(STATE_FILE,JSON.stringify(stateFallback,null,2)+'\n');return}await pool.query('INSERT INTO relooking_state(state_key,state_json) VALUES(?,?) ON DUPLICATE KEY UPDATE state_json=VALUES(state_json),updated_at=CURRENT_TIMESTAMP',[key,s]);}
async function deleteState(key){if(!pool){if(hasDatabase)throw Error('managed_database_unavailable');delete stateFallback[key];fs.writeFileSync(STATE_FILE,JSON.stringify(stateFallback,null,2)+'\n');return}await pool.query('DELETE FROM relooking_state WHERE state_key=?',[key]);}
function validKey(key){return typeof key==='string'&&key!=='relooking_session_token'&&/^relooking_[A-Za-z0-9_.:-]{1,110}$/.test(key)}

app.get('/api/health',async(_req,res)=>{try{if(hasDatabase&&!pool)throw Error();if(pool)await pool.query('SELECT 1');res.json({ok:true,ready,persistence:hasDatabase?'managed-mysql':'file-fallback'})}catch{res.status(503).json({ok:false,ready:false,error:'database_unavailable'})}});
app.post('/api/auth/login',async(req,res)=>{try{const u=await findUser(req.body?.login);if(!u||!u.password_hash||!(await verifyPassword(req.body?.password,u.password_hash)))return res.status(401).json({error:'invalid_credentials'});const user=safeUser(u);const token=sessionToken(user);setSessionCookie(res,token);res.json({user,token})}catch{res.status(503).json({error:'auth_unavailable'})}});
app.get('/api/auth/session',async(req,res)=>{try{const u=await activeSessionUser(req);const sid=requestToken(req);if(u&&sid)setSessionCookie(res,sid);res.json({authenticated:Boolean(u),user:u||null})}catch{res.status(503).json({authenticated:false,error:'auth_unavailable'})}});
app.post('/api/auth/logout',(req,res)=>{const sid=requestToken(req);if(sid)sessions.delete(sid);setSessionCookie(res,'',0);res.json({ok:true})});
app.get('/api/auth/users',requireAdmin,async(_req,res)=>res.json((await listUsers()).map(safeUser)));
app.post('/api/auth/users',requireAdmin,async(req,res)=>{try{const r=await createUser(req.body||{});if(r.error)return res.status(r.error==='login_exists'?409:400).json({error:r.error});res.status(201).json(safeUser(r.user));}catch{res.status(503).json({error:'user_create_failed'})}});
app.put('/api/auth/users/:id',requireAdmin,async(req,res)=>{try{if(!(await updateUser(req.params.id,req.body||{})))return res.status(404).json({error:'user_not_found_or_login_exists'});const u=(await listUsers()).find(x=>x.id===req.params.id);res.json(safeUser(u));}catch{res.status(503).json({error:'user_update_failed'})}});
app.delete('/api/auth/users/:id',requireAdmin,async(req,res)=>{try{if(!(await deleteUser(req.params.id)))return res.status(404).json({error:'user_not_found'});res.json({ok:true});}catch{res.status(503).json({error:'user_delete_failed'})}});
app.put('/api/auth/users/:id/password',requireAdmin,async(req,res)=>{const p=String(req.body?.password||'');if(p.length<8)return res.status(400).json({error:'password_too_short'});if(!(await setUserPassword(req.params.id,p)))return res.status(404).json({error:'user_not_found'});res.json({ok:true})});

// Références partagées : les formulaires clients lisent les mêmes sources que les pages de gestion.
app.get('/api/business/employees',requireAuth,async(_req,res)=>{try{const items=(await listUsers()).map(u=>({id:u.id,name:u.employee_name||u.display_name,displayName:u.display_name,role:u.legacy_role||u.role,color:u.color||'#1a2fa0',planning:Boolean(u.can_schedule??true)}));res.json({items})}catch{res.status(503).json({error:'employees_unavailable'})}});
const PROVENANCE_STATE_KEY='relooking_provenances_v1';
async function listProvenances(){
 if(pool){const [rows]=await pool.query('SELECT id,name FROM crm_provenances WHERE active=1 ORDER BY name');return rows;}
 const state=await readState();
 if(!Array.isArray(state[PROVENANCE_STATE_KEY])){const items=business.DEFAULT_PROVENANCES.map((name,index)=>({id:`provenance-${index+1}`,name}));await writeState(PROVENANCE_STATE_KEY,items);return items;}
 return state[PROVENANCE_STATE_KEY].filter(item=>item&&String(item.name||'').trim()).map(item=>({id:item.id,name:String(item.name).trim()})).sort((a,b)=>a.name.localeCompare(b.name,'fr'));
}
function provenanceName(value){const name=String(value||'').trim();return name&&name.length<=120?name:'';}
app.get('/api/business/provenances',requireAuth,async(_req,res)=>{try{res.json({items:await listProvenances()})}catch{res.status(503).json({error:'provenances_unavailable'})}});
app.post('/api/business/provenances',requireAdmin,async(req,res)=>{
 const name=provenanceName(req.body?.name);if(!name)return res.status(400).json({error:'provenance_name_required'});
 if(pool){try{const [r]=await pool.query('INSERT INTO crm_provenances(name) VALUES(?)',[name]);const [rows]=await pool.query('SELECT id,name FROM crm_provenances WHERE id=?',[r.insertId]);return res.status(201).json(rows[0]);}catch(e){return res.status(e.code==='ER_DUP_ENTRY'?409:503).json({error:e.code==='ER_DUP_ENTRY'?'provenance_exists':'provenance_create_failed'})}}
 try{const items=await listProvenances();if(items.some(item=>item.name.localeCompare(name,'fr',{sensitivity:'accent'})===0))return res.status(409).json({error:'provenance_exists'});const item={id:`provenance-${crypto.randomBytes(8).toString('hex')}`,name};await writeState(PROVENANCE_STATE_KEY,[...items,item]);res.status(201).json(item)}catch{res.status(503).json({error:'provenance_create_failed'})}
});
app.put('/api/business/provenances/:id',requireAdmin,async(req,res)=>{
 const name=provenanceName(req.body?.name);if(!name)return res.status(400).json({error:'provenance_name_required'});
 if(pool){
  const conn=await pool.getConnection();
  try{
   await conn.beginTransaction();
   const [current]=await conn.query('SELECT id,name FROM crm_provenances WHERE id=? AND active=1 FOR UPDATE',[req.params.id]);
   if(!current[0]){await conn.rollback();return res.status(404).json({error:'provenance_not_found'})}
   const oldName=String(current[0].name||'');
   if(oldName!==name){
    await conn.query('UPDATE crm_provenances SET name=? WHERE id=? AND active=1',[name,req.params.id]);
    await conn.query('UPDATE crm_clients SET origin=? WHERE origin=?',[name,oldName]);
    const [followups]=await conn.query('SELECT row_key,payload_json FROM crm_client_followups');
    for(const row of followups){
     let payload;try{payload=typeof row.payload_json==='string'?JSON.parse(row.payload_json):row.payload_json}catch{continue}
     if(!payload||typeof payload!=='object'||Array.isArray(payload))continue;
     let changed=false;
     for(const key of ['origin','provenance','prov'])if(payload[key]===oldName){payload[key]=name;changed=true}
     if(changed)await conn.query('UPDATE crm_client_followups SET payload_json=? WHERE row_key=?',[JSON.stringify(payload),row.row_key]);
    }
   }
   await conn.commit();
   const [rows]=await pool.query('SELECT id,name FROM crm_provenances WHERE id=? AND active=1',[req.params.id]);
   return res.json({...rows[0],previous_name:oldName});
  }catch(e){try{await conn.rollback()}catch{}return res.status(e.code==='ER_DUP_ENTRY'?409:503).json({error:e.code==='ER_DUP_ENTRY'?'provenance_exists':'provenance_update_failed'})}
  finally{conn.release()}
 }
 try{const items=await listProvenances(),index=items.findIndex(item=>String(item.id)===String(req.params.id));if(index<0)return res.status(404).json({error:'provenance_not_found'});if(items.some((item,i)=>i!==index&&item.name.localeCompare(name,'fr',{sensitivity:'accent'})===0))return res.status(409).json({error:'provenance_exists'});items[index]={...items[index],name};await writeState(PROVENANCE_STATE_KEY,items);res.json(items[index])}catch{res.status(503).json({error:'provenance_update_failed'})}
});
app.delete('/api/business/provenances/:id',requireAdmin,async(req,res)=>{
 if(pool){try{const [r]=await pool.query('UPDATE crm_provenances SET active=0 WHERE id=? AND active=1',[req.params.id]);if(!r.affectedRows)return res.status(404).json({error:'provenance_not_found'});return res.json({ok:true})}catch{return res.status(503).json({error:'provenance_delete_failed'})}}
 try{const items=await listProvenances(),remaining=items.filter(item=>String(item.id)!==String(req.params.id));if(remaining.length===items.length)return res.status(404).json({error:'provenance_not_found'});await writeState(PROVENANCE_STATE_KEY,remaining);res.json({ok:true})}catch{res.status(503).json({error:'provenance_delete_failed'})}
});
const SERVER_FIRST_STATE_KEYS = new Set(['relooking_depenses_v1','relooking_pm_v1','relooking_rdv_v1','relooking_newclients_v1','relooking_business_links_v1',PROVENANCE_STATE_KEY]);
function statePermission(key) { if(key==='relooking_factures_v1') return 'billing'; return null; }
function canUseState(u,key) { if (u.role==='admin') return true; const permission=statePermission(key); return Boolean(permission&&u.permissions?.[permission]); }
app.get('/api/state',requireAuth,async(req,res)=>{try{const all=await readState();for(const key of SERVER_FIRST_STATE_KEYS)delete all[key];if(req.user.role==='admin')return res.json(all);const allowed={};for(const [key,value] of Object.entries(all))if(canUseState(req.user,key))allowed[key]=value;res.json(allowed)}catch{res.status(503).json({error:'state_unavailable'})}});
app.put('/api/state/:key',requireAuth,async(req,res)=>{if(SERVER_FIRST_STATE_KEYS.has(req.params.key))return res.status(410).json({error:'use_dedicated_business_api'});if(!validKey(req.params.key))return res.status(400).json({error:'invalid_state_key'});if(!canUseState(req.user,req.params.key))return res.status(403).json({error:'permission_denied'});try{await writeState(req.params.key,Object.prototype.hasOwnProperty.call(req.body||{},'value')?req.body.value:req.body);res.status(204).end()}catch{res.status(503).json({error:'state_write_failed'})}});
app.delete('/api/state/:key',requireAuth,async(req,res)=>{if(SERVER_FIRST_STATE_KEYS.has(req.params.key))return res.status(410).json({error:'use_dedicated_business_api'});if(!validKey(req.params.key))return res.status(400).json({error:'invalid_state_key'});if(!canUseState(req.user,req.params.key))return res.status(403).json({error:'permission_denied'});try{await deleteState(req.params.key);res.status(204).end()}catch{res.status(503).json({error:'state_delete_failed'})}});
app.get('/api/official',requireAuth,async(_req,res)=>{try{if(!pool){if(hasDatabase)throw Error();return res.sendFile(OFFICIAL_FILE)}const [rows]=await pool.query('SELECT dataset_json FROM relooking_official WHERE dataset_key=?',['official-db-v1']);if(!rows.length)return res.status(404).json({error:'official_dataset_missing'});res.type('application/json').send(rows[0].dataset_json)}catch{res.status(503).json({error:'official_dataset_unavailable'})}});
business.registerBusinessRoutes(app,{getPool:()=>pool,requireAuth,requireAdmin,officialFile:OFFICIAL_FILE});
app.get('/manus-routes.json',(_req,res)=>res.sendFile(path.join(ROOT,'public','manus-routes.json')));
app.get('/sw.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'sw.js')));
app.get('/business-client.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'business-client.js')));
app.get('/crm-workflows.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'crm-workflows.js')));
app.get('/permissions.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'permissions.js')));
app.get('/ui-fixes.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'ui-fixes.js')));
app.get('/factures-reglements.js',requireAuth,(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'factures-reglements.js')));
app.get('/fiche-client.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'fiche-client.js')));
app.get('/export-kit.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'export-kit.js')));
app.get('/server-views.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'server-views.js')));
app.get('/client-views.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'client-views.js')));
app.get('/client-official.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'client-official.js')));
app.get('/invoice-official.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'invoice-official.js')));
app.get('/quote-official.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'quote-official.js')));
app.get('/planning-status.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'planning-status.js')));
app.get('/planning-payment.js',(_req,res)=>res.type('application/javascript').sendFile(path.join(ROOT,'planning-payment.js')));
// Pages HTML jamais mises en cache : toute modification apparaît dès le rechargement.
const sendDoc=(res,file)=>res.setHeader('Cache-Control','no-store').sendFile(path.join(ROOT,file));
app.get('/',async(req,res)=>{try{const u=await activeSessionUser(req);sendDoc(res,u||PUBLIC_ACCESS?'app.html':'index.html')}catch{sendDoc(res,PUBLIC_ACCESS?'app.html':'index.html')}});app.get('/app.html',async(req,res)=>{try{const u=await activeSessionUser(req);if(!u&&!PUBLIC_ACCESS)return res.redirect('/');sendDoc(res,'app.html')}catch{res.redirect('/')}});
app.get(['/tresorerie','/tresorerie.html'],async(req,res)=>{try{const u=await activeSessionUser(req);if(!u&&!PUBLIC_ACCESS)return res.redirect('/');sendDoc(res,'tresorerie.html')}catch{res.redirect('/')}});
// Fichiers publics explicitement autorisés : tout le reste de l'archive (database/, tests/, *.sql, *.xlsx, documentation…) n'est jamais servi.
const PUBLIC_ASSETS=new Map([['/theme.css','text/css; charset=utf-8'],['/manifest.webmanifest','application/manifest+json'],['/icon-192.png','image/png'],['/icon-512.png','image/png']]);
app.get([...PUBLIC_ASSETS.keys()],(req,res)=>res.type(PUBLIC_ASSETS.get(req.path)).sendFile(path.join(ROOT,req.path.slice(1))));
// Une route /api/* inconnue répond en JSON (jamais avec la page HTML de l'application).
app.use('/api',(req,res)=>res.status(404).json({error:'not_found',path:req.originalUrl.split('?')[0]}));
// Page d'application : uniquement pour les chemins sans extension (ouverture directe, favoris). Un fichier inconnu reste un 404.
app.get('*',async(req,res)=>{if(path.extname(req.path))return res.status(404).type('text/plain').send('Not found');try{const u=await activeSessionUser(req);sendDoc(res,u||PUBLIC_ACCESS?'app.html':'index.html')}catch{sendDoc(res,PUBLIC_ACCESS?'app.html':'index.html')}});
(async()=>{try{await ensureSchema();if(pool)await business.ensureBusinessSchema(pool,OFFICIAL_FILE);ready=true}catch(error){initError=error;pool=null;ready=!hasDatabase;console.error(hasDatabase?'Managed database initialization failed:':'Database not configured; using file fallback:',error.message)}app.listen(PORT,HOST,()=>console.log(`Relooking CRM listening on ${HOST}:${PORT}`));})();
