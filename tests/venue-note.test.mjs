// Piscinas con dirección localizada pero sin confirmar por el club: enlace de Maps y «¡Ojo, verificar piscina!» en los dos canales.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {feed, eventState} from '../scripts/calendar-feeds.mjs';
import {venues, venueNote, VENUE_NOTE} from '../scripts/venues.mjs';
const base = {category: 'Cadete Masculino', tournament_id: 1339808, match_id: 199000001, home_team: 'A', away_team: 'B', start: '2027-03-13T18:00:00+01:00', status: 'confirmed', round_name: '', url: 'https://actawp.natacio.cat/ca/tournament/1339808/match/199000001/results'};
const checked = Object.keys(venues).find(v => venues[v].check === true) ?? '171 - Banyoles, CN';
const c = vm.createContext({});
vm.runInContext(readFileSync(new URL('../actawp_calendar_sync.gs', import.meta.url), 'utf8'), c);
const google = (venue, table = venues) => { vm.runInContext('ACTAWP_VENUES = ' + JSON.stringify(table), c); return c.buildActaWPDescription_({...base, venue}); };
const ics = venue => { const m = {...base, venue}; return feed(m.category, [m], eventState([m])).replace(/\r\n /g, ''); };

test('una piscina por confirmar lleva enlace de Maps y el aviso, igual en el .ics y en Google Calendar', () => {
  assert.match(google('171 - Banyoles, CN', {'171 - Banyoles, CN': {...venues['171 - Banyoles, CN'], check: true}}), /Google Maps: https:.*\n¡Ojo, verificar piscina!\n/);
  if (!venueNote(checked)) return;                     // ya no queda ninguna por confirmar
  assert.ok(ics(checked).includes('Google Maps: https') && ics(checked).includes('\\n' + VENUE_NOTE.replace(',', '\\,')));
});
test('una piscina confirmada no lleva el aviso', () => {
  const venue = '228 - Santa Eulàlia, AE';
  assert.equal(venueNote(venue), null);assert.ok(!ics(venue).includes('Ojo'));assert.ok(!google(venue).includes('Ojo'));
});
