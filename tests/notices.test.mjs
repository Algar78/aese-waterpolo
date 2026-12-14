import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const fixtures=['banyoles','mediterrani'].map(n=>read('tests/fixtures/'+n+'.html'));
const snapshot=JSON.parse(read('data/actawp_matches.json'));
const venues=JSON.parse(read('data/venues.json'));
function harness(){
  const properties=new Map(),events=[],mail=[],logs=[];
  const props={deleteProperty:k=>properties.delete(k),getProperty:k=>properties.get(k)||null,getProperties:()=>Object.fromEntries(properties),deleteProperty:k=>properties.delete(k),setProperty:(k,v)=>properties.set(k,v)};
  const calendar={getEvents:()=>events,getEventById:id=>events.find(e=>e.getId()===id),createEvent:(title,start,end,opts)=>{
    const v={title,start,end,description:opts.description,location:opts.location};
    const e={getId:()=>String(events.indexOf(e)),getTitle:()=>v.title,getStartTime:()=>v.start,getEndTime:()=>v.end,getDescription:()=>v.description,getLocation:()=>v.location,
      setTitle:x=>v.title=x,setTime:(s,e)=>{v.start=s;v.end=e},setDescription:x=>v.description=x,setLocation:x=>v.location=x};events.push(e);return e;
  }};
  const formatDate=(d,z,pattern)=>{
    const p=new Intl.DateTimeFormat('sv-SE',{timeZone:z,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(d).replace(' ','T');
    if(pattern==='HH:mm')return p.slice(11,16);
    if(pattern.endsWith('XXX')){const offset=(Date.parse(p+'Z')-d.getTime())/60000;return p+(offset===120?'+02:00':'+01:00');}
    return pattern.endsWith('HH:mm')?p.slice(0,16):p;
  };
  const c=vm.createContext({Date,console:{log:x=>logs.push(x)},Logger:{log:x=>logs.push(x)},Utilities:{formatDate},
    PropertiesService:{getScriptProperties:()=>props},CalendarApp:{getCalendarById:()=>calendar},
    MailApp:{sendEmail:(...x)=>mail.push(x)},LockService:{getScriptLock:()=>({tryLock(){return true},waitLock(){},releaseLock(){}})},
    UrlFetchApp:{fetch:()=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify({schema_version:1,matches:snapshot,status:JSON.parse(read('data/actawp_export_status.json')),venues})})}});
  for(const file of ['calendar_offline_bundle.gs','actawp_calendar_sync.gs','clupik_calendar_sync.gs','calendar_reliability.gs','clupik_coverage_audit.gs'])vm.runInContext(read(file),c);
  vm.runInContext('ACTAWP_VENUES = '+JSON.stringify(venues),c);
  const msg=(i=0,subject='Modificado un partido de Jornada 1',at='2026-10-16T06:33:09Z',html=fixtures[i])=>({getBody:()=>html,getSubject:()=>subject,getDate:()=>new Date(at),getId:()=>at,getFrom:()=> 'FCN <no-reply@clupik.com>'});
  return {c,events,properties,calendar,msg,mail,logs};
}
test('dos avisos reales: enlaces redirigidos, equipos, categoría y UTC correctos',()=>{
  const h=harness();
  const a=h.c.parseClupikNotice_(h.msg()),b=h.c.parseClupikNotice_(h.msg(1));
  assert.equal(a.match_id,145574486);assert.equal(a.start,'2026-10-24T13:00:00+02:00');assert.equal(a.home_team,'C.N. BANYOLES');
  assert.equal(b.match_id,145608988);assert.equal(b.start,'2026-11-22T09:00:00+01:00');assert.match(b.category,/MIXTO B/);
  assert.equal(Date.parse(a.start),Date.parse('2026-10-24T11:00:00Z'));
  assert.equal(Date.parse(b.start),Date.parse('2026-11-22T08:00:00Z'));
  assert.ok(!a.url.includes('track'));
});
test('nuevo partido, repetición, reprogramación y snapshot antiguo conservan un solo ID',()=>{
  const h=harness(),m=h.msg();
  assert.equal(h.c.procesarMensajeAESE_(m,h.calendar),'created');const id=h.events[0].getId();
  assert.equal(h.c.procesarMensajeAESE_(m,h.calendar),'unchanged');
  const changed=h.msg(0,'Modificado un partido','2026-10-17T10:00:00Z',fixtures[0].replace('13:00','14:00'));
  assert.equal(h.c.procesarMensajeAESE_(changed,h.calendar),'updated');
  h.c.syncActaWPToCalendar();assert.equal(h.events.find(e=>e.getId()===id).getStartTime().toISOString(),'2026-10-24T12:00:00.000Z');
  assert.equal(h.c.procesarMensajeAESE_(m,h.calendar),'older');
  assert.equal(h.events.filter(e=>e.getDescription().includes('1339808:145574486')).length,1);
});
test('cancelación y aplazamiento explícitos no eliminan ni duplican',()=>{
  const h=harness();h.c.procesarMensajeAESE_(h.msg(),h.calendar);
  h.c.procesarMensajeAESE_(h.msg(0,'Partido cancelado','2026-10-17T10:00:00Z'),h.calendar);
  assert.match(h.events[0].getTitle(),/CANCELADO/);
  h.c.procesarMensajeAESE_(h.msg(0,'Partido aplazado','2026-10-18T10:00:00Z'),h.calendar);
  assert.match(h.events[0].getTitle(),/APLAZADO/);assert.equal(h.events.length,1);
});
test('la fuente debe confirmar un aviso antes de poder avanzar sin otro correo',()=>{
  const h=harness();h.c.procesarMensajeAESE_(h.msg(),h.calendar);
  const original=snapshot.find(m=>m.match_id===145574486);
  const notice=JSON.parse(h.properties.get('AESE_NOTICE_1339808:145574486'));
  const stale={...original,start:'2026-10-03T17:00:00+02:00'};
  vm.runInContext("ACTAWP_SNAPSHOT_TIME='2026-10-17T10:00:00Z'",h.c);
  assert.equal(h.c.applyClupikNotice_(stale).start,notice.start);
  h.c.applyClupikNotice_({...original,...notice});
  vm.runInContext("ACTAWP_SNAPSHOT_TIME='2026-10-18T10:00:00Z'",h.c);
  assert.equal(h.c.applyClupikNotice_({...original,start:'2026-10-25T14:00:00+01:00'}).start,'2026-10-25T14:00:00+01:00');
});
// ---- Discordancia solo de nombre: no es una incidencia (15/11/2026) ---------------------------------
// ActaWP escribe «C.N. MATARÓ» donde Clupik avisó «C.N. MATARÓ "B"» (mismo partido, misma fecha, misma sede). El correo
// «discordancia_» salía cada 6 horas y no había nada que revisar. Una diferencia real de fecha, sede, estado o rival sigue avisando.
function discordancia(official){
  const h=harness();h.c.procesarMensajeAESE_(h.msg(),h.calendar);
  const original=snapshot.find(m=>m.match_id===145574486),key='AESE_NOTICE_1339808:145574486',notice=JSON.parse(h.properties.get(key));
  vm.runInContext("ACTAWP_SNAPSHOT_TIME='2026-10-17T10:00:00Z'",h.c);   // lectura posterior al aviso (16/10 06:33)
  const result=h.c.applyClupikNotice_({...original,...notice,category:original.category,...official(notice)});
  return {h,result,notice,alerts:h.mail.filter(x=>/discordancia_/.test(x[1]))};
}
test('discordancia solo de nombre del equipo: el aviso manda y no se envía correo',()=>{
  for(const label of [n=>({away_team:n.away_team.replace(/^C\.N\. /,'CN ')}),n=>({home_team:n.home_team.toLowerCase()}),
    n=>({away_team:n.away_team+' "B"'}),n=>({home_team:n.home_team.normalize('NFD').replace(/[\u0300-\u036f]/g,'')+' A'})]){
    const {result,notice,alerts}=discordancia(label);
    assert.equal(alerts.length,0,'no debe avisar por un nombre escrito de otra forma');
    assert.equal(result.start,notice.start);assert.equal(result.away_team,notice.away_team);   // sigue mandando el aviso, con su nombre
  }
});
test('discordancia real (fecha, sede, estado o rival distinto) sigue avisando por correo',()=>{
  for(const real of [n=>({start:'2026-10-25T14:00:00+01:00'}),n=>({venue:'Otra piscina'}),n=>({status:'cancelled'}),
    n=>({away_team:'C.N. SABADELL'}),n=>({away_team:n.away_team+' ZZZ'})]){
    const {alerts,result,notice}=discordancia(real);
    assert.equal(alerts.length,1,JSON.stringify(real(notice)));
    assert.equal(result.start,notice.start);   // se conserva el aviso
  }
});
test('discordancia solo de nombre sigue sin avisar en los ciclos siguientes',()=>{
  const {h,notice}=discordancia(n=>({away_team:n.away_team+' "B"'}));
  const original=snapshot.find(m=>m.match_id===145574486);
  for(let i=0;i<4;i++)h.c.applyClupikNotice_({...original,...notice,category:original.category,away_team:notice.away_team+' "B"'});
  assert.equal(h.mail.filter(x=>/discordancia_/.test(x[1])).length,0);
  assert.ok(h.logs.some(l=>/escribe los equipos de otra forma/.test(l)),'queda constancia en el registro');
});
test('duplicados exactos bloquean escrituras y conservan evidencia',()=>{
  const h=harness();h.c.procesarMensajeAESE_(h.msg(),h.calendar);h.events.push(h.events[0]);
  assert.throws(()=>h.c.procesarMensajeAESE_(h.msg(),h.calendar),/duplicada/);
});
test('partido nuevo ausente del snapshot se crea una vez y se reprograma por identidad',()=>{
  const h=harness(),html=fixtures[0].replaceAll('145574486','199999999');
  const first=h.msg(0,'Nuevo partido','2026-10-16T10:00:00Z',html);
  assert.equal(h.c.procesarMensajeAESE_(first,h.calendar),'created');
  h.c.procesarMensajeAESE_(first,h.calendar);
  h.c.procesarMensajeAESE_(h.msg(0,'Modificado un partido','2026-10-17T10:00:00Z',html.replace('13:00','15:00')),h.calendar);
  assert.equal(h.events.length,1);assert.equal(h.events[0].getStartTime().toISOString(),'2026-10-24T13:00:00.000Z');
});
test('identidad estricta y fecha ambigua/imposible no crean eventos',()=>{
  const h=harness();
  const ambiguous=fixtures[0].replace('id="calendar"','id="unknown"').replace('10/24/2026','04/09/2027');
  assert.throws(()=>h.c.procesarMensajeAESE_(h.msg(0,'Partido',undefined,ambiguous),h.calendar),/ambigua/);
  assert.throws(()=>h.c.procesarMensajeAESE_(h.msg(0,'Partido',undefined,fixtures[0].replace('10/24/2026','02/30/2027')),h.calendar),/inválida/);
  assert.equal(h.c.parseClupikNotice_(h.msg(0,'Partido',undefined,fixtures[0].replace('10/24/2026','04/09/2027'))).start,'2027-04-09T13:00:00+02:00');
  assert.throws(()=>h.c.clupikIdentity_('<a href="https://evil.test/tournament/1/match/2/results">x</a>'),/Identidad/);
  assert.equal(h.events.length,0);
});
test('horario Madrid independiente del proceso: invierno, verano y cambios estacionales',()=>{
  const h=harness();
  assert.equal(h.c.clupikMadridDate_(2026,11,22,9,0).toISOString(),'2026-11-22T08:00:00.000Z');
  for(const args of [[2026,3,29,2,30],[2026,10,25,2,30],[2026,2,30,12,0]])assert.throws(()=>h.c.clupikMadridDate_(...args),/inválida|ambigua/);
});
test('fallos conservan checkpoint; ciclo continúa ActaWP y alerta sin marcar éxito',()=>{
  const h=harness();h.properties.set('ULTIMA_EJECUCION','2026-10-15T10:00:00Z');
  h.properties.set('AESE_CLUPIK_DONE_old','2020-01-01T00:00:00Z');
  h.c.GmailApp={search:()=>[{getMessages:()=>[h.msg(0,'Partido',new Date(Date.now()-1000).toISOString())]}]};
  h.calendar.createEvent=()=>{throw new Error('Calendar no disponible')};   // fallo transitorio, no un aviso ilegible
  let synced=false;h.c.syncActaWPToCalendar=()=>{synced=true;return {status:'complete'}};
  assert.throws(()=>h.c.runAESECalendarSync(),/Clupik incompleto/);
  assert.equal(synced,true);assert.equal(h.mail.length,1);
  assert.equal(h.properties.get('ULTIMA_EJECUCION'),'2026-10-15T10:00:00Z');assert.equal(h.properties.has('AESE_LAST_SUCCESS'),false);
  assert.equal(h.properties.has('AESE_CLUPIK_DONE_old'),false);
});
test('alertas se agrupan durante seis horas; recuperación del trigger ausente',()=>{
  const h=harness();h.c.aeseAlert_('test','fallo');h.c.aeseAlert_('test','fallo');assert.equal(h.mail.length,1);
  let installed=false, recovered=false;
  h.properties.set('AESE_LAST_SUCCESS',new Date().toISOString());
  h.c.fetchActaWPJSON_=()=>({complete:true,attempted_at:new Date().toISOString()});
  h.c.ScriptApp={getProjectTriggers:()=>[],newTrigger:()=>({timeBased(){return this},everyMinutes(){return this},create(){installed=true}})};
  h.c.checkAESECalendarHealth();assert.equal(installed,true);
  h.properties.set('AESE_LAST_SUCCESS','2020-01-01');h.c.runAESECalendarSync=()=>recovered=true;h.c.checkAESECalendarHealth();assert.equal(recovered,true);
});
test('exportación correcta con paquete retrasado alerta sobre publicación',()=>{
  const h=harness();h.properties.set('ACTAWP_LAST_SYNC',new Date().toISOString());h.properties.set('AESE_LAST_SUCCESS',new Date().toISOString());
  const recent=new Date(Date.now()-3600000).toISOString();
  h.c.fetchActaWPJSON_=url=>url.endsWith('actawp_last_attempt.json')?{complete:true,attempted_at:recent}:{status:{attempted_at:'2020-01-01T00:00:00Z'}};
  h.c.ScriptApp={getProjectTriggers:()=>[{getHandlerFunction:()=> 'runAESECalendarSync'}]};
  h.c.checkAESECalendarHealth();
  // The stub bundle has no last_complete_export_at, so a freshness notice may accompany it.
  assert.equal(h.mail.filter(m=>/publicacion/.test(m[1])).length,1);
});

