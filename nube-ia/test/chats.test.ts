// Los chats con IA: OAuth con el código de Frame, MCP y el relé a las Frame abiertas
// (respaldo entre equipos, cortes, permisos retirados, frenos, cuenta eliminada).
import { describe, expect, it } from 'vitest';
import { a, CLAUDE, cuenta, esperar, hoy, IDAS, ORIGEN, pkce, PREGUNTAS, sesion, VERIFICADOR, usarArnes } from './ayuda';

usarArnes();

const registrar = async (nombre = 'Claude') => (await a.pedir('/register', { json: { client_name: nombre, redirect_uris: [CLAUDE] } })).datos.client_id as string;
const refrescar = (cliente: string, refresco: string) => a.pedir('/token', { form: { grant_type: 'refresh_token', refresh_token: refresco, client_id: cliente } });

async function autorizar(cliente: string, codigo: string, ip = '10.0.0.1') {
  return a.pedir('/authorize', {
    headers: { 'accept-language': 'es-PE,es;q=0.9', 'cf-connecting-ip': ip },
    form: { client_id: cliente, redirect_uri: CLAUDE, state: 'e', code_challenge: pkce(VERIFICADOR), code_challenge_method: 'S256', response_type: 'code', code: codigo },
  });
}

describe('descubrimiento y OAuth', () => {
  it('anuncia el recurso y el servidor de autorización', async () => {
    const r = await a.pedir('/.well-known/oauth-protected-resource/mcp');
    expect(r.datos.resource).toBe(`${ORIGEN}/mcp`);
    expect(r.datos.authorization_servers).toEqual([ORIGEN]);
    const s = await a.pedir('/.well-known/oauth-authorization-server');
    expect(s.datos.code_challenge_methods_supported).toEqual(['S256']);
    expect(s.datos.registration_endpoint).toBe(`${ORIGEN}/register`);
    expect((await a.pedir('/')).datos.mcp).toBe(`${ORIGEN}/mcp`);
  });

  it('pide autorización a quien llama a /mcp sin acceso válido', async () => {
    const r = await a.pedir('/mcp', { json: { jsonrpc: '2.0', id: 1, method: 'initialize' } });
    expect(r.estado).toBe(401);
    expect(r.r.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${ORIGEN}/.well-known/oauth-protected-resource"`);
    expect((await a.rpc('esto.no', 'ping')).estado).toBe(401);
    // Un pase de la app no sirve como acceso de un chat.
    expect((await a.rpc(await a.pase(cuenta()), 'ping')).estado).toBe(401);
  });

  it('solo registra chats conocidos o herramientas locales', async () => {
    for (const uri of ['https://evil.example/cb', 'http://claude.ai/cb', 'https://claude.ai.evil.example/cb', 'javascript:alert(1)']) {
      expect((await a.pedir('/register', { json: { client_name: 'X', redirect_uris: [uri] } })).estado).toBe(400);
    }
    expect((await a.pedir('/register', { json: { client_name: 'X', redirect_uris: [] } })).estado).toBe(400);
    // Ni registros enormes: una dirección larguísima, un cuerpo de más de 8 KB o algo que no es JSON.
    expect((await a.pedir('/register', { json: { client_name: 'X', redirect_uris: [`${CLAUDE}?${'x'.repeat(400)}`] } })).estado).toBe(400);
    expect((await a.pedir('/register', { json: { client_name: 'x'.repeat(9000), redirect_uris: [CLAUDE] } })).estado).toBe(400);
    expect((await a.pedir('/register', { method: 'POST', body: '{roto' })).estado).toBe(400);
    for (const uri of [CLAUDE, 'https://chatgpt.com/connector_platform_oauth_redirect', 'http://localhost:3334/cb', 'http://127.0.0.1:9/cb']) {
      expect((await a.pedir('/register', { json: { client_name: 'X', redirect_uris: [uri] } })).estado).toBe(201);
    }
    // Lo que no dice cuánto pesa tampoco se lee entero.
    const enorme = new ReadableStream({ start: (c) => { for (let i = 0; i < 64; i++) c.enqueue(new TextEncoder().encode('x'.repeat(65_536))); c.close(); } });
    // (Al dejar de leer, el servidor puede contestar o cortar: las dos cosas valen, y sigue atendiendo a los demás.)
    expect(await a.pedir('/register', { method: 'POST', body: enorme }).then((r) => r.estado, () => 'cortado')).toBeOneOf([400, 'cortado']);
    expect((await a.pedir('/')).estado).toBe(200);
    // Registrarse no escribe en la base: nadie puede llenarla ni gastar su cupo, y el registro no caduca al día siguiente.
    for (let i = 0; i < 30; i++) await registrar();
    expect(await a.sql('SELECT count(*) AS n FROM clients')).toEqual([{ n: 0 }]);
  });

  it('con secreto, solo entra quien lo tiene', async () => {
    const reg = (await a.pedir('/register', { json: { client_name: 'Con secreto', redirect_uris: [CLAUDE], token_endpoint_auth_method: 'client_secret_post' } })).datos;
    expect(reg.client_secret.length).toBeGreaterThan(20);
    const pide = (client_secret: string) => a.pedir('/token', { form: { grant_type: 'refresh_token', refresh_token: 'x', client_id: reg.client_id, client_secret } });
    expect([(await pide('otro')).datos.error, (await pide(reg.client_secret)).datos.error]).toEqual(['invalid_client', 'invalid_grant']);
    const basic = `Basic ${Buffer.from(`${encodeURIComponent(reg.client_id)}:${encodeURIComponent(reg.client_secret)}`).toString('base64')}`;
    expect((await a.pedir('/token', { headers: { authorization: basic }, form: { grant_type: 'refresh_token', refresh_token: 'x' } })).datos.error).toBe('invalid_grant');
  });

  it('la app solo entra con una sesión de Frame válida', async () => {
    expect((await a.pedir('/app/pair', { method: 'POST' })).estado).toBe(401);
    expect((await a.pedir('/app/pair', { method: 'POST', token: 'otra-cosa-cualquiera-larga' })).estado).toBe(401);
    expect((await a.pedir('/app/status', { token: sesion('no-es-un-uuid') })).estado).toBe(401);
    const r = await a.pedir('/app/pair', { method: 'POST', token: sesion(cuenta()) });
    expect(r.estado).toBe(200);
    expect(r.datos.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(r.datos.expires).toBeGreaterThan(Date.now() + 9 * 60_000);
  });

  it('«no vale» solo si Supabase lo dice; si no se le pudo preguntar, 503 y sin tocar la sesión', async () => {
    const id = cuenta();
    // Auth dice que esa sesión ya no existe: 401, y no se insiste.
    const cerrada = await a.pedir('/app/status', { token: `sesion-cerrada-${id}` });
    expect([cerrada.estado, cerrada.datos.error]).toEqual([401, 'unauthorized']);
    expect(PREGUNTAS[`sesion-cerrada-${id}`]).toBe(1);
    // Supabase caído, con el tope de peticiones lleno, sin red o con la pasarela fallando: no es un «no».
    for (const caso of ['supabase-caido-', 'supabase-limite-', 'supabase-sin-red-', 'supabase-pasarela-']) {
      const r = await a.pedir('/app/status', { token: `${caso}${id}` });
      expect([caso, r.estado, r.datos.error]).toEqual([caso, 503, 'auth-unavailable']);
      // Se preguntó dos veces antes de rendirse.
      expect([caso, PREGUNTAS[`${caso}${id}`]]).toEqual([caso, 2]);
    }
    // Un tropiezo suelto ni se nota: la segunda pregunta llega.
    const parpadeo = await a.pedir('/app/status', { token: `supabase-parpadea-${id}` });
    expect(parpadeo.estado).toBe(200);
    expect(PREGUNTAS[`supabase-parpadea-${id}`]).toBe(2);
    // Y lo que no se pudo comprobar no se recuerda: en cuanto Supabase vuelve, entra.
    expect((await a.pedir('/app/status', { token: sesion(id) })).estado).toBe(200);
  });

  it('la página de autorización dice quién pide y adónde se vuelve', async () => {
    const reg = await a.pedir('/register', { json: { client_name: 'Claude <b>', redirect_uris: [CLAUDE] } });
    const q = new URLSearchParams({ client_id: reg.datos.client_id, redirect_uri: CLAUDE, response_type: 'code', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', state: 's' });
    const es = await a.pedir(`/authorize?${q}`, { headers: { 'accept-language': 'es-PE,es;q=0.9' } });
    expect(es.estado).toBe(200);
    expect(es.texto).toContain('Conectar con Frame');
    expect(es.texto).toContain('Claude &#60;b&#62;');
    expect(es.texto).toContain('<b>claude.ai</b>');
    expect(es.r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    for (const [idioma, titulo] of [['en-US', 'Connect to Frame'], ['de-DE', 'Mit Frame verbinden'], ['ja', 'Frame に接続'], ['nl-NL', 'Connect to Frame'], ['nl, fr;q=0.8', 'Se connecter à Frame']]) {
      expect((await a.pedir(`/authorize?${q}`, { headers: { 'accept-language': idioma! } })).texto).toContain(titulo);
    }
    q.set('code_challenge_method', 'plain');
    const mal = await a.pedir(`/authorize?${q}`, { headers: { 'accept-language': 'es' } });
    expect(mal.estado).toBe(400);
    // Lo ve una persona en el navegador: una página que dice qué hacer, no un JSON.
    expect(mal.r.headers.get('content-type')).toContain('text/html');
    expect(mal.texto).toContain('quita el conector de Frame y añádelo otra vez');
    expect(mal.texto).not.toContain('<form');
    q.set('code_challenge_method', 'S256');
    q.set('redirect_uri', 'https://claude.ai/otra');
    expect((await a.pedir(`/authorize?${q}`)).estado).toBe(400);
  });

  it('conecta con el código de Frame; el código y la autorización valen una vez', async () => {
    const yo = cuenta();
    const par = await a.pedir('/app/pair', { method: 'POST', token: sesion(yo) });
    const cliente = (await a.pedir('/register', { json: { client_name: 'Claude', redirect_uris: [CLAUDE] } })).datos.client_id as string;
    const mal = await autorizar(cliente, 'ZZZZ-ZZZZ');
    expect(mal.estado).toBe(400);
    expect(mal.texto).toContain('no es válido');
    // Da igual mayúsculas o guion.
    const bien = await autorizar(cliente, String(par.datos.code).toLowerCase().replace('-', ''));
    expect(bien.estado).toBe(302);
    const vuelta = new URL(bien.r.headers.get('location')!);
    expect(vuelta.origin + vuelta.pathname).toBe(CLAUDE);
    expect(vuelta.searchParams.get('state')).toBe('e');
    expect((await autorizar(cliente, par.datos.code)).estado).toBe(400);

    const code = vuelta.searchParams.get('code')!;
    const malPkce = await a.pedir('/token', { form: { grant_type: 'authorization_code', code, redirect_uri: CLAUDE, client_id: cliente, code_verifier: 'otro-verificador-cualquiera-de-longitud-suficiente-123' } });
    expect(malPkce.datos.error).toBe('invalid_grant');
    // La autorización se gastó con el intento fallido.
    const otra = await a.pedir('/token', { form: { grant_type: 'authorization_code', code, redirect_uri: CLAUDE, client_id: cliente, code_verifier: VERIFICADOR } });
    expect(otra.datos.error).toBe('invalid_grant');

    const { acceso, refresco } = await a.conectar(yo);
    expect(acceso.split('.')).toHaveLength(2);
    expect(refresco.length).toBeGreaterThan(30);
  });

  it('equivocarse no estropea el código de nadie; quien prueba sin parar, espera', async () => {
    const par = await a.pedir('/app/pair', { method: 'POST', token: sesion(cuenta()) });
    const cliente = await registrar();
    // Con cien fallos, una dirección espera, aunque acierte…
    const fallos = await Promise.all(Array.from({ length: 100 }, (_, i) => autorizar(cliente, `MALO-${String(i).padStart(4, '0')}`, '10.0.0.2')));
    expect(fallos.every((r) => r.estado === 400)).toBe(true);
    const freno = await autorizar(cliente, par.datos.code, '10.0.0.2');
    expect([freno.estado, freno.texto.includes('Espera diez minutos')]).toEqual([429, true]);
    expect(await a.sql("SELECT count(*) AS n FROM lore_envios WHERE clave GLOB 'codigo:*'")).toEqual([{ n: 0 }]);
    // …y las demás siguen entrando.
    expect((await autorizar(cliente, par.datos.code, '10.0.0.3')).estado).toBe(302);
  });

  it('pedir códigos nuevos anula los más viejos', async () => {
    const yo = cuenta();
    const codigos: string[] = [];
    for (let i = 0; i < 4; i++) codigos.push((await a.pedir('/app/pair', { method: 'POST', token: sesion(yo) })).datos.code);
    const cliente = (await a.pedir('/register', { json: { client_name: 'Claude', redirect_uris: [CLAUDE] } })).datos.client_id as string;
    expect((await autorizar(cliente, codigos[0]!)).estado).toBe(400);
    expect((await autorizar(cliente, codigos[3]!)).estado).toBe(302);
  });

  it('refresca; dos refrescos a la vez reciben la misma llave', async () => {
    const yo = cuenta();
    const { refresco, cliente } = await a.conectar(yo);
    const [r1, r2] = await Promise.all([refrescar(cliente, refresco), refrescar(cliente, refresco)]);
    expect([r1.estado, r2.estado]).toEqual([200, 200]);
    expect((await a.rpc(r1.datos.access_token, 'ping')).datos.result).toEqual({});
    // Las dos llaves sirven para seguir: da igual cuál se quedó el chat.
    expect((await refrescar(cliente, r1.datos.refresh_token)).estado).toBe(200);
    expect((await refrescar(cliente, r2.datos.refresh_token)).estado).toBe(200);
    expect((await refrescar(await registrar('Otro'), r1.datos.refresh_token)).datos.error).toBe('invalid_grant');
    expect((await a.pedir('/app/status', { token: sesion(yo) })).datos.chats).toHaveLength(1);
  });

  it('una llave ya usada delata una copia: ese chat pierde el permiso, y los demás no', async () => {
    const yo = cuenta();
    const uno = await a.conectar(yo);
    const otro = await a.conectar(yo);
    const segunda = (await refrescar(uno.cliente, uno.refresco)).datos;
    const tercera = (await refrescar(uno.cliente, segunda.refresh_token)).datos;
    expect((await refrescar(uno.cliente, uno.refresco)).datos.error).toBe('invalid_grant');
    // Ni la llave buena ni el acceso de una hora que ya tenía.
    expect((await refrescar(uno.cliente, tercera.refresh_token)).datos.error).toBe('invalid_grant');
    expect((await a.rpc(tercera.access_token, 'ping')).estado).toBe(401);
    expect((await a.rpc(otro.acceso, 'ping')).estado).toBe(200);
    expect((await refrescar(otro.cliente, otro.refresco)).estado).toBe(200);
  });

  it('retirar el permiso justo cuando un chat refresca lo retira de verdad', async () => {
    for (let i = 0; i < 12; i++) {
      const yo = cuenta();
      const { refresco, cliente } = await a.conectar(yo);
      const [nuevo] = await Promise.all([refrescar(cliente, refresco), a.pedir('/app/revoke', { method: 'POST', token: sesion(yo) })]);
      if (nuevo.estado !== 200) continue;
      expect((await a.rpc(nuevo.datos.access_token, 'ping')).estado).toBe(401);
      expect((await refrescar(cliente, nuevo.datos.refresh_token)).datos.error).toBe('invalid_grant');
    }
  });

  it('un código pedido antes de retirar los permisos ya no conecta', async () => {
    const yo = cuenta();
    const par = await a.pedir('/app/pair', { method: 'POST', token: sesion(yo) });
    const cliente = await registrar();
    const code = new URL((await autorizar(cliente, par.datos.code)).r.headers.get('location')!).searchParams.get('code')!;
    await a.pedir('/app/revoke', { method: 'POST', token: sesion(yo) });
    expect((await a.pedir('/token', { form: { grant_type: 'authorization_code', code, redirect_uri: CLAUDE, client_id: cliente, code_verifier: VERIFICADOR } })).datos.error).toBe('invalid_grant');
  });

  it('con la base sin cupo, los chats conectados siguen; conectar uno nuevo dice que más tarde', async () => {
    const yo = cuenta();
    const f = await a.frame(yo);
    const { acceso, refresco, cliente } = await a.conectar(yo);
    const par = await a.pedir('/app/pair', { method: 'POST', token: sesion(yo) });
    await a.sql('ALTER TABLE pairings RENAME TO pairings_fuera');
    try {
      expect((await a.mcp(acceso, 'listar_tareas')).error).toBe(false);
      expect((await refrescar(cliente, refresco)).estado).toBe(200);
      const nuevo = await autorizar(await registrar(), par.datos.code);
      expect([nuevo.estado, nuevo.texto.includes('más tarde')]).toEqual([503, true]);
    } finally {
      await a.sql('ALTER TABLE pairings_fuera RENAME TO pairings');
      f.cerrar();
    }
  });
});

describe('relé', () => {
  it('sin Frame abierta: se conecta, ofrece el estado y explica qué falta', async () => {
    const { acceso } = await a.conectar(cuenta());
    const init = await a.rpc(acceso, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai' } });
    expect(init.datos.result.protocolVersion).toBe('2025-06-18');
    expect(init.datos.result.serverInfo.name).toBe('frame');
    expect((await a.rpc(acceso, 'initialize', { protocolVersion: '1999-01-01' })).datos.result.protocolVersion).toBe('2025-11-25');
    const lista = await a.rpc(acceso, 'tools/list');
    expect(lista.datos.result.tools.map((t: { name: string }) => t.name)).toEqual(['estado_de_frame']);
    const estado = await a.mcp(acceso, 'estado_de_frame');
    expect(estado.error).toBe(true);
    expect(estado.text).toContain('no está abierta');
  });

  it('pasa cada llamada a la Frame abierta y devuelve su respuesta', async () => {
    const yo = cuenta();
    const f = await a.frame(yo);
    const { acceso } = await a.conectar(yo, { nombre: 'Claude' });
    const lista = await a.rpc(acceso, 'tools/list');
    expect(lista.datos.result.tools.map((t: { name: string }) => t.name)).toEqual(['listar_tareas', 'crear_tarea']);
    const init = await a.rpc(acceso, 'initialize', { protocolVersion: '2025-11-25' });
    expect(init.datos.result.instructions).toContain('Frame es la app de estudio.');
    expect(init.datos.result.instructions).toContain('a través de la nube');
    expect(init.datos.result.serverInfo.version).toBe('1.8.0');

    const hecho = await a.mcp(acceso, 'crear_tarea', { titulo: 'Leer el capítulo 3' });
    expect(hecho).toMatchObject({ error: false, text: 'hecho: crear_tarea {"titulo":"Leer el capítulo 3"}' });
    expect(f.llamadas[0]).toMatchObject({ tool: 'crear_tarea', client: 'Claude', args: { titulo: 'Leer el capítulo 3' } });

    f.respuesta = () => ({ ok: false, error: 'No existe esa asignatura.' });
    expect(await a.mcp(acceso, 'listar_tareas')).toMatchObject({ error: true, text: 'No existe esa asignatura.' });
    f.respuesta = () => ({ ok: true, text: 'x'.repeat(400_000) });
    expect((await a.mcp(acceso, 'listar_tareas')).text.length).toBe(300_000);

    expect((await a.rpc(acceso, 'tools/call', { name: 'borrar_todo', arguments: {} })).datos.error.code).toBe(-32602);
    expect((await a.rpc(acceso, 'tools/call', { name: 'crear_tarea', arguments: [1] })).datos.error.code).toBe(-32602);
    expect((await a.rpc(acceso, 'metodo/raro')).datos.error.code).toBe(-32601);
    expect((await a.rpc(acceso, 'notifications/initialized', undefined, null)).estado).toBe(202);
    const lote = await a.pedir('/mcp', { token: acceso, json: [{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'b', method: 'tools/list' }] });
    expect(lote.datos.map((m: { id: string }) => m.id)).toEqual(['a', 'b']);
    // De un lote de más de 20, lo que sobra también se contesta.
    const largo = await a.pedir('/mcp', { token: acceso, json: Array.from({ length: 23 }, (_, id) => ({ jsonrpc: '2.0', id, method: 'ping' })) });
    expect(largo.datos).toHaveLength(23);
    expect(largo.datos.filter((m: { error?: object }) => m.error)).toHaveLength(3);
    expect((await a.pedir('/mcp', { token: acceso, body: '{roto', method: 'POST' })).datos.error.code).toBe(-32700);
    expect((await a.mcp(acceso, 'estado_de_frame')).text).toBe('Frame está abierta y lista (Laptop).');
    expect((await a.pedir('/mcp', { token: acceso, method: 'GET' })).estado).toBe(405);

    // El chat de otra cuenta no llega a esta Frame.
    const ajeno = await a.conectar(cuenta());
    expect((await a.mcp(ajeno.acceso, 'estado_de_frame')).error).toBe(true);
    expect(f.llamadas).toHaveLength(3);
    f.cerrar();
  });

  it('responde la Frame más reciente; la que vuelve a primer plano pasa al frente', async () => {
    const yo = cuenta();
    const laptop = await a.frame(yo, 'Laptop');
    const celular = await a.frame(yo, 'Celular');
    const { acceso } = await a.conectar(yo);
    await a.mcp(acceso, 'listar_tareas');
    expect([laptop.llamadas.length, celular.llamadas.length]).toEqual([0, 1]);
    laptop.enviar({ t: 'focus' });
    await new Promise((r) => setTimeout(r, 50));
    await a.mcp(acceso, 'listar_tareas');
    expect([laptop.llamadas.length, celular.llamadas.length]).toEqual([1, 1]);
    const estado = await a.pedir('/app/status', { token: sesion(yo) });
    expect(estado.datos.devices.map((d: { name: string }) => d.name)).toEqual(['Laptop', 'Celular']);
    expect(estado.datos.chats).toEqual([{ name: 'Claude', since: expect.any(Number), latest: expect.any(Number) }]);
    // Un segundo chat con el mismo nombre se ve: no se esconde detrás del primero.
    await a.conectar(yo);
    const dos = (await a.pedir('/app/status', { token: sesion(yo) })).datos.chats as { name: string; since: number }[];
    expect(dos.map((c) => c.name)).toEqual(['Claude', 'Claude']);
    expect(dos[1]!.since).toBeGreaterThan(dos[0]!.since);
    expect(estado.datos.devices[0].id).toBe('id-Laptop');
    laptop.cerrar();
    celular.cerrar();
  });

  it('una Frame más vieja no les quita herramientas a los chats mientras la nueva siga abierta', async () => {
    const yo = cuenta();
    const nueva = await a.frame(yo, 'Laptop');
    const { acceso } = await a.conectar(yo);
    const lista = async () => (await a.rpc(acceso, 'tools/list')).datos.result.tools.length;
    const { ws } = await a.socket(await a.pase(yo));
    const hola = (version: string) => ws.send(JSON.stringify({ t: 'hello', device: { id: 'vieja', name: 'PC', platform: 'windows' }, version, tools: [{ name: 'listar_tareas', inputSchema: {}, annotations: { readOnlyHint: true } }], instructions: '' }));
    hola('1.7.9');
    await new Promise((r) => setTimeout(r, 80));
    expect(await lista()).toBe(2);
    // Cerrada la nueva, los chats ven lo que la que queda sabe hacer.
    nueva.cerrar();
    await new Promise((r) => setTimeout(r, 80));
    hola('1.7.9');
    await new Promise((r) => setTimeout(r, 80));
    expect(await lista()).toBe(1);
    ws.close();
  });

  it('si la conexión elegida está muerta, lo que solo lee prueba con otra y lo que cambia no se repite', async () => {
    const yo = cuenta();
    const viva = await a.frame(yo, 'Laptop');
    const muerta = await a.frame(yo, 'Celular');
    muerta.modo = 'calla';
    const { acceso } = await a.conectar(yo);
    const leida = await a.mcp(acceso, 'listar_tareas');
    expect(leida.error).toBe(false);
    expect([viva.llamadas.length, muerta.llamadas.length]).toEqual([1, 1]);
    await esperar(() => muerta.cerrada !== null);

    const otra = await a.frame(yo, 'Tablet');
    otra.modo = 'calla';
    const cambio = await a.mcp(acceso, 'crear_tarea', { titulo: 'Repasar' });
    expect(cambio.error).toBe(true);
    expect(cambio.text).toContain('antes de repetirlo');
    expect(viva.llamadas).toHaveLength(1);
    // La siguiente ya va a la que sigue viva.
    expect((await a.mcp(acceso, 'crear_tarea', { titulo: 'Repasar' })).error).toBe(false);
    expect(viva.llamadas).toHaveLength(2);
    viva.cerrar();
  });

  it('si Frame se cierra a mitad de una llamada, lo dice', async () => {
    const yo = cuenta();
    const f = await a.frame(yo);
    f.modo = 'acusa';
    const { acceso } = await a.conectar(yo);
    const pendiente = a.mcp(acceso, 'crear_tarea', { titulo: 'Algo' });
    await esperar(() => f.llamadas.length === 1);
    f.cerrar();
    const r = await pendiente;
    expect(r.error).toBe(true);
    expect(r.text).toContain('Se perdió la conexión');
    expect((await a.mcp(acceso, 'listar_tareas')).text).toContain('no está abierta');
  });

  it('retirar los permisos corta los accesos vivos y avisa a la app', async () => {
    const yo = cuenta();
    const f = await a.frame(yo);
    const { acceso, refresco, cliente } = await a.conectar(yo);
    expect((await a.rpc(acceso, 'ping')).estado).toBe(200);
    expect((await a.pedir('/app/revoke', { method: 'POST', token: sesion(yo) })).datos).toEqual({ ok: true });
    expect((await a.rpc(acceso, 'ping')).estado).toBe(401);
    expect((await a.pedir('/token', { form: { grant_type: 'refresh_token', refresh_token: refresco, client_id: cliente } })).datos.error).toBe('invalid_grant');
    await esperar(() => f.mensajes.some((m) => m.t === 'revoked'));
    expect((await a.pedir('/app/status', { token: sesion(yo) })).datos.chats).toEqual([]);
    // Se puede volver a conectar con un código nuevo.
    const nuevo = await a.conectar(yo);
    expect((await a.mcp(nuevo.acceso, 'listar_tareas')).error).toBe(false);
    f.cerrar();
  });

  it('el pase del WebSocket vale una vez, es de su cuenta y no se falsifica', async () => {
    const yo = cuenta();
    const pase = await a.pase(yo);
    expect((await a.socket(pase)).estado).toBe(101);
    expect((await a.socket(pase)).estado).toBe(401);
    const [cuerpo, firma] = pase.split('.');
    const otro = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(cuerpo!, 'base64url').toString()), o: cuenta(), n: 'nuevo' })).toString('base64url');
    expect((await a.socket(`${otro}.${firma}`)).estado).toBe(401);
    const { acceso } = await a.conectar(yo);
    expect((await a.socket(acceso)).estado).toBe(401);
    expect((await a.pedir('/app/socket?ticket=x')).estado).toBe(426);
  });

  it('no acepta un catálogo inválido ni mensajes enormes', async () => {
    const yo = cuenta();
    const { acceso } = await a.conectar(yo);
    const f = await a.frame(yo, 'Laptop', [{ name: 'mal nombre', inputSchema: {} }, { name: 'sin_esquema' }]);
    expect((await a.rpc(acceso, 'tools/list')).datos.result.tools.map((t: { name: string }) => t.name)).toEqual(['estado_de_frame']);
    expect((await a.mcp(acceso, 'estado_de_frame')).error).toBe(true);
    f.enviar('z'.repeat(2 * 1024 * 1024 + 10));
    await esperar(() => f.cerrada !== null);
  });

  it('pone freno a las ráfagas', async () => {
    const yo = cuenta();
    const f = await a.frame(yo);
    const { acceso } = await a.conectar(yo);
    // 60 de golpe y luego una por segundo: en una ráfaga de 80, las últimas se frenan.
    const textos: string[] = [];
    for (let i = 0; i < 80; i++) textos.push((await a.mcp(acceso, 'listar_tareas')).text);
    expect(textos.slice(0, 60).every((t) => t.startsWith('hecho'))).toBe(true);
    expect(textos.filter((t) => t.includes('Demasiadas llamadas')).length).toBeGreaterThanOrEqual(10);
    f.cerrar();
  });

  it('la limpieza diaria quita los códigos caducados', async () => {
    await a.sql("INSERT INTO pairings(code, owner, expires) VALUES('viejo', 'o', 1), ('vivo', 'o', ?)", Date.now() + 60_000);
    await a.cron();
    expect(await a.sql("SELECT code FROM pairings WHERE owner='o'")).toEqual([{ code: 'vivo' }]);
    await a.sql("DELETE FROM pairings WHERE owner='o'");
  });

  it('eliminar la cuenta no deja nada suyo, lo pida la app o lo descubra la nube esa noche', async () => {
    const [una, otra, viva] = [cuenta(), cuenta(), cuenta()];
    const llena = async (yo: string) => {
      const f = await a.frame(yo);
      const chat = await a.conectar(yo);
      await a.sql("INSERT INTO lore_accesos(owner, correo, since, expires) VALUES(?, ?, 1, ?)", yo, `c-${yo}`, Date.now() + 9e9);
      for (const t of ['lecturas', 'traducciones', 'lore_descargas']) await a.sql(`INSERT INTO ${t}(owner, day, n) VALUES(?, ?, 1)`, yo, hoy());
      await a.sql('INSERT INTO lore_abiertos(owner, day, id) VALUES(?, ?, ?)', yo, hoy(), 'x');
      await a.sql('INSERT INTO lore_envios(clave, tramo, n) VALUES(?, ?, 1)', `o:${yo}`, hoy());
      return { f, chat };
    };
    const queda = async (yo: string) => {
      let n = Number((await a.sql('SELECT count(*) AS n FROM lore_envios WHERE clave = ?', `o:${yo}`))[0].n);
      for (const t of ['lore_accesos', 'lecturas', 'traducciones', 'lore_descargas', 'lore_abiertos', 'cuentas', 'pairings', 'lore_codigos']) n += Number((await a.sql(`SELECT count(*) AS n FROM ${t} WHERE owner = ?`, yo))[0].n);
      return n;
    };
    const casos = [await llena(una), await llena(otra), await llena(viva)];
    expect(await queda(una)).toBe(7);
    // La app avisa antes de irse.
    expect((await a.pedir('/app/cuenta/borrar', { method: 'POST', token: sesion(una) })).datos).toEqual({ ok: true });
    expect(await queda(una)).toBe(0);
    expect((await a.rpc(casos[0]!.chat.acceso, 'ping')).estado).toBe(401);
    expect((await refrescar(casos[0]!.chat.cliente, casos[0]!.chat.refresco)).datos.error).toBe('invalid_grant');
    await esperar(() => casos[0]!.f.cerrada !== null);
    // La otra se eliminó desde un equipo que no avisa: si Supabase no contesta, no se toca nada; en cuanto contesta, se limpia.
    IDAS.cuentas = null;
    await a.cron();
    expect(await queda(otra)).toBe(7);
    expect((await a.pedir('/salud')).datos.fallos.map((f: { que: string }) => f.que)).toContain('cuentas');
    IDAS.cuentas = [otra, cuenta()];
    await a.cron();
    IDAS.cuentas = [];
    expect([await queda(otra), await queda(viva)]).toEqual([0, 7]);
    expect((await a.rpc(casos[1]!.chat.acceso, 'ping')).estado).toBe(401);
    expect((await a.rpc(casos[2]!.chat.acceso, 'ping')).estado).toBe(200);
    casos[2]!.f.cerrar();
  });
});
