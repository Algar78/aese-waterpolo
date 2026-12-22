/**
 * AESE Waterpolo — qué ha cambiado Clupik, para los .ics de las familias.
 *
 * Apps Script ya lee los avisos de Clupik y los aplica al Google Calendar. Los 9
 * enlaces .ics se generan en GitHub solo con los datos de ActaWP, así que no se
 * enteraban. Esta función, publicada como aplicación web de solo lectura, entrega
 * esos mismos avisos ya interpretados; un workflow de GitHub los lee cada 30
 * minutos (scripts/clupik-overlay.mjs) y el generador (scripts/calendar-feeds.mjs)
 * los aplica con la misma regla que el calendario.
 *
 * Entrega también los partidos que alguien añadió a mano al Google Calendar (con su
 * ACTAWP_MATCH_ID) y que no tienen aviso: sin esto se veían en el calendario general
 * y nunca llegaban a los .ics (22/12/2026).
 *
 * Solo sale lo que ya es público en ActaWP: identidad del partido, equipos, sede,
 * fecha y estado. Nunca salen correos, identificadores de mensaje, remitentes ni
 * texto libre del aviso o del evento. No escribe nada ni modifica el Calendar.
 */
const AESE_OVERLAY_SCHEMA = 1;
const AESE_OVERLAY_FIELDS = ['category','home_team','away_team','venue','round_name','start','status','received_at','acknowledged_snapshot','competition'];   // «competition» solo existe en las copas autorizadas

function aeseOverlayText_(value) {
  // Cada campo es un texto corto de una línea; cualquier otra cosa se descarta.
  if (typeof value !== 'string' || value.length > 200 || /[\u0000-\u001f]/.test(value)) return null;
  return value;
}

function aeseOverlayDocument_(props, nowMs) {
  const all = props.getProperties(), notices = [];
  Object.keys(all).filter(key => key.indexOf(AESE_NOTICE_PREFIX) === 0).sort().forEach(key => {
    let saved;
    try { saved = JSON.parse(all[key]); } catch (_) { return; }
    if (!saved || saved.undated || !saved.start) return;                      // un partido sin fecha no tiene nada que publicar
    if (!Number.isSafeInteger(saved.tournament_id) || !Number.isSafeInteger(saved.match_id)) return;
    if (key !== AESE_NOTICE_PREFIX + saved.tournament_id + ':' + saved.match_id) return;
    const entry = {tournament_id: saved.tournament_id, match_id: saved.match_id};
    for (const field of AESE_OVERLAY_FIELDS) {
      if (saved[field] === undefined || saved[field] === null) continue;
      const text = aeseOverlayText_(saved[field]);
      if (text === null) return;                                              // un aviso con un campo raro no sale entero
      entry[field] = text;
    }
    notices.push(entry);
  });
  return {
    schema_version: AESE_OVERLAY_SCHEMA,
    generated_at: new Date(nowMs).toISOString(),
    // Cuándo terminó bien por última vez la lectura del correo de Clupik: permite a
    // quien lee esto distinguir «sin cambios» de «Apps Script lleva horas sin leer».
    clupik_last_success: all.AESE_CLUPIK_LAST_SUCCESS || null,
    notices
  };
}