test('Clupik funciona sin ninguna petición remota y repite sin duplicar',()=>{
  const h=harness();
  const message=h.msg(0,'Modificado un partido',new Date(Date.now()-10000).toISOString());
  h.c.GmailApp={search:()=>[{getMessages:()=>[message]}]};
  h.c.UrlFetchApp.fetch=()=>{throw Error('remote down')};
  assert.equal(h.c.procesarPartidosAESE().status,'complete');
  assert.equal(h.c.procesarPartidosAESE().status,'complete');
  assert.equal(h.events.length,1);
});

test('bloqueo ocupado no actualiza el latido de éxito',()=>{
  const h=harness();
  h.c.LockService.getScriptLock=()=>({tryLock:()=>false});
  assert.throws(()=>h.c.runAESECalendarSync(),/locked/);
  assert.equal(h.properties.has('AESE_CLUPIK_LAST_SUCCESS'),false);
  assert.equal(h.properties.has('AESE_ACTAWP_LAST_SUCCESS'),false);
});

test('lote de correo limitado reanuda y no adelanta checkpoint',()=>{
  const h=harness();
  const messages=Array.from({length:25},(_,i)=>h.msg(0,'Partido',new Date(Date.now()-100000+i*1000).toISOString()));
  h.c.GmailApp={search:()=>[{getMessages:()=>messages}]};
  assert.equal(h.c.procesarPartidosAESE().status,'pending');
  assert.equal(h.properties.has('ULTIMA_EJECUCION'),false);
  assert.equal(h.c.procesarPartidosAESE().status,'pending');
  assert.equal(h.c.procesarPartidosAESE().status,'complete');
  assert.equal(h.events.length,1);
});

test('error de correo de alerta no impide conciliación secundaria',()=>{
  const h=harness();let secondary=false;
  h.c.MailApp.sendEmail=()=>{throw Error('mail quota')};
  h.c.procesarPartidosAESE=()=>{throw Error('primary down')};
  h.c.syncActaWPToCalendar=()=>{secondary=true;return {status:'complete'}};
  assert.throws(()=>h.c.runAESECalendarSync(),/primary down/);
  assert.equal(secondary,true);
});

test('avisos con igual fecha se ordenan por ID sin perder una modificación',()=>{
  const h=harness(),first=h.msg(),second=h.msg(0,'Modificado un partido',undefined,fixtures[0].replace('13:00','14:00'));
  first.getId=()=> 'a';second.getId=()=> 'b';
  h.c.procesarMensajeAESE_(first,h.calendar);
  h.c.procesarMensajeAESE_(second,h.calendar);
  assert.equal(h.events[0].getStartTime().toISOString(),'2026-10-24T12:00:00.000Z');
  assert.equal(h.c.procesarMensajeAESE_(first,h.calendar),'older');
});

test('replay de aviso ya confirmado no revierte un avance posterior de ActaWP',()=>{
  const h=harness(),m=h.msg();h.c.procesarMensajeAESE_(m,h.calendar);
  const key='AESE_NOTICE_1339808:145574486',notice=JSON.parse(h.properties.get(key));
  notice.acknowledged_snapshot='2026-10-17T12:00:00Z';h.properties.set(key,JSON.stringify(notice));
  assert.equal(h.c.procesarMensajeAESE_(m,h.calendar),'acknowledged');
});

// ---- Frescura de los datos oficiales --------------------------------------
const hoursAgo=h=>new Date(Date.now()-h*3600000).toISOString();
function health(h,{lastComplete,attempt={},published=hoursAgo(0.1),policy}={}){
  h.properties.set('AESE_LAST_SUCCESS',new Date().toISOString());h.properties.set('ACTAWP_LAST_SYNC',new Date().toISOString());
  h.c.fetchActaWPJSON_=url=>url.endsWith('actawp_last_attempt.json')
    ?{complete:false,attempted_at:hoursAgo(1),errors:['x'],...attempt}
    :{status:{attempted_at:published,last_complete_export_at:lastComplete,freshness_policy:policy}};
  h.c.ScriptApp={getProjectTriggers:()=>[{getHandlerFunction:()=> 'runAESECalendarSync'}]};
  h.c.checkAESECalendarHealth();
}
test('frescura: umbrales fresh/stale/outdated/unknown',()=>{
  const h=harness(),now=Date.parse('2026-10-18T10:00:00Z'),at=hours=>new Date(now-hours*3600000).toISOString();
  const state=v=>h.c.aeseFreshness_({last_complete_export_at:v},now).state;
  assert.equal(state(at(1)),'fresh');assert.equal(state(at(12)),'fresh');
  assert.equal(state(at(12.1)),'stale');assert.equal(state(at(48)),'stale');
  assert.equal(state(at(48.1)),'outdated');assert.equal(state(at(24*8)),'outdated');
  for(const bad of [undefined,'','no es fecha',null])assert.equal(state(bad),'unknown');
  assert.equal(h.c.aeseFreshness_({},now).ageHours,null);
});
test('frescura: datos oficiales de ocho días avisan una vez, con edad y causa, y se repiten solo cada 48 h',()=>{
  const h=harness();
  const attempt={error_classes:['rate_limited'],consecutive_failures:28};
  health(h,{lastComplete:hoursAgo(24*7.7),attempt});health(h,{lastComplete:hoursAgo(24*7.7),attempt});health(h,{lastComplete:hoursAgo(24*7.7),attempt});
  const mails=h.mail.filter(m=>/sin actualizar/.test(m[1]));
  assert.equal(mails.length,1);
  assert.match(mails[0][1],/7\.7 días/);assert.match(mails[0][2],/rate_limited/);assert.match(mails[0][2],/28/);assert.match(mails[0][2],/Clupik/);
  assert.equal(h.properties.get('AESE_FRESHNESS_STATE'),'outdated');
  // 49 h later the reminder is allowed again.
  h.properties.set('AESE_ALERT_frescura_obsoleta',String(Date.now()-49*3600000));
  health(h,{lastComplete:hoursAgo(24*7.7),attempt});
  assert.equal(h.mail.filter(m=>/sin actualizar/.test(m[1])).length,2);
});
test('frescura: una vuelta perdida (stale) no genera correo; el estado queda registrado',()=>{
  const h=harness();health(h,{lastComplete:hoursAgo(20),attempt:{complete:true}});
  assert.equal(h.mail.length,0);assert.equal(h.properties.get('AESE_FRESHNESS_STATE'),'stale');
  assert.ok(Number(h.properties.get('AESE_FRESHNESS_AGE_HOURS'))>19);
});
test('frescura: la política publicada en el paquete sustituye a los umbrales por defecto',()=>{
  const h=harness(),now=Date.parse('2026-10-18T10:00:00Z'),at=hours=>new Date(now-hours*3600000).toISOString();
  const policy={fresh_hours:192,outdated_hours:360,reminder_hours:168};
  const state=(v,p=policy)=>h.c.aeseFreshness_({last_complete_export_at:v,freshness_policy:p},now).state;
  assert.equal(state(at(100)),'fresh');assert.equal(state(at(192)),'fresh');
  assert.equal(state(at(193)),'stale');assert.equal(state(at(360)),'stale');assert.equal(state(at(361)),'outdated');
  // Una política inservible nunca relaja la vigilancia: se vuelve a los valores por defecto (60 h > 48 h).
  for(const bad of [{fresh_hours:100,outdated_hours:50},{fresh_hours:'x'},{},null,{fresh_hours:-1,outdated_hours:10}])
    assert.equal(state(at(60),bad),'outdated');
  assert.equal(h.c.aeseFreshness_({last_complete_export_at:at(1),freshness_policy:policy},now).policy.reminderMs,168*3600000);
  assert.equal(h.c.aeseFreshness_({last_complete_export_at:at(1),freshness_policy:{fresh_hours:10,outdated_hours:20}},now).policy.reminderMs,20*3600000);
});
test('frescura con lectura semanal: 5 días no avisa; 16 días avisan una vez y recuerdan a los 7 días',()=>{
  const h=harness(),policy={fresh_hours:192,outdated_hours:360,reminder_hours:168};
  const alerts=()=>h.mail.filter(m=>/sin actualizar/.test(m[1])).length;
  health(h,{lastComplete:hoursAgo(24*5),policy});
  assert.equal(alerts(),0);
  health(h,{lastComplete:hoursAgo(24*16),policy});health(h,{lastComplete:hoursAgo(24*16),policy});
  assert.equal(alerts(),1);
  assert.match(String(h.mail.find(m=>/sin actualizar/.test(m[1]))[2]),/data\/manual/);   // dice qué hacer
  h.properties.set('AESE_ALERT_frescura_obsoleta',String(Date.now()-6*24*3600000));
  health(h,{lastComplete:hoursAgo(24*16),policy});
  assert.equal(alerts(),1);                                                               // aún no toca recordar
  h.properties.set('AESE_ALERT_frescura_obsoleta',String(Date.now()-8*24*3600000));
  health(h,{lastComplete:hoursAgo(24*16),policy});
  assert.equal(alerts(),2);
});
test('frescura: la recuperación se notifica una sola vez',()=>{
  const h=harness();
  health(h,{lastComplete:hoursAgo(100)});
  health(h,{lastComplete:hoursAgo(1),attempt:{complete:true}});health(h,{lastComplete:hoursAgo(1),attempt:{complete:true}});
  assert.equal(h.mail.filter(m=>/de nuevo al día/.test(m[1])).length,1);
  assert.equal(h.properties.get('AESE_FRESHNESS_STATE'),'fresh');
});
test('frescura: paquete sin last_complete_export_at se reporta como desconocido, no como correcto',()=>{
  const h=harness();health(h,{lastComplete:undefined});
  assert.equal(h.mail.filter(m=>/no se puede comprobar/.test(m[1])).length,1);
  assert.equal(h.properties.get('AESE_FRESHNESS_STATE'),'unknown');
});
test('el instante del snapshot es el de la última lectura completa, no el del último intento',()=>{
  const h=harness();
  h.c.fetchActaWPJSON_=()=>({schema_version:1,matches:snapshot,venues,
    status:{...JSON.parse(read('data/actawp_export_status.json')),attempted_at:'2026-10-18T04:00:00Z',last_complete_export_at:'2026-10-10T16:25:53Z'}});
  h.c.loadActaWPSnapshot_();
  assert.equal(vm.runInContext('ACTAWP_SNAPSHOT_TIME',h.c),'2026-10-10T16:25:53Z');
});
test('el estado publicado del repositorio declara cuándo se leyó ActaWP por última vez',()=>{
  const status=JSON.parse(read('data/actawp_export_status.json'));
  assert.ok(Number.isFinite(Date.parse(status.last_complete_export_at)),'falta last_complete_export_at');
  const bundle=JSON.parse(read('calendars/general-calendar.json'));
  assert.equal(bundle.status.last_complete_export_at,status.last_complete_export_at);
});

