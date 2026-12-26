// El nombre del lugar: tres sitios, en orden; el primero no contesta a quien dice venir de `tauri.localhost`. Sin red.
//   node pruebas/lugar.mjs
import { mirar, terminar } from './app.mjs';
import { cargar, guardado, navegador } from './modulo.mjs';

navegador();
console.warn = () => {}; // los que fallan a propósito
const { reverseGeocode } = await cargar(`export * from '@/lib/reverse-geocode';`);

const json = (cuerpo, status = 200) => ({ ok: status < 400, status, json: async () => cuerpo });
const DICE = {
  'api.bigdatacloud.net': { city: 'Huancayo', principalSubdivision: 'Junín', countryName: 'Perú', countryCode: 'PE' },
  'photon.komoot.io': { features: [{ properties: { name: 'Wankayuq', city: 'Huancayo', state: 'Junín', country: 'Perú', countrycode: 'PE' } }] },
  'nominatim.openstreetmap.org': { address: { city: 'Huancayo', state: 'Junín', country: 'Perú', country_code: 'pe' } },
};
let pedidas = [];
const caidos = new Set();
globalThis.fetch = async (url, opciones = {}) => {
  const sitio = new URL(url).host;
  pedidas.push({ sitio, ...opciones });
  // Como el de verdad: con la dirección de la página delante, el primero contesta 503.
  if (caidos.has(sitio) || (sitio === 'api.bigdatacloud.net' && opciones.referrerPolicy !== 'no-referrer')) return json({}, 503);
  return json(DICE[sitio]);
};
const limpio = () => { guardado.clear(); pedidas = []; caidos.clear(); };

const uno = await reverseGeocode(-12.07, -75.21);
mirar('contesta el primero, y con eso basta', uno?.name === 'Huancayo' && uno.source === 'bigdatacloud' && pedidas.length === 1, [uno, pedidas.map((p) => p.sitio)]);
pedidas = [];
mirar('lo que ya se sabe no se vuelve a pedir', (await reverseGeocode(-12.07, -75.21))?.name === 'Huancayo' && pedidas.length === 0);
limpio();
caidos.add('api.bigdatacloud.net');
const dos = await reverseGeocode(-12.07, -75.21);
mirar('si no puede, el segundo', dos?.source === 'photon' && pedidas.length === 2, [dos, pedidas.map((p) => p.sitio)]);
mirar('solo al primero se le calla de qué página viene', pedidas.every((p) => (p.referrerPolicy === 'no-referrer') === (p.sitio === 'api.bigdatacloud.net')));
limpio();
Object.keys(DICE).forEach((sitio) => caidos.add(sitio));
mirar('sin ninguno, nada: se enseñan las coordenadas', (await reverseGeocode(-12.07, -75.21)) === null && pedidas.length === 3);
terminar();