// Un evento a mano se reconoce por su ACTAWP_MATCH_ID y porque el script no lo ha adoptado: ni hay aviso guardado del partido
// ni referencia ACTAWP_EVENT_ a él. En cuanto llega un aviso o una lectura de ActaWP, el partido sale por su vía normal.
// Devuelve los datos del partido, o {tournament_id, match_id, error} si el evento no se puede publicar tal y como está.
function aeseManualEvent_(event, ids) {
  const base = {tournament_id: ids[0], match_id: ids[1]};
  const fail = error => Object.assign({}, base, {error: error});
  const description = (event.getDescription() || '').replace(/<[^>]*>/g, '\n').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&');
  const field = name => { const found = description.match(new RegExp('(?:^|\\r?\\n)\\s*' + name + ':[ \\t]*([^\\r\\n]+)')); return found ? found[1].trim() : ''; };
  if (event.isAllDayEvent && event.isAllDayEvent()) return fail('no tiene hora');
  const category = field('Categoría'), venue = (event.getLocation() || '').trim() || field('Piscina');
  if (!category) return fail('falta la línea «Categoría: …»');
  if (!venue) return fail('falta la piscina');
  // Título: «HH:mm LOCAL vs VISITANTE — CATEGORÍA [ESTADO]». La hora buena es la del evento, no la del título.
  const title = (event.getTitle() || '').trim();
  const teams = title.replace(/^\d{1,2}:\d{2}\s+/, '').replace(/\s*\[[^\]]*\]\s*$/, '').replace(/\s+[—–]\s+[^—–]*$/, '').split(/\s+vs\.?\s+/i);
  if (teams.length !== 2 || !teams[0].trim() || !teams[1].trim()) return fail('el título no es «HH:mm LOCAL vs VISITANTE — CATEGORÍA»');
  const state = field('Estado').toLowerCase(), round = description.match(/\bjornada:?\s+(\d{1,2})\b/i);
  const entry = Object.assign({}, base, {
    category: category, home_team: teams[0].trim(), away_team: teams[1].trim(), venue: venue, round_name: round ? 'Jornada ' + Number(round[1]) : '',
    start: Utilities.formatDate(event.getStartTime(), 'Europe/Madrid', "yyyy-MM-dd'T'HH:mm:ssXXX"),
    status: /\[CANCELADO/i.test(title) || state === 'cancelled' ? 'cancelled' : /\[APLAZADO/i.test(title) || state === 'tentative' ? 'tentative' : 'confirmed',
    received_at: event.getLastUpdated().toISOString()
  });
  return AESE_OVERLAY_FIELDS.some(key => entry[key] !== undefined && aeseOverlayText_(entry[key]) === null) ? fail('tiene un campo que no se puede leer') : entry;
}

function aeseCalendarMatches_(props, calendar, nowMs) {
  const all = props.getProperties(), found = {};
  let unmarked = 0;
  calendar.getEvents(new Date(nowMs - 30*86400000), new Date(nowMs + 365*86400000)).forEach(event => {
    const text = (event.getDescription() || '').replace(/<[^>]*>/g, '\n').replace(/&nbsp;/gi, ' ');
    const marker = text.match(/(?:^|\r?\n)\s*ACTAWP_MATCH_ID:\s*(\d+):(\d+)(?=\s|$)/);
    if (!marker) {
      if (!/ACTAWP_MATCH_ID:/.test(text)) unmarked++;                        // marca antigua (solo el partido): es del script
      return;
    }
    const id = marker[1] + ':' + marker[2];
    let notice = null;
    try { notice = JSON.parse(all[AESE_NOTICE_PREFIX + id] || 'null'); } catch (_) { notice = null; }
    if ((notice && notice.start && !notice.undated) || all[ACTAWP_PROPERTY_PREFIX + id] || all[ACTAWP_PROPERTY_PREFIX + marker[2]]) return;
    const ids = [Number(marker[1]), Number(marker[2])];
    found[id] = found[id] ? {tournament_id: ids[0], match_id: ids[1], error: 'hay más de un evento con el mismo identificador'} : aeseManualEvent_(event, ids);
  });
  return {matches: Object.keys(found).sort().map(id => found[id]), unmarked: unmarked};
}

// Un fallo del Calendar no puede dejar a las familias sin los avisos de Clupik: se reintenta una vez y, si sigue, se dice.
function aeseAddCalendarMatches_(output, props, nowMs) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const calendar = CalendarApp.getCalendarById(ACTAWP_CALENDAR_ID);
      if (!calendar) throw Error('Calendario no accesible');
      const manual = aeseCalendarMatches_(props, calendar, nowMs);
      return Object.assign(output, {calendar_matches: manual.matches, calendar_unmarked: manual.unmarked});
    } catch (error) { console.log('Punto de lectura: calendario no leído (' + attempt + '): ' + error.message); }
  }
  return Object.assign(output, {calendar_error: true});
}

// Aplicación web (Implementar → Nueva implementación → Aplicación web; ejecutar como
// «Yo»; acceso «Cualquier usuario»). Solo responde a GET y no recibe parámetros.
function doGet() {
  const props = PropertiesService.getScriptProperties(), now = Date.now();
  return ContentService.createTextOutput(JSON.stringify(aeseAddCalendarMatches_(aeseOverlayDocument_(props, now), props, now)))
    .setMimeType(ContentService.MimeType.JSON);
}