// ---- Escenario pedido en la auditoría: ActaWP falla, pero llega un cambio oficial de Clupik ----
test('ActaWP responde 429 y llega un cambio oficial de Clupik: se aplica con el mismo ID y no se revierte',()=>{
  const h=harness();
  // Calendario completo previo: 80 eventos, uno por identidad.
  for(let i=0;i<20;i++){ if(h.c.syncActaWPToCalendar().status==='complete')break; }
  assert.equal(h.events.length,80);
  const target=h.events.find(e=>e.getDescription().includes('ACTAWP_MATCH_ID:1339808:145574486'));
  const id=target.getId(), before=target.getStartTime().toISOString();
  assert.equal(before,'2026-10-24T11:00:00.000Z'); // 13:00 CEST

  // ActaWP deja de responder (429 con espera larga); Gmail trae el aviso oficial 14:30.
  h.c.UrlFetchApp.fetch=()=>({getResponseCode:()=>429,getAllHeaders:()=>({'Retry-After':'600'}),getContentText:()=> 'Too Many Requests'});
  const notice=h.msg(0,'Modificado un partido de Jornada 1',new Date(Date.now()-10000).toISOString(),fixtures[0].replace('13:00','14:30'));
  h.c.GmailApp={search:()=>[{getMessages:()=>[notice]}]};

  h.c.runAESECalendarSync();  // no lanza: Clupik es la vía primaria y está sana
  const after=h.events.find(e=>e.getId()===id);
  assert.equal(h.events.length,80);                                     // sin duplicados ni desapariciones
  assert.equal(after.getStartTime().toISOString(),'2026-10-24T12:30:00.000Z'); // 14:30 CEST, mismo evento
  assert.match(after.getTitle(),/^14:30 /);
  assert.ok(h.properties.get('AESE_CLUPIK_LAST_SUCCESS'));
  assert.match(h.properties.get('AESE_ACTAWP_LAST_ERROR'),/429/);       // el fallo de la fuente queda a la vista
  assert.match(h.properties.get('AESE_LAST_ERROR'),/ActaWP/);

  // Repetir con ActaWP aún caído no revierte ni duplica.
  h.c.runAESECalendarSync();
  assert.equal(h.events.length,80);
  assert.equal(h.events.find(e=>e.getId()===id).getStartTime().toISOString(),'2026-10-24T12:30:00.000Z');

  // Vuelve ActaWP, pero con la página antigua (13:00): el aviso oficial prevalece y se pide revisión.
  h.c.UrlFetchApp.fetch=()=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify({schema_version:1,matches:snapshot,status:JSON.parse(read('data/actawp_export_status.json')),venues})});
  h.properties.delete('AESE_HTTP_WAIT_'+encodeURIComponent('https://algar78.github.io/aese-waterpolo/calendars/general-calendar.json'));
  for(let i=0;i<20;i++){ if(h.c.syncActaWPToCalendar().status==='complete')break; }
  assert.equal(h.events.length,80);
  assert.equal(h.events.find(e=>e.getId()===id).getStartTime().toISOString(),'2026-10-24T12:30:00.000Z');
});

