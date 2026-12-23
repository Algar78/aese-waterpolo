// «03/06/2027» era el sábado 6 de marzo y se publicó como jueves 3 de junio (23/12/2026): la cercanía a la fecha anterior no basta.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const ID = '1339810:146008074', KEY = 'AESE_NOTICE_' + ID, WRONG = '2027-06-03T09:00:00+02:00', RIGHT = '2027-03-06T09:00:00+01:00';
function harness() {
  const properties = new Map(), events = [];
  const props = {getProperty: k => properties.get(k) ?? null, getProperties: () => Object.fromEntries(properties), setProperty: (k, v) => properties.set(k, v), deleteProperty: k => properties.delete(k)};
  const calendar = {getEvents: () => events, getEventById: id => events.find(e => e.getId() === id), createEvent: (title, start, end, o) => {
    const v = {title, start, end, description: o.description, location: o.location}, e = {getId: () => 'e' + events.indexOf(e), getTitle: () => v.title, getStartTime: () => v.start, getEndTime: () => v.end,
      getDescription: () => v.description, getLocation: () => v.location, setTitle: x => v.title = x, setTime: (a, b) => { v.start = a; v.end = b; }, setDescription: x => v.description = x, setLocation: x => v.location = x};
    events.push(e); return e;
  }};
  const formatDate = (d, z, pattern) => {
    const p = new Intl.DateTimeFormat('sv-SE', {timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).format(d).replace(' ', 'T');
    return pattern === 'HH:mm' ? p.slice(11, 16) : p;
  };
  const c = vm.createContext({Date, console: {log() {}}, Logger: {log() {}}, Utilities: {formatDate}, PropertiesService: {getScriptProperties: () => props},
    CalendarApp: {getCalendarById: () => calendar}, LockService: {getScriptLock: () => ({tryLock: () => true, releaseLock() {}})}});
  for (const f of ['calendar_offline_bundle.gs', 'actawp_calendar_sync.gs', 'clupik_calendar_sync.gs', 'calendar_reliability.gs', 'calendar_verification.gs']) vm.runInContext(read(f), c);
  return {c, properties, events, calendar};
}
const at = Date.parse('2026-12-23T13:01:04Z');

test('la lectura más cercana entre semana no gana a la que cae en fin de semana: se retiene', () => {
  const {c} = harness();
  assert.throws(() => c.clupikResolveDate_('03/06/2027', at, '2027-05-15T09:00:00+02:00', true), /ambigua: «03\/06\/2027» puede ser 3\/6\/2027 o 6\/3\/2027/);
});
test('con el evento puesto a mano en el día correcto, el aviso se aplica solo', () => {
  const {c} = harness(), d = c.clupikResolveDate_('03/06/2027', at, RIGHT, true);
  assert.equal(d.day, 6); assert.equal(d.month, 3); assert.equal(d.how, 'referencia');
});
test('un cambio de pocos días entre semana y una lectura cercana en fin de semana se siguen resolviendo', () => {
  const {c} = harness();
  assert.equal(c.clupikResolveDate_('03/04/2027', at, '2027-03-06T10:00:00+01:00', true).month, 3);     // jueves 4 de marzo, a 2 días
  assert.equal(c.clupikResolveDate_('03/06/2027', at, '2027-02-20T10:00:00+01:00', true).month, 3);     // sábado 6 de marzo, a 14 días
});
test('la corrección cambia solo la fecha equivocada, en el aviso y en el evento, y repetirla no hace nada', () => {
  const {c, properties, events, calendar} = harness();
  const [tournament_id, match_id] = ID.split(':').map(Number);
  const notice = {tournament_id, match_id, category: 'ALEVÍN MIXTO A', home_team: 'C.N. MONTJUIC', away_team: 'A.E. SANTA EULÀLIA A', venue: '161 - Montjuic, CN - Zona Esportiva', round_name: 'Jornada 14',
    start: WRONG, status: 'confirmed', received_at: '2026-12-23T13:01:04.000Z', url: `https://actawp.natacio.cat/ca/tournament/${tournament_id}/match/${match_id}/results`};
  properties.set(KEY, JSON.stringify(notice));
  c.ACTAWP_EVENT_CACHE = {}; vm.runInContext('ACTAWP_VENUES=AESE_OFFLINE_BUNDLE.venues;ACTAWP_EVENT_CACHE={}', c);
  c.reconcileActaWPMatch_(calendar, notice);
  assert.equal(events[0].getStartTime().toISOString(), '2027-06-03T07:00:00.000Z');
  c.corregirFechasAvisosAESE();
  assert.equal(events.length, 1); assert.equal(events[0].getStartTime().toISOString(), '2027-03-06T08:00:00.000Z');
  assert.deepEqual(JSON.parse(properties.get(KEY)), {...notice, start: RIGHT, date_resolution: 'verificada'});
  assert.equal(String(c.corregirFechasAvisosAESE()), ID + ' sin cambios');
});
