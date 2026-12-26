// Eliminar una cuenta: o todo o nada, y la nube primero.
//   node pruebas/cuenta.mjs          (lo que hace la base, en pruebas/nube/cuentas-y-topes.mjs)
import { mirar, terminar } from './app.mjs';
import { cargar, navegador } from './modulo.mjs';

navegador();
const nube = Object.assign(globalThis.nube = {}, { hizo: [], fotos: [], falla: null, atascada: false });
const m = await cargar(`export { deleteRemoteAccount } from '@/lib/supabase/auth';`, {
  falsos: {
    '@/lib/supabase/client': `
      const bucket = { list: async (uid) => nube.falla === 'fotos' ? { data: null, error: { message: 'x' } } : { data: nube.fotos.slice(0, 1000).map((name) => ({ name })), error: null },
        remove: async (rutas) => { nube.hizo.push('fotos'); if (nube.atascada) return { data: [], error: null }; nube.fotos = nube.fotos.filter((f) => !rutas.includes('ana/' + f)); return { data: rutas, error: null }; } };
      export const isSupabaseConfigured = true; export const getRecoveryClient = () => null;
      export const getSupabase = () => ({ storage: { from: () => bucket }, rpc: async (que) => { nube.hizo.push(que); return { error: nube.falla === 'cuenta' ? { message: 'TypeError: Failed to fetch' } : null }; }, from: () => ({ insert: async () => ({ error: null, status: 201 }) }) });`,
    '@/lib/nube': `export const nubeCall = async (ruta) => { nube.hizo.push(ruta); if (nube.falla === 'servicios') throw new Error('sin respuesta'); };`,
  },
});
const eliminar = async (falla) => { Object.assign(nube, { hizo: [], fotos: Array.from({ length: 1500 }, (_, i) => `f${i}`), falla }); return m.deleteRemoteAccount('ana').then(() => 'eliminada', (e) => e.message); };
const reloj = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...x) => reloj(f, Math.min(ms, 1), ...x);

mirar('se va la cuenta y todas sus fotos', (await eliminar(null)) === 'eliminada' && nube.fotos.length === 0, nube.fotos.length);
mirar('los permisos antes, y las fotos después', nube.hizo[0] === '/app/cuenta/borrar' && nube.hizo[1] === 'delete_current_user' && nube.hizo[2] === 'fotos', nube.hizo.slice(0, 3).join());
const sinRed = await eliminar('cuenta');
mirar('si la nube no la borra, se dice y no se toca nada', /Revisa tu conexión.*Tus datos siguen como estaban/.test(sinRed) && nube.fotos.length === 1500, sinRed);
mirar('la nube de servicios lo limpia luego sola', (await eliminar('servicios')) === 'eliminada');
mirar('unas fotos que no se dejan no resucitan la cuenta', (await eliminar('fotos')) === 'eliminada');
nube.atascada = true;
mirar('ni la dejan esperando para siempre', (await eliminar(null)) === 'eliminada' && nube.hizo.filter((x) => x === 'fotos').length < 10);
terminar();