test('auditoría de cobertura de Clupik: agrupa asuntos, separa lo que no se procesa y no escribe nada',()=>{
  const h=harness();
  const at=(d)=>'2026-10-'+d+'T08:00:00Z';
  const ok1=h.msg(0,'Modificado un partido de Jornada 1',at('10')), ok2=h.msg(0,'Modificado un partido de Jornada 2',at('12'),fixtures[0].replace('13:00','14:00'));
  const nuevo=h.msg(1,'Nuevo partido',at('14')), cancelado=h.msg(0,'Partido cancelado',at('15'));
  const info=h.msg(0,'Bienvenido a Clupik',at('11'),'<p>Hola</p>');                       // asunto que el sistema ignora
  const roto=h.msg(0,'Modificado un partido de Jornada 3',at('13'),'<div>sin datos</div>'); // se procesaría, pero no se entiende
  const ajeno=Object.assign(h.msg(0,'Modificado un partido',at('16')),{getFrom:()=> 'otro@example.com'});
  const mails=[ok1,info,ok2,roto,nuevo,cancelado,ajeno];
  const queries=[];
  h.c.GmailApp={search:(q,o)=>{queries.push(q);return o===0?[{getMessages:()=>mails}]:[]}};
  const before={props:JSON.stringify(h.properties),events:h.events.length,mail:h.mail.length};
  const r=h.c.aeseClupikCoverage_();
  assert.equal(r.total,6);                                   // el remitente ajeno no cuenta
  assert.match(queries[0],/from:no-reply@clupik\.com/);
  const g=Object.fromEntries(r.groups.map(x=>[x.pattern,x]));
  assert.equal(g['modificado un partido de jornada #'].count,3);
  assert.equal(g['modificado un partido de jornada #'].failed,1);
  assert.equal(g['bienvenido a clupik'].handled,false);
  assert.equal(r.failures.length,1);assert.match(r.failures[0].error,/Identidad Clupik ausente/);
  assert.equal(JSON.stringify(r.statuses),JSON.stringify({confirmed:3,tentative:0,cancelled:1}));
  assert.match(r.text,/NO los procesa/);assert.match(r.text,/NO se pueden interpretar 1/);
  // Solo lee: nada en propiedades, calendario ni correo.
  assert.equal(JSON.stringify(h.properties),before.props);assert.equal(h.events.length,before.events);assert.equal(h.mail.length,before.mail);
});
test('auditoría de cobertura: partidos desconocidos y fechas distintas frente al paquete publicado',()=>{
  const h=harness();
  const nuevo=h.msg(0,'Nuevo partido','2026-10-16T10:00:00Z',fixtures[0].replaceAll('145574486','199999999'));
  const movido=h.msg(1,'Modificado un partido','2026-10-17T10:00:00Z',fixtures[1].replace('09:00','10:30'));
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>[nuevo,movido]}]:[]};
  const r=h.c.aeseClupikCoverage_();
  assert.equal(JSON.stringify(r.unknown),JSON.stringify(['1339808:199999999']));
  assert.equal(JSON.stringify(r.differing),JSON.stringify(['1339810:145608988']));
  assert.match(r.reference,/GitHub Pages/);
  assert.match(r.text,/posibles partidos nuevos\): 1/);
});
test('auditoría de cobertura: sin paquete publicado usa la copia del script y no compara fechas; informe parcial si se acaba el tiempo',()=>{
  const h=harness();
  h.c.UrlFetchApp.fetch=()=>({getResponseCode:()=>500,getContentText:()=> 'error'});
  const m=h.msg(1,'Modificado un partido','2026-10-17T10:00:00Z',fixtures[1].replace('09:00','10:30'));
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>[m]}]:[]};
  const r=h.c.aeseClupikCoverage_();
  assert.match(r.reference,/copia incluida/);assert.equal(r.differing.length,0);
  assert.match(r.text,/No se comparan fechas/);
  const parcial=h.c.aeseClupikCoverage_({budgetMs:-1});
  assert.equal(parcial.partial,true);assert.match(parcial.text,/INFORME PARCIAL/);
});
test('auditoría por correo usa la dirección de alertas existente y nada más',()=>{
  const h=harness();h.c.GmailApp={search:()=>[]};
  h.c.auditClupikCoverageEmail();
  assert.equal(h.mail.length,1);assert.equal(h.mail[0][0],vm.runInContext('AESE_ALERT_EMAIL',h.c));
  assert.match(h.mail[0][2],/Correos de Clupik encontrados: 0/);
});
test('aviso ilegible: un solo correo que lo nombra, no cuenta como fallo del ciclo, se retiene 72 h y después se aparta sin frenar los demás',()=>{
  const h=harness();h.properties.set('ULTIMA_EJECUCION','2026-10-15T10:00:00Z');
  const recent=()=>new Date(Date.now()-1000).toISOString();
  const roto=h.msg(0,'Partido aplazado por obras',recent(),'<b>roto</b>');
  const bueno=h.msg(1,'Modificado un partido',new Date(Date.now()-500).toISOString());
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>[roto,bueno]}]:[]};
  h.c.syncActaWPToCalendar=()=>({status:'complete'});
  // Primera vez: el ciclo termina bien (no hay error cada 15 minutos), la ventana sigue abierta y llega UN correo que dice cuál es el aviso.
  h.c.runAESECalendarSync();
  assert.equal(h.properties.get('ULTIMA_EJECUCION'),'2026-10-15T10:00:00Z');
  assert.ok(h.properties.has('AESE_CLUPIK_BAD_'+roto.getId()));
  assert.ok(h.properties.get('AESE_CLUPIK_LAST_SUCCESS'));assert.equal(h.properties.get('AESE_LAST_ERROR'),'');
  assert.equal(h.events.length,1);                                         // el aviso legible sí se procesó
  assert.equal(h.mail.length,1);
  assert.match(h.mail[0][1],/no se ha podido interpretar/);assert.match(h.mail[0][2],/Partido aplazado por obras/);
  assert.match(h.mail[0][2],/72 horas/);assert.match(h.mail[0][2],/No habrá más correos/);
  // Cada 15 minutos durante las 72 h: ni errores ni más correos ni eventos duplicados ni nuevo trabajo con el aviso legible.
  h.properties.set('AESE_CLUPIK_BAD_'+roto.getId(),String(Date.now()-71*3600000));
  for(let i=0;i<3;i++)h.c.runAESECalendarSync();
  assert.equal(h.mail.length,1);assert.equal(h.events.length,1);
  assert.equal(h.properties.get('ULTIMA_EJECUCION'),'2026-10-15T10:00:00Z');
  // Pasadas 73 h: se aparta sin otro correo, y el checkpoint avanza.
  h.properties.set('AESE_CLUPIK_BAD_'+roto.getId(),String(Date.now()-73*3600000));
  h.c.runAESECalendarSync();
  assert.notEqual(h.properties.get('ULTIMA_EJECUCION'),'2026-10-15T10:00:00Z');
  assert.ok(h.properties.get('AESE_CLUPIK_DONE_'+roto.getId()));
  h.c.runAESECalendarSync();
  assert.equal(h.mail.length,1);
});
test('avisos ilegibles: varios a la vez dan un solo correo y, si el envío falla, se reintenta sin duplicar',()=>{
  const h=harness();h.properties.set('ULTIMA_EJECUCION','2026-10-15T10:00:00Z');
  // El identificador del mensaje de prueba es su fecha: se fija la hora una sola vez, porque tres lecturas de Date.now()
  // podían cruzar un milisegundo y dos mensajes quedaban con el mismo identificador (la prueba fallaba 1 de cada ~30 veces).
  const t0=Date.now();
  const rotos=[0,1,2].map(i=>h.msg(0,'Partido roto '+i,new Date(t0-1000-i).toISOString(),'<b>roto '+i+'</b>'));
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>rotos}]:[]};
  h.c.syncActaWPToCalendar=()=>({status:'complete'});
  const send=h.c.MailApp.sendEmail;let fail=true;
  h.c.MailApp.sendEmail=(...x)=>{if(fail)throw Error('mail quota');return send(...x)};
  h.c.runAESECalendarSync();assert.equal(h.mail.length,0);                  // no se pudo enviar: no cuenta como avisado
  fail=false;h.c.runAESECalendarSync();
  assert.equal(h.mail.length,1);assert.match(h.mail[0][1],/3 avisos/);
  for(let i=0;i<3;i++)assert.match(h.mail[0][2],new RegExp('Partido roto '+i));
  h.c.runAESECalendarSync();assert.equal(h.mail.length,1);
});
test('con un aviso retenido no se reprocesan los demás en cada ciclo: sus marcas se conservan mientras la ventana siga abierta',()=>{
  const h=harness();h.properties.set('ULTIMA_EJECUCION',new Date(Date.now()-60*3600000).toISOString());   // ventana abierta desde hace 60 h (+48 h de solape)
  const viejo=h.msg(1,'Modificado un partido',new Date(Date.now()-100*3600000).toISOString());
  const roto=h.msg(0,'Partido roto',new Date(Date.now()-1000).toISOString(),'<b>roto</b>');
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>[viejo,roto]}]:[]};
  h.c.syncActaWPToCalendar=()=>({status:'complete'});
  h.properties.set('AESE_CLUPIK_DONE_'+viejo.getId(),new Date(Date.now()-100*3600000).toISOString());
  h.c.runAESECalendarSync();
  assert.ok(h.properties.has('AESE_CLUPIK_DONE_'+viejo.getId()));          // el límite de 49 h lo habría borrado
  assert.equal(h.events.length,0);                                         // y no se ha vuelto a procesar
});
test('aviso ilegible apartado es distinto de un fallo transitorio: un error de Calendar nunca se aparta',()=>{
  const h=harness();h.properties.set('ULTIMA_EJECUCION','2026-10-15T10:00:00Z');
  const m=h.msg(0,'Modificado un partido',new Date(Date.now()-1000).toISOString());
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>[m]}]:[]};
  h.c.syncActaWPToCalendar=()=>({status:'complete'});
  h.calendar.createEvent=()=>{throw new Error('Calendar no disponible')};
  h.properties.set('AESE_CLUPIK_BAD_'+m.getId(),String(Date.now()-100*3600000));   // aunque tuviera marca antigua
  assert.throws(()=>h.c.runAESECalendarSync(),/Clupik incompleto/);
  assert.equal(h.properties.get('ULTIMA_EJECUCION'),'2026-10-15T10:00:00Z');
  assert.equal(h.properties.has('AESE_CLUPIK_DONE_'+m.getId()),false);
});
test('diagnóstico de avisos ilegibles: agrupa por tipo y mes, enseña la estructura sin enlaces ni correos y no escribe nada',()=>{
  const h=harness();
  const sinFecha='<div>Hola Pedro</div><div>LLIGA CATALANA</div><div>SANTA EULALIA</div><div>Jornada 4</div><div>escribe a socio@example.com</div>'+
    '<div>https://clupik.com/x?token=SECRETO</div><a href="https://actawp.natacio.cat/ca/tournament/1339808/match/145574486/results">ver</a>';
  const a=h.msg(0,'Nuevo partido en Jornada 4','2026-01-10T10:00:00Z',sinFecha), b=h.msg(0,'Nuevo partido en Jornada 5','2026-10-12T10:00:00Z',sinFecha);
  const bueno=h.msg(0,'Modificado un partido','2026-10-13T10:00:00Z');
  const info=h.msg(0,'Nuevo resultado en jornada 2','2026-10-14T10:00:00Z','<p>x</p>');
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>[a,bueno,b,info]}]:[]};
  const before={props:JSON.stringify(h.properties),events:h.events.length,mail:h.mail.length};
  const r=h.c.aeseClupikUnreadable_();
  assert.equal(r.handled,3);                                   // el asunto «resultado» no se procesa y no se cuenta
  assert.equal(r.groups.length,1);
  assert.equal(r.groups[0].count,2);
  assert.equal(JSON.stringify(r.groups[0].months),JSON.stringify({'2026-01':1,'2026-10':1}));
  assert.equal(r.groups[0].sample.identity,'1339808:145574486');
  assert.equal(r.groups[0].sample.hasTime,false);assert.equal(r.groups[0].sample.hasDate,false);
  assert.match(r.text,/LLIGA CATALANA/);assert.match(r.text,/hora: NO · fecha: NO/);
  assert.doesNotMatch(r.text,/socio@example\.com|SECRETO|https?:/);   // sin direcciones ni enlaces
  assert.equal(JSON.stringify(h.properties),before.props);assert.equal(h.events.length,before.events);assert.equal(h.mail.length,before.mail);
  assert.equal(h.c.aeseClupikUnreadable_({budgetMs:-1}).partial,true);
});
test('diagnóstico del formato de fechas: separa fechas seguras de ambiguas y las compara con el paquete oficial',()=>{
  const h=harness();
  const conFecha=(fecha)=>fixtures[0].replace(/\d{2}\/\d{2}\/\d{4}/,fecha);
  const fecha0=(fixtures[0].match(/\d{2}\/\d{2}\/\d{4}/)||[])[0];
  assert.ok(fecha0,'el fixture debe traer una fecha dd/dd/aaaa');
  const [a0,b0]=fecha0.split('/').map(Number);
  const mails=[
    h.msg(0,'Modificado un partido','2026-04-01T10:00:00Z',conFecha('25/04/2026')),
    h.msg(0,'Modificado un partido','2026-10-02T10:00:00Z',conFecha('04/25/2026')),
    h.msg(0,'Modificado un partido','2026-10-03T10:00:00Z',conFecha('05/11/2026')),
    h.msg(0,'Nuevo resultado en jornada 2','2026-10-04T10:00:00Z',conFecha('06/07/2026')),  // asunto ignorado
    h.msg(0,'Nuevo partido en jornada 3','2026-10-05T10:00:00Z','<div>sin fecha</div>')
  ];
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>mails}]:[]};
  const before={props:JSON.stringify(h.properties),events:h.events.length,mail:h.mail.length};
  const r=h.c.aeseClupikDateFormats_();
  assert.equal(r.withDate,3);assert.equal(r.withoutDate,1);
  assert.equal(JSON.stringify(r.months['2026-04']),JSON.stringify({'DD/MM seguro':1}));
  assert.equal(JSON.stringify(r.months['2026-10']),JSON.stringify({'MM/DD seguro':1,'ambiguo':1}));
  assert.equal(JSON.stringify(r.tournaments['1339808']),JSON.stringify({'DD/MM seguro':1,'MM/DD seguro':1,'ambiguo':1}));
  assert.match(r.text,/1339808: DD\/MM 1 · MM\/DD 1 · ambiguos 1 · MEZCLA/);
  assert.match(r.text,/DD\/MM seguro: del 2026-04-01 al 2026-04-01/);
  assert.match(r.text,/MM\/DD seguro: del 2026-10-02 al 2026-10-02/);
  assert.equal(JSON.stringify(h.properties),before.props);assert.equal(h.events.length,before.events);assert.equal(h.mail.length,before.mail);
  assert.equal(h.c.aeseClupikDateFormats_({budgetMs:-1}).partial,true);
});
test('diagnóstico de qué distingue los formatos de fecha: muestra el contexto sin enlaces ni correos y no escribe nada',()=>{
  const h=harness();
  const conFecha=(fecha)=>fixtures[0].replace(/\d{2}\/\d{2}\/\d{4}/,fecha).replace('<body','<body data-x="http://x.example/secreto"');
  const a=h.msg(0,'Modificado un partido','2026-04-01T10:00:00Z',conFecha('25/04/2026')), b=h.msg(0,'Modificado un partido','2026-10-02T10:00:00Z',conFecha('04/25/2026'));
  const amb=h.msg(0,'Modificado un partido','2026-10-03T10:00:00Z',conFecha('05/11/2026'));
  [a,b,amb].forEach(m=>{m.getRawContent=()=> 'Message-ID: <abc123@mail.clupik.example>\r\nX-Mailer: Demo 1.0\r\nTo: privado@example.com\r\nContent-Language: es\r\n\r\ncuerpo';});
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>[a,b,amb]}]:[]};
  const before={props:JSON.stringify(h.properties),events:h.events.length,mail:h.mail.length};
  const r=h.c.aeseClupikDateDetail_();
  assert.equal(r.samples.length,2);                                         // el ambiguo no es muestra
  assert.equal(JSON.stringify(r.samples.map(s=>s.kind).sort()),JSON.stringify(['DD/MM seguro','MM/DD seguro']));
  assert.match(r.text,/Message-ID: <…@mail\.clupik\.example>/);assert.match(r.text,/Content-Language: es/);
  assert.doesNotMatch(r.text,/privado@example\.com|secreto|https?:/);
  assert.equal(JSON.stringify(h.properties),before.props);assert.equal(h.events.length,before.events);assert.equal(h.mail.length,before.mail);
  assert.equal(h.c.aeseClupikDateDetail_({budgetMs:-1}).partial,true);
});

