// Lo que la 2.0.4 y la 2.0.5 pudieron guardar con las letras cambiadas vuelve a ser lo que era, en los ocho idiomas; y lo que está
// bien no se toca, aunque se le parezca.
//   node pruebas/letras.mjs
import { mirar, terminar } from './app.mjs';
import { cargar, navegador } from './modulo.mjs';

navegador();
const { mend } = await cargar(`export * from '@/lib/mend-letters';`);
/** Como lo leía el motor: UTF-8 por windows-1252. (El de Node no sirve: lee los bytes 80 a 9f tal cual.) */
const ALTOS = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178];
const malLeido = (t) => String.fromCharCode(...[...new TextEncoder().encode(t)].map((b) => (b >= 0x80 && b < 0xa0 ? ALTOS[b - 0x80] : b)));

const FRASES = ['Matemática, ñandú y Ángel', 'Größe über Straße — «ja»', 'garçon, élève, œuvre à Noël', 'perché più città', 'coração, não, avô', 'Математика и физика', '数学と理科のテスト', '数学', 'Lista 🎵 de “éxitos” … 50 €', 'plain ASCII'];
const mal = FRASES.filter((t) => mend(malLeido(t)) !== t);
mirar('lo mal leído vuelve a ser lo que era', !mal.length, JSON.stringify(mal.map((t) => [t, mend(malLeido(t))])));
const json = JSON.stringify(FRASES.map((name, i) => ({ id: `t${i}`, name, note: `dice "${name}"\n` })));
mirar('también dentro de un JSON, texto por texto', mend(malLeido(json)) === json);

const BUENAS = [...FRASES, 'voilà\u00a0»', 'l’été\u00a0» et la forêt\u00a0»', 'NÃO, CORAÇÃO, MÃE', 'Âge, Ângela', '20 °C · ½ kg · 3 ± 1', 'Ð y Ñ son letras', '日本語', 'à la carte…'];
const tocadas = BUENAS.filter((t) => mend(t) !== t || mend(JSON.stringify([t])) !== JSON.stringify([t]));
mirar('y lo que está bien no se toca', !tocadas.length, JSON.stringify(tocadas.map((t) => [t, mend(t)])));
const mezcla = JSON.stringify([malLeido('Física'), 'Química', 'voilà\u00a0»']);
mirar('si solo una estaba mal, solo esa cambia', mend(mezcla) === JSON.stringify(['Física', 'Química', 'voilà\u00a0»']), mend(mezcla));
terminar();
