// Un partido añadido a mano al Google Calendar general (con su ACTAWP_MATCH_ID) tiene que llegar a los .ics de las familias.
// El 22/12/2026 diez partidos de Alevín Mixto A estaban en el calendario general y no en alevin-mixto-a.ics, sin ningún aviso.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync, mkdtempSync, cpSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {applyOverlay, generate, uid, categories} from '../scripts/calendar-feeds.mjs';
import {mergeOverlay, plan, run, calendarNotices} from '../scripts/clupik-overlay.mjs';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const snapshot = JSON.parse(read('data/actawp_matches.json')), status = JSON.parse(read('data/actawp_export_status.json'));
const NOW = Date.parse('2026-12-22T21:00:00Z');
const doc = notices => ({schema_version: 1, notices});
const fetched = (calendar_matches, extra = {}) => ({schema_version: 1, generated_at: new Date(NOW - 1000).toISOString(), clupik_last_success: new Date(NOW - 600000).toISOString(), notices: [], calendar_matches, ...extra});
const entry = (extra = {}) => ({tournament_id: 1339810, match_id: 199000001, category: 'Alevín Mixto A', home_team: 'C.N. RUBÍ A', away_team: 'A.E. SANTA EULÀLIA A', venue: '186 - Rubí, CN - Can Rosés',
  round_name: 'Jornada 1', start: '2027-01-09T09:00:00+01:00', status: 'confirmed', received_at: '2026-12-22T12:35:41.000Z', ...extra});