// ---- Fechas día/mes y mes/día, y partidos nuevos sin fecha (auditoría del 18/10/2026) ----
const conFecha=(fecha)=>fixtures[0].replace('10/24/2026',fecha);
const link=fixtures[0].match(/<a [^>]*>[\s\S]*?<\/a>/)[0];
const sinFecha=(extra='')=>'<div>LLIGA CATALANA CADET MASCULI 26/27</div><div>Hola, has sido inscrito en un partido de Jornada 5</div><div>C.N. BANYOLES</div><div>&nbsp; Jornada 5 &nbsp;</div><div>:</div><div>A.E. SANTA EULÀLIA</div>'+extra+link;
test('fecha con un solo formato posible: se lee sin adivinar, sea día/mes o mes/día',()=>{
  const h=harness(),at='2026-10-16T08:00:00Z';
  const mmdd=h.c.parseClupikNotice_(h.msg(0,'Modificado un partido',at,conFecha('10/24/2026')));
  const ddmm=h.c.parseClupikNotice_(h.msg(0,'Modificado un partido',at,conFecha('24/10/2026')));
  assert.equal(mmdd.start,'2026-10-24T13:00:00+02:00');assert.equal(ddmm.start,'2026-10-24T13:00:00+02:00');
  assert.equal(ddmm.date_resolution,'formato');
  assert.equal(h.c.parseClupikNotice_(h.msg(0,'Modificado un partido',at,conFecha('10/10/2026'))).date_resolution,'igual');
  assert.throws(()=>h.c.parseClupikNotice_(h.msg(0,'Modificado un partido',at,conFecha('31/04/2026'))),/inválida/);   // 31 de abril no existe en ningún formato
});
test('fecha ambigua: la decide el dato oficial o un partido nuevo imposible de estar ya jugado; si no, no se publica',()=>{
  const h=harness(),at='2026-10-16T08:00:00Z';
  // Ventana: 11/05/2026 es el 11 de mayo (pasado) o el 5 de noviembre (próximo): solo la segunda es posible.
  const ventana=h.c.parseClupikNotice_(h.msg(0,'Modificado un partido',at,conFecha('11/05/2026')));
  assert.equal(ventana.start,'2026-11-05T13:00:00+01:00');assert.equal(ventana.date_resolution,'ventana');
  // 03/04/2027: 3 de abril o 4 de marzo, las dos posibles. Sin dato oficial, no se adivina.
  const ambiguo=h.msg(0,'Modificado un partido',at,conFecha('03/04/2027'));
  assert.throws(()=>h.c.parseClupikNotice_(ambiguo),/ambigua: «03\/04\/2027» puede ser 3\/4\/2027 o 4\/3\/2027/);
  // Con el partido ya conocido el 6 de marzo, la lectura 4 de marzo (a 2 días) frente a 3 de abril (a 28) es clara.
  const conRef=h.c.parseClupikNotice_(ambiguo,{reference:()=> '2027-03-06T10:00:00+01:00'});
  assert.equal(conRef.start,'2027-03-04T13:00:00+01:00');assert.equal(conRef.date_resolution,'referencia');
  // Una referencia que no distingue (las dos lecturas a distancias parecidas) tampoco decide.
  assert.throws(()=>h.c.parseClupikNotice_(ambiguo,{reference:()=> '2027-03-20T10:00:00+01:00'}),/ambigua/);
  // Una referencia muy lejana tampoco: un cambio de más de 120 días no se da por válido.
  assert.throws(()=>h.c.parseClupikNotice_(ambiguo,{reference:()=> '2026-09-01T10:00:00+02:00'}),/ambigua/);
  // La plantilla desconocida no usa la ventana, solo el dato oficial.
  const desconocida=h.msg(0,'Modificado un partido',at,conFecha('11/05/2026').replace('id="calendar"','id="unknown"'));
  assert.throws(()=>h.c.parseClupikNotice_(desconocida),/ambigua/);
  assert.equal(h.c.parseClupikNotice_(desconocida,{reference:()=> '2026-11-01T10:00:00+01:00'}).start,'2026-11-05T13:00:00+01:00');
});
test('un aviso ambiguo se resuelve con el evento que ya está en el calendario y no lo mueve de mes',()=>{
  const h=harness();
  h.c.procesarMensajeAESE_(h.msg(0,'Modificado un partido','2026-10-16T08:00:00Z',conFecha('03/22/2027')),h.calendar);   // 22 de marzo
  assert.equal(h.events.length,1);assert.equal(h.events[0].getStartTime().toISOString(),'2027-03-22T12:00:00.000Z');
  // 04/02/2027: 2 de abril (11 días después) o 4 de febrero (46 días antes): el evento decide.
  const result=h.c.procesarMensajeAESE_(h.msg(0,'Modificado un partido','2026-10-17T08:00:00Z',conFecha('04/02/2027')),h.calendar);
  assert.equal(h.events.length,1);
  assert.equal(h.events[0].getStartTime().toISOString(),'2027-04-02T11:00:00.000Z');                                   // 13:00 CEST
  // Si el evento no distingue, el aviso se queda sin publicar y el evento intacto.
  assert.throws(()=>h.c.procesarMensajeAESE_(h.msg(0,'Modificado un partido','2026-10-18T08:00:00Z',conFecha('03/05/2027')),h.calendar),/ambigua/);   // 5 de marzo (28 días) o 3 de mayo (31 días)
  assert.equal(h.events[0].getStartTime().toISOString(),'2027-04-02T11:00:00.000Z');
});
test('un partido añadido a mano (sin referencia guardada) sirve de dato conocido para resolver una fecha ambigua; dos eventos con el mismo identificador no',()=>{
  const h=harness(),at='2026-10-16T08:00:00Z',ambiguo=h.msg(0,'Modificado un partido',at,conFecha('03/04/2027'));
  const manual=()=>h.calendar.createEvent('10:00 A — B',new Date('2027-03-06T09:00:00Z'),new Date('2027-03-06T10:30:00Z'),{description:'ACTAWP_MATCH_ID:1339808:145574486\nCategoría: CADETE MASCULINO\n\nEvento añadido a mano',location:'x'});
  // Sin ningún evento ni dato oficial: no se adivina.
  assert.throws(()=>h.c.parseClupikNotice_(ambiguo,{reference:h.c.aeseKnownStart_(h.calendar)}),/ambigua/);
  manual();
  assert.equal(h.properties.size,0);   // no hay referencia guardada: solo el identificador de la descripción
  const known=h.c.aeseKnownStart_(h.calendar)('1339808:145574486');
  assert.equal(known,'2027-03-06T10:00:00+01:00');
  const notice=h.c.parseClupikNotice_(ambiguo,{reference:h.c.aeseKnownStart_(h.calendar)});
  assert.equal(notice.start,'2027-03-04T13:00:00+01:00');assert.equal(notice.date_resolution,'referencia');
  // Otro partido con otro identificador no cuenta como referencia.
  assert.equal(h.c.aeseKnownStart_(h.calendar)('1339808:145574487'),null);
  // Identidad duplicada: sin referencia fiable, vuelve a no adivinar.
  manual();
  assert.equal(h.c.aeseKnownStart_(h.calendar)('1339808:145574486'),null);
  assert.throws(()=>h.c.parseClupikNotice_(ambiguo,{reference:h.c.aeseKnownStart_(h.calendar)}),/ambigua/);
});
test('partido nuevo sin fecha: no es un error, no crea evento ni bloquea, y avisa por correo una sola vez; modificado sin fecha sigue siéndolo',()=>{
  const h=harness();
  const nuevo=h.c.parseClupikNotice_(h.msg(0,'Nuevo partido en Jornada 5','2026-10-16T08:00:00Z',sinFecha()));
  assert.equal(nuevo.undated,true);assert.equal(nuevo.home_team,'C.N. BANYOLES');assert.equal(nuevo.away_team,'A.E. SANTA EULÀLIA');
  assert.equal(nuevo.tournament_id,1339808);assert.equal(nuevo.match_id,145574486);assert.match(nuevo.category,/CADETE MASCULINO/);
  assert.equal(h.c.procesarMensajeAESE_(h.msg(0,'Nuevo partido en Jornada 5','2026-10-16T08:00:00Z',sinFecha()),h.calendar),'undated');
  assert.equal(h.events.length,0);
  // Dentro del ciclo completo: se marca atendido, el punto de control avanza y se envía UN correo de aviso.
  h.properties.delete('AESE_NEW_MATCH_QUEUE');
  h.properties.set('ULTIMA_EJECUCION','2026-10-15T10:00:00Z');
  const m=h.msg(0,'Nuevo partido en Jornada 5',new Date(Date.now()-1000).toISOString(),sinFecha());
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>[m]}]:[]};
  h.c.syncActaWPToCalendar=()=>({status:'complete'});
  h.c.runAESECalendarSync();
  assert.ok(h.properties.get('AESE_CLUPIK_DONE_'+m.getId()));assert.notEqual(h.properties.get('ULTIMA_EJECUCION'),'2026-10-15T10:00:00Z');
  assert.equal(h.mail.length,1);assert.equal(h.events.length,0);
  assert.match(String(h.mail[0][1]),/partido nuevo en Clupik, sin fecha ni piscina/);
  assert.match(String(h.mail[0][2]),/C\.N\. BANYOLES vs A\.E\. SANTA EULÀLIA/);assert.equal(h.properties.get('AESE_NEW_MATCH_QUEUE'),undefined);
  // El mismo aviso no vuelve a mandar correo, ni aunque se reprocese.
  h.properties.delete('AESE_CLUPIK_DONE_'+m.getId());h.properties.set('ULTIMA_EJECUCION','2026-10-15T10:00:00Z');
  h.c.runAESECalendarSync();
  assert.equal(h.mail.length,1);
  // «Modificado» sin fecha puede ser un partido que se queda sin fecha: eso sí requiere una persona.
  assert.throws(()=>h.c.parseClupikNotice_(h.msg(0,'Modificado un partido','2026-10-16T08:00:00Z',sinFecha())),/No se pudieron localizar/);
  // Y un aviso sin fecha de otro club no se acepta.
  assert.throws(()=>h.c.parseClupikNotice_(h.msg(0,'Nuevo partido','2026-10-16T08:00:00Z',sinFecha().replace('A.E. SANTA EULÀLIA','C.N. OTRO').replace('C.N. BANYOLES','C.N. UNO'))),/inválidos/);
});
test('la auditoría cuenta los partidos nuevos sin fecha y cómo se leyó cada fecha',()=>{
  const h=harness();
  const mails=[h.msg(0,'Nuevo partido en Jornada 5','2026-10-10T08:00:00Z',sinFecha()),h.msg(1,'Modificado un partido','2026-10-12T08:00:00Z',fixtures[1].replace('11/22/2026','22/11/2026')),
    h.msg(0,'Modificado un partido','2026-10-13T08:00:00Z',conFecha('11/05/2026'))];
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>mails}]:[]};
  const r=h.c.aeseClupikCoverage_();
  assert.equal(r.failures.length,0);assert.equal(r.undated,1);
  assert.equal(JSON.stringify(r.stillUndated),JSON.stringify([]));                    // el mismo partido tiene luego un aviso con fecha
  assert.equal(JSON.stringify(r.resolution),JSON.stringify({formato:1,ventana:1}));
  assert.equal(JSON.stringify(r.statuses),JSON.stringify({confirmed:2,tentative:0,cancelled:0}));
  assert.match(r.text,/partido nuevo sin fecha[^\n]*: 1 de 1 partidos/);assert.match(r.text,/formato 1 · ventana 1/);
});

