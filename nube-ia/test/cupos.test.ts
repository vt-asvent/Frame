// Un día de 200 estudiantes contra los cupos gratuitos de Cloudflare: el Worker de verdad, contando lo que lee, escribe y pide.
// Son de toda la cuenta: también cuentan Wire y los demás.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type Arnes, crearArnes, cuenta, DRIVE, sesion } from './ayuda';

const PERSONAS = 200;
const TOPE = 0.5;
/** Al día, en el plan gratis (developers.cloudflare.com, dic-2026). */
const CUPO = { pedidos: 100_000, leidas: 5_000_000, escritas: 100_000, relevo: 100_000, neuronas: 10_000 };
/** Lo que gastan hoy las demás bases de la cuenta (wrangler d1 info, 26-dic-2026), por diez; y sus pedidos, con holgura. */
const DEMAS = { pedidos: 10_000, leidas: 35_000, escritas: 6_000, relevo: 10_000, neuronas: 0 };
/** Una lectura de horario con el modelo bueno y el vínculo de asignaturas. */
const NEURONAS_POR_LECTURA = 150;

let a: Arnes;
beforeAll(async () => {
  a = await crearArnes({ contar: true });
  const CARPETA = 'application/vnd.google-apps.folder';
  DRIVE.archivos = [
    { id: 'raiz-ak-lore-01', name: 'AK Lore', mimeType: CARPETA, parents: ['mi-unidad'], version: '1' },
    { id: 'carpeta-bib-01', name: '_Biblioteca', mimeType: CARPETA, parents: ['raiz-ak-lore-01'], version: '1' },
    { id: 'config-json-01', name: 'biblioteca.json', mimeType: 'application/json', parents: ['carpeta-bib-01'], size: '60', version: '1' },
    { id: 'carpeta-fis-001', name: 'Física', mimeType: CARPETA, parents: ['raiz-ak-lore-01'], version: '1' },
    // Los 955 archivos que tiene la de verdad.
    ...Array.from({ length: 955 }, (_, i) => ({ id: `libro-${String(i).padStart(6, '0')}`, name: `Libro ${i}`, mimeType: 'application/pdf', parents: ['carpeta-fis-001'], size: '900', modifiedTime: '2026-11-11T00:00:00.000Z', version: '1' })),
  ];
  DRIVE.contenido['config-json-01'] = JSON.stringify({ formato: 1, convocatorias: [], asignaturas: {} });
});
afterAll(() => a?.cerrar());

it('sin cupo para el almacén de los relés, los chats y Frame siguen; y no se dice que un permiso se retiró si no se pudo', async () => {
  const p = cuenta();
  const { acceso } = await a.conectar(p);
  const una = await a.frame(p, 'Laptop');
  expect((await a.mcp(acceso, 'listar_tareas')).error).toBe(false);
  await a.pedir('/__gasto?almacen=no');
  try {
    expect((await a.mcp(acceso, 'listar_tareas')).text).toContain('hecho');
    const otra = await a.frame(p, 'Celular'); // se conecta otra Frame de la misma cuenta
    expect((await a.mcp(acceso, 'listar_tareas')).error).toBe(false);
    expect((await a.pedir('/app/revoke', { method: 'POST', token: sesion(p) })).estado).toBeGreaterThanOrEqual(500);
    otra.cerrar();
  } finally {
    await a.pedir('/__gasto?almacen=si');
  }
  expect((await a.mcp(acceso, 'listar_tareas')).error).toBe(false);
  expect((await a.pedir('/app/revoke', { method: 'POST', token: sesion(p) })).estado).toBe(200);
  expect((await a.rpc(acceso, 'tools/list')).estado).toBe(401);
  una.cerrar();
});

it('un día de 200 estudiantes gasta menos de la mitad de cada cupo', async () => {
  const gasto = async () => (await a.pedir('/__gasto')).datos as Record<keyof typeof CUPO, number>;
  const personas = Array.from({ length: PERSONAS }, cuenta);
  for (const p of personas) await a.sql('INSERT INTO lore_accesos (owner, correo, expires, since) VALUES (?, ?, ?, ?)', p, `huella-${p}`, Date.now() + 30 * 86_400_000, Date.now());
  await a.sincronizar(); // la primera lectura de la carpeta no es de todos los días
  const antes = await gasto();

  const visita = async (p: string, n: number) => {
    const ver = (ruta: string, headers: Record<string, string> = {}) => a.pedir(ruta, { token: sesion(p), headers });
    const primera = (await ver('/app/biblioteca?parte=0')).datos;
    for (let vez = 0; vez < 2; vez++) {
      expect((await ver('/app/lore/acceso')).estado).toBe(200);
      expect((await ver(`/app/biblioteca?parte=0&si=${encodeURIComponent(primera.actualizado)}`)).datos.igual).toBe(true);
    }
    const con = { accept: `*/*;pase=${primera.pase}` };
    for (let i = 0; i < 8; i++) await ver(`/app/biblioteca/vista/libro-${String((n * 8 + i) % 955).padStart(6, '0')}?v=1`, con);
    for (let i = 0; i < 2; i++) expect((await ver(`/app/biblioteca/archivo/libro-${String((n * 3 + i) % 955).padStart(6, '0')}`, con)).estado).toBe(200);
  };
  for (let i = 0; i < PERSONAS; i += 10) await Promise.all(personas.slice(i, i + 10).map((p, k) => visita(p, i + k)));

  // Uno de cada diez habla con su Frame desde un chat: diez pedidos.
  for (const p of personas.slice(0, PERSONAS / 10)) {
    const { acceso } = await a.conectar(p);
    const frame = await a.frame(p);
    for (let i = 0; i < 10; i++) expect((await a.mcp(acceso, 'listar_tareas')).error).toBe(false);
    frame.cerrar();
  }
  // Un horario al mes por persona.
  const lecturas = Math.ceil(PERSONAS / 30);
  for (const p of personas.slice(0, lecturas)) expect((await a.pedir('/app/horario', { token: sesion(p), json: { image: `/9j/${'A'.repeat(400)}`, mime: 'image/jpeg', subjects: ['Matemática'] } })).estado).toBe(200);
  // Las 288 vueltas de la Biblioteca y la limpieza.
  for (let i = 0; i < 288; i++) await a.sincronizar();
  await a.cron();

  const total = await gasto();
  const dia = Object.fromEntries((Object.keys(CUPO) as (keyof typeof CUPO)[]).map((k) => [k, (k === 'neuronas' ? lecturas * NEURONAS_POR_LECTURA : total[k] - antes[k]) + DEMAS[k]])) as Record<keyof typeof CUPO, number>;
  for (const k of Object.keys(CUPO) as (keyof typeof CUPO)[]) {
    console.log(`${k}: ${dia[k]} de ${CUPO[k]} (${((100 * dia[k]) / CUPO[k]).toFixed(1)} %)`);
    expect(dia[k], k).toBeLessThan(CUPO[k] * TOPE);
  }
}, 300_000);