const manualDescription = (id, extra = '') => `ACTAWP_MATCH_ID:${id}\nCategoría: Alevín Mixto A\nPiscina: 186 - Rubí, CN - Can Rosés\nEstado: confirmed\n\nEvento añadido a mano (3a Fase, jornada 1).${extra}`;
function endpoint(events, {properties = {}, getEvents} = {}) {
  const writes = [], logs = [];
  const event = e => ({getTitle: () => e.title, getDescription: () => e.description, getLocation: () => e.location ?? '186 - Rubí, CN - Can Rosés',
    getStartTime: () => new Date(e.start ?? '2027-01-09T08:00:00Z'), getLastUpdated: () => new Date('2026-12-22T12:35:41Z'), isAllDayEvent: () => !!e.allDay});
  const props = {getProperties: () => ({...properties}), getProperty: k => properties[k] ?? null, setProperty: k => writes.push(k), deleteProperty: k => writes.push(k)};
  const formatDate = (d, z) => {
    const p = new Intl.DateTimeFormat('sv-SE', {timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).format(d).replace(' ', 'T');
    return p + ((Date.parse(p + 'Z') - d.getTime()) / 60000 === 120 ? '+02:00' : '+01:00');
  };
  let text;
  const c = vm.createContext({Date, console: {log: x => logs.push(x)}, Logger: {log() {}}, Utilities: {formatDate}, PropertiesService: {getScriptProperties: () => props},
    CalendarApp: {getCalendarById: () => ({getEvents: getEvents ?? (() => events.map(event))})},
    ContentService: {MimeType: {JSON: 'JSON'}, createTextOutput: x => { text = x; return {setMimeType() { return this; }}; }}});
  for (const file of ['actawp_calendar_sync.gs', 'calendar_reliability.gs', 'clupik_overlay_endpoint.gs']) vm.runInContext(read(file), c);
  c.doGet();
  return {out: JSON.parse(text), text, writes, logs};
}
const good = {title: '09:00 C.N. RUBÍ A vs A.E. SANTA EULÀLIA A — Alevín Mixto A', description: manualDescription('1339810:199000001')};

test('punto de lectura: un evento a mano sale con los datos del partido y nada más, sin escribir', () => {
  const {out, text, writes} = endpoint([{...good, description: manualDescription('1339810:199000001', ' Contacto: alguien@example.com')}]);
  assert.deepEqual(out.calendar_matches, [entry()]);
  assert.deepEqual(out.notices, []);assert.equal(out.calendar_unmarked, 0);assert.deepEqual(writes, []);
  assert.doesNotMatch(text, /@|a mano/);
});

test('punto de lectura: horario de verano, estado y descripción en HTML', () => {
  const {out} = endpoint([{title: '17:20 A.E. SANTA EULÀLIA A vs C.N. TERRASSA A — Alevín Mixto A [CANCELADO]', start: '2027-04-10T15:20:00Z', location: '228 - Santa Eulàlia, AE',
    description: manualDescription('1339810:199000002').replaceAll('\n', '<br>')}]);
  const [m] = out.calendar_matches;
  assert.deepEqual([m.start, m.status, m.venue, m.category, m.home_team, m.away_team], ['2027-04-10T17:20:00+02:00', 'cancelled', '228 - Santa Eulàlia, AE', 'Alevín Mixto A', 'A.E. SANTA EULÀLIA A', 'C.N. TERRASSA A']);
});

test('punto de lectura: lo que ya lleva el script no se repite; un aviso sin fecha no tapa el evento', () => {
  const id = '1339810:199000001', saved = extra => ({['AESE_NOTICE_' + id]: JSON.stringify({...entry(), ...extra})});
  assert.equal(endpoint([good], {properties: saved({})}).out.calendar_matches.length, 0);
  assert.equal(endpoint([good], {properties: {['ACTAWP_EVENT_' + id]: 'x'}}).out.calendar_matches.length, 0);
  assert.equal(endpoint([good], {properties: saved({undated: true, start: undefined})}).out.calendar_matches.length, 1);
});

test('punto de lectura: un evento que no se puede publicar se declara con su motivo, no se calla', () => {
  const id = n => manualDescription('1339810:' + n);
  const {out} = endpoint([
    {title: 'Partido en Rubí', description: id(1)}, {...good, description: id(2), location: '   ', }, {...good, description: id(3), allDay: true},
    {...good, description: 'ACTAWP_MATCH_ID:1339810:4'}, {...good, description: id(5)}, {...good, description: id(5)}, {title: 'Entreno', description: ''}]);
  const errors = Object.fromEntries(out.calendar_matches.map(m => [m.match_id, m.error]));
  assert.match(errors[1], /título/);assert.equal(errors[2], undefined);assert.match(errors[3], /hora/);assert.match(errors[4], /Categoría/);assert.match(errors[5], /más de un evento/);
  assert.equal(out.calendar_unmarked, 1);
});

test('punto de lectura: si el Calendar falla, los avisos de Clupik salen igual y se dice', () => {
  const notice = entry({match_id: 5});
  const {out} = endpoint([], {properties: {'AESE_NOTICE_1339810:5': JSON.stringify(notice)}, getEvents: () => { throw Error('server error'); }});
  assert.equal(out.calendar_error, true);assert.equal(out.calendar_matches, undefined);assert.equal(out.notices.length, 1);
  let calls = 0;
  const retry = endpoint([], {getEvents: () => { if (++calls === 1) throw Error('server error'); return []; }}).out;
  assert.equal(retry.calendar_error, undefined);assert.deepEqual(retry.calendar_matches, []);
});

test('fusión: el evento a mano entra, se actualiza si se edita y cede siempre ante un aviso de Clupik', () => {
  let current = doc(mergeOverlay(doc([]), fetched([entry()])).notices);
  assert.equal(current.notices[0].origin, 'calendar');
  assert.deepEqual(mergeOverlay(current, fetched([])).notices, current.notices);                             // si falta en una lectura no desaparece
  assert.equal(plan({current, fetched: fetched([entry()]), now: NOW}).changed, false);
  current = doc(mergeOverlay(current, fetched([entry({start: '2027-01-09T10:00:00+01:00', received_at: '2026-12-23T08:00:00.000Z'})])).notices);
  assert.equal(current.notices[0].start, '2027-01-09T10:00:00+01:00');
  const clupik = entry({start: '2027-01-10T12:00:00+01:00', received_at: '2026-12-22T20:00:00.000Z'});       // anterior a la última edición a mano
  current = doc(mergeOverlay(current, fetched([], {notices: [clupik]})).notices);
  assert.equal(current.notices.length, 1);assert.equal(current.notices[0].origin, undefined);assert.equal(current.notices[0].start, clupik.start);
  const later = mergeOverlay(current, fetched([entry({received_at: '2026-12-30T08:00:00.000Z'})])).notices;
  assert.equal(later[0].start, clupik.start);
});

test('compatibilidad: sin calendar_matches (punto de lectura anterior) todo sigue igual; con un valor raro no se escribe nada', () => {
  const old = fetched([]);delete old.calendar_matches;
  assert.equal(calendarNotices(old).supported, false);assert.deepEqual(mergeOverlay(doc([]), old), {notices: [], rejected: []});
  assert.throws(() => mergeOverlay(doc([]), fetched('x')), /calendar_matches/);
});

test('generador: el partido se añade con su UID; nunca cambia uno que ActaWP ya trae; si no se puede publicar pide atención', () => {
  const out = applyOverlay(snapshot, status, doc([entry({origin: 'calendar'})]));
  assert.deepEqual(out.added, ['1339810:199000001']);assert.equal(uid(out.matches.at(-1)), 'actawp-1339810-199000001@aese-waterpolo');
  const base = snapshot[0];
  const same = applyOverlay(snapshot, status, doc([entry({origin: 'calendar', tournament_id: base.tournament_id, match_id: base.match_id, category: base.category})]));
  assert.deepEqual(same.matches, snapshot);
  assert.equal(applyOverlay(snapshot, status, doc([entry({origin: 'calendar', tournament_id: 1})])).skipped[0].kind, 'no-valido');
});

test('de principio a fin: evento a mano → run() → alevin-mixto-a.ics una sola vez, los otros ocho .ics idénticos, y el evento ilegible queda en atención', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aese-manual-')), root = new URL('file://' + dir + '/'), log = console.log;
  try {
    for (const sub of ['data', 'calendars']) cpSync(new URL('../' + sub, import.meta.url), join(dir, sub), {recursive: true});
    writeFileSync(join(dir, 'data/clupik_overlay_source.json'), JSON.stringify({url: 'https://script.google.com/macros/s/AKfycbxEXAMPLEEXAMPLEEXAMPLE0123/exec'}));
    const {out} = endpoint([good, {title: 'Partido', description: manualDescription('1339810:199000009')}]);
    const response = {...out, generated_at: new Date(NOW).toISOString(), clupik_last_success: new Date(NOW).toISOString()};
    const go = body => run({root, now: NOW, log() {}, fetchImpl: async () => ({ok: true, status: 200, text: async () => JSON.stringify(body)})});
    const first = await go(response);
    assert.deepEqual([first.changed, first.regenerate, first.calendarError], [true, true, false]);
    const feeds = () => Object.fromEntries(Object.values(categories).map(slug => [slug, readFileSync(join(dir, `calendars/${slug}.ics`), 'utf8')]));
    const before = feeds();
    console.log = () => {};
    const manifest = generate(root);generate(root);
    const after = feeds();
    assert.equal(after['alevin-mixto-a'].split('UID:actawp-1339810-199000001@aese-waterpolo').length, 2);
    assert.ok(after['alevin-mixto-a'].includes('DTSTART:20270109T080000Z'));
    for (const slug of Object.values(categories)) if (slug !== 'alevin-mixto-a') assert.equal(after[slug], before[slug], slug);
    const problem = manifest.clupik_overlay.attention.find(x => x.identity === '1339810:199000009');
    assert.equal(problem.kind, 'aviso-ilegible');assert.match(problem.reason, /calendario general.*título/);
    const broken = {...response, calendar_error: true};delete broken.calendar_matches;
    assert.equal((await go(broken)).calendarError, true);
  } finally { console.log = log; rmSync(dir, {recursive: true, force: true}); }
});

test('el workflow avisa, después de publicar, si no se pudo leer el calendario general', () => {
  const yml = read('.github/workflows/clupik-overlay.yml');
  assert.ok(yml.indexOf("outputs.calendar_error == 'true'") > yml.indexOf('Publicar si ha cambiado algo'));
});

// Partidos leídos por una persona en la página oficial el 22/12/2026. Un aviso posterior de Clupik puede cambiar fecha o sede, no la identidad.
test('los diez partidos de la 3a fase de Alevín Mixto A y los dos de la Christmas Cup están una sola vez en su .ics', () => {
  const feed = read('calendars/alevin-mixto-a.ics');
  for (const id of ['1339810-146008022', '1339810-146008031', '1339810-146008036', '1339810-146008039', '1339810-146008041', '1339810-146008055', '1339810-146008059', '1339810-146008064', '1339810-146008067', '1339810-146008069', '1344940-145986228', '1344940-145986229'])
    assert.equal(feed.split(`UID:actawp-${id}@aese-waterpolo`).length, 2, id);
});
