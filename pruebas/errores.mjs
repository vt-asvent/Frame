// Lo que Frame cuenta de un fallo (src/lib/error-report.ts): qué falló y dónde, y nada de la persona.
//   node pruebas/errores.mjs
import { mirar, terminar } from './app.mjs';
import { cargar, guardado, navegador } from './modulo.mjs';

navegador({ hash: '#/cursos/9f2c8a1b77' });
globalThis.enviado = [];
const m = await cargar(`export * from '@/lib/error-report'; export * from '@/lib/telemetry'; export { describeAuthError } from '@/lib/supabase/auth'; export { loadWeatherPlace } from '@/lib/weather';`, {
  falsos: { '@/lib/supabase/client': `export const isSupabaseConfigured = true; export const getRecoveryClient = () => null;
    export const getSupabase = () => ({ from: () => ({ insert: async (lote) => (enviado.push(...lote), { error: null, status: 201 }) }) });` },
});

const queda = (que, sale, debe) => mirar(que, m.withoutContent(sale) === debe, m.withoutContent(sale));
queda('el texto que no se pudo leer', `Unexpected token 'A', "Ana le esc"... is not valid JSON`, 'Unexpected token …, …... is not valid JSON');
queda('la ruta con su nombre y el título', String.raw`No se pudo abrir C:\Users\ana.perez\Documents\Frame\Grabaciones\Terapia martes.m4a: acceso denegado`, 'No se pudo abrir …: acceso denegado');
queda('la de un celular', '/storage/emulated/0/Download/foto de mi hermana.jpg: ENOENT', '…: ENOENT');
queda('una dirección con su clave', 'Failed to fetch https://x.supabase.co/rest/v1/y?token=abc now', 'Failed to fetch x.supabase.co/… now');
queda('un título entre comillas', 'El archivo «Mi diario.docx» no está', 'El archivo … no está');
queda('un correo y un identificador', 'ana@example.com ya está en 0a231109-8925-4853-aed1-4d351b31a9bb', '… ya está en :id');
queda('de quién es una clave', "Failed to execute 'setItem' on 'Storage': Setting the value of 'tasks_123456789012' exceeded the quota.", "Failed to execute 'setItem' on 'Storage': Setting the value of 'tasks_:id' exceeded the quota.");
queda('lo que sirve para arreglarlo, sigue', "Cannot read properties of undefined (reading 'map')", "Cannot read properties of undefined (reading 'map')");
queda('y un apóstrofo no es una comilla', "The user's session doesn't exist", "The user's session doesn't exist");

mirar('una contraseña mal escrita no es un fallo de Frame', !!m.describeAuthError('Invalid login credentials') && !guardado.size);
m.describeAuthError('Unacceptable audience in id_token: [secreto@example.com]');
await m.flushEvents();
const [fallo] = enviado;
mirar('un fallo del acceso llega aunque nadie haya entrado', fallo?.event === 'error' && fallo.props.scope === 'access' && fallo.user_id === 'sin-perfil', JSON.stringify(fallo));
mirar('sin el correo', !JSON.stringify(enviado).includes('secreto'));
mirar('ni la ruta con identificadores', fallo?.props.route === '/cursos/:id', fallo?.props.route);
m.trackEvent('app_open');
mirar('lo demás, sin perfil, no se cuenta', ![...guardado.keys()].some((k) => k.startsWith('telemetryQueue')));

guardado.set('weatherPlace_sin-perfil', JSON.stringify({ name: 'Jauja', latitude: -11.775421, longitude: -75.499823, auto: true }));
const lugar = m.loadWeatherPlace();
mirar('la ubicación, con un kilómetro de margen', lugar?.latitude === -11.78 && lugar.longitude === -75.5, `${lugar?.latitude} ${lugar?.longitude}`);
terminar();
