// La Biblioteca: la carpeta «AK Lore» de Drive, lo que pide la app y lo que gasta.
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { UNIDAD_DE_TRAMOS, bytesACobrar, probabilidadDeLote } from '../src/descargas';
import { firmarJwt } from '../src/drive';
import { fallo } from '../src/util';
import { beforeAll, describe, expect, it } from 'vitest';
import { a, ALUMNA, cuenta, DRIVE, hoy, LUIS, pdfDe, PREGUNTAS, sesion, usarArnes } from './ayuda';

usarArnes();

describe('Biblioteca 2: la carpeta «AK Lore» de Drive', () => {
  const CARPETA = 'application/vnd.google-apps.folder';
  const carpeta = (id: string, name: string, padre: string) => ({ id, name, mimeType: CARPETA, parents: [padre], version: '1' });
  const archivo = (id: string, name: string, padre: string, extra: Record<string, unknown> = {}) => ({
    id, name, mimeType: 'application/pdf', parents: [padre], size: String(pdfDe(id).length), modifiedTime: '2026-11-11T00:00:00.000Z', version: '1', ...extra,
  });
  const CONFIG = { formato: 1, convocatorias: [{ id: '2027-11', nombre: 'Noviembre de 2027' }], asignaturas: { Física: { niveles: ['NM'] } } };
  type Nodo = { i: string; p: string; n: string; k: string; d: string | null; x: Record<string, string> | null; v: string | null; g: string | null };
  const indice = async (cuenta = ALUMNA) => {
    const primera = await a.pedir('/app/biblioteca', { token: sesion(cuenta) });
    const nodos: Nodo[] = [...(primera.datos?.nodos ?? [])];
    for (let p = 1; p < (primera.datos?.partes ?? 0); p++) nodos.push(...(await a.pedir(`/app/biblioteca?parte=${p}`, { token: sesion(cuenta) })).datos.nodos);
    return { ...primera, nodos };
  };
  beforeAll(() => {
    DRIVE.archivos = [
      carpeta('raiz-ak-lore-01', 'AK Lore', 'mi-unidad-de-asvent'),
      carpeta('carpeta-bib-01', '_Biblioteca', 'raiz-ak-lore-01'),
      archivo('config-json-01', 'biblioteca.json', 'carpeta-bib-01', { mimeType: 'application/json', size: '200' }),
      carpeta('carpeta-tarj-01', 'Tarjetas', 'carpeta-bib-01'),
      archivo('tarjetas-fis-01', 'fisica-guia.json', 'carpeta-tarj-01', { mimeType: 'application/json', size: '100' }),
      carpeta('carpeta-dest-01', 'Destacados', 'carpeta-bib-01'),
      { id: 'atajo-guia-0001', name: '01 Guía de Física', mimeType: 'application/vnd.google-apps.shortcut', parents: ['carpeta-dest-01'], shortcutDetails: { targetId: 'guia-fisica-001' }, version: '1' },
      carpeta('carpeta-fis-001', 'Física', 'raiz-ak-lore-01'),
      carpeta('carpeta-guia-01', 'Guía y programa', 'carpeta-fis-001'),
      archivo('guia-fisica-001', 'Guía de Física (primeros exámenes en 2025)', 'carpeta-guia-01', {
        description: 'La guía oficial de la asignatura.',
        properties: { clave: 'fisica-guia', tipo: 'guia', guia: '2025', idioma: 'es', origen: 'IB' },
      }),
      carpeta('carpeta-exam-01', 'Exámenes', 'carpeta-fis-001'),
      archivo('examen-fis-0001', 'Prueba 2 de Física, mayo de 2025, zona horaria 2', 'carpeta-exam-01', { properties: { clave: 'fisica-examen-2025-05-z2-p2', tipo: 'examen' } }),
      carpeta('carpeta-temas-1', 'Temas', 'carpeta-fis-001'),
      ...Array.from({ length: 510 }, (_, i) => archivo(`relleno-${String(i).padStart(6, '0')}`, `Apuntes ${i}`, 'carpeta-temas-1')),
      carpeta('carpeta-vieja-1', '_Anterior - Programa del Diploma (10-nov-2026)', 'raiz-ak-lore-01'),
      archivo('archivo-viejo-1', 'Guía vieja', 'carpeta-vieja-1'),
      archivo('oculto-punto-1', '.borrador', 'carpeta-guia-01'),
      { id: 'documento-gdoc1', name: 'Un documento de Google', mimeType: 'application/vnd.google-apps.document', parents: ['carpeta-guia-01'], version: '1' },
      archivo('fuera-de-raiz-1', 'Suelto', 'otra-carpeta-de-asvent'),
    ];
    DRIVE.contenido['config-json-01'] = JSON.stringify(CONFIG);
    DRIVE.contenido['tarjetas-fis-01'] = JSON.stringify({ formato: 1, de: 'fisica-guia', tarjetas: [{ id: 1, frente: 'a', reverso: 'b' }] });
  });

  const ver = (ruta: string, cuenta = ALUMNA, headers: Record<string, string> = {}) => a.pedir(`/app/biblioteca${ruta}`, { token: sesion(cuenta), headers });
  const archivoDe = (id: string) => DRIVE.archivos.find((f) => f.id === id)!;
  const fallos = async () => {
    // /salud recuerda un minuto lo que vio: aquí se mira lo que hay anotado.
    return Object.fromEntries((await a.sql("SELECT k, v FROM lore_estado WHERE k GLOB 'fallo:*'")).map((r) => [r.k.slice(6), JSON.parse(r.v).error]));
  };

  it('antes de leer Drive, un índice vacío; y solo para cuentas que pueden abrirla', async () => {
    const r = await a.pedir('/app/biblioteca', { token: sesion(ALUMNA) });
    expect(r.estado).toBe(200);
    expect(r.datos).toMatchObject({ formato: 2, partes: 0, nodos: [], config: null });
    expect((await a.pedir('/app/biblioteca', { token: sesion(LUIS) })).datos).toEqual({ error: 'school' });
    expect((await a.pedir('/app/biblioteca')).estado).toBe(401);
  });

  it('lee la carpeta entera, por páginas, y arma el índice por partes', async () => {
    DRIVE.sinMiniatura.add('relleno-000300');
    await a.sincronizar();
    expect(DRIVE.listados).toBe(2);
    const r = await indice();
    expect(r.datos.partes).toBe(2);
    expect(r.datos.raiz).toBe('raiz-ak-lore-01');
    expect(r.datos.config).toEqual(CONFIG);
    const ids = new Set(r.nodos.map((n) => n.i));
    expect(ids.size).toBe(r.nodos.length);
    for (const id of ['carpeta-bib-01', 'config-json-01', 'tarjetas-fis-01', 'atajo-guia-0001', 'guia-fisica-001', 'examen-fis-0001', 'relleno-000509']) expect(ids).toContain(id);
    for (const id of ['raiz-ak-lore-01', 'carpeta-vieja-1', 'archivo-viejo-1', 'oculto-punto-1', 'documento-gdoc1', 'fuera-de-raiz-1']) expect(ids).not.toContain(id);
    const guia = r.nodos.find((n) => n.i === 'guia-fisica-001')!;
    expect(guia).toMatchObject({ p: 'carpeta-guia-01', n: 'Guía de Física (primeros exámenes en 2025)', k: 'f', d: 'La guía oficial de la asignatura.', x: { clave: 'fisica-guia', tipo: 'guia' }, v: '1.640' });
    expect(r.nodos.find((n) => n.i === 'atajo-guia-0001')).toMatchObject({ k: 's', g: 'guia-fisica-001' });
    expect(r.nodos.find((n) => n.i === 'carpeta-fis-001')).toMatchObject({ k: 'd', p: 'raiz-ak-lore-01', v: null });
    expect(r.nodos.find((n) => n.i === 'relleno-000300')!.v).toBeNull();
    // De las páginas leídas no queda nada.
    expect(await a.sql("SELECT count(*) AS n FROM lore_estado WHERE k GLOB 'pagina:*'")).toEqual([{ n: 0 }]);
    // Sin cambios, la app no vuelve a bajar el índice (y renueva su pase).
    const igual = await ver(`?si=${encodeURIComponent(r.datos.actualizado)}`);
    expect(igual.datos).toEqual({ formato: 2, actualizado: r.datos.actualizado, igual: true, pase: expect.stringMatching(/^[\w-]{48}$/), hasta: expect.any(Number) });
  });

  it('las portadas pasan de Drive a la app sin guardarse, también si su enlace ya caducó', async () => {
    const pedir = (id: string) => ver(`/vista/${id}?v=1.640`);
    DRIVE.fichas = [];
    const una = await pedir('guia-fisica-001');
    expect([una.estado, una.r.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    expect(una.r.headers.get('cache-control')).toContain('immutable');
    expect(DRIVE.fichas).toEqual([]);
    expect(await a.sql('SELECT count(*) AS n FROM lore_vistas WHERE version IS NOT NULL')).toEqual([{ n: 0 }]);
    // Los enlaces de las lecturas de antes caducan: se pide uno nuevo en el momento, y la siguiente lectura los renueva todos.
    DRIVE.enlaces = ++DRIVE.listados;
    expect((await pedir('guia-fisica-001')).estado).toBe(200);
    expect(DRIVE.fichas).toEqual(['guia-fisica-001']);
    await a.sql("UPDATE lore_estado SET v = '0' WHERE k = 'releida'");
    await a.sincronizar();
    expect((await pedir('examen-fis-0001')).estado).toBe(200);
    expect(DRIVE.fichas).toEqual(['guia-fisica-001']);
    // Las que no hay, y las de lo apartado, no.
    expect((await pedir('relleno-000300')).estado).toBe(404);
    expect((await pedir('archivo-viejo-1')).estado).toBe(404);
    expect((await pedir('no-existe-nunca')).estado).toBe(404);
  });

  it('mover, renombrar o borrar en Drive basta', async () => {
    const guia = archivoDe('guia-fisica-001');
    guia.parents = ['carpeta-exam-01'];
    guia.name = 'Guía de Física (nueva)';
    guia.version = '2';
    archivoDe('relleno-000001').trashed = true;
    await a.sincronizar();
    const r = await indice();
    expect(r.nodos.find((n) => n.i === 'guia-fisica-001')).toMatchObject({ p: 'carpeta-exam-01', n: 'Guía de Física (nueva)', v: '2.640' });
    expect(r.nodos.find((n) => n.i === 'relleno-000001')).toBeUndefined();
  });

  it('si Drive no responde o contesta a medias, no se quita nada, y se avisa', async () => {
    const antes = (await indice()).nodos.length;
    const cambia = () => (archivoDe('examen-fis-0001').modifiedTime = new Date().toISOString() + Math.random());
    DRIVE.caido = true;
    await a.sincronizar();
    DRIVE.caido = false;
    expect(await fallos()).toMatchObject({ biblioteca: 'drive 500' });
    // Contesta bien, pero sin archivos: el lector perdió el permiso, o es un tropiezo de Google.
    DRIVE.lista = () => [];
    cambia();
    for (let i = 0; i < 3; i++) await a.sincronizar();
    expect(await fallos()).toMatchObject({ biblioteca: 'no se ve la carpeta raíz' });
    expect((await indice()).nodos.length).toBe(antes);
    // Se ve la raíz, pero la lista viene cortada: los que faltan siguen en Drive.
    DRIVE.lista = (todos) => todos.slice(0, 200);
    cambia();
    await a.sincronizar();
    expect((await fallos()).biblioteca).toMatch(/^lista incompleta/);
    expect((await indice()).nodos.length).toBe(antes);
    // Al volver, todo sigue ahí y el aviso se retira solo.
    DRIVE.lista = null;
    cambia();
    await a.sincronizar();
    expect(await fallos()).toEqual({});
    expect((await indice()).nodos.length).toBe(antes);
  });

  it('una limpieza grande de verdad sí se hace, a la primera', async () => {
    const antes = (await indice()).nodos.length;
    const fuera = DRIVE.archivos.filter((f) => /^relleno-0002/.test(String(f.id)) || /^relleno-0003/.test(String(f.id)));
    for (const f of fuera) f.trashed = true;
    await a.sincronizar();
    expect((await indice()).nodos.length).toBe(antes - fuera.length);
    for (const f of fuera) delete f.trashed;
    await a.sincronizar();
    expect((await indice()).nodos.length).toBe(antes);
  });

  it('la raíz es siempre la misma carpeta: ni renombrarla la vacía ni otra con su nombre la sustituye', async () => {
    const antes = (await indice()).nodos.length;
    archivoDe('raiz-ak-lore-01').name = 'AK Lore 2027';
    archivoDe('raiz-ak-lore-01').version = '5';
    DRIVE.archivos.push(carpeta('aaa-intrusa-001', 'AK Lore', 'unidad-de-otro'), archivo('aaa-intruso-002', 'Un archivo ajeno', 'aaa-intrusa-001'));
    await a.sincronizar();
    const r = await indice();
    expect([r.datos.raiz, r.nodos.length]).toEqual(['raiz-ak-lore-01', antes]);
    expect((await ver('/archivo/aaa-intruso-002')).estado).toBe(404);
    DRIVE.archivos.splice(-2);
    await a.sincronizar();
  });

  it('con el pase del índice, una petición por archivo y sin preguntarle nada a nadie', async () => {
    const { pase, hasta } = (await ver('')).datos as { pase: string; hasta: number };
    expect(hasta).toBeGreaterThan(Date.now() + 5 * 3_600_000);
    // Cabe en `accept`, que el navegador manda sin pedir permiso antes (hasta 128 letras y sin signos raros).
    const accept = `*/*;pase=${pase}`;
    expect(accept.length).toBeLessThan(128);
    expect(accept).not.toMatch(/["():<>?@[\\\]{}]/);
    const con = (ruta: string, a_ = accept) => a.pedir(`/app${ruta}`, { headers: { accept: a_ } });
    const preguntas = { ...PREGUNTAS };
    expect((await con('/biblioteca/archivo/guia-fisica-001')).texto).toBe(pdfDe('guia-fisica-001'));
    expect((await con('/biblioteca/vista/guia-fisica-001')).estado).toBe(200);
    expect((await con('/biblioteca/tarjetas/fisica-guia')).datos.de).toBe('fisica-guia');
    expect(PREGUNTAS).toEqual(preguntas);
    // Solo sirve para eso, y no se falsifica.
    for (const ruta of ['/biblioteca', '/pair', '/status', '/lore', '/horario']) expect((await con(ruta)).estado, ruta).toBe(401);
    const otro = Buffer.from(pase, 'base64url');
    otro[0]! ^= 1;
    expect((await con('/biblioteca/archivo/guia-fisica-001', `*/*;pase=${otro.toString('base64url')}`)).estado).toBe(401);
    await a.sql('DELETE FROM lore_descargas WHERE owner=?', ALUMNA);
    await a.sql('DELETE FROM lore_abiertos WHERE owner=?', ALUMNA);
  });

  it('pasa el archivo de la carpeta, entero o por tramos, y lo cuenta', async () => {
    const limpiar = async () => {
      await new Promise((r) => setTimeout(r, 60));
      await a.sql('DELETE FROM lore_descargas WHERE owner=?', ALUMNA);
      await a.sql('DELETE FROM lore_abiertos WHERE owner=?', ALUMNA);
    };
    const cuenta = () => a.sql('SELECT n, bytes FROM lore_descargas WHERE owner=? AND day=?', ALUMNA, hoy());
    const lleva = (n: number, bytes: number) => expect.poll(cuenta).toEqual([{ n, bytes }]);
    await limpiar();
    const tam = pdfDe('guia-fisica-001').length;
    const r = await ver('/archivo/guia-fisica-001');
    expect(r.estado).toBe(200);
    expect(r.texto).toBe(pdfDe('guia-fisica-001'));
    expect(r.r.headers.get('content-disposition')).toContain(encodeURIComponent('Guía de Física (nueva)'));
    expect(r.r.headers.get('accept-ranges')).toBe('bytes');
    await lleva(1, tam);
    const t = await ver('/archivo/guia-fisica-001', ALUMNA, { range: 'bytes=5-9' });
    expect(t.estado).toBe(206);
    expect(t.texto).toBe(pdfDe('guia-fisica-001').slice(5, 10));
    expect(t.r.headers.get('content-range')).toBe(`bytes 5-9/${tam}`);
    // Un tramo pequeño de un archivo ya abierto no escribe en la base (se anota por muestreo: 5 bytes, casi nunca)…
    await new Promise((r) => setTimeout(r, 60));
    await lleva(1, tam);
    // …volver a bajarlo entero el mismo día suma sus bytes, pero es el mismo archivo…
    expect((await ver('/archivo/guia-fisica-001')).estado).toBe(200);
    await lleva(1, 2 * tam);
    // …y un tramo de un archivo SIN abrir lo abre, aunque no empiece por el principio: no hay forma de no contarlo.
    expect((await ver('/archivo/examen-fis-0001', ALUMNA, { range: 'bytes=5-9' })).estado).toBe(206);
    await lleva(2, 2 * tam + 5);
    expect((await ver('/archivo/examen-fis-0001', ALUMNA, { range: 'bytes=10-14' })).estado).toBe(206);
    await new Promise((r) => setTimeout(r, 60));
    await lleva(2, 2 * tam + 5);
    // Qué abrió no se puede leer en la base: solo hay huellas, distintas para cada cuenta y cada día.
    const huellas = (await a.sql('SELECT id FROM lore_abiertos WHERE owner=?', ALUMNA)).map((x) => x.id as string);
    expect(huellas).toHaveLength(2);
    for (const h of huellas) expect(h).toMatch(/^[\w-]{27}$/);
    expect(JSON.stringify(huellas)).not.toMatch(/fis/);
    expect((await ver('/archivo/guia-fisica-001', ALUMNA, { range: `bytes=${tam + 5}-` })).estado).toBe(416);
    // Con el tope del día pasado, ni abrir otro ni seguir hojeando; y lo rechazado no queda abierto ni anotado.
    await limpiar();
    await a.sql('INSERT INTO lore_descargas(owner, day, n) VALUES(?, ?, 2001)', ALUMNA, hoy());
    const lleno = await ver('/archivo/guia-fisica-001');
    expect([lleno.estado, lleno.datos]).toEqual([429, { error: 'quota', files: 2000, vuelve: Math.floor(Date.now() / 86_400_000 + 1) * 86_400_000 }]);
    expect((await ver('/archivo/examen-fis-0001', ALUMNA, { range: 'bytes=5-9' })).estado).toBe(429);
    await limpiar();
    // Lo que Drive no llega a dar tampoco se cuenta.
    DRIVE.caido = true;
    expect((await ver('/archivo/guia-fisica-001')).datos).toEqual({ error: 'drive' });
    DRIVE.caido = false;
    await new Promise((r) => setTimeout(r, 60));
    expect(await cuenta()).toEqual([]);
  });

  it('los bytes de los tramos pequeños se anotan por muestreo y, en promedio, son los mismos', () => {
    // Exacto si abre el archivo, si se pide entero o si el tramo es grande.
    expect(bytesACobrar(262_144, true, 0.99)).toBe(262_144);
    expect(bytesACobrar(UNIDAD_DE_TRAMOS, false, 0.99)).toBe(UNIDAD_DE_TRAMOS);
    expect(bytesACobrar(9_000_000, false, 0.99)).toBe(9_000_000);
    // Un tramo de 256 KB: una vez de cada 16 se anota una unidad entera (4 MB); las demás, nada.
    expect(bytesACobrar(262_144, false, 0.99)).toBe(0);
    expect(bytesACobrar(262_144, false, 0)).toBe(UNIDAD_DE_TRAMOS);
    for (const tramo of [1_000, 65_536, 262_144, 1_048_576, 3_000_000]) {
      // Suficientes muestras para que el tramo más pequeño también acierte muchas veces.
      const veces = 400_000;
      let total = 0;
      for (let i = 0; i < veces; i++) total += bytesACobrar(tramo, false, (i + 0.5) / veces);
      expect(Math.abs(total / veces - tramo) / tramo, String(tramo)).toBeLessThan(0.01);
    }
  });

  it('un paquete se anota por muestreo, sin una escritura por archivo, y tiene sus dos topes', async () => {
    const limpiar = async () => {
      await a.sql('DELETE FROM lore_descargas WHERE owner=?', ALUMNA);
      await a.sql('DELETE FROM lore_abiertos WHERE owner=?', ALUMNA);
      await a.sql("DELETE FROM lore_estado WHERE k LIKE 'lote:%'");
    };
    await limpiar();
    // Una de cada 16 veces como poco, más cuanto más pesa el archivo, y siempre desde 64 MiB.
    expect(probabilidadDeLote(1_000)).toBe(1 / 16);
    expect(probabilidadDeLote(32 * 1_048_576)).toBe(0.5);
    expect(probabilidadDeLote(200_000_000)).toBe(1);
    const lote = '/archivo/guia-fisica-001?lote=1';
    const tam = pdfDe('guia-fisica-001').length;
    for (let i = 0; i < 160; i++) expect((await ver(lote)).estado).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    // 160 archivos: unas 10 anotaciones de 16 archivos cada una (ninguna, una vez de cada 30 000), nunca 160.
    const [cuenta] = (await a.sql('SELECT n, bytes FROM lore_descargas WHERE owner=? AND day=?', ALUMNA, hoy())) as { n: number; bytes: number }[];
    expect(cuenta!.n % 16).toBe(0);
    expect(cuenta!.n).toBeGreaterThanOrEqual(16);
    expect(cuenta!.n).toBeLessThanOrEqual(16 * 45);
    expect(cuenta!.bytes).toBe(cuenta!.n * tam);
    // Lo mismo queda en la cuenta del día de todas las cuentas; y un archivo de paquete no se apunta como abierto.
    expect((await a.sql('SELECT v FROM lore_estado WHERE k=?', `lote:${hoy()}`)).map((x) => Number(x.v))).toEqual([cuenta!.n]);
    expect(await a.sql('SELECT id FROM lore_abiertos WHERE owner=?', ALUMNA)).toEqual([]);
    // El tope de la cuenta…
    await a.sql('UPDATE lore_descargas SET n = 2001 WHERE owner=?', ALUMNA);
    expect((await ver(lote)).datos).toMatchObject({ error: 'quota', files: 2000 });
    // …también el de bytes: un archivo de 70 MB que se pasaría ya no sale.
    await a.sql('UPDATE lore_descargas SET n = 0, bytes = 4999999999 WHERE owner=?', ALUMNA);
    await a.sql("UPDATE lore_nodos SET tamano = 70000000 WHERE id='guia-fisica-001'");
    expect((await ver(lote)).estado).toBe(429);
    expect(await a.sql('SELECT n, bytes FROM lore_descargas WHERE owner=?', ALUMNA)).toEqual([{ n: 0, bytes: 4999999999 }]);
    await a.sql("UPDATE lore_nodos SET tamano = ? WHERE id='guia-fisica-001'", tam);
    // …y el del día de todas: corta los paquetes, no las descargas sueltas ni hojear un archivo.
    await a.sql('UPDATE lore_descargas SET n = 0, bytes = 0 WHERE owner=?', ALUMNA);
    await a.sql("INSERT OR REPLACE INTO lore_estado (k, v) VALUES (?, '20001')", `lote:${hoy()}`);
    const lleno = await ver(lote);
    expect([lleno.estado, lleno.datos]).toEqual([429, { error: 'lleno', vuelve: expect.any(Number) }]);
    expect((await ver('/archivo/guia-fisica-001')).estado).toBe(200);
    expect((await ver(lote, ALUMNA, { range: 'bytes=0-4' })).estado).toBe(206);
    // La limpieza diaria olvida la cuenta de paquetes de los días pasados.
    await a.sql("INSERT INTO lore_estado (k, v) VALUES ('lote:2026-01-01', '5')");
    await a.cron();
    expect(await a.sql("SELECT k FROM lore_estado WHERE k LIKE 'lote:%'")).toEqual([{ k: `lote:${hoy()}` }]);
    await limpiar();
  });

  it('la limpieza diaria olvida los archivos abiertos de días pasados', async () => {
    await a.sql("INSERT INTO lore_abiertos (owner, day, id) VALUES (?, '2026-01-01', 'viejo'), (?, ?, 'de-hoy')", ALUMNA, ALUMNA, hoy());
    await a.cron();
    expect(await a.sql("SELECT id FROM lore_abiertos WHERE owner=? AND id IN ('viejo', 'de-hoy')", ALUMNA)).toEqual([{ id: 'de-hoy' }]);
    await a.sql('DELETE FROM lore_abiertos WHERE owner=?', ALUMNA);
  });

  it('nada fuera de la raíz, apartado, carpeta o de Google', async () => {
    await a.sql('DELETE FROM lore_descargas WHERE owner=?', ALUMNA);
    for (const id of ['archivo-viejo-1', 'fuera-de-raiz-1', 'oculto-punto-1', 'carpeta-fis-001', 'documento-gdoc1', 'no-existe-nunca', '..%2Fx', 'relleno-000001']) {
      expect((await a.pedir(`/app/biblioteca/archivo/${id}`, { token: sesion(ALUMNA) })).estado, id).toBe(404);
    }
    expect(await a.sql('SELECT n FROM lore_descargas WHERE owner=?', ALUMNA)).toEqual([]);
    expect(await a.sql('SELECT id FROM lore_abiertos WHERE owner=?', ALUMNA)).toEqual([]);
    expect((await a.pedir('/app/biblioteca/archivo/guia-fisica-001', { token: sesion(LUIS) })).estado).toBe(403);
  });

  it('tarjetas, sin gastar el tope', async () => {
    const t = await ver('/tarjetas/fisica-guia');
    expect(t.estado).toBe(200);
    expect(t.datos).toMatchObject({ formato: 1, de: 'fisica-guia' });
    expect((await ver('/tarjetas/no-hay')).estado).toBe(404);
    expect((await ver('/tarjetas/..%2Fx')).estado).toBe(404);
    expect((await ver('/tarjetas/fisica-guia', LUIS)).estado).toBe(403);
    expect(await a.sql('SELECT n FROM lore_descargas WHERE owner=?', ALUMNA)).toEqual([]);
  });

  it('una configuración rota no reemplaza a la buena', async () => {
    DRIVE.contenido['config-json-01'] = '{ esto no es JSON';
    DRIVE.archivos.find((f) => f.id === 'config-json-01')!.version = '2';
    await a.sincronizar();
    expect((await a.pedir('/app/biblioteca', { token: sesion(ALUMNA) })).datos.config).toEqual(CONFIG);
  });

  // ---- Blindaje del 13-nov-2026: el cupo diario de la base (plan gratis) no puede dejar la Biblioteca sin descargas.
  const gasto = async () => JSON.parse(((await a.sql("SELECT v FROM lore_estado WHERE k = 'gasto'"))[0]?.v as string) ?? '{"w":0,"r":0}') as { d: string; w: number; r: number };

  it('si la base no responde, los archivos y las portadas siguen saliendo', async () => {
    const { pase } = (await ver('')).datos as { pase: string };
    const con = (ruta: string, extra: Record<string, string> = {}) => a.pedir(`/app/biblioteca${ruta}`, { headers: { accept: `*/*;pase=${pase}`, ...extra } });
    const tablas = ['lore_descargas', 'lore_abiertos', 'lore_nodos', 'lore_estado', 'lore_accesos'];
    for (const t of tablas) await a.sql(`ALTER TABLE ${t} RENAME TO ${t}_fuera`);
    try {
      expect((await con('/archivo/guia-fisica-001')).texto).toBe(pdfDe('guia-fisica-001'));
      const tramo = await con('/archivo/guia-fisica-001', { range: 'bytes=5-9' });
      expect([tramo.estado, tramo.texto]).toEqual([206, pdfDe('guia-fisica-001').slice(5, 10)]);
      expect((await con('/vista/guia-fisica-001')).estado).toBe(200);
      expect((await con('/archivo/no-existe-nunca')).estado).toBe(404);
      // Lo apartado sigue apartado, y lo de `_Biblioteca` solo enseña su portada.
      for (const id of ['archivo-viejo-1', 'oculto-punto-1', 'tarjetas-fis-01', 'carpeta-fis-001']) expect((await con(`/archivo/${id}`)).estado, id).toBe(404);
      expect((await con('/vista/archivo-viejo-1')).estado).toBe(404);
      // Lo mismo con la sesión, sin pase (las apps que no lo conocen).
      expect((await ver('/archivo/guia-fisica-001')).estado).toBe(200);
      // El índice sí la necesita: lo dice, y la app enseña su copia.
      expect((await ver('')).estado).toBe(500);
    } finally {
      for (const t of tablas) await a.sql(`ALTER TABLE ${t}_fuera RENAME TO ${t}`);
    }
  });

  it('un cupo agotado se dice con su hora de vuelta', async () => {
    for (const e of ['D1_ERROR: Your account has exceeded D1\'s free tier daily row read limit', 'Error: Exceeded allowed rows written in Durable Objects free tier.', 'D1_ERROR: daily row write limit exceeded']) {
      const r = fallo(new Error(e));
      expect([r.status, await r.json()]).toEqual([503, { error: 'cupo', vuelve: Math.floor(Date.now() / 86_400_000 + 1) * 86_400_000 }]);
      expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    }
    expect(fallo(new Error('D1_ERROR: no such table: x')).status).toBe(500);
  });

  it('sin cambios en Drive no se lee la carpeta ni se escribe nada', async () => {
    for (let i = 0; i < 3; i++) await a.sincronizar();
    const antes = { listados: DRIVE.listados, preguntas: DRIVE.preguntas, gasto: await gasto(), indice: (await a.pedir('/app/biblioteca', { token: sesion(ALUMNA) })).datos.actualizado };
    for (let i = 0; i < 6; i++) await a.sincronizar();
    expect(DRIVE.listados).toBe(antes.listados);
    expect(DRIVE.preguntas).toBe(antes.preguntas + 6);
    expect(await gasto()).toEqual(antes.gasto);
    expect((await a.pedir('/app/biblioteca', { token: sesion(ALUMNA) })).datos.actualizado).toBe(antes.indice);
  });

  it('se relee igual cada tres horas, y cuando el registro de cambios no responde', async () => {
    const paginas = DRIVE.listados;
    await a.sql("UPDATE lore_estado SET v = ? WHERE k = 'releida'", String(Date.now() - 4 * 3_600_000));
    await a.sincronizar();
    expect(DRIVE.listados).toBe(paginas + 2);
    await a.sincronizar();
    expect(DRIVE.listados).toBe(paginas + 2);
    DRIVE.sinRegistro = true;
    await a.sincronizar();
    DRIVE.sinRegistro = false;
    expect(DRIVE.listados).toBe(paginas + 4);
  });

  it('releer sin novedades escribe unas decenas de filas, aunque los enlaces de todas las portadas cambien', async () => {
    const antes = await gasto();
    await a.sql("UPDATE lore_estado SET v = '0' WHERE k = 'releida'");
    await a.sincronizar();
    const una = await gasto();
    expect(una.w - antes.w).toBeGreaterThan(5);
    expect(una.w - antes.w).toBeLessThan(150);
  });

  it('con su cupo del día gastado, la lectura espera al día siguiente', async () => {
    const guia = DRIVE.archivos.find((f) => f.id === 'guia-fisica-001')!;
    const nombre = guia.name;
    await a.sql("INSERT OR REPLACE INTO lore_estado (k, v) VALUES ('gasto', ?)", JSON.stringify({ d: hoy(), w: 20_000, r: 0 }));
    guia.name = 'Guía de Física (con el cupo gastado)';
    guia.version = '7';
    const paginas = DRIVE.listados;
    await a.sincronizar();
    expect(DRIVE.listados).toBe(paginas);
    expect((await indice()).nodos.find((n) => n.i === 'guia-fisica-001')!.n).toBe(nombre);
    // Lo mismo con las lecturas.
    await a.sql("UPDATE lore_estado SET v = ? WHERE k = 'gasto'", JSON.stringify({ d: hoy(), w: 0, r: 1_500_000 }));
    await a.sincronizar();
    expect(DRIVE.listados).toBe(paginas);
    // Otro día (UTC), la cuenta empieza de cero y la lectura sigue sola.
    await a.sql("UPDATE lore_estado SET v = ? WHERE k = 'gasto'", JSON.stringify({ d: '2026-01-01', w: 99_999, r: 9_999_999 }));
    await a.sincronizar();
    expect((await indice()).nodos.find((n) => n.i === 'guia-fisica-001')!.n).toBe('Guía de Física (con el cupo gastado)');
    expect((await gasto()).d).toBe(hoy());
    guia.name = nombre;
    guia.version = '8';
    await a.sincronizar();
    await a.sincronizar();
  });

  it('la cuenta de servicio firma su JWT con RS256', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const jwt = await firmarJwt({ client_email: 'lector@proyecto.iam.gserviceaccount.com', private_key: pem }, 1_800_000_000_000);
    const [cab, cuerpo, firma] = jwt.split('.');
    const leer = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString());
    expect(leer(cab!)).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(leer(cuerpo!)).toEqual({
      iss: 'lector@proyecto.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/drive.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    expect(createVerify('RSA-SHA256').update(`${cab}.${cuerpo}`).verify(publicKey, Buffer.from(firma!, 'base64url'))).toBe(true);
  });
});
