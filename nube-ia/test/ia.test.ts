// Workers AI: el lector de horarios y la traducción de letras (apps 1.9.2 a 1.9.8).
import { describe, expect, it } from 'vitest';
import { a, cuenta, hoy, sesion, usarArnes } from './ayuda';

usarArnes();

describe('lector de horarios', () => {
  // «/9j/4AAQSkZJRg» es el comienzo de un JPEG (FF D8 FF E0 … JFIF) en base64.
  const foto = (marca = '') => ({ image: `/9j/4AAQSkZJRg${marca}${'A'.repeat(160)}`, mime: 'image/jpeg' });
  it('solo con sesión de Frame y una imagen válida', async () => {
    expect((await a.pedir('/app/horario', { json: foto() })).estado).toBe(401);
    const yo = sesion(cuenta());
    expect((await a.pedir('/app/horario', { token: yo, json: { image: 'corta', mime: 'image/jpeg' } })).datos).toEqual({ error: 'image' });
    expect((await a.pedir('/app/horario', { token: yo, json: { ...foto(), mime: 'image/gif' } })).estado).toBe(400);
    expect((await a.pedir('/app/horario', { token: yo, json: { image: `<${'A'.repeat(160)}`, mime: 'image/jpeg' } })).estado).toBe(400);
    // Base64 válido, pero no es un JPEG (ni un PNG que dice ser JPEG).
    expect((await a.pedir('/app/horario', { token: yo, json: { image: 'A'.repeat(160), mime: 'image/jpeg' } })).datos).toEqual({ error: 'image' });
    expect((await a.pedir('/app/horario', { token: yo, json: { image: `iVBORw0KGgo${'A'.repeat(160)}`, mime: 'image/jpeg' } })).estado).toBe(400);
    expect((await a.pedir('/app/horario', { token: yo, json: { image: `iVBORw0KGgo${'A'.repeat(160)}`, mime: 'image/png' } })).estado).toBe(200);
  });

  it('devuelve las clases sin los recreos y sin guardar la foto', async () => {
    const yo = cuenta();
    const r = await a.pedir('/app/horario', { token: sesion(yo), json: foto() });
    expect(r.estado).toBe(200);
    expect(r.datos.classes).toEqual([
      { day: 1, start: '08:00', end: '09:30', subject: 'Matemática', room: 'A-1' },
      { day: 2, start: '08:00', end: '09:30', subject: 'Historia', teacher: 'Prof. Ríos' },
    ]);
    expect(await a.sql('SELECT owner, day, n FROM lecturas WHERE owner=?', yo)).toEqual([{ owner: yo, day: hoy(), n: 1 }]);
  });

  it('con las asignaturas de Frame, dice a cuál corresponde cada nombre del horario', async () => {
    const gastado = async () => ((await a.sql('SELECT n FROM neuronas WHERE day=?', hoy())) as { n: number }[])[0]?.n ?? 0;
    // Sin asignaturas no hay vínculos ni se llama otra vez al modelo.
    const antes = await gastado();
    expect((await a.pedir('/app/horario', { token: sesion(cuenta()), json: foto() })).datos.links).toEqual({});
    expect((await gastado()) - antes).toBe(400);
    // «Historia» se llama igual: no pasa por el modelo. «Matemática» sí, y los índices que no existen se descartan.
    const r = await a.pedir('/app/horario', { token: sesion(cuenta()), json: { ...foto(), subjects: ['Matemáticas NS', '  historia ', 'Física', 'HISTORIA', 7, ''] } });
    expect(r.datos.classes).toHaveLength(2);
    expect(r.datos.links).toEqual({ Matemática: 'Matemáticas NS', Historia: 'historia' });
    expect((await gastado()) - antes).toBe(803);
    // Si el paso del vínculo falla, las clases vuelven igual, con lo que se llama igual.
    const sin = await a.pedir('/app/horario', { token: sesion(cuenta()), json: { ...foto(), subjects: ['Historia', 'sin-vinculo'] } });
    expect(sin.estado).toBe(200);
    expect(sin.datos.classes).toHaveLength(2);
    expect(sin.datos.links).toEqual({ Historia: 'Historia' });
    // Todas se llaman igual: tampoco se llama al modelo.
    const medio = await gastado();
    expect((await a.pedir('/app/horario', { token: sesion(cuenta()), json: { ...foto(), subjects: ['Historia', 'matematica'] } })).datos.links).toEqual({ Matemática: 'matematica', Historia: 'Historia' });
    expect((await gastado()) - medio).toBe(400);
  });

  it('cada cuenta tiene un cupo diario; solo la cuota agotada de Cloudflare no lo gasta', async () => {
    const yo = cuenta();
    // Dice a qué hora vuelve (medianoche UTC: las 19:00 en Perú, no «mañana»).
    const vuelve = Math.floor(Date.now() / 86_400_000 + 1) * 86_400_000;
    expect((await a.pedir('/app/horario', { token: sesion(yo), json: foto('Y3Vwbw') })).datos).toEqual({ error: 'daily', vuelve });
    expect(await a.sql('SELECT n FROM lecturas WHERE owner=?', yo)).toEqual([{ n: 0 }]);
    // El modelo trabajó aunque no saliera nada legible: cuenta (si no, sería gratis abusar).
    expect((await a.pedir('/app/horario', { token: sesion(yo), json: foto('bXVkbw') })).datos).toEqual({ error: 'busy' });
    expect(await a.sql('SELECT n FROM lecturas WHERE owner=?', yo)).toEqual([{ n: 1 }]);
    for (let i = 0; i < 5; i++) expect((await a.pedir('/app/horario', { token: sesion(yo), json: foto() })).estado).toBe(200);
    const pasado = await a.pedir('/app/horario', { token: sesion(yo), json: foto() });
    expect(pasado.estado).toBe(429);
    expect(pasado.datos).toEqual({ error: 'quota', limit: 6, vuelve });
    expect((await a.pedir('/app/horario', { token: sesion(cuenta()), json: foto() })).estado).toBe(200);
  });

  it('con la IA caída, ningún intento se gasta', async () => {
    const yo = cuenta();
    const gastado = async () => (await a.sql('SELECT n FROM neuronas WHERE day=?', hoy()))[0]?.n ?? 0;
    const antes = await gastado();
    for (let i = 0; i < 8; i++) expect((await a.pedir('/app/horario', { token: sesion(yo), json: foto('Y2FpZG8') })).datos).toEqual({ error: 'busy' });
    expect(await a.sql('SELECT n FROM lecturas WHERE owner=?', yo)).toEqual([{ n: 0 }]);
    expect(await gastado()).toBe(antes);
    expect((await a.pedir('/app/horario', { token: sesion(yo), json: foto() })).estado).toBe(200);
  });

  it('una clase entera a la vez no agota la IA del día', async () => {
    await a.sql('INSERT OR REPLACE INTO neuronas(day, n) VALUES(?, 0)', hoy());
    const todos = await Promise.all(Array.from({ length: 30 }, () => a.pedir('/app/horario', { token: sesion(cuenta()), json: foto('bGVudG8') })));
    expect(todos.every((r) => r.estado === 200 && r.datos.classes.length === 2)).toBe(true);
    // Unos leen con el modelo caro y el resto con el barato: nunca pasa de la reserva.
    const n = (await a.sql('SELECT n FROM neuronas WHERE day=?', hoy()))[0].n as number;
    expect(n).toBeGreaterThan(6000);
    expect(n).toBeLessThanOrEqual(8000);
    await a.sql('UPDATE neuronas SET n=0 WHERE day=?', hoy());
  });

  it('si la base no responde, el horario se lee igual (con el modelo barato) y el tope sigue', async () => {
    const yo = cuenta();
    for (const tabla of ['neuronas', 'lecturas']) await a.sql(`ALTER TABLE ${tabla} RENAME TO ${tabla}_fuera`);
    try {
      for (let i = 0; i < 6; i++) expect((await a.pedir('/app/horario', { token: sesion(yo), json: foto() })).datos.classes).toHaveLength(2);
      expect((await a.pedir('/app/horario', { token: sesion(yo), json: foto() })).datos.error).toBe('quota');
    } finally {
      for (const tabla of ['neuronas', 'lecturas']) await a.sql(`ALTER TABLE ${tabla}_fuera RENAME TO ${tabla}`);
    }
  });

  it('lee con Qwen; si Qwen falla o el gasto del día se acerca al tope, con Gemma', async () => {
    const gastado = async () => ((await a.sql('SELECT n FROM neuronas WHERE day=?', hoy())) as { n: number }[])[0]?.n ?? 0;
    await a.sql('INSERT OR REPLACE INTO neuronas(day, n) VALUES(?, 0)', hoy());
    expect((await a.pedir('/app/horario', { token: sesion(cuenta()), json: foto() })).estado).toBe(200);
    expect(await gastado()).toBe(400);
    // Qwen caído: responde Gemma con las mismas clases.
    const r = await a.pedir('/app/horario', { token: sesion(cuenta()), json: foto('cXdlbg') });
    expect(r.datos.classes).toHaveLength(2);
    expect(await gastado()).toBe(425);
    // Cerca del tope de Qwen (8000 menos una lectura grande), solo Gemma.
    await a.sql('UPDATE neuronas SET n=7100 WHERE day=?', hoy());
    expect((await a.pedir('/app/horario', { token: sesion(cuenta()), json: foto() })).estado).toBe(200);
    expect(await gastado()).toBe(7125);
  });

  it('la limpieza diaria olvida las cuentas de días pasados', async () => {
    await a.sql("INSERT INTO lecturas(owner, day, n) VALUES('alguien', '2020-01-01', 3)");
    await a.sql("INSERT INTO neuronas(day, n) VALUES('2020-01-01', 50)");
    await a.cron();
    expect(await a.sql("SELECT * FROM lecturas WHERE owner='alguien'")).toEqual([]);
    expect(await a.sql("SELECT * FROM neuronas WHERE day='2020-01-01'")).toEqual([]);
  });
});

