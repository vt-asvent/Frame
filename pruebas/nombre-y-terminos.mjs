// Lo que se cambió sin red sube cuando vuelve, y los Términos constan con quien los aceptó (lib/supabase/auth.ts, lib/terms-acceptance.ts).
//   node pruebas/nombre-y-terminos.mjs
import { mirar, terminar } from './app.mjs';
import { cargar, guardado, navegador } from './modulo.mjs';

navegador();
const oyentes = new Map();
Object.assign(globalThis.window ?? globalThis, { addEventListener: (que, fn) => oyentes.set(que, [...(oyentes.get(que) ?? []), fn]), removeEventListener: () => undefined });
const ocurre = async (que) => { const van = oyentes.get(que) ?? []; oyentes.set(que, []); for (const fn of van) fn(); await new Promise((r) => setTimeout(r, 20)); };
const nube = (globalThis.nube = { red: true, subidas: [], quien: 'ana', datos: {} });
const falsos = { '@/lib/supabase/client': `
  const caida = { data: { user: null, session: null }, error: { message: 'Failed to fetch' } };
  const yo = () => ({ id: nube.quien, user_metadata: nube.datos });
  export const isSupabaseConfigured = true; export const getRecoveryClient = () => null;
  export const getSupabase = () => ({
    auth: {
      getUser: async () => (nube.red ? { data: { user: yo() }, error: null } : caida),
      getSession: async () => ({ data: { session: { user: yo() } }, error: null }),
      updateUser: async ({ data }) => { if (!nube.red) return caida; nube.subidas.push(data); nube.datos = { ...nube.datos, ...data }; return { data: {}, error: null }; },
    },
    from: () => ({ upsert: async () => (nube.red ? { error: null } : { error: { message: 'Failed to fetch' } }) }),
  });` };
const deApp = (android) => cargar(`
export { saveUsername, uploadUsername, waitingUsername } from '@/lib/supabase/auth';
export { acceptTerms, enterWithTerms, hasAccepted, recordAcceptance, showsTermsBox } from '@/lib/terms-acceptance';
export { TERMS_VERSION } from '@/lib/legal/versions';`, { falsos, define: { __ANDROID__: String(android) } });

let m = await deApp(false);
nube.datos = { username: 'Ana' };
nube.red = false;
await m.saveUsername('ana', 'Anita');
mirar('sin red, el nombre nuevo espera', m.waitingUsername('ana') === 'Anita' && nube.datos.username === 'Ana');
nube.red = true;
await ocurre('online');
mirar('y sube en cuanto vuelve la red', m.waitingUsername('ana') === null && nube.datos.username === 'Anita', nube.datos);
nube.red = false;
await m.saveUsername('ana', 'Ana María');
nube.red = true;
m = await deApp(false); // se cerró sin red y se abre otro día
await m.uploadUsername('ana');
mirar('o la próxima vez que se abra', m.waitingUsername('ana') === null && nube.datos.username === 'Ana María', nube.datos);

guardado.clear();
nube.datos = {};
nube.subidas.length = 0;
mirar('la casilla se enseña la primera vez', m.showsTermsBox());
mirar('a quien ya estaba dentro al actualizar no se le pide nada', m.hasAccepted('de-antes'));
m.enterWithTerms(true);
mirar('mientras no se sepa de quién es, se sigue enseñando', m.showsTermsBox());
await m.recordAcceptance({ id: 'ana', user_metadata: nube.datos });
mirar('la que se marcó es de quien entró, y consta en su cuenta', m.hasAccepted('ana') && !m.showsTermsBox() && nube.datos.terms?.version === m.TERMS_VERSION, nube.datos);
nube.quien = 'beto';
nube.datos = {};
nube.subidas.length = 0;
m.enterWithTerms(false);
await m.recordAcceptance({ id: 'beto', user_metadata: nube.datos });
mirar('la de otra persona no se le apunta a quien no la marcó', nube.subidas.length === 0 && !m.hasAccepted('beto'), nube.subidas);
await m.acceptTerms('beto');
mirar('la suya, sí', m.hasAccepted('beto') && nube.datos.terms?.version === m.TERMS_VERSION, nube.datos);

// Windows y Android llevan números distintos: queda el más nuevo, y no se escribe más.
nube.subidas.length = 0;
nube.datos = {};
const movil = await deApp(true);
for (let dia = 0; dia < 5; dia++) for (const [app, version] of [[m, m.TERMS_VERSION], [movil, movil.TERMS_VERSION]]) {
  guardado.set('termsAccepted_ana', JSON.stringify({ version, at: '2026-12-27T10:00:00.000Z' }));
  await app.recordAcceptance({ id: 'ana', user_metadata: nube.datos });
}
mirar('quien usa los dos no reescribe su cuenta cada día', nube.subidas.length <= 2 && nube.datos.terms.version === String(Math.max(Number(m.TERMS_VERSION), Number(movil.TERMS_VERSION))), nube.subidas.length);
terminar();