// ---- Sin lectura automática de ActaWP no hay intentos que vigilar (20/10/2026) -------------------------------
// El 20/10 llegó un correo «incidencia de sincronización — fuente» con los 429 del último intento (18/10): la
// lectura automática está desactivada a propósito, así que nunca habrá otro intento y el aviso se repetiría
// cada 24 h sin que nada fallase, además de prometer «se reintentará automáticamente».
const oldFailedAttempt={complete:false,attempted_at:'2026-10-18T10:35:28Z',errors:['Absoluto Masculino: HTTP 429'],error_classes:['rate_limited'],consecutive_failures:30};
const manualPolicy={fresh_hours:336,outdated_hours:720,reminder_hours:720,automated_attempts:false};
const fuente=h=>h.mail.filter(m=>/— fuente/.test(m[1]));
test('sin lectura automática declarada, un último intento antiguo y fallido no genera aviso ni promete reintentos',()=>{
  const h=harness();
  health(h,{lastComplete:hoursAgo(24*20),attempt:oldFailedAttempt,policy:manualPolicy});health(h,{lastComplete:hoursAgo(24*20),attempt:oldFailedAttempt,policy:manualPolicy});
  assert.equal(h.mail.length,0);assert.equal(h.properties.get('AESE_FRESHNESS_STATE'),'stale');   // sigue midiéndose la edad de los datos
});
test('con lectura automática declarada (o sin política), el último intento antiguo y fallido sigue avisando',()=>{
  for(const policy of [{...manualPolicy,automated_attempts:true},{fresh_hours:336,outdated_hours:720,reminder_hours:720},undefined,{fresh_hours:100,outdated_hours:50,automated_attempts:false}]) {
    const h=harness();health(h,{lastComplete:hoursAgo(24*10),attempt:oldFailedAttempt,policy});
    assert.equal(fuente(h).length,1,JSON.stringify(policy));
    assert.match(String(fuente(h)[0][2]),/429/);
  }
});
test('el aviso de datos obsoletos sin lectura automática no culpa a un intento viejo ni promete reintentos, y dice qué hacer',()=>{
  const h=harness();
  health(h,{lastComplete:hoursAgo(24*31),attempt:oldFailedAttempt,policy:manualPolicy});
  const mails=h.mail.filter(m=>/sin actualizar/.test(m[1]));
  assert.equal(mails.length,1);assert.equal(fuente(h).length,0);
  assert.doesNotMatch(String(mails[0][2]),/rate_limited|429|reintentar/);
  assert.match(String(mails[0][2]),/Clupik/);assert.match(String(mails[0][2]),/data\/manual/);
  health(h,{lastComplete:hoursAgo(24*31),attempt:oldFailedAttempt,policy:manualPolicy});
  assert.equal(h.mail.filter(m=>/sin actualizar/.test(m[1])).length,1);                      // un solo correo al mes
});
test('un fallo al leer el paquete publicado sigue avisando aunque no haya lectura automática',()=>{
  const h=harness();h.properties.set('AESE_LAST_SUCCESS',new Date().toISOString());h.properties.set('ACTAWP_LAST_SYNC',new Date().toISOString());
  h.c.fetchActaWPJSON_=()=>{throw Error('Pages caído')};
  h.c.ScriptApp={getProjectTriggers:()=>[{getHandlerFunction:()=> 'runAESECalendarSync'}]};
  h.c.checkAESECalendarHealth();
  assert.equal(fuente(h).length,1);assert.match(String(fuente(h)[0][2]),/Pages caído/);
});

// ---- Piscina sin verificar y partidos nuevos (27/10/2026) ---------------------------------------------------
const conSede=(fecha,sede)=>conFecha(fecha).replace('171 - Banyoles, CN',sede);
test('una piscina sin verificar no retrasa el partido: se publica con el nombre de la sede, sin Maps, y se avisa una vez por sede',()=>{
  const h=harness();
  const a=h.msg(0,'Modificado un partido','2026-10-16T08:00:00Z',conSede('10/24/2026','999 - Piscina Nueva'));
  const result=h.c.procesarMensajeAESE_(a,h.calendar);
  assert.notEqual(result,undefined);
  assert.equal(h.events.length,1);
  assert.equal(h.events[0].getLocation(),'999 - Piscina Nueva');
  assert.ok(!/Google Maps/.test(h.events[0].getDescription()));
  assert.match(h.events[0].getDescription(),/ACTAWP_MATCH_ID:/);
  const avisos=()=>h.mail.filter(x=>/piscina nueva sin enlace/.test(String(x[1])));
  assert.equal(avisos().length,1);assert.match(String(avisos()[0][2]),/999 - Piscina Nueva/);
  // Otro aviso con la misma sede no repite el correo.
  h.c.procesarMensajeAESE_(h.msg(1,'Modificado un partido','2026-10-17T08:00:00Z',conSede('10/24/2026','999 - Piscina Nueva').replace('Banyoles','Banyoles')),h.calendar);
  assert.equal(avisos().length,1);
  // Con la sede ya verificada, el mismo evento recupera el enlace de Maps en su sitio (mismo evento, sin duplicar).
  venues['999 - Piscina Nueva']={query:'Piscina Nueva, Calle 1, Girona',source:'https://example.org/sede'};   // el paquete publicado ya la trae
  try {
    h.c.procesarMensajeAESE_(h.msg(0,'Modificado un partido','2026-10-18T08:00:00Z',conSede('10/24/2026','999 - Piscina Nueva')),h.calendar);
    assert.equal(h.events.length,1);
    assert.ok(/Google Maps: https:\/\/www\.google\.com\/maps\/search/.test(h.events[0].getDescription()));
  } finally { delete venues['999 - Piscina Nueva']; }
});
test('el snapshot de ActaWP sigue exigiendo sede verificada, pero un partido de Clupik con sede nueva no es un error',()=>{
  const h=harness();
  assert.throws(()=>h.c.actaWPMapsURL_('Sede inventada'),/Sede sin verificar/);
  assert.equal(h.c.actaWPVenueVerified_('Sede inventada'),false);
  assert.equal(h.c.actaWPVenueVerified_('171 - Banyoles, CN'),true);
  const match={tournament_id:1,match_id:2,category:'X',venue:'Sede inventada',url:'https://actawp.natacio.cat/x',status:'confirmed'};
  assert.ok(!/Google Maps/.test(h.c.buildActaWPDescription_(match)));
  assert.match(h.c.buildActaWPDescription_({...match,venue:'171 - Banyoles, CN'}),/Google Maps: https:\/\/www\.google\.com\/maps\/search/);
});
test('varios partidos nuevos sin fecha llegan en un solo correo, y si el correo falla se reintenta sin perder ninguno',()=>{
  const h=harness();
  for(const [i,id] of [[0,'a'],[1,'b'],[2,'c']]) {
    const msg=h.msg(0,'Nuevo partido en Jornada '+(i+4),'2026-10-1'+(i+1)+'T08:00:00Z',sinFecha().replace('145574486','14557448'+(i+6)));
    h.c.procesarMensajeAESE_(msg,h.calendar);
  }
  const cola=JSON.parse(h.properties.get('AESE_NEW_MATCH_QUEUE'));
  assert.equal(cola.length,3);
  const send=h.c.MailApp.sendEmail;let fail=true;
  h.c.MailApp.sendEmail=(...x)=>{if(fail)throw Error('mail quota');return send(...x)};
  h.c.aeseFlushNewMatches_();
  assert.equal(h.mail.length,0);assert.equal(JSON.parse(h.properties.get('AESE_NEW_MATCH_QUEUE')).length,3);
  fail=false;h.c.aeseFlushNewMatches_();
  assert.equal(h.mail.length,1);assert.match(String(h.mail[0][1]),/3 partidos nuevos en Clupik/);
  assert.equal(h.properties.get('AESE_NEW_MATCH_QUEUE'),undefined);
  h.c.aeseFlushNewMatches_();assert.equal(h.mail.length,1);
});

