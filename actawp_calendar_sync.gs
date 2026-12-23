/**
 * AESE Waterpolo — ActaWP -> Google Calendar
 *
 * This is intentionally separate from the existing Clupik -> Gmail automation.
 * It reads the last successful ActaWP JSON snapshot published by GitHub and
 * reconciles events in the existing AESE Waterpolo-Partidos calendar.
 */

const ACTAWP_BUNDLE_URL =
  'https://algar78.github.io/aese-waterpolo/calendars/general-calendar.json';

const ACTAWP_CALENDAR_ID =
  '68af70845551fc729e20ff0ff1ca9f69bbbadade7031e6b90ace51fbcd279c7f@group.calendar.google.com';

const ACTAWP_PROPERTY_PREFIX = 'ACTAWP_EVENT_';
const ACTAWP_SYNC_PROPERTY = 'ACTAWP_LAST_SYNC';
const ACTAWP_MARKER = 'ACTAWP_MATCH_ID:';
const DEFAULT_DURATION_MINUTES = 90;
let ACTAWP_VENUES = {};
let ACTAWP_EVENT_CACHE = null;
let ACTAWP_SNAPSHOT_TIME = null;

function fetchActaWPJSON_(url) {
  const props=PropertiesService.getScriptProperties(), key='AESE_HTTP_WAIT_'+encodeURIComponent(url);
  if(Number(props.getProperty(key)||0)>Date.now()) throw Error('HTTP 429 cooldown: '+url);
  const response = UrlFetchApp.fetch(url, {muteHttpExceptions:true, headers:{'Cache-Control':'no-cache'}});
  if(response.getResponseCode()===429) {
    const headers=response.getAllHeaders(), names=Object.keys(headers);
    const header=name=>headers[names.find(k=>k.toLowerCase()===name)] || '';
    const retry=String(header('retry-after')), seconds=Number(retry);
    const serverDate=Date.parse(header('date'));
    let delay=retry.trim() && Number.isFinite(seconds) && seconds>=0 ? seconds*1000 :
      Date.parse(retry)-(Number.isFinite(serverDate)?serverDate:Date.now());
    if(!Number.isFinite(delay)||delay<0) delay=60000;
    props.setProperty(key,String(Date.now()+Math.max(1000,delay)+Math.floor(Math.random()*1000)));
    // Yield to the next scheduled run instead of consuming the six-minute cap.
    throw Error('HTTP 429 deferred respecting Retry-After: '+retry);
  }
  props.deleteProperty(key);
  if (response.getResponseCode() !== 200) throw new Error('ActaWP HTTP ' + response.getResponseCode());
  return JSON.parse(response.getContentText());
}

function loadActaWPSnapshot_() {
  // One document contains matches, validation status and venues from the same generation.
  const bundle = fetchActaWPJSON_(ACTAWP_BUNDLE_URL);
  if (!bundle || bundle.schema_version !== 1 || !bundle.venues || !bundle.status) {
    throw new Error('Paquete de calendario inválido; no se modifica el calendario');
  }
  ACTAWP_VENUES = bundle.venues;
  validateActaWPSnapshot_(bundle.matches, bundle.status);
  // The age of the *official* data is the time of the last complete export, not
  // of the last attempt: a failed attempt must never make old data look new.
  ACTAWP_SNAPSHOT_TIME = bundle.status.last_complete_export_at || bundle.status.attempted_at || null;
  return bundle.matches;
}

function validateActaWPSnapshot_(matches, status) {
  if (!Array.isArray(matches) || !matches.length || !status.complete ||
      !Array.isArray(status.errors) || status.errors.length || status.categories_expected.length !== 9 ||
      matches.length !== status.total_matches_found) throw new Error('Snapshot incompleto; no se modifica el calendario');
  const ids = new Set(), counts = {};
  matches.forEach(m => {
    const id = actaWPIdentity_(m);
    if (!Number.isSafeInteger(m.match_id) || !Number.isSafeInteger(m.tournament_id) || ids.has(id) ||
        !status.categories_expected.includes(m.category) ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/.test(m.start) || isNaN(new Date(m.start).getTime()) ||
        Utilities.formatDate(new Date(m.start), 'Europe/Madrid', "yyyy-MM-dd'T'HH:mm:ss") !== m.start.slice(0,19) ||
        !/^https:\/\/actawp\.natacio\.cat\//.test(m.url) ||
        !['confirmed','tentative','cancelled'].includes(m.status || 'confirmed')) throw new Error('Partido inválido o duplicado: ' + id);
    ['home_team','away_team','venue','round_name'].forEach(k => { if (typeof m[k] !== 'string') throw new Error('Campo inválido: ' + k); });
    actaWPMapsURL_(m.venue);
    ids.add(id); counts[m.category] = (counts[m.category] || 0) + 1;
  });
  status.categories_expected.forEach(c => { if (!counts[c] || counts[c] !== status.counts[c]) throw new Error('Conteos inválidos'); });
}

