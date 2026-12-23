import {readFileSync} from 'node:fs';
export const venues = JSON.parse(readFileSync(new URL('../data/venues.json', import.meta.url)));
export function mapsURL(venue) {
  const entry = venues[venue];
  if (!entry?.query || !entry.source?.startsWith('https://')) throw Error(`Sede pendiente de verificar: ${venue}`);
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(entry.query);
}
// Una sede sin verificar no retrasa un partido: se publica con el nombre oficial de la sede, sin enlace de Maps,
// hasta que alguien compruebe la dirección y la añada a data/venues.json.
export function verifiedMapsURL(venue) {
  const entry = venues[venue];
  return entry?.query && entry.source?.startsWith('https://') ? mapsURL(venue) : null;
}
// Dirección localizada pero sin confirmar por el club ("check": true en data/venues.json): el partido lleva el enlace de Maps y este aviso.
// Al confirmar la piscina basta con quitar "check". El texto es el mismo que en actawp_calendar_sync.gs (una prueba lo comprueba).
export const VENUE_NOTE = '¡Ojo, verificar piscina!';
export const venueNote = venue => venues[venue]?.check === true ? VENUE_NOTE : null;
