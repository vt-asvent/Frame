// `backup_patch` (0027) contra Postgres de verdad: la fila queda como si se hubiera subido entera, con cientos de estados al
// azar; y solo si sigue siendo la que ese equipo vio.
//   FRAME_PG=… node pruebas/nube/parche.mjs
import { encender, marcador } from './local.mjs';
import { cargar, navegador } from '../modulo.mjs';

navegador();
const m = await cargar(`export { patchBetween } from '@/lib/sync-patch'; export { compactBase, statePrint } from '@/lib/sync-merge';`);
const { ve, fin } = marcador();
const n = await encender();
const U = '11111111-0000-4000-8000-000000000000', OTRA = '22222222-0000-4000-8000-000000000000';
let semilla = 7;
const azar = () => (semilla = (semilla * 48271) % 2147483647) / 2147483647;
const uno = (lista) => lista[Math.floor(azar() * lista.length)];
const LISTAS = ['tasks', 'notes', 'habits', 'songFavorites', 'dailyPerformances', 'looseNotes'];
const TEXTOS = ['Repasar 😀', 'comillas " y \\ barra', "l'été", 'salto\nde línea', '日本語', '', 'a\ufffeb', '{"id":"falso"}'];
const NUMEROS = [0, 1, -3, 0.1, 1e-7, 123456789012, 1.5e21];
const marca = () => new Date(1.79e12 + Math.floor(azar() * 1e9)).toISOString();
const ficha = (id) => ({ id, name: uno(TEXTOS), order: uno(NUMEROS), done: azar() < 0.5, nada: null, dentro: { b: [1, uno(TEXTOS)], a: uno(NUMEROS) } });
const nuevoId = () => uno(['t', 'k:', 'ñ ', "x'"]) + Math.floor(azar() * 1e6);
function estado(antes) {
  const data = { ...(antes?.data ?? {}), streakGoal: uno([5, 10, null]), appSettings: { lang: uno(['es', 'en']) }, laNueva: antes?.data.laNueva ?? [{ id: 'z', x: 1 }] };
  const meta = { collections: { ...(antes?.meta.collections ?? { laNueva: { z: { u: marca() } } }) }, scalars: { ...(antes?.meta.scalars ?? {}), streakGoal: marca() } };
  for (const lista of LISTAS) {
    if (!antes && azar() < 0.2) continue; // una que la nube aún no tiene
    const marcas = { ...(meta.collections[lista] ?? {}) };
    let fichas = (antes?.data[lista] ?? []).filter((f) => { const sigue = azar() > 0.15; if (!sigue) marcas[f.id] = { d: marca() }; return sigue; });
    fichas = fichas.map((f) => { if (azar() > 0.2) return f; marcas[f.id] = { u: marca() }; return { ...ficha(f.id), order: azar() }; });
    for (let i = Math.floor(azar() * 5); i > 0; i--) { const f = ficha(nuevoId()); if (marcas[f.id]) continue; marcas[f.id] = { u: marca() }; if (azar() < 0.5) fichas.unshift(f); else fichas.push(f); }
    for (const id of Object.keys(marcas)) if (marcas[id].d && azar() < 0.3) delete marcas[id]; // la señal ya caducó
    data[lista] = fichas;
    meta.collections[lista] = marcas;
  }
  // De qué versión sale cada ficha: una lista vacía con sus marcas. La nube no la tiene hasta que la cuenta estrena un segundo equipo.
  if (antes?.data.versions || azar() < 0.3) {
    data.versions = [];
    const codigos = { ...(antes?.meta.collections.versions ?? {}) };
    for (let i = 0; i < 4; i++) codigos[nuevoId()] = { u: `${Math.floor(1.79e12 + azar() * 1e9).toString(36)} ab12- cd34-mz` };
    for (const id of Object.keys(codigos)) if (azar() < 0.1) delete codigos[id];
    meta.collections.versions = codigos;
  }
  return JSON.parse(JSON.stringify({ data, meta, v: 2 }));
}
try {
  for (const u of [U, OTRA]) await n.q('insert into auth.users(id) values ($1)', [u]);
  const c = n.cliente(U);
  let hay = estado(null), cuando = new Date(1.79e12).toISOString(), malas = [], ordenes = 0, parche = 0, entero = 0;
  await c.from('backups').insert({ user_id: U, data: hay, updated_at: cuando });
  for (let i = 0; i < 300; i++) {
    const quiere = estado(hay);
    const p = m.patchBetween(m.compactBase(hay.data), hay.meta, quiere);
    const luego = new Date(Date.parse(cuando) + 1000).toISOString();
    const r = await c.rpc('backup_patch', { p_was: cuando, p_now: luego, p });
    const { data: fila } = await c.from('backups').select('data, updated_at').single();
    const codigos = (s) => JSON.stringify([s.data.versions, Object.entries(s.meta.collections.versions ?? {}).sort()]);
    if (r.error || m.statePrint(fila.data) !== m.statePrint(quiere) || codigos(fila.data) !== codigos(quiere) || Date.parse(fila.updated_at) !== Date.parse(luego)) malas.push(r.error?.message ?? i);
    for (const lista of LISTAS) if ((quiere.data[lista] ?? []).map((f) => f.id).join() !== (fila.data.data[lista] ?? []).map((f) => f.id).join()) ordenes++;
    parche += JSON.stringify(p).length; entero += JSON.stringify(quiere).length;
    [hay, cuando] = [fila.data, luego];
  }
  ve('trescientos cambios al azar: la fila queda como si se subiera entera', malas.length === 0, malas.slice(0, 5));
  ve('y en el mismo orden', ordenes === 0, ordenes);

  const foto = async () => JSON.stringify((await n.q('select data, updated_at from public.backups where user_id = $1', [U]))[0]);
  const antes = await foto();
  const p = m.patchBetween(m.compactBase(hay.data), hay.meta, estado(hay));
  const tarde = await c.rpc('backup_patch', { p_was: new Date(Date.parse(cuando) - 5000).toISOString(), p_now: new Date().toISOString(), p });
  ve('si otro equipo escribió antes, no toca nada y lo dice', !tarde.error && tarde.data === null && (await foto()) === antes, tarde);
  const ajena = await n.cliente(OTRA).rpc('backup_patch', { p_was: cuando, p_now: new Date().toISOString(), p });
  ve('nadie toca la fila de otra persona', !ajena.error && ajena.data === null && (await foto()) === antes, ajena);
  const fuera = await n.cliente(null).rpc('backup_patch', { p_was: cuando, p_now: new Date().toISOString(), p });
  ve('ni sin haber entrado', !!fuera.error && (await foto()) === antes, fuera);
  const descuadre = await c.rpc('backup_patch', { p_was: cuando, p_now: new Date().toISOString(), p: { ...p, n: { ...p.n, tasks: 9999 } } });
  ve('si no cuadra, no se queda a medias', descuadre.error?.code === 'P0001' && (await foto()) === antes, descuadre);
  await n.q(`update public.backups set data = '{"tasks":[]}' where user_id = $1`, [U]);
  const vieja = await c.rpc('backup_patch', { p_was: cuando, p_now: new Date().toISOString(), p });
  ve('una fila de las primeras versiones no se toca: se subirá entera', vieja.error?.code === 'P0001', vieja);

  // Tres años de colegio: lo que viaja y lo que tarda la base.
  const grande = { v: 2, data: { tasks: Array.from({ length: 6000 }, (_, i) => ({ ...ficha(`t${i}`), description: 'x'.repeat(200) })), habits: [{ id: 'h', name: 'Leer', completedOn: [] }] }, meta: { collections: { tasks: Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`t${i}`, { u: marca() }])), habits: { h: { u: marca() } } }, scalars: {} } };
  await n.q('update public.backups set data = $2, updated_at = $3 where user_id = $1', [U, JSON.stringify(grande), cuando]);
  const despues = JSON.parse(JSON.stringify(grande));
  despues.data.habits[0].completedOn.push('2026-12-25'); despues.meta.collections.habits.h = { u: marca() };
  const chico = m.patchBetween(m.compactBase(grande.data), grande.meta, despues);
  const t = performance.now();
  const r = await c.rpc('backup_patch', { p_was: cuando, p_now: new Date().toISOString(), p: chico });
  const ms = Math.round(performance.now() - t);
  const [pesa, pesaba] = [JSON.stringify(chico).length, JSON.stringify(despues).length];
  ve(`con ${Math.round(pesaba / 1024)} KB de cuenta, marcar un hábito viaja en ${pesa} letras y tarda ${ms} ms`, !r.error && pesa < 400 && ms < 1500, r.error);
} finally { await n.apagar(); }
fin();