function actaWPIdentity_(match) { return match.tournament_id + ':' + match.match_id; }
function actaWPMapsURL_(venue) {
  const entry = ACTAWP_VENUES[venue];
  if (!entry || !entry.query || !/^https:\/\//.test(entry.source)) throw new Error('Sede sin verificar: ' + venue);
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(entry.query);
}
// Dirección localizada pero sin confirmar por el club ("check": true en data/venues.json): enlace de Maps y este aviso.
const AESE_VENUE_NOTE = '¡Ojo, verificar piscina!';
// Una sede sin verificar no retrasa un partido de Clupik: se publica con el nombre de la sede y sin enlace de Maps.
function actaWPVenueVerified_(venue) {
  const entry = ACTAWP_VENUES[venue];
  return !!(entry && entry.query && /^https:\/\//.test(entry.source));
}

function ownsActaWPEvent_(event, match) {
  // Calendar descriptions may fold the following field onto the marker line.
  // Match a complete numeric identity, never a prefix (12 must not match 123).
  const description = (event.getDescription() || '').replace(/<[^>]*>/g, '\n').replace(/&nbsp;/gi, ' ');
  const marker = id => new RegExp('(?:^|\\r?\\n)' + ACTAWP_MARKER + id + '(?=\\s|$)').test(description);
  return marker(actaWPIdentity_(match)) ||
    (marker(match.match_id) && description.replace(/\s+/g, ' ').includes('ActaWP: ' + match.url));
}

function syncActaWPToCalendar() {
  // A full 80-event reconciliation can exceed Apps Script's six-minute cap.
  // Process a bounded, deterministic slice per trigger and resume on next run.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) {
    console.log('ActaWP: another sync is running; skip this attempt');
    return;
  }
  const props = PropertiesService.getScriptProperties();
  const cursorKey = 'ACTAWP_BATCH_CURSOR_V1';
  const batchSize = 8;
  const deadline = (typeof AESE_RUN_DEADLINE !== 'undefined' && AESE_RUN_DEADLINE) || Date.now()+240000;
  try {
    ACTAWP_EVENT_CACHE = {};
    const matches = loadActaWPSnapshot_().map(m =>
      typeof applyClupikNotice_ === 'function' ? applyClupikNotice_(m) : m);
    const calendar = CalendarApp.getCalendarById(ACTAWP_CALENDAR_ID);
    if (!calendar) throw new Error('No se encontró el calendario AESE Waterpolo-Partidos.');
    // The snapshot is stable-sorted, so changes in feed order do not
    // arbitrarily skip identities. A new snapshot begins another pass.
    matches.sort((a,b) => actaWPIdentity_(a).localeCompare(actaWPIdentity_(b)));
    const snapshotKey = matches.map(actaWPIdentity_).join(',');
    let saved={};
    try { saved=JSON.parse(props.getProperty(cursorKey) || '{}'); } catch (_) { console.log('Reset invalid ActaWP cursor'); }
    const offset = saved.snapshot === snapshotKey && Number.isInteger(saved.offset) &&
      saved.offset >= 0 && saved.offset < matches.length ? saved.offset : 0;
    const stop = Math.min(offset + batchSize, matches.length);
    let created = 0, updated = 0, unchanged = 0, completed=offset;
    let failures = offset ? Number(saved.failures || 0) : 0;
    for (let i = offset; i < stop; i++) {
      if(Date.now()>deadline-30000) break;
      let result;
      try { result = reconcileActaWPMatch_(calendar, matches[i]); }
      catch(error) {
        ACTAWP_EVENT_CACHE={}; // A failed write may have committed remotely.
        failures++;
        console.log('ActaWP failed '+actaWPIdentity_(matches[i])+': '+error.message);
      }
      if (result === 'created') created++;
      else if (result === 'updated') updated++;
      else unchanged++;
      // Advance only after the individual event has been safely reconciled.
      completed=i+1;
      props.setProperty(cursorKey, JSON.stringify({snapshot:snapshotKey,offset:completed,failures}));
    }
    if (completed === matches.length) {
      props.deleteProperty(cursorKey);
      if (!failures) props.setProperty(ACTAWP_SYNC_PROPERTY, new Date().toISOString());
      else throw Error('ActaWP pass incomplete: '+failures+' event failures; retry next pass');
    }
    console.log('ActaWP batch '+offset+'..'+stop+'/'+matches.length+
      ' created='+created+' updated='+updated+' unchanged='+unchanged);
    return {status:completed===matches.length?'complete':'pending',completed,total:matches.length};
  } finally {
    ACTAWP_EVENT_CACHE = null;
    lock.releaseLock();
  }
}

function reconcileActaWPMatch_(calendar, match) {
  const id = actaWPIdentity_(match);
  const start = new Date(match.start);
  if (isNaN(start.getTime())) throw new Error('Fecha inválida para partido ' + id);

  const end = new Date(start.getTime() + DEFAULT_DURATION_MINUTES * 60000);
  const title = formatActaWPTitle_(match, start);
  const description = buildActaWPDescription_(match);
  const properties = PropertiesService.getScriptProperties();
  const propertyKey = ACTAWP_PROPERTY_PREFIX + id;

  let event = null;
  const storedEventId = properties.getProperty(propertyKey) || properties.getProperty(ACTAWP_PROPERTY_PREFIX + match.match_id);
  if (storedEventId) {
    try {
      event = calendar.getEventById(storedEventId);
    } catch (e) { throw new Error('No se pudo consultar el evento guardado: ' + e); }
    if (event && !ownsActaWPEvent_(event, match)) throw new Error('Referencia a evento ajeno: ' + id);
  }

  const recovered = findActaWPEvent_(calendar, match, start);
  if (event && recovered && event.getId() !== recovered.getId()) throw new Error('Identidad duplicada: ' + id);
  if (!event) event = recovered;

  if (!event) {
    // No adoptar ni duplicar un evento Clupik por mera similitud.
    const candidates = calendar.getEvents(new Date(start.getTime()-86400000), new Date(start.getTime()+86400000));
    if (candidates.some(e => {
      const description = (e.getDescription() || '').replace(/<[^>]*>/g, '\n');
      const other = description.match(/(?:^|\r?\n)ACTAWP_MATCH_ID:(\d+:\d+)(?=\s|$)/);
      // Different categories can play the same opponent at the same time.
      if (other && other[1] !== id) return false;
      return e.getStartTime().getTime() === start.getTime() &&
        e.getTitle().toUpperCase().includes(match.home_team.toUpperCase()) &&
        e.getTitle().toUpperCase().includes(match.away_team.toUpperCase());
    })) {
      throw new Error('Posible duplicado Clupik; vincular manualmente tras revisión: ' + id);
    }
    event = calendar.createEvent(title, start, end, {
      description: description,
      location: match.venue || '',
    });
    // Keep recovery reads coherent even if saving the reference fails and
    // another notice for this identity arrives in the same execution.
    Object.keys(ACTAWP_EVENT_CACHE || {}).forEach(key=>{
      if(!ACTAWP_EVENT_CACHE[key].some(e=>e.getId()===event.getId())) ACTAWP_EVENT_CACHE[key].push(event);
    });
    properties.setProperty(propertyKey, event.getId());
    return 'created';
  }

  let changed = false;
  if (event.getTitle() !== title) {
    event.setTitle(title);
    changed = true;
  }
  if (event.getStartTime().getTime() !== start.getTime() ||
      event.getEndTime().getTime() !== end.getTime()) {
    event.setTime(start, end);
    changed = true;
  }
  if ((event.getLocation() || '') !== (match.venue || '')) {
    event.setLocation(match.venue || '');
    changed = true;
  }
  if ((event.getDescription() || '') !== description) {
    event.setDescription(description);
    changed = true;
  }

  properties.setProperty(propertyKey, event.getId());
  return changed ? 'updated' : 'unchanged';
}

function findActaWPEvent_(calendar, match, start) {
  // Buscar toda la temporada permite recuperar referencias tras aplazamientos largos.
  const year = start.getUTCFullYear() - (start.getUTCMonth() < 7 ? 1 : 0);
  const from = new Date(Date.UTC(Math.min(year, 2026), 7, 1));
  const to = new Date(Date.UTC(year+1, 7, 1));
  const events = ACTAWP_EVENT_CACHE ? (ACTAWP_EVENT_CACHE[year] ||
    (ACTAWP_EVENT_CACHE[year] = calendar.getEvents(from, to))) : calendar.getEvents(from, to);
  const owned = events.filter(e => ownsActaWPEvent_(e, match));
  if (owned.length > 1) throw new Error('Identidad duplicada; no se modifica ni elimina: ' + actaWPIdentity_(match));
  return owned[0] || null;
}

function formatActaWPTitle_(match, start) {
  const hhmm = Utilities.formatDate(start, 'Europe/Madrid', 'HH:mm');
  const state = match.status === 'cancelled' ? ' [CANCELADO]' : match.status === 'tentative' ? ' [APLAZADO / POR CONFIRMAR]' : '';
  return hhmm + ' ' + match.home_team + ' vs ' + match.away_team + ' — ' + match.category + state;
}

function buildActaWPDescription_(match) {
  // «Competición» solo aparece en partidos de una copa autorizada (AESE_CLUPIK_CUPS): el resto de descripciones no cambia.
  return [
    ACTAWP_MARKER + actaWPIdentity_(match),
    'Categoría: ' + (match.category || '')
  ].concat(match.competition ? ['Competición: ' + match.competition] : [], [
    'Piscina: ' + (match.venue || ''),
    'ActaWP: ' + (match.url || ''),
    'Estado: ' + (match.status || 'confirmed')
  ], actaWPVenueVerified_(match.venue) ? ['Google Maps: ' + actaWPMapsURL_(match.venue)].concat(ACTAWP_VENUES[match.venue].check === true ? [AESE_VENUE_NOTE] : []) : [],
    ['', 'Evento sincronizado automáticamente desde ActaWP.']).join('\n');
}

function installActaWPSyncTrigger() {
  const functionName = 'syncActaWPToCalendar';
  ScriptApp.getProjectTriggers().forEach(trigger => {
    if (trigger.getHandlerFunction() === functionName) {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  ScriptApp.newTrigger(functionName)
    .timeBased()
    .everyMinutes(15)
    .create();
}

function checkActaWPConfig() {
  const calendar = CalendarApp.getCalendarById(ACTAWP_CALENDAR_ID);
  console.log('Calendar: ' + (calendar ? calendar.getName() : 'NOT FOUND'));
  console.log('Last sync: ' +
    (PropertiesService.getScriptProperties().getProperty(ACTAWP_SYNC_PROPERTY) || 'never'));
}

/** Maps se puede añadir a eventos existentes de Clupik sin adoptar su identidad. */
function previewGeneralCalendarMaps() { return generalCalendarMaps_(false); }
function updateGeneralCalendarMaps() { return generalCalendarMaps_(true); }
function generalCalendarMaps_(apply) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const matches = loadActaWPSnapshot_();
    const dates = matches.map(m => new Date(m.start).getTime());
    const calendar = CalendarApp.getCalendarById(ACTAWP_CALENDAR_ID);
    if (!calendar) throw new Error('Calendario no encontrado');
    const events = calendar.getEvents(new Date(Math.min.apply(null,dates)-30*86400000), new Date(Math.max.apply(null,dates)+30*86400000));
    const plan = [], skipped = [];
    events.forEach(event => {
      const venue = event.getLocation() || '';
      if (!ACTAWP_VENUES[venue]) { skipped.push(event.getId()); return; }
      const description = mapsDescription_(event.getDescription() || '', venue);
      if (description !== (event.getDescription() || '')) {
        plan.push({id:event.getId(), title:event.getTitle(), maps:actaWPMapsURL_(venue)});
        if (apply) event.setDescription(description);
      }
    });
    console.log(JSON.stringify({apply:apply, changes:plan, skipped:skipped}));
    return {changes:plan, skipped:skipped};
  } finally { lock.releaseLock(); }
}
function mapsDescription_(description, venue) {
  const clean = description.replace(/\n?\[AESE_MAPS\][\s\S]*?\[\/AESE_MAPS\]/g,'');
  return clean + '\n[AESE_MAPS]\nGoogle Maps: ' + actaWPMapsURL_(venue) + '\n[/AESE_MAPS]';
}

