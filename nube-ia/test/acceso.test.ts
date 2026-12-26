// La Biblioteca de las apps 1.9.2 a 1.9.6, y cómo se activa con el correo del colegio.
import { describe, expect, it } from 'vitest';
import { a, ALUMNA, COLEGIO, conCorreo, cuenta, ENVIADOS, hoy, LUIS, pdfDe, sesion, SIN_COMPROBAR, usarArnes } from './ayuda';
import { hastaCuando } from '../src/lore-acceso';

usarArnes();

describe('Dejar la Biblioteca', () => {
  it('retirar el permiso la borra al mes; si otro equipo la sigue usando, no', async () => {
    const [deja, sigue] = [cuenta(), cuenta()];
    for (const yo of [deja, sigue]) await a.sql('INSERT INTO lore_accesos (owner, correo, since, expires) VALUES (?, ?, ?, ?)', yo, 'huella-' + yo, Date.now(), Date.now() + 200 * 86_400_000);
    for (const yo of [deja, sigue]) expect((await a.pedir('/app/lore/retirar', { token: sesion(yo), json: {} })).estado).toBe(200);
    expect((await a.pedir('/app/lore/acceso', { token: sesion(sigue) })).datos.active).toBe(true);
    const quedan = async () => ((await a.sql('SELECT owner FROM lore_accesos WHERE owner IN (?, ?)', deja, sigue)) as { owner: string }[]).map((f) => f.owner);
    const hace = (dias: number) => a.sql('UPDATE lore_accesos SET retirada = ? WHERE owner IN (?, ?) AND retirada IS NOT NULL', Date.now() - dias * 86_400_000, deja, sigue);
    await hace(29);
    await a.cron();
    expect((await quedan()).length).toBe(2);
    await hace(31);
    await a.cron();
    expect(await quedan()).toEqual([sigue]);
  });
});

describe('Cuánto dura una activación', () => {
  const dia = (texto: string) => new Date(hastaCuando(Date.parse(`${texto}T12:00:00-05:00`))).toISOString().slice(0, 10);
  it('un año, y nunca acaba en plena convocatoria', () => {
    expect([dia('2026-03-02'), dia('2026-10-13'), dia('2026-12-05')]).toEqual(['2027-03-02', '2027-10-13', '2027-12-05']);
    expect([dia('2026-10-16'), dia('2026-11-10'), dia('2026-11-30')]).toEqual(['2027-12-01', '2027-12-01', '2027-12-01']);
  });
});

