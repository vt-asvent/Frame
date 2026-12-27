// La galería: cada foto del catálogo tiene su archivo, ninguno sobra, todas se dibujan, y se siguen guardando con el nombre de siempre
// (es el que conocen la nube y las versiones anteriores).
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { abrirApp, mirar, terminar } from './app.mjs';
import { cargar, navegador, raiz } from './modulo.mjs';

navegador();
const { NATIVE_PICTURE_CATEGORIES, pictureFile } = await cargar(`export { NATIVE_PICTURE_CATEGORIES, pictureFile } from '@/lib/native-pictures';`);
const fotos = NATIVE_PICTURE_CATEGORIES.flatMap((c) => c.pictures.map((p) => p.src));
const hay = readdirSync(path.join(raiz, 'public/native_pictures'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => `/native_pictures/${path.basename(e.parentPath)}/${e.name}`);
const pedidas = fotos.map(pictureFile);
mirar('cada foto tiene su archivo, y ninguno sobra', pedidas.toSorted().join() === hay.toSorted().join(), [...pedidas.filter((f) => !hay.includes(f)), ...hay.filter((f) => !pedidas.includes(f))].slice(0, 4).join(' '));
mirar('se guardan con el nombre de siempre', fotos.length === 89 && fotos.every((f) => /^\/native_pictures\/[a-z]+\/[a-z0-9-]+\.webp$/.test(f)), `${fotos.length}`);
const app = await abrirApp();
const mal = await app.ev(`Promise.all(${JSON.stringify(pedidas)}.map(async (src) => { const i = new Image(); i.src = src; try { await i.decode(); return i.naturalWidth >= 600 ? '' : src + ' ' + i.naturalWidth; } catch { return src; } })).then((l) => l.filter(Boolean))`);
mirar('todas se dibujan', mal.length === 0, mal.slice(0, 4).join(' '));
await app.fin();
terminar();