describe('traducción de letras', () => {
  const letra = (lineas = ['Hello darkness, my old friend', "I've come to talk with you again"], to = 'es') => ({ lines: lineas, to });

  it('solo con sesión de Frame y una letra válida', async () => {
    expect((await a.pedir('/app/traducir', { json: letra() })).estado).toBe(401);
    const yo = sesion(cuenta());
    for (const mala of [{}, letra([]), letra(['hola'], 'xx'), letra(['']), letra(Array(151).fill('la')), letra(['a'.repeat(301)]), { lines: [3], to: 'es' }]) {
      const r = await a.pedir('/app/traducir', { token: yo, json: mala });
      expect(r.estado).toBe(400);
      expect(r.datos).toEqual({ error: 'lines' });
    }
  });

  it('devuelve una línea por línea, sin números, y solo cuenta la traducción', async () => {
    const yo = cuenta();
    await a.sql('INSERT OR REPLACE INTO neuronas(day, n) VALUES(?, 0)', hoy());
    const r = await a.pedir('/app/traducir', { token: sesion(yo), json: letra() });
    expect(r.estado).toBe(200);
    expect(r.datos).toEqual({ from: 'en', lines: ['[es] Hello darkness, my old friend', "[es] I've come to talk with you again"] });
    expect(await a.sql('SELECT n FROM traducciones WHERE owner=?', yo)).toEqual([{ n: 1 }]);
    expect(await a.sql('SELECT n FROM neuronas WHERE day=?', hoy())).toEqual([{ n: 12 }]);
  });

  it('cada cuenta tiene un cupo diario; la cuota agotada de Cloudflare no lo gasta', async () => {
    const yo = cuenta();
    expect((await a.pedir('/app/traducir', { token: sesion(yo), json: letra(['sin-ia']) })).datos).toEqual({ error: 'daily', vuelve: expect.any(Number) });
    expect(await a.sql('SELECT n FROM traducciones WHERE owner=?', yo)).toEqual([{ n: 0 }]);
    // El modelo trabajó aunque devolviera otro número de líneas: cuenta, y se
    // dice que esa letra no salió (repetir el pedido daría lo mismo).
    const rota = await a.pedir('/app/traducir', { token: sesion(yo), json: letra(['rota', 'dos']) });
    expect(rota.estado).toBe(422);
    expect(rota.datos).toEqual({ error: 'unusable' });
    for (let i = 0; i < 29; i++) expect((await a.pedir('/app/traducir', { token: sesion(yo), json: letra() })).estado).toBe(200);
    const pasado = await a.pedir('/app/traducir', { token: sesion(yo), json: letra() });
    expect(pasado.estado).toBe(429);
    expect(pasado.datos).toEqual({ error: 'quota', limit: 30, vuelve: expect.any(Number) });
    expect((await a.pedir('/app/traducir', { token: sesion(cuenta()), json: letra() })).estado).toBe(200);
  });

  it('no traduce si el gasto del día deja sin margen a los horarios (que van primero)', async () => {
    const yo = cuenta();
    // El tope queda por debajo de donde Qwen deja de leer horarios (7000): con sitio para varias lecturas suyas.
    await a.sql('INSERT OR REPLACE INTO neuronas(day, n) VALUES(?, 5000)', hoy());
    const r = await a.pedir('/app/traducir', { token: sesion(yo), json: letra() });
    expect(r.estado).toBe(429);
    expect(r.datos).toEqual({ error: 'daily', vuelve: expect.any(Number) });
    expect(await a.sql('SELECT n FROM traducciones WHERE owner=?', yo)).toEqual([]);
    await a.sql('UPDATE neuronas SET n=4999 WHERE day=?', hoy());
    expect((await a.pedir('/app/traducir', { token: sesion(yo), json: letra() })).estado).toBe(200);
    await a.sql('UPDATE neuronas SET n=0 WHERE day=?', hoy());
  });

  it('una letra larga se traduce por partes y vuelve entera y en orden', async () => {
    const yo = cuenta();
    await a.sql('INSERT OR REPLACE INTO neuronas(day, n) VALUES(?, 0)', hoy());
    // 150 líneas (lo más que admite un pedido): tres partes, de 60, 60 y 30.
    const lineas = Array.from({ length: 150 }, (_, i) => `verso ${String(i + 1).padStart(3, '0')} de una letra bastante larga`);
    const r = await a.pedir('/app/traducir', { token: sesion(yo), json: letra(lineas) });
    expect(r.estado).toBe(200);
    expect(r.datos).toEqual({ from: 'en', lines: lineas.map((l) => `[es] ${l}`) });
    expect(await a.sql('SELECT n FROM traducciones WHERE owner=?', yo)).toEqual([{ n: 1 }]);
    expect(await a.sql('SELECT n FROM neuronas WHERE day=?', hoy())).toEqual([{ n: 36 }]);
    await a.sql('UPDATE neuronas SET n=0 WHERE day=?', hoy());
  });

  it('de una respuesta cortada a medias se aprovechan las líneas que llegaron enteras', async () => {
    const yo = cuenta();
    const lineas = ['cortada uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis'];
    const r = await a.pedir('/app/traducir', { token: sesion(yo), json: letra(lineas) });
    expect(r.estado).toBe(200);
    // (La IA de mentira las devuelve al revés: la que se pierde con el corte es la primera.)
    expect(r.datos).toEqual({ from: 'en', lines: ['', '[es] dos', '[es] tres', '[es] cuatro', '[es] cinco', '[es] seis'] });
  });

  it('la limpieza diaria olvida las cuentas de días pasados', async () => {
    await a.sql("INSERT INTO traducciones(owner, day, n) VALUES('alguien', '2020-01-01', 3)");
    await a.cron();
    expect(await a.sql("SELECT * FROM traducciones WHERE owner='alguien'")).toEqual([]);
  });
});