describe('AK Lore: la Biblioteca', () => {
  const fila = (id: string, drive: string, extra: Partial<Record<string, unknown>> = {}) =>
    a.sql(
      'INSERT OR REPLACE INTO lore (id, drive_id, title, subject, section, kind, component, lang, year, size, pages, summary, format, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      drive,
      extra.title ?? `Guía ${id}`,
      extra.subject ?? 'Historia',
      'Asignaturas NS',
      'Guía',
      'General',
      'es',
      2025,
      1000,
      12,
      'Resumen.',
      'pdf',
      '2026-11-09T00:00:00.000Z',
    );
  it('solo para cuentas del colegio con el correo comprobado', async () => {
    await fila('guia-historia', 'drive-1');
    expect((await a.pedir('/app/lore')).estado).toBe(401);
    expect((await a.pedir('/app/lore', { token: sesion(LUIS) })).datos).toEqual({ error: 'school' });
    expect((await a.pedir('/app/lore', { token: sesion(SIN_COMPROBAR) })).estado).toBe(403);
    expect((await a.pedir('/app/lore/archivo/guia-historia', { token: sesion(LUIS) })).estado).toBe(403);
    const r = await a.pedir('/app/lore', { token: sesion(ALUMNA) });
    expect(r.estado).toBe(200);
    expect(r.datos.format).toBe(1);
    const guia = r.datos.guides.find((g: { id: string }) => g.id === 'guia-historia');
    expect(guia).toMatchObject({ title: 'Guía guia-historia', subject: 'Historia', section: 'Asignaturas NS', kind: 'Guía', size: 1000, format: 'pdf' });
    expect(guia.drive_id).toBeUndefined();
  });

  it('pasa el archivo de Drive sin guardarlo y lo cuenta', async () => {
    await fila('guia-fisica', 'drive-2', { title: 'Guía de Física' });
    await a.sql('DELETE FROM lore_descargas WHERE owner=?', ALUMNA);
    const r = await a.pedir('/app/lore/archivo/guia-fisica', { token: sesion(ALUMNA) });
    expect(r.estado).toBe(200);
    expect(r.texto).toBe(pdfDe('drive-2'));
    expect(r.r.headers.get('content-type')).toBe('application/pdf');
    expect(r.r.headers.get('content-disposition')).toContain(encodeURIComponent('Guía de Física.pdf'));
    await expect.poll(() => a.sql('SELECT n, bytes FROM lore_descargas WHERE owner=? AND day=?', ALUMNA, hoy())).toEqual([{ n: 1, bytes: 1000 }]);
  });

  it('si la base no deja anotar la descarga, el archivo se sirve igual', async () => {
    await a.sql('ALTER TABLE lore_descargas RENAME TO lore_descargas_fuera');
    try {
      const r = await a.pedir('/app/lore/archivo/guia-fisica', { token: sesion(ALUMNA) });
      expect(r.estado).toBe(200);
      expect(r.texto).toBe(pdfDe('drive-2'));
    } finally {
      await a.sql('ALTER TABLE lore_descargas_fuera RENAME TO lore_descargas');
    }
  });

  it('un archivo que falta o un tope agotado no cuentan', async () => {
    await fila('guia-perdida', 'falta');
    await a.sql('DELETE FROM lore_descargas WHERE owner=?', ALUMNA);
    expect((await a.pedir('/app/lore/archivo/guia-perdida', { token: sesion(ALUMNA) })).estado).toBe(404);
    expect((await a.pedir('/app/lore/archivo/no-existe', { token: sesion(ALUMNA) })).estado).toBe(404);
    expect((await a.pedir('/app/lore/archivo/..%2Fx', { token: sesion(ALUMNA) })).estado).toBe(404);
    await new Promise((r) => setTimeout(r, 60));
    expect(await a.sql('SELECT n FROM lore_descargas WHERE owner=?', ALUMNA)).toEqual([]);
    await a.sql('INSERT INTO lore_descargas(owner, day, n) VALUES(?, ?, 2000)', ALUMNA, hoy());
    await a.sql('DELETE FROM lore_abiertos WHERE owner=?', ALUMNA);
    const r = await a.pedir('/app/lore/archivo/guia-historia', { token: sesion(ALUMNA) });
    expect(r.estado).toBe(429);
    expect(r.datos).toEqual({ error: 'quota', files: 2000 });
    expect(await a.sql('SELECT n FROM lore_descargas WHERE owner=?', ALUMNA)).toEqual([{ n: 2000 }]);
  });

  it('los destacados traen su vista previa, que no gasta el tope de descargas', async () => {
    await fila('guia-con-vista', 'drive-9');
    await a.sql("INSERT OR REPLACE INTO lore_vistas(id, mime, datos) VALUES('guia-con-vista', 'image/jpeg', X'FFD8FFE000104A464946')");
    await a.sql('DELETE FROM lore_descargas WHERE owner=?', ALUMNA);
    const indice = (await a.pedir('/app/lore', { token: sesion(ALUMNA) })).datos.guides as { id: string; preview?: boolean }[];
    expect(indice.find((g) => g.id === 'guia-con-vista')?.preview).toBe(true);
    expect(indice.find((g) => g.id === 'guia-historia')?.preview).toBeUndefined();
    const r = await a.pedir('/app/lore/vista/guia-con-vista', { token: sesion(ALUMNA) });
    expect(r.estado).toBe(200);
    expect(r.r.headers.get('content-type')).toBe('image/jpeg');
    expect(r.r.headers.get('cache-control')).toContain('private');
    expect(r.texto.length).toBeGreaterThan(4);
    expect(await a.sql('SELECT n FROM lore_descargas WHERE owner=?', ALUMNA)).toEqual([]);
    expect((await a.pedir('/app/lore/vista/guia-historia', { token: sesion(ALUMNA) })).estado).toBe(404);
    expect((await a.pedir('/app/lore/vista/..%2Fx', { token: sesion(ALUMNA) })).estado).toBe(404);
    expect((await a.pedir('/app/lore/vista/guia-con-vista', { token: sesion(LUIS) })).estado).toBe(403);
    expect((await a.pedir('/app/lore/vista/guia-con-vista')).estado).toBe(401);
  });

  it('la limpieza diaria olvida las descargas de días pasados', async () => {
    await a.sql("INSERT INTO lore_descargas(owner, day, n, bytes) VALUES('alguien', '2020-01-01', 3, 10)");
    await a.cron();
    expect(await a.sql("SELECT * FROM lore_descargas WHERE owner='alguien'")).toEqual([]);
  });

  describe('activarla con el correo del colegio', () => {
    const otra = () => conCorreo(cuenta(), `persona-${Math.random().toString(36).slice(2, 8)}@gmail.prueba`);
    const ultimo = (to: string) => [...ENVIADOS].reverse().find((carta) => carta.to === to)!;
    const pedirCodigo = (yo: string, email: string) => a.pedir('/app/lore/codigo', { token: sesion(yo), json: { email } });
    const activar = (yo: string, code: unknown) => a.pedir('/app/lore/activar', { token: sesion(yo), json: { code } });

    it('con el código que llega al correo institucional, la cuenta abre la Biblioteca entre con el correo que entre', async () => {
      const yo = otra();
      const correo = `alumno-uno@${COLEGIO}`;
      expect((await a.pedir('/app/lore/acceso', { token: sesion(yo) })).datos).toEqual({ active: false });
      expect((await a.pedir('/app/lore', { token: sesion(yo) })).estado).toBe(403);
      // Solo correos del colegio (cuenta el dominio tras la última arroba).
      // (Con «+» sería el mismo buzón con otra huella: tampoco.)
      for (const malo of ['alguien@gmail.prueba', `x@${COLEGIO}@otro.prueba`, `sin-arroba.${COLEGIO}`, `alumno-uno+2@${COLEGIO}`, '', 7]) {
        expect((await a.pedir('/app/lore/codigo', { token: sesion(yo), json: { email: malo } })).datos).toEqual({ error: 'email' });
      }
      const pedido = await pedirCodigo(yo, `  Alumno-Uno@${COLEGIO.toUpperCase()} `);
      expect(pedido.datos).toEqual({ ok: true, minutes: 10 });
      const carta = ultimo(correo);
      expect(carta.code).toMatch(/^\d{6}$/);
      expect(carta.minutes).toBe(10);
      // Ni el correo ni el código quedan legibles en la base.
      const guardado = JSON.stringify(await a.sql('SELECT * FROM lore_codigos WHERE owner=?', yo));
      expect(guardado).not.toContain(carta.code);
      expect(guardado).not.toContain('alumno-uno');
      const errado = carta.code === '000000' ? '000001' : '000000';
      expect((await activar(yo, errado)).datos).toEqual({ error: 'code', left: 4 });
      const hecho = await activar(yo, ` ${carta.code.slice(0, 3)} ${carta.code.slice(3)} `);
      expect(hecho.estado).toBe(200);
      expect(hecho.datos.active).toBe(true);
      expect(hecho.datos.until).toBeGreaterThan(Date.now() + 364 * 86_400_000);
      expect((await a.pedir('/app/lore/acceso', { token: sesion(yo) })).datos).toEqual({ active: true, until: hecho.datos.until });
      expect((await a.pedir('/app/lore', { token: sesion(yo) })).estado).toBe(200);
      expect((await a.pedir('/app/lore/archivo/guia-historia', { token: sesion(yo) })).estado).toBe(200);
      expect(JSON.stringify(await a.sql('SELECT * FROM lore_accesos WHERE owner=?', yo))).not.toContain('alumno-uno');
      // El código vale una vez.
      expect((await activar(yo, carta.code)).datos).toEqual({ error: 'expired' });
      // La cuenta que entra con su correo del colegio no necesita código.
      expect((await a.pedir('/app/lore/acceso', { token: sesion(ALUMNA) })).datos).toEqual({ active: true });
    });

    it('un invitado no puede pedirla, y sin remitente lo dice', async () => {
      const invitado = cuenta();
      expect((await pedirCodigo(invitado, `alumno@${COLEGIO}`)).datos).toEqual({ error: 'account' });
      expect((await activar(invitado, '123456')).estado).toBe(403);
      expect((await pedirCodigo(SIN_COMPROBAR, `alumno@${COLEGIO}`)).estado).toBe(403);
    });

    it('cinco códigos errados lo anulan, y uno caducado no vale', async () => {
      const yo = otra();
      const correo = `alumno-dos@${COLEGIO}`;
      await pedirCodigo(yo, correo);
      const bueno = ultimo(correo).code;
      const errado = bueno === '111111' ? '222222' : '111111';
      for (let i = 0; i < 4; i++) expect((await activar(yo, errado)).datos).toEqual({ error: 'code', left: 4 - i });
      expect((await activar(yo, errado)).datos).toEqual({ error: 'attempts' });
      expect((await activar(yo, bueno)).estado).toBe(429);
      // Pedir otro lo reemplaza y devuelve los intentos.
      await pedirCodigo(yo, correo);
      const nuevo = ultimo(correo).code;
      await a.sql('UPDATE lore_codigos SET expires=? WHERE owner=?', Date.now() - 1000, yo);
      expect((await activar(yo, nuevo)).datos).toEqual({ error: 'expired' });
      expect(await a.sql('SELECT * FROM lore_codigos WHERE owner=?', yo)).toEqual([]);
    });

    it('frena los envíos por cuenta y por correo, y cada correo activa dos cuentas como mucho', async () => {
      const yo = otra();
      const correo = `alumno-tres@${COLEGIO}`;
      for (let i = 0; i < 3; i++) expect((await pedirCodigo(yo, correo)).estado).toBe(200);
      expect((await pedirCodigo(yo, correo)).datos).toEqual({ error: 'wait' });
      // Otra cuenta, mismo correo: el freno del correo también cuenta.
      const segunda = otra();
      expect((await pedirCodigo(segunda, correo)).datos).toEqual({ error: 'wait' });
      // Un envío que no sale no deja código ni gasta el freno.
      const tercera = otra();
      expect((await pedirCodigo(tercera, `rebota@${COLEGIO}`)).datos).toEqual({ error: 'mail' });
      expect(await a.sql('SELECT * FROM lore_codigos WHERE owner=?', tercera)).toEqual([]);
      expect(await a.sql('SELECT n FROM lore_envios WHERE clave=?', `o:${tercera}`)).toEqual([{ n: 0 }]);
      expect(await a.sql('SELECT n FROM lore_envios WHERE clave=?', `o:${yo}`)).toEqual([{ n: 3 }]);
      // Tope de todo Frame en el día.
      await a.sql("INSERT OR REPLACE INTO lore_envios(clave, tramo, n) VALUES('todos', ?, 90)", hoy());
      expect((await pedirCodigo(tercera, `alumno-cuatro@${COLEGIO}`)).datos).toEqual({ error: 'daily' });
      await a.sql("DELETE FROM lore_envios WHERE clave='todos'");
      // Diez pedidos a la vez con códigos errados gastan cinco intentos, no más; y el bueno ya no entra.
      const prisa = otra();
      const apurado = `alumno-seis@${COLEGIO}`;
      await pedirCodigo(prisa, apurado);
      const bueno = ultimo(apurado).code;
      const otros = Array.from({ length: 10 }, (_, i) => String((Number(bueno) + i + 1) % 1_000_000).padStart(6, '0'));
      const respuestas = await Promise.all(otros.map((codigo) => activar(prisa, codigo)));
      expect(respuestas.filter((r) => r.datos.error === 'code')).toHaveLength(4);
      expect(respuestas.filter((r) => r.datos.error === 'attempts')).toHaveLength(6);
      expect(await a.sql('SELECT intentos FROM lore_codigos WHERE owner=?', prisa)).toEqual([{ intentos: 5 }]);
      expect((await activar(prisa, bueno)).datos).toEqual({ error: 'attempts' });
      // Dos cuentas activadas con un correo: la tercera ya no puede.
      const compartido = `alumno-cinco@${COLEGIO}`;
      for (const quien of [otra(), otra()]) {
        await pedirCodigo(quien, compartido);
        expect((await activar(quien, ultimo(compartido).code)).estado).toBe(200);
      }
      expect((await pedirCodigo(otra(), compartido)).datos).toEqual({ error: 'taken' });
    });

    it('el tope de cuentas por correo aguanta dos activaciones a la vez', async () => {
      const correo = `alumno-siete@${COLEGIO}`;
      const [una, dos, tres] = [otra(), otra(), otra()];
      const codigos: string[] = [];
      for (const quien of [una, dos, tres]) {
        await pedirCodigo(quien, correo);
        codigos.push(ultimo(correo).code);
      }
      expect((await activar(una!, codigos[0])).estado).toBe(200);
      const a_la_vez = await Promise.all([activar(dos!, codigos[1]), activar(tres!, codigos[2])]);
      expect(a_la_vez.map((r) => r.estado).sort()).toEqual([200, 409]);
    });

    it('la limpieza diaria quita códigos y activaciones caducados y los envíos de días pasados', async () => {
      const viva = otra();
      await a.sql("INSERT INTO lore_codigos(owner, correo, codigo, expires) VALUES('vieja', 'c', 'k', 1)");
      await a.sql("INSERT INTO lore_accesos(owner, correo, since, expires) VALUES('vieja', 'c', 1, 2)");
      await a.sql('INSERT INTO lore_accesos(owner, correo, since, expires) VALUES(?, ?, 1, ?)', viva, 'c', Date.now() + 60_000);
      await a.sql("INSERT INTO lore_envios(clave, tramo, n) VALUES('o:vieja', '2020-01-01T10', 3)");
      await a.cron();
      expect(await a.sql("SELECT * FROM lore_codigos WHERE owner='vieja'")).toEqual([]);
      expect(await a.sql("SELECT owner FROM lore_accesos WHERE owner IN ('vieja', ?)", viva)).toEqual([{ owner: viva }]);
      expect(await a.sql("SELECT * FROM lore_envios WHERE clave='o:vieja'")).toEqual([]);
    });
  });
});