// ---- Aviso inmediato a GitHub (acelerador opcional de los .ics de las familias) ----
const DISPATCH_URL='https://api.github.com/repos/Algar78/aese-waterpolo/actions/workflows/clupik-overlay.yml/dispatches';
function dispatchHarness(token='github_pat_SECRETO'){
  const h=harness();h.properties.set('ULTIMA_EJECUCION','2026-10-15T10:00:00Z');
  if(token)h.properties.set('AESE_GITHUB_TOKEN',token);
  const m=h.msg(1,'Modificado un partido',new Date(Date.now()-1000).toISOString());
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>[m]}]:[]};
  h.c.syncActaWPToCalendar=()=>({status:'complete'});
  const calls=[];const reply={code:204,headers:{},throws:false};
  h.c.UrlFetchApp.fetch=(url,opts)=>{calls.push({url,opts});if(reply.throws)throw Error('sin red');return {getResponseCode:()=>reply.code,getAllHeaders:()=>reply.headers,getContentText:()=>''}};
  return {h,m,calls,reply};
}
const noSecret=(h)=>{assert.ok(!JSON.stringify([h.logs,h.mail]).includes('SECRETO'),'el token no debe salir en registros ni correos');};
test('aviso a GitHub: un aviso nuevo pide ejecutar el workflow una sola vez y el token solo viaja en la cabecera',()=>{
  const {h,calls}=dispatchHarness();
  h.c.runAESECalendarSync();
  assert.equal(h.events.length,1);                                         // el Calendar se actualiza como siempre
  assert.equal(calls.length,1);assert.equal(calls[0].url,DISPATCH_URL);
  assert.equal(calls[0].opts.method,'post');assert.deepEqual(JSON.parse(calls[0].opts.payload),{ref:'main'});
  assert.equal(calls[0].opts.headers.Authorization,'Bearer github_pat_SECRETO');
  assert.ok(!calls[0].url.includes('SECRETO')&&!calls[0].opts.payload.includes('SECRETO'));
  assert.equal(h.properties.has('AESE_FEEDS_DIRTY'),false);assert.ok(h.properties.get('AESE_FEEDS_LAST_DISPATCH'));
  h.c.runAESECalendarSync();h.c.runAESECalendarSync();
  assert.equal(calls.length,1);                                            // nada nuevo: no se vuelve a avisar
  assert.equal(h.mail.length,0);noSecret(h);
});
test('aviso a GitHub: sin token no se llama a GitHub, no hay correos y la marca no se acumula',()=>{
  const {h,calls}=dispatchHarness(null);
  h.c.runAESECalendarSync();
  assert.equal(h.events.length,1);assert.equal(calls.length,0);assert.equal(h.mail.length,0);
  assert.equal(h.properties.has('AESE_FEEDS_DIRTY'),false);
});
test('aviso a GitHub: repetir un aviso ya aplicado no vuelve a pedir el workflow',()=>{
  const {h,m,calls}=dispatchHarness();
  h.c.runAESECalendarSync();assert.equal(calls.length,1);
  h.properties.delete('AESE_CLUPIK_DONE_'+m.getId());                      // el correo se vuelve a leer
  h.c.runAESECalendarSync();
  assert.equal(calls.length,1);
});
test('aviso a GitHub: token rechazado no frena el Calendar, conserva la marca, avisa una vez y se recupera solo',()=>{
  const {h,calls,reply}=dispatchHarness();
  reply.code=401;
  assert.doesNotThrow(()=>h.c.runAESECalendarSync());
  assert.equal(h.events.length,1);assert.equal(h.properties.get('AESE_LAST_ERROR'),'');assert.ok(h.properties.get('AESE_CLUPIK_LAST_SUCCESS'));
  assert.ok(h.properties.has('AESE_FEEDS_DIRTY'));
  assert.equal(h.mail.length,1);assert.match(h.mail[0][1],/no se puede avisar a GitHub/);assert.match(h.mail[0][2],/401/);
  assert.match(h.mail[0][2],/Google Calendar no se ve afectado/);
  h.c.runAESECalendarSync();                                               // reintenta en cada ciclo, sin más correos
  assert.equal(calls.length,2);assert.equal(h.mail.length,1);
  reply.code=204;h.c.runAESECalendarSync();                                // token nuevo: se entrega el aviso que esperaba
  assert.equal(calls.length,3);assert.equal(h.properties.has('AESE_FEEDS_DIRTY'),false);
  assert.equal(h.mail.length,1);noSecret(h);
});
test('aviso a GitHub: un fallo pasajero no envía correo hasta pasar 2 horas, y un fallo de red tampoco rompe el ciclo',()=>{
  const {h,calls,reply}=dispatchHarness();
  reply.code=503;h.c.runAESECalendarSync();
  assert.equal(h.mail.length,0);assert.ok(h.properties.has('AESE_FEEDS_DIRTY'));
  reply.throws=true;assert.doesNotThrow(()=>h.c.runAESECalendarSync());
  assert.equal(h.mail.length,0);assert.equal(calls.length,2);
  h.properties.set('AESE_FEEDS_DIRTY',String(Date.now()-3*3600000));       // lleva 3 h sin entregarse
  h.c.runAESECalendarSync();
  assert.equal(h.mail.length,1);assert.match(h.mail[0][1],/GitHub no responde/);
  h.c.runAESECalendarSync();assert.equal(h.mail.length,1);                 // y no insiste
  reply.throws=false;reply.code=204;h.c.runAESECalendarSync();
  assert.equal(h.properties.has('AESE_FEEDS_DIRTY'),false);noSecret(h);
});
test('aviso a GitHub: avisa 14 días antes de que caduque el token y no antes',()=>{
  const stamp=days=>new Date(Date.now()+days*86400000).toISOString().slice(0,19).replace('T',' ')+' UTC';
  const lejos=dispatchHarness();lejos.reply.headers={'github-authentication-token-expiration':stamp(60)};
  lejos.h.c.runAESECalendarSync();assert.equal(lejos.h.mail.length,0);
  const cerca=dispatchHarness();cerca.reply.headers={'GitHub-Authentication-Token-Expiration':stamp(5)};
  cerca.h.c.runAESECalendarSync();
  assert.equal(cerca.h.mail.length,1);assert.match(cerca.h.mail[0][1],/a punto de caducar/);assert.match(cerca.h.mail[0][2],/AESE_GITHUB_TOKEN/);
  assert.equal(cerca.h.properties.has('AESE_FEEDS_DIRTY'),false);          // el aviso sí se entregó
  noSecret(cerca.h);
});

// ---- Auditoría del 3/12/2026: tandas de más de 12 avisos y equipos en blanco ----
// Clupik deja a veces un equipo sin rellenar (Juvenil Femenino J6 y J13: «Nuevo partido en Jornada 6»). La plantilla
// no cambia, solo se vacía el bloque del equipo, y el lector se llevaba el bloque anterior: el saludo (con el nombre
// de la persona) o el texto «Jornada N». Un equipo inventado nunca debe llegar al calendario ni al correo de aviso.
const sinEquipo=(html,equipo)=>html.replace(new RegExp('>\\s*'+equipo+'\\s*<'),'> <');
test('aviso con fecha y un equipo en blanco: no se inventa el equipo, queda retenido como ilegible',()=>{
  const h=harness();
  for(const equipo of ['C\\.N\\. BANYOLES','A\\.E\\. SANTA EULÀLIA']) {
    const html=sinEquipo(fixtures[0],equipo);
    assert.notEqual(html,fixtures[0]);                                  // la prueba sí vacía el equipo
    const m=h.msg(0,'Modificado un partido','2026-10-16T06:33:09Z',html);
    assert.throws(()=>h.c.parseClupikNotice_(m),/equipo[^.]*sin definir/i);
    // Un aviso ilegible no toca el calendario: se retiene y se avisa, como cualquier otro aviso sin interpretar.
    assert.throws(()=>h.c.procesarMensajeAESE_(m,h.calendar),e=>e.unreadable===true);
  }
  assert.equal(h.events.length,0);
});
test('partido nuevo sin fecha y sin equipo local: se avisa con «(por definir)», sin texto del saludo ni nombres de personas',()=>{
  const h=harness();
  const html=sinEquipo(sinFecha().replace('Hola, has sido','Hola ALBERTO  GARRIDO RUIZ, has sido'),'C\\.N\\. BANYOLES');
  const m=h.msg(0,'Nuevo partido en Jornada 5','2026-10-16T08:00:00Z',html);
  const n=h.c.parseClupikNotice_(m);
  assert.equal(n.undated,true);assert.equal(n.home_team,'');assert.equal(n.away_team,'A.E. SANTA EULÀLIA');assert.equal(n.round_name,'Jornada 5');
  assert.equal(h.c.procesarMensajeAESE_(m,h.calendar),'undated');
  h.c.aeseFlushNewMatches_();
  assert.equal(h.mail.length,1);
  assert.match(String(h.mail[0][2]),/\(por definir\) vs A\.E\. SANTA EULÀLIA/);
  assert.doesNotMatch(String(h.mail[0][2]),/Hola|ALBERTO|GARRIDO|inscrito/);
  assert.equal(h.events.length,0);
});
test('partido nuevo sin fecha y sin equipo visitante: tampoco se toma el botón «Ver» como equipo',()=>{
  const h=harness();
  // Aquí el club juega de local y el rival (visitante) está en blanco; tras el bloque vacío viene el botón «Ver».
  const html=sinFecha().replace('<div>A.E. SANTA EULÀLIA</div>','<div> </div>').replace('C.N. BANYOLES','A.E. SANTA EULÀLIA')+'<p>Ver</p>';
  const n=h.c.parseClupikNotice_(h.msg(0,'Nuevo partido en Jornada 5','2026-10-16T08:00:00Z',html));
  assert.equal(n.undated,true);assert.equal(n.home_team,'A.E. SANTA EULÀLIA');assert.equal(n.away_team,'');
  h.c.aeseQueueNewMatch_(n);h.c.aeseFlushNewMatches_();
  assert.match(String(h.mail[0][2]),/A\.E\. SANTA EULÀLIA vs \(por definir\)/);assert.doesNotMatch(String(h.mail[0][2]),/\bVer\b/);
});
test('partido nuevo sin fecha con los dos equipos en blanco o de otro club sigue rechazándose',()=>{
  const h=harness();
  const vacio=sinEquipo(sinEquipo(sinFecha(),'C\\.N\\. BANYOLES'),'A\\.E\\. SANTA EULÀLIA');
  assert.throws(()=>h.c.parseClupikNotice_(h.msg(0,'Nuevo partido en Jornada 5','2026-10-16T08:00:00Z',vacio)),/inválidos/);
});

test('más de 12 avisos de golpe no es un fallo: avanza por tandas, sin correo de alerta, y solo cierra la ventana al terminar',()=>{
  const h=harness();h.properties.set('ULTIMA_EJECUCION','2026-10-15T10:00:00Z');
  const messages=Array.from({length:25},(_,i)=>h.msg(0,'Partido',new Date(Date.now()-100000+i*1000).toISOString()));
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>messages}]:[]};
  h.c.syncActaWPToCalendar=()=>({status:'complete'});
  h.c.runAESECalendarSync();                                           // 12 de 25: queda trabajo, pero no es un error
  assert.equal(h.mail.length,0);assert.equal(h.properties.get('AESE_CLUPIK_LAST_ERROR'),'');assert.equal(h.properties.get('AESE_LAST_ERROR'),'');
  assert.ok(h.properties.get('AESE_CLUPIK_LAST_SUCCESS'));              // hubo avance real
  assert.equal(h.properties.get('ULTIMA_EJECUCION'),'2026-10-15T10:00:00Z');
  h.c.runAESECalendarSync();                                           // 24 de 25
  assert.equal(h.mail.length,0);assert.equal(h.properties.get('ULTIMA_EJECUCION'),'2026-10-15T10:00:00Z');
  h.c.runAESECalendarSync();                                           // termina
  assert.equal(h.mail.length,0);assert.notEqual(h.properties.get('ULTIMA_EJECUCION'),'2026-10-15T10:00:00Z');
  assert.equal(h.properties.get('AESE_CLUPIK_BACKLOG_RUNS'),'0');assert.equal(h.events.length,1);
});
test('una tanda pendiente sin ningún avance, o que no acaba nunca, sí es un fallo y avisa',()=>{
  const h=harness();h.properties.set('ULTIMA_EJECUCION','2026-10-15T10:00:00Z');
  h.c.syncActaWPToCalendar=()=>({status:'complete'});
  // Sin avance: el plazo se agota antes de leer nada (Gmail lento, por ejemplo).
  h.c.GmailApp={search:()=>[]};
  h.c.procesarPartidosAESE=()=>({status:'pending',processed:0});
  assert.throws(()=>h.c.runAESECalendarSync(),/Clupik pending/);
  assert.equal(h.mail.length,1);assert.equal(h.properties.has('AESE_CLUPIK_LAST_SUCCESS'),false);
  // Con avance, pero seis horas seguidas (24 ciclos) sin vaciarse: algo no cuadra.
  const g=harness();g.c.syncActaWPToCalendar=()=>({status:'complete'});
  g.c.procesarPartidosAESE=()=>({status:'pending',processed:12});
  for(let i=0;i<24;i++)g.c.runAESECalendarSync();
  assert.equal(g.mail.length,0);
  assert.throws(()=>g.c.runAESECalendarSync(),/pendientes/);
  assert.equal(g.mail.length,1);
});

// ---- Christmas Cup 2026/2027 (torneo 1344940): los cuatro avisos reales del 14/12/2026 ----
// Son dos avisos por partido (uno por destinatario), no cuatro partidos. La plantilla es la de Clupik; los fixtures van
// saneados (sin nombres de personas ni tokens). La copa no dice «LLIGA CATALANA»: antes de 14/12 el parser la rechazaba.
const CUP='OPEN TURBO CHRISTMAS CUP ALEVI MIXT 2026/2027', CUP_VENUE='375 - Sabadell, CN - Can Llong - 50m coberta';
const cupNames=['j1-a','j1-b','j2-a','j2-b'];
const cupHtml=cupNames.map(n=>read('tests/fixtures/christmas-cup-'+n+'.html'));
const cupAt=['2026-12-14T07:59:03Z','2026-12-14T07:59:02Z','2026-12-14T07:59:05Z','2026-12-14T07:59:05Z'];
const cupMails=(h,html=cupHtml)=>html.map((body,i)=>{
  const m=h.msg(0,'Nuevo partido en Jornada '+(i<2?1:2),cupAt[i],body);m.getId=()=>'cup-'+cupNames[i];return m;});
const identityOf=n=>n.tournament_id+':'+n.match_id;

test('Christmas Cup: los cuatro avisos del 14/12 (dos por partido) son exactamente dos partidos del torneo 1344940',()=>{
  const h=harness();
  const parsed=cupMails(h).map(m=>h.c.parseClupikNotice_(m));
  assert.deepEqual([...new Set(parsed.map(identityOf))].sort(),['1344940:145986228','1344940:145986229']);
  const strip=({received_at,message_id,...rest})=>JSON.stringify(rest);
  assert.equal(strip(parsed[0]),strip(parsed[1]));                       // las dos copias del mismo partido dicen lo mismo
  assert.equal(strip(parsed[2]),strip(parsed[3]));
  const [a,b]=[parsed[0],parsed[2]];
  assert.deepEqual([a.start,a.home_team,a.away_team,a.venue,a.round_name,a.status],
    ['2026-12-28T11:00:00+01:00','C.N. BARCELONA','A.E. SANTA EULÀLIA',CUP_VENUE,'Jornada 1','confirmed']);
  assert.deepEqual([b.start,b.home_team,b.away_team,b.venue,b.round_name,b.status],
    ['2026-12-28T12:45:00+01:00','A.E. SANTA EULÀLIA','C.N. SANT FELIU',CUP_VENUE,'Jornada 2','confirmed']);
  for(const n of [a,b]){assert.equal(n.category,'Alevín Mixto A');assert.equal(n.competition,CUP);}
  assert.equal(a.url,'https://actawp.natacio.cat/ca/tournament/1344940/match/145986228/results');
});

test('Christmas Cup: solo se admite el nombre exacto de la copa y solo para el torneo 1344940',()=>{
  const h=harness();
  const [m]=cupMails(h);
  const otherTournament=h.msg(0,'Nuevo partido en Jornada 1',cupAt[0],cupHtml[0].replace(/tournament%2F1344940/g,'tournament%2F1344941'));
  const otherName=h.msg(0,'Nuevo partido en Jornada 1',cupAt[0],cupHtml[0].replace(/ALEVI MIXT 2026\/2027/g,'ALEVI MIXT 2027/2028'));
  const lowerCase=h.msg(0,'Nuevo partido en Jornada 1',cupAt[0],cupHtml[0].replace(/OPEN TURBO CHRISTMAS CUP/g,'Open Turbo Christmas Cup'));
  assert.doesNotThrow(()=>h.c.parseClupikNotice_(m));
  for(const wrong of [otherTournament,otherName,lowerCase]) {
    assert.throws(()=>h.c.parseClupikNotice_(wrong),/competición/);
    assert.throws(()=>h.c.procesarMensajeAESE_(wrong,h.calendar),e=>e.unreadable===true);
  }
  assert.equal(h.events.length,0);
});

test('Christmas Cup: los cuatro correos dejan dos eventos en el Calendar con hora, sede, ID y copa; reenviarlos o repetir la ejecución no duplica',()=>{
  const h=harness(),mails=cupMails(h);
  for(const m of mails) h.c.procesarMensajeAESE_(m,h.calendar);
  assert.equal(h.events.length,2);
  const [a,b]=h.events;
  assert.equal(a.getTitle(),'11:00 C.N. BARCELONA vs A.E. SANTA EULÀLIA — Alevín Mixto A');
  assert.equal(b.getTitle(),'12:45 A.E. SANTA EULÀLIA vs C.N. SANT FELIU — Alevín Mixto A');
  assert.equal(a.getStartTime().toISOString(),'2026-12-28T10:00:00.000Z');
  assert.equal(b.getStartTime().toISOString(),'2026-12-28T11:45:00.000Z');
  assert.equal(a.getLocation(),CUP_VENUE);assert.equal(b.getLocation(),CUP_VENUE);
  const maps='Google Maps: https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(venues[CUP_VENUE].query);
  for(const [e,id] of [[a,'1344940:145986228'],[b,'1344940:145986229']]) {
    const d=e.getDescription();
    assert.match(d,new RegExp('(?:^|\\n)ACTAWP_MATCH_ID:'+id+'(?:\\n|$)'));
    assert.match(d,/Categoría: Alevín Mixto A/);assert.ok(d.includes('Competición: '+CUP));assert.ok(d.includes('Piscina: '+CUP_VENUE));
    assert.ok(d.includes(maps));assert.ok(!d.includes('264'));
  }
  // Un reenvío (otro correo del mismo partido, más tarde) y una segunda pasada completa: nada nuevo.
  const resent=h.msg(0,'Nuevo partido en Jornada 1','2026-12-15T09:00:00Z',cupHtml[0]);resent.getId=()=> 'cup-j1-resend';
  h.c.procesarMensajeAESE_(resent,h.calendar);
  for(const m of mails) h.c.procesarMensajeAESE_(m,h.calendar);
  assert.equal(h.events.length,2);
  assert.deepEqual([...h.properties.keys()].filter(k=>k.startsWith('AESE_NOTICE_')).sort(),['AESE_NOTICE_1344940:145986228','AESE_NOTICE_1344940:145986229']);
  assert.equal(h.mail.length,0);                                            // sede verificada: ninguna alerta
});

test('Christmas Cup: si el partido ya existe en el Calendar (creado a mano con su ID) se reconoce y no se duplica',()=>{
  const h=harness();
  const manual=h.calendar.createEvent('28/12 Christmas Cup',new Date('2026-12-28T10:00:00Z'),new Date('2026-12-28T11:30:00Z'),
    {description:'ACTAWP_MATCH_ID:1344940:145986228\nañadido a mano',location:''});
  for(const m of cupMails(h)) h.c.procesarMensajeAESE_(m,h.calendar);
  assert.equal(h.events.length,2);                                          // el manual + el que faltaba, no tres
  assert.equal(h.events[0],manual);
  assert.equal(manual.getTitle(),'11:00 C.N. BARCELONA vs A.E. SANTA EULÀLIA — Alevín Mixto A');
  assert.equal(manual.getLocation(),CUP_VENUE);
});

test('Christmas Cup: una pasada programada con los cuatro correos y un aviso normal de liga deja 3 partidos; el de liga sigue como siempre',()=>{
  const h=harness();h.properties.set('ULTIMA_EJECUCION','2026-12-10T10:00:00Z');
  const league=h.msg(0,'Modificado un partido','2026-12-14T08:30:00Z');league.getId=()=> 'liga-1';
  const mails=[...cupMails(h),league];
  h.c.GmailApp={search:(q,o)=>o===0?[{getMessages:()=>mails}]:[]};
  h.c.syncActaWPToCalendar=()=>({status:'complete'});
  h.c.runAESECalendarSync();
  assert.equal(h.events.length,3);
  assert.equal(h.events.filter(e=>/1344940:/.test(e.getDescription())).length,2);
  assert.ok(h.events.some(e=>/ACTAWP_MATCH_ID:1339808:145574486/.test(e.getDescription())));
  assert.equal(h.mail.length,0);assert.equal(h.properties.get('AESE_CLUPIK_LAST_ERROR'),'');
  for(const n of cupNames) assert.ok(h.properties.get('AESE_CLUPIK_DONE_cup-'+n),'aviso '+n+' atendido');
  assert.ok(![...h.properties.keys()].some(k=>k.startsWith('AESE_CLUPIK_BAD_')));
  const before=h.events.length;
  h.c.runAESECalendarSync();                                                // segunda ejecución: sin duplicados
  assert.equal(h.events.length,before);
});

test('Christmas Cup: la sede 375 (50 m) está verificada y no se confunde con la 264 (33 m)',()=>{
  const v375=venues[CUP_VENUE],v264=venues['264 - Sabadell, CN - Can Llong - 33m'];
  assert.ok(v375,'falta la sede 375 en data/venues.json');
  assert.match(v375.query,/Budapest,? 1/);assert.match(v375.query,/Sabadell/);assert.match(v375.source,/^https:\/\//);
  assert.deepEqual(v264,{query:'Club Natació Sabadell Can Llong, Budapest 1, Sabadell',source:'https://www.natacio.cat/clubs-masters/'});
  assert.notEqual(v375.query,v264.query);
  const h=harness();
  assert.equal(h.c.actaWPVenueVerified_(CUP_VENUE),true);assert.equal(h.c.actaWPVenueVerified_('264 - Sabadell, CN - Can Llong - 33m'),true);
});

test('Christmas Cup: un aviso de la liga con otra competición sigue leyéndose igual (categoría, equipos, fecha) y sin campo de copa',()=>{
  const h=harness();
  const a=h.c.parseClupikNotice_(h.msg());
  assert.equal(a.competition,undefined);assert.match(a.category,/CADET/i);
  assert.equal(a.start,'2026-10-24T13:00:00+02:00');
});
