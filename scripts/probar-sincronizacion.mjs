#!/usr/bin/env node
// ============================================================
// Prueba de la sincronización entre dispositivos (1.6.8, ampliada en la 1.6.9).
//
//   node scripts/probar-sincronizacion.mjs
//   SEMILLA=7 node scripts/probar-sincronizacion.mjs     (otras latencias)
//
// Cada dispositivo es un contexto aislado de Node (node:vm) que ejecuta el
// motor REAL de src/ empaquetado con esbuild: su almacenamiento, sus
// temporizadores, su canal en vivo y sus prisas. La nube es una fila como la
// de la tabla `backups` (escritura condicionada a `updated_at`, fecha en el
// formato de Postgres) y cada petición y cada mensaje tardan lo que en una
// red de verdad (10 a 50 ms, al azar pero reproducible). El reloj es de mentira
// (sincronizacion/reloj.mjs): salta de un suceso al siguiente, y los minutos de
// espera no se esperan.
//
// Otros dispositivos ejecutan el motor de una versión publicada (los de
// sincronizacion/motores: la 1.6.7 y la 1.6.8, que son las móviles 1.1.3 y
// 1.1.4, la 1.7.3 y la 2.0.4): comprueban que las versiones conviven mientras
// cada equipo se actualiza. Y uno escribe en la nube una clave «del futuro» que
// ninguna versión desde la 1.6.9 puede perder.
//
// Desde la 1.6.9 también recorre las imágenes de la galería (con una base de
// imágenes y un lienzo simulados) y el corazón de las canciones.
//
// Desde la 1.7.3, las playlists entre tres dispositivos con música propia
// (--solo=playlists): reordenar canciones y el menú, cambios a la vez, uno sin
// conexión, uno dormido y dos copias con el mismo título y artista.
//
// Desde la 1.9.2, Ajustes → Dispositivos (--solo=dispositivos): la tabla de
// equipos y sus cuatro funciones, con las reglas de las migraciones 0018 y
// 0019; quién está vinculado, quién al día, «Corregir», cerrar sesión (y el
// latido que llega tarde), una sesión cerrada desde fuera, y cuánto late cada
// equipo con la tarjeta abierta y sin nadie mirando.
//
// Desde la 2.0.5, historias al azar (--solo=azar): lo que nadie pensó en probar.
//
// No usa la red ni la nube real.
// ============================================================

import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { crearDisco, entrar } from '../pruebas/disco.mjs';
import { azar } from './sincronizacion/azar.mjs';
import { cupos } from './sincronizacion/cupos.mjs';
import { empaquetar } from './sincronizacion/empaquetar.mjs';
import { relojRapido } from './sincronizacion/reloj.mjs';

const UID = '0c1d2e3f-0000-4000-8000-00000000f4a3';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------------
// Azar reproducible (mulberry32)
// ------------------------------------------------------------
let seed = Number(process.env.SEMILLA ?? 168) >>> 0;
function random() {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const latency = () => 10 + Math.floor(random() * 40);
const later = (fn) => setTimeout(fn, latency());

// ------------------------------------------------------------
// Los motores: el de ahora y los de las versiones publicadas
// ------------------------------------------------------------
const engines = { actual: new vm.Script((await empaquetar()).outputFiles[0].text, { filename: 'actual.js' }) };
const engine = (version) => (engines[version] ??= new vm.Script(readFileSync(new URL(`./sincronizacion/motores/${version}.js`, import.meta.url), 'utf8'), { filename: `${version}.js` }));

// ------------------------------------------------------------
// La nube: una fila por cuenta, como la tabla `backups`
// ------------------------------------------------------------
const cloud = {
  row: null,
  reads: 0,
  probes: 0,
  writes: 0,
  /** De esas, las que solo llevaban el cambio. */
  patches: 0,
  lost: 0,
  down: 0,
  up: 0,
  writers: [],
  // Dispositivos (1.9.2): la tabla `devices`, las sesiones vivas de la cuenta y
  // cada llamada a sus funciones ([equipo, función, llegó]).
  devices: new Map(),
  sessions: new Set(),
  calls: [],
  /** (equipo, función) → ms de más en el viaje de ida (para dejar una llamada «en camino»). */
  delayRpc: null,
  seq: 0,
  /** (equipo) → true: la nube le responde con un error (servicio caído). `failed`: cuántas veces. */
  failing: null,
  failed: 0,
  /** (equipo) → true: la nube guarda el cambio, y la respuesta no llega. */
  loseAnswer: null,
  /** (equipo) → ms de más que tarda en bajar la cuenta. */
  delayRead: null,
  /** Claves que una subida se dejó: la base las repone (0023) y avisa, pero no debería hacer falta. */
  forgotten: [],
  /** Una fila en lugar de otra. */
  replace(dev, row) {
    const gone = Object.keys(this.row?.data?.data ?? {}).filter((key) => !(key in (row.data?.data ?? {})) && !/^(classSessions|schedules|playHistory|headerQuote|school|competencyCourseIds)$/.test(key));
    if (gone.length) this.forgotten.push(`${dev.name} (${dev.version}): ${gone}`);
    this.row = row;
  },
};
const NO_ANSWER = { data: null, error: { message: 'TypeError: Failed to fetch (timeout)' } };

/** Postgres devuelve «…+00:00» y sin ceros de más en los milisegundos. */
const pg = (iso) =>
  iso ? iso.replace(/\.(\d*?)0+Z$/, (_, digits) => (digits ? `.${digits}Z` : 'Z')).replace(/Z$/, '+00:00') : iso;
const sameInstant = (a, b) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b));

class Query {
  constructor(dev) {
    this.dev = dev;
    this.mode = 'select';
    this.columns = '';
    this.filters = [];
    this.payload = null;
    this.returning = false;
  }
  select(columns) {
    if (this.mode === 'select') this.columns = columns;
    else this.returning = true;
    return this;
  }
  update(payload) {
    this.mode = 'update';
    this.payload = payload;
    return this;
  }
  upsert(payload) {
    this.mode = 'upsert';
    this.payload = payload;
    return this;
  }
  insert(payload) {
    this.mode = 'insert';
    this.payload = payload;
    return this;
  }
  eq(column, value) {
    this.filters.push([column, value]);
    return this;
  }
  is(column, value) {
    this.filters.push([column, value]);
    return this;
  }
  maybeSingle() {
    return this;
  }
  then(resolve, reject) {
    return this.run().then(resolve, reject);
  }
  async run() {
    await sleep(latency()); // la petición viaja
    const response = this.dev.offline ? { data: null, error: { message: 'TypeError: Failed to fetch' } } : this.broken() ?? this.execute();
    await sleep(latency() + (this.mode === 'select' ? cloud.delayRead?.(this.dev) ?? 0 : 0)); // y la respuesta vuelve, con la hora de verdad en su cabecera
    if (this.mode !== 'select' && !response.error && cloud.loseAnswer?.(this.dev)) return NO_ANSWER;
    if (!this.dev.offline) this.dev.frame?.hear?.(new Date().toUTCString());
    return response;
  }
  /** El servicio está caído para este equipo: contesta con un error. */
  broken() {
    if (!cloud.failing?.(this.dev)) return null;
    cloud.failed++;
    return { data: null, error: { message: 'upstream connect error or disconnect/reset before headers (503)' } };
  }
  execute() {
    const row = cloud.row;
    if (this.mode === 'select') {
      if (this.columns === 'updated_at') {
        cloud.probes++;
        return { data: row ? { updated_at: pg(row.updated_at) } : null, error: null };
      }
      cloud.reads++;
      if (!row) return { data: null, error: null };
      const body = JSON.stringify(row.data);
      cloud.down += body.length;
      return { data: { data: JSON.parse(body), updated_at: pg(row.updated_at) }, error: null };
    }
    cloud.onWrite?.(this.dev); // para provocar un cambio justo mientras se sube otro
    const body = JSON.stringify(this.payload.data);
    if (this.dev.version === 'actual' && Object.keys(this.payload.data).join() !== 'data,meta,v') failures.push(`la fila lleva de más: ${Object.keys(this.payload.data)}`);
    cloud.up += body.length; // el cuerpo viaja aunque la condición no encaje
    // Como Postgres: medio emoji o un nulo, y rechaza la fila entera (comprobado con la base real en local).
    if (/\\u(0000|d[89a-f][0-9a-f]{2})/.test(body)) return { data: null, error: { code: 'PGRST102', message: 'Empty or invalid json' } };
    if (this.mode === 'insert' && row) {
      cloud.lost++;
      return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "backups_pkey"' } };
    }
    if (this.mode === 'upsert' || this.mode === 'insert') {
      cloud.writes++;
      cloud.writers.push(this.dev.name);
      cloud.row = { user_id: this.payload.user_id, data: JSON.parse(body), updated_at: this.payload.updated_at };
      return { data: null, error: null };
    }
    const matches =
      row &&
      this.filters.every(([column, value]) => (column === 'updated_at' ? sameInstant(row.updated_at, value) : row[column] === value));
    if (!matches) {
      cloud.lost++;
      return { data: [], error: null };
    }
    cloud.writes++;
    cloud.writers.push(this.dev.name);
    cloud.replace(this.dev, { ...row, data: JSON.parse(body), updated_at: this.payload.updated_at });
    return { data: this.returning ? [{ user_id: row.user_id }] : null, error: null };
  }
}

// ------------------------------------------------------------
// Dispositivos de la cuenta (1.9.2): las cuatro funciones de
// supabase/migrations/0018 y 0019, con sus mismas reglas (comprobadas contra
// el SQL en la base real). Las horas son las del servidor: el reloj de cada
// dispositivo no cuenta.
// ------------------------------------------------------------
const GOODBYE_MS = 120_000;
const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const DEVICE_KINDS = new Set(['laptop', 'phone', 'tablet']);
const DEVICE_PLATFORMS = new Set(['windows', 'android', 'ios', 'macos', 'linux', 'web']);
const stamp = (ms) => (ms === null ? null : pg(new Date(ms).toISOString()));

/** La fila como la devuelve el latido (la sesión nunca sale de la base). */
const publicRow = (row) => ({
  device_id: row.device_id,
  kind: row.kind,
  platform: row.platform,
  app_version: row.app_version,
  linked: row.linked,
  first_seen: stamp(row.first_seen),
  last_seen: stamp(row.last_seen),
  unlinked_at: stamp(row.unlinked_at),
  sync: JSON.parse(JSON.stringify(row.sync)),
  resync_at: stamp(row.resync_at),
});

const idOf = (record) => String(record?.id ?? record?.month ?? '');
const deviceFunctions = {
  /** La de supabase/migrations/0027; que hace lo mismo que la de verdad lo comprueba pruebas/nube/parche.mjs. */
  backup_patch(dev, { p_was, p_now, p }) {
    cloud.onWrite?.(dev);
    const text = JSON.stringify(p);
    cloud.up += text.length;
    if (/\\u(0000|d[89a-f][0-9a-f]{2})/.test(text)) return { data: null, error: { code: 'PGRST102', message: 'Empty or invalid json' } };
    const row = cloud.row;
    if (!row || !sameInstant(row.updated_at, p_was)) {
      cloud.lost++;
      return { data: null, error: null };
    }
    const wrong = (message) => ({ data: null, error: { code: 'P0001', message } });
    if (row.data?.v !== 2 || !row.data.meta?.collections || !row.data.meta.scalars) return wrong('la fila no tiene la forma esperada');
    const { data, meta } = JSON.parse(JSON.stringify(row.data));
    const { c = {}, d = {}, s = {}, r = [], n = {} } = JSON.parse(text);
    for (const [key, { u = {}, f = [], l = [], g = [], m = {}, x = [] }] of Object.entries(c)) {
      if (key in data || key in n) data[key] = [...f, ...(data[key] ?? []).filter((it) => !g.includes(idOf(it))).map((it) => u[idOf(it)] ?? it), ...l];
      const marks = (meta.collections[key] ??= {});
      for (const id of x) delete marks[id];
      Object.assign(marks, m);
    }
    for (const key of r) delete data[key];
    Object.assign(data, d);
    Object.assign(meta.scalars, s);
    if (Object.entries(n).some(([key, many]) => data[key]?.length !== many)) return wrong('no cuadra');
    cloud.writes++;
    cloud.patches++;
    cloud.writers.push(dev.name);
    cloud.replace(dev, { ...row, data: { ...row.data, data, meta }, updated_at: p_now });
    return { data: n, error: null };
  },
  device_heartbeat(dev, args) {
    const id = args.p_device_id;
    if (typeof id !== 'string' || !DEVICE_ID.test(id)) return { data: null, error: { code: '22023', message: 'dispositivo no válido' } };
    const now = Date.now();
    const sid = dev.session ?? null;
    // ¿Sigue existiendo la sesión que late? (su llave vale un rato más que ella)
    const alive = sid === null || cloud.sessions.has(sid);
    const kind = DEVICE_KINDS.has(args.p_kind) ? args.p_kind : 'laptop';
    const platform = DEVICE_PLATFORMS.has(args.p_platform) ? args.p_platform : 'web';
    const app_version = String(args.p_app_version ?? '').slice(0, 20);
    const plain = args.p_sync !== null && typeof args.p_sync === 'object' && !Array.isArray(args.p_sync);
    const sync = plain && JSON.stringify(args.p_sync).length <= 2000 ? JSON.parse(JSON.stringify(args.p_sync)) : {};
    const old = cloud.devices.get(id);
    if (alive) {
      // La despedida manda: esta misma sesión acaba de cerrar aquí (0019).
      const goodbye = !!old && !old.linked && old.unlinked_at !== null && now - old.unlinked_at < GOODBYE_MS && old.session_id === sid;
      cloud.devices.set(id, {
        device_id: id,
        kind,
        platform,
        app_version,
        linked: !goodbye,
        first_seen: old?.first_seen ?? now,
        last_seen: now,
        unlinked_at: goodbye ? old.unlinked_at : null,
        sync,
        resync_at: old?.resync_at ?? null,
        session_id: sid,
        seq: ++cloud.seq,
      });
    } else if (old) {
      // Sesión cerrada desde fuera: se ve, pero no está vinculado. Sin fila, no se crea.
      Object.assign(old, { kind, platform, app_version, last_seen: now, sync, session_id: sid, linked: false, seq: ++cloud.seq });
    }
    // Los equipos cuya sesión ya no existe dejan de estar vinculados (sin hora de despedida).
    for (const row of cloud.devices.values()) {
      if (row.linked && row.session_id !== null && !cloud.sessions.has(row.session_id)) row.linked = false;
    }
    // Tope: 20 por cuenta, los vistos más recientemente.
    const rows = [...cloud.devices.values()].sort((a, b) => b.last_seen - a.last_seen || b.seq - a.seq);
    for (const row of rows.splice(20)) cloud.devices.delete(row.device_id);
    return { data: { cloud_at: cloud.row ? pg(cloud.row.updated_at) : null, now: stamp(now), devices: rows.map(publicRow) }, error: null };
  },
  device_unlink(dev, args) {
    const row = cloud.devices.get(args.p_device_id);
    if (row) Object.assign(row, { linked: false, unlinked_at: Date.now(), session_id: dev.session ?? row.session_id });
    return { data: null, error: null };
  },
  device_forget(_dev, args) {
    cloud.devices.delete(args.p_device_id);
    return { data: null, error: null };
  },
  device_request_resync(_dev, args) {
    for (const row of cloud.devices.values()) if (row.linked && row.device_id !== (args.p_from ?? '')) row.resync_at = Date.now();
    return { data: null, error: null };
  },
};

/** Una llamada a función (`supabase.rpc`), con su viaje de ida y vuelta y cancelable como la de verdad. */
class Rpc {
  constructor(dev, name, args) {
    this.dev = dev;
    this.name = name;
    this.args = args ?? {};
    this.signal = null;
  }
  abortSignal(signal) {
    this.signal = signal;
    return this;
  }
  then(resolve, reject) {
    return this.run().then(resolve, reject);
  }
  async run() {
    const cancelled = () => (this.signal?.aborted ? { data: null, error: { message: 'AbortError: The operation was aborted.' } } : null);
    const entry = [this.dev.name, this.name, false];
    if (this.name !== 'backup_patch') cloud.calls.push(entry); // las de Dispositivos: lo que se cuenta es si alguien late de más
    await sleep(latency() + (cloud.delayRpc?.(this.dev, this.name) ?? 0)); // la petición viaja
    if (cancelled()) return cancelled(); // cancelada antes de salir: el servidor no la ve
    let response;
    if (this.dev.offline) response = { data: null, error: { message: 'TypeError: Failed to fetch' } };
    else if (this.name === 'backup_patch' && cloud.failing?.(this.dev)) {
      cloud.failed++;
      response = { data: null, error: { message: 'upstream connect error or disconnect/reset before headers (503)' } };
    }
    // Sin llave válida (sesión caducada): la función ni se ejecuta.
    else if (this.dev.jwt === false) response = { data: null, error: { code: '42501', message: `permission denied for function ${this.name}` } };
    else {
      entry[2] = true;
      response = deviceFunctions[this.name]?.(this.dev, this.args) ?? { data: null, error: { code: 'PGRST202', message: `no existe la función ${this.name}` } };
    }
    await sleep(latency()); // y la respuesta vuelve
    if (this.name === 'backup_patch' && !response.error && cloud.loseAnswer?.(this.dev)) return NO_ANSWER;
    return cancelled() ?? response;
  }
}

/** Llamadas de un equipo a una función desde `from`: las que llegaron al servidor, o todas (`tried`). */
const callsOf = (dev, name = 'device_heartbeat', from = 0, tried = false) =>
  cloud.calls.slice(from).filter(([who, what, arrived]) => who === dev.name && what === name && (tried || arrived)).length;

// ------------------------------------------------------------
// El canal en vivo de la cuenta (Realtime Broadcast, `self: false`)
// ------------------------------------------------------------
const bus = {
  channels: new Set(),
  sent: { changed: 0, delta: 0 },
  bytes: 0,
  open(dev, topic) {
    const channel = {
      dev,
      topic,
      joined: false,
      listeners: [],
      status: null,
      on(_type, filter, callback) {
        channel.listeners.push({ event: filter?.event, callback });
        return channel;
      },
      subscribe(callback) {
        channel.status = callback ?? null;
        later(() => {
          if (!bus.channels.has(channel)) return;
          if (dev.offline || dev.asleep) return channel.status?.('CHANNEL_ERROR');
          channel.joined = true;
          channel.status?.('SUBSCRIBED');
        });
        return channel;
      },
      async send(message) {
        if (dev.offline || !channel.joined) return 'error';
        return bus.spread(channel, message.event, message.payload);
      },
      // Difusión por HTTP (1.7.2): llega a los demás aunque este canal esté
      // cerrado; solo hace falta red.
      async httpSend(event, payload) {
        await sleep(latency());
        if (dev.offline) throw new Error('TypeError: Failed to fetch');
        bus.spread(channel, event, payload);
        return { success: true };
      },
    };
    bus.channels.add(channel);
    return channel;
  },
  /** Reparte un mensaje a los demás canales abiertos del mismo tema. */
  spread(channel, event, payload) {
    const text = JSON.stringify(payload ?? null);
    bus.sent[event] = (bus.sent[event] ?? 0) + 1;
    bus.bytes += text.length;
    for (const other of bus.channels) {
      if (other === channel || other.dev === channel.dev || other.topic !== channel.topic || !other.joined) continue;
      const arrive = () => bus.deliver(other, event, JSON.parse(text));
      if (bus.held?.from === channel.dev) bus.held.queue.push(arrive);
      else later(arrive);
    }
    return 'ok';
  },
  deliver(channel, event, payload) {
    if (!bus.channels.has(channel) || !channel.joined || channel.dev.offline) return;
    for (const listener of channel.listeners) {
      if (listener.event === event) listener.callback({ type: 'broadcast', event, payload });
    }
  },
  close(channel) {
    channel.joined = false;
    bus.channels.delete(channel);
  },
  of: (dev) => [...bus.channels].filter((channel) => channel.dev === dev),
};

function supabaseFor(dev) {
  return {
    auth: {
      // `sessionDown`: la llave venció y no se pudo renovar (la red no contestó), como lo dice supabase-js.
      getSession: async () =>
        dev.sessionGone
          ? { data: { session: null }, error: null }
          : dev.sessionDown
          ? { data: { session: null }, error: { name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' } }
          : { data: { session: { user: { id: UID } } }, error: null },
      onAuthStateChange(callback) {
        dev.authListeners.add(callback);
        return { data: { subscription: { unsubscribe: () => dev.authListeners.delete(callback) } } };
      },
    },
    from: () => new Query(dev),
    rpc: (name, args) => new Rpc(dev, name, args),
    channel: (topic) => bus.open(dev, topic),
    removeChannel: async (channel) => {
      bus.close(channel);
      return 'ok';
    },
  };
}

// ------------------------------------------------------------
// Dispositivos
// ------------------------------------------------------------
const alive = new Set();

/** Un reloj adelantado o atrasado `offset()` ms (como el de un equipo sin hora de red). */
function skewedDate(offset) {
  const Real = Date;
  return class SkewedDate extends Real {
    constructor(...args) {
      if (args.length === 0) super(Real.now() + offset());
      else super(...args);
    }
    static now() {
      return Real.now() + offset();
    }
  };
}
/** Lo que se ha adelantado la hora de todos, nube incluida: medio año en un segundo. */
const world = { shift: 0 };
/** Las que ya guardan en el almacén propio de Frame. */
const WITH_DISK = new Set(['actual', '2.0.4']);

/** `alone`: aún no sabe de ningún otro equipo de su cuenta (sync-peers.ts). */
function device(name, version = 'actual', { clockOffset = 0, disk = null, alone = false } = {}) {
  // Cada equipo entra con su propia sesión (Dispositivos, 1.9.2); `jwt: false`, su llave ya no vale.
  const dev = { name, version, clockOffset, offline: false, asleep: false, session: crypto.randomUUID(), jwt: true, sessionDown: false, authListeners: new Set() };
  /** Un aviso de supabase-js sobre la sesión (TOKEN_REFRESHED, SIGNED_IN…). */
  dev.authEvent = (event) => dev.authListeners.forEach((listener) => listener(event, null));
  cloud.sessions.add(dev.session);
  const sandbox = {
    Date: skewedDate(() => clockOffset),
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
    Event,
    EventTarget,
    CustomEvent,
    AbortController,
    AbortSignal,
    structuredClone,
    URL,
    Blob,
    performance,
    __uid: UID,
    __supabase: supabaseFor(dev),
  };
  if (WITH_DISK.has(version)) {
    const disco = (dev.disk = disk ?? crearDisco());
    Object.assign(sandbox, { FrameAlmacen: { pedir: disco.pedir }, fetch: disco.fetch, location: { href: 'http://frame/' }, __alEntrar: () => entrar(sandbox, disco) });
  }
  vm.createContext(sandbox);
  engine(version).runInContext(sandbox);
  dev.frame = sandbox.frame;
  dev.saved = () => sandbox.__almacen?.confirmar();
  dev.read = (key) => sandbox.localStorage.getItem(key);
  dev.write = (key, text) => sandbox.localStorage.setItem(key, text);
  if (version === 'actual' && !alone) dev.write(`syncOthers_${UID}`, String(Date.now() + clockOffset));
  alive.add(dev);
  return dev;
}

function shutdown() {
  for (const dev of alive) dev.frame.stop();
  alive.clear();
  for (const channel of [...bus.channels]) bus.close(channel);
}

function resetWorld() {
  shutdown();
  Object.assign(cloud, { row: null, reads: 0, probes: 0, writes: 0, patches: 0, lost: 0, down: 0, up: 0, writers: [] });
  Object.assign(cloud, { devices: new Map(), sessions: new Set(), calls: [], delayRpc: null, seq: 0, failing: null, failed: 0, loseAnswer: null, delayRead: null });
  bus.sent = { changed: 0, delta: 0 };
  bus.bytes = 0;
  bus.held = null;
  world.shift = 0;
}

/** Cierra Frame en ese equipo (que espera a que el disco confirme) y la vuelve a abrir. */
function reopen(dev, offline = false) {
  dev.saved();
  dev.frame.stop();
  alive.delete(dev);
  const again = device(dev.name, dev.version, { disk: dev.disk, clockOffset: dev.clockOffset });
  if (offline) setOffline(again, true);
  again.frame.start();
  return again;
}

/** Sin red: ni nube ni canal (que se cae, como en un equipo de verdad). */
function setOffline(dev, offline) {
  dev.offline = offline;
  for (const channel of bus.of(dev)) {
    if (offline) {
      channel.joined = false;
      channel.status?.('CHANNEL_ERROR');
    } else {
      // Supabase vuelve a unirse solo al recuperar la red.
      later(() => {
        if (!bus.channels.has(channel) || dev.offline) return;
        channel.joined = true;
        channel.status?.('SUBSCRIBED');
      });
    }
  }
  dev.frame.setOnline(!offline);
}

/** Android duerme la app en segundo plano y su canal se cierra. */
function putToSleep(dev) {
  dev.asleep = true;
  dev.frame.setVisible(false);
  for (const channel of bus.of(dev)) {
    channel.joined = false;
    channel.status?.('CLOSED');
  }
}

function wakeUp(dev) {
  dev.asleep = false;
  dev.frame.setVisible(true);
}

// ------------------------------------------------------------
// Medir y comparar
// ------------------------------------------------------------
const RECORD_KEYS = new Set([
  'courses', 'tasks', 'notes', 'archivedTasks', 'incompleteTasks', 'archivedNotes', 'localEvents', 'dayColors', 'habits',
  'studySessions', 'dailyPerformances', 'playlists', 'spaces', 'syncedImages', 'looseNotes', 'studyVideos', 'imageRefs',
  'schedules', 'classSessions', 'songFavorites', 'timetables', 'loreFavorites', 'subjectLinks', 'loreStudy', 'recordings',
]);
// Igual que RETIRED_KEYS de src/lib/sync-merge.ts (competencyCourseIds, desde la 1.9.0).
const RETIRED = new Set(['classSessions', 'schedules', 'playHistory', 'headerQuote', 'school', 'competencyCourseIds']);

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}


function normalized(data) {
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    out[key] = RECORD_KEYS.has(key) && Array.isArray(value) ? [...value].sort((a, b) => idOf(a).localeCompare(idOf(b))) : value;
  }
  return out;
}

/** Claves en las que dos dispositivos no coinciden (por defecto, todas las que viajan). */
function differences(a, b, keys) {
  const da = normalized(a.frame.cloudForm());
  const db = normalized(b.frame.cloudForm());
  const all = keys ?? [...new Set([...Object.keys(da), ...Object.keys(db)])].filter((key) => !RETIRED.has(key));
  return all.filter((key) => canonical(da[key]) !== canonical(db[key]));
}

const counters = () => ({
  reads: cloud.reads,
  probes: cloud.probes,
  writes: cloud.writes,
  lost: cloud.lost,
  down: cloud.down,
  up: cloud.up,
  changed: bus.sent.changed ?? 0,
  delta: bus.sent.delta ?? 0,
  writers: cloud.writers.length,
});

function since(before) {
  const now = counters();
  const out = {};
  for (const key of Object.keys(now)) out[key] = now[key] - before[key];
  out.by = cloud.writers.slice(before.writers);
  return out;
}

const activity = () => `${cloud.reads}|${cloud.probes}|${cloud.writes}|${cloud.lost}|${bus.sent.changed}|${bus.sent.delta}`;

/** Espera a que todo quede quieto (1,5 s sin tráfico). false: no se calma (bucle). */
async function settle(limit = 30_000, quiet = 1_500) {
  const start = Date.now();
  let last = activity();
  let calm = Date.now();
  while (Date.now() - start < limit) {
    await sleep(25);
    const now = activity();
    if (now !== last) {
      last = now;
      calm = Date.now();
    } else if (Date.now() - calm >= quiet) {
      return true;
    }
  }
  return false;
}

/** Milisegundos hasta que se cumple `condition` (null si no llega). */
async function until(condition, limit = 15_000) {
  const start = performance.now();
  while (performance.now() - start < limit) {
    if (await condition()) return Math.round(performance.now() - start);
    await sleep(4);
  }
  return null;
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
const failures = [];
const timings = [];

function check(ok, text) {
  console.log(`  ${ok ? '✓' : '✗'} ${text}`);
  if (!ok) failures.push(text);
}

function traffic(label, m) {
  const by = Object.entries(m.by.reduce((acc, name) => ({ ...acc, [name]: (acc[name] ?? 0) + 1 }), {}))
    .map(([name, count]) => `${name} ${count}`)
    .join(', ');
  console.log(
    `    ${label}: ${m.writes} escrituras${by ? ` (${by})` : ''}, ${kb(m.up)} subidos · ${m.reads} lecturas completas, ${kb(m.down)} bajados · ${m.probes} sondas · ${m.lost} rechazadas · canal: ${m.delta} cambios cifrados, ${m.changed} avisos`
  );
}

function timing(what, ms) {
  timings.push([what, ms]);
  console.log(`    ${what}: ${ms === null ? 'NO LLEGÓ' : `${ms} ms`}`);
}

const find = (dev, key, id) => (dev.frame.get(key) ?? []).find((record) => record?.id === id);

// ------------------------------------------------------------
// Datos de partida (los de una cuenta con uso)
// ------------------------------------------------------------
function fixture() {
  return {
    courses: [
      { id: 'c1', name: 'Matemática', color: '#2563eb' },
      { id: 'c2', name: 'Historia', color: '#16a34a' },
    ],
    spaces: [{ id: 'sp1', name: 'Proyectos' }],
    tasks: [
      { id: 't1', title: 'Resolver la guía 3', courseId: 'c1', dueDate: '2026-10-20' },
      { id: 't2', title: 'Leer el capítulo 4', courseId: 'c2', dueDate: '2026-10-22' },
      { id: 't3', title: 'Ensayo', courseId: 'c2' },
    ],
    habits: [
      { id: 'h1', name: 'Leer 20 minutos', log: ['2026-10-12'] },
      { id: 'h2', name: 'Tomar agua', log: [] },
    ],
    studySessions: [{ id: 's1', courseId: 'c1', start: '2026-10-12T15:00:00.000Z', minutes: 50 }],
    localEvents: [{ id: 'e1', title: 'Examen parcial', start: '2026-10-21', allDay: true }],
    dailyPerformances: [{ id: '2026-10-12', score: 4 }],
    studyVideos: [{ id: 'yt-derivadas', title: 'Derivadas en 10 minutos', courseId: 'c1' }],
    imageRefs: [{ id: 'courseImage_c1', kind: 'native', src: '/native_pictures/montana.jpg', crop: [0, 0.1, 1, 0.8], out: [800, 450], at: 1760300000000 }],
    competencyCourseIds: ['c1', 'c2'],
    streakGoal: 5,
    appSettings: { lang: 'es', cardRatio: 1.7778 },
    playlists: [],
    // Retiradas en la 1.6.8: siguen en el equipo, ya no viajan.
    classSessions: [{ id: 'cs1', courseId: 'c1', start: '2026-10-13T13:00:00.000Z' }],
    schedules: [{ month: '2026-10', days: {} }],
    playHistory: [{ songId: 'x', at: '2026-10-12T20:00:00.000Z' }],
  };
}

function load(dev, data) {
  for (const [key, value] of Object.entries(data)) dev.frame.put(key, value);
}

const edit = (dev, key, id, changes) =>
  dev.frame.put(key, (dev.frame.get(key) ?? []).map((record) => (record.id === id ? { ...record, ...changes } : record)));
const add = (dev, key, record) => dev.frame.put(key, [...(dev.frame.get(key) ?? []), record]);
const drop = (dev, key, id) => dev.frame.put(key, (dev.frame.get(key) ?? []).filter((record) => record.id !== id));

// ============================================================
// Escenarios
// ============================================================

async function twoDevices() {
  console.log('\n▶ Dos dispositivos con la 1.6.9 (laptop y tablet)');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet');
  load(laptop, fixture());

  // --- 1. Primer encuentro: la tablet entra a la cuenta sin nada ---
  console.log('\n 1. Primer encuentro');
  let before = counters();
  laptop.frame.start();
  await sleep(120);
  tablet.frame.start();
  check(await settle(), 'se calma (sin escrituras de ida y vuelta)');
  let m = since(before);
  traffic('tráfico', m);
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo ${JSON.stringify(differences(laptop, tablet))}`);
  const remote = cloud.row?.data?.data ?? {};
  check(![...RETIRED].some((key) => key in remote), 'la nube no lleva las claves retiradas (clases, horario, bitácora)');
  check(Array.isArray(laptop.frame.get('classSessions')), 'la laptop conserva su copia local de lo retirado');
  const key = laptop.frame.get('syncKey');
  check(typeof key === 'string' && key.length >= 40 && key === tablet.frame.get('syncKey'), 'los dos comparten la clave del canal cifrado');
  check(m.writes <= 4, `pocas escrituras para el primer encuentro (${m.writes})`);

  // --- 2. Un cambio, al instante ---
  console.log('\n 2. Una tarea nueva en la laptop');
  before = counters();
  add(laptop, 'tasks', { id: 't4', title: 'Practicar integrales', courseId: 'c1' });
  timing('tarea nueva → tablet', await until(() => !!find(tablet, 'tasks', 't4')));
  check(await settle(), 'se calma');
  m = since(before);
  traffic('tráfico', m);
  check(m.by.every((name) => name === 'laptop') && m.writes === 1, `una sola escritura y de quien hizo el cambio (${m.by.join(', ') || 'ninguna'})`);
  check(m.reads === 0, `la tablet no baja el respaldo: ya lo tenía todo por el canal (${m.reads} lecturas)`);
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);

  // --- 2b. Un cambio justo mientras se sube el anterior ---
  console.log('\n 2b. Un cambio llega justo mientras se sube el anterior');
  before = counters();
  let provoked = false;
  cloud.onWrite = (dev) => {
    if (dev !== laptop || provoked) return;
    provoked = true;
    edit(laptop, 'tasks', 't2', { title: 'Cambiado durante la subida' });
  };
  edit(laptop, 'tasks', 't3', { title: 'Ensayo (antes de la subida)' });
  check(await settle(), 'se calma');
  cloud.onWrite = null;
  const inCloud = (cloud.row?.data?.data?.tasks ?? []).find((task) => task.id === 't2')?.title;
  check(provoked && inCloud === 'Cambiado durante la subida', `la nube también recibe el segundo cambio (${inCloud})`);
  check(find(tablet, 'tasks', 't2')?.title === 'Cambiado durante la subida', 'y la tablet lo tiene');
  traffic('tráfico', since(before));

  // --- 2c. La interfaz reescribe una lista igual, en otro orden ---
  console.log('\n 2c. La interfaz reescribe las tareas en otro orden (sin cambiar ninguna)');
  before = counters();
  laptop.frame.put('tasks', [...laptop.frame.get('tasks')].reverse());
  check(await settle(), 'se calma');
  m = since(before);
  traffic('tráfico', m);
  check(m.writes === 0 && m.delta === 0, `nada que subir ni que anunciar (${m.writes} escrituras, ${m.delta} mensajes)`);

  // --- 3. Ráfaga: 25 cambios en 3 s ---
  console.log('\n 3. Ráfaga de 25 cambios en 3 segundos');
  before = counters();
  // Cada 20 ms se mira qué paso ve la tablet: el mayor retraso es lo que el
  // usuario notaría mirando las dos pantallas mientras escribe.
  const stepOf = (dev) => Number(/paso (\d+)/.exec(find(dev, 'tasks', 't1')?.title ?? '')?.[1] ?? 0);
  const editedAt = [];
  let worstLag = 0;
  const watcher = setInterval(() => {
    const seen = stepOf(tablet);
    const pending = editedAt.findIndex((at, index) => index + 1 > seen);
    if (pending >= 0) worstLag = Math.max(worstLag, Math.round(performance.now() - editedAt[pending]));
  }, 20);
  for (let i = 1; i <= 25; i++) {
    edit(laptop, 'tasks', 't1', { title: `Resolver la guía 3 (paso ${i})` });
    editedAt.push(performance.now());
    await sleep(120);
  }
  timing('último cambio de la ráfaga → tablet', await until(() => stepOf(tablet) === 25));
  clearInterval(watcher);
  timing('mayor retraso de la tablet durante la ráfaga', worstLag);
  check(await settle(), 'se calma');
  m = since(before);
  traffic('tráfico', m);
  check(m.writes <= 4, `la nube recibe pocas escrituras (${m.writes}), no una por cambio`);
  check(worstLag <= 800, `durante la ráfaga la tablet nunca va más de 0,8 s por detrás (${worstLag} ms)`);
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);

  // --- 4. Registros distintos a la vez ---
  console.log('\n 4. Cada uno cambia una tarea distinta, a la vez');
  before = counters();
  edit(laptop, 'tasks', 't2', { title: 'Leer el capítulo 4 y resumir' });
  edit(tablet, 'tasks', 't3', { title: 'Ensayo (borrador)' });
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(find(laptop, 'tasks', 't3')?.title === 'Ensayo (borrador)' && find(tablet, 'tasks', 't2')?.title === 'Leer el capítulo 4 y resumir', 'se conservan los dos cambios');
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);

  // --- 5. El mismo registro casi a la vez ---
  console.log('\n 5. Los dos cambian la MISMA tarea casi a la vez');
  before = counters();
  edit(laptop, 'tasks', 't1', { title: 'Versión de la laptop' });
  await sleep(80);
  edit(tablet, 'tasks', 't1', { title: 'Versión de la tablet' });
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  const winner = find(laptop, 'tasks', 't1')?.title;
  check(winner === find(tablet, 'tasks', 't1')?.title, `terminan iguales: «${winner}»`);
  check(winner === 'Versión de la tablet', 'gana el cambio más reciente');

  // --- 6. Borrar ---
  console.log('\n 6. La tablet borra un hábito');
  before = counters();
  drop(tablet, 'habits', 'h2');
  timing('hábito borrado → laptop', await until(() => !find(laptop, 'habits', 'h2')));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(!find(laptop, 'habits', 'h2') && !find(tablet, 'habits', 'h2'), 'desaparece en los dos');
  check(cloud.row?.data?.meta?.collections?.habits?.h2?.d !== undefined, 'la nube guarda la lápida (no resucita desde un equipo rezagado)');

  // --- 7. Sin conexión ---
  console.log('\n 7. La tablet trabaja sin conexión');
  setOffline(tablet, true);
  await sleep(200);
  before = counters();
  add(tablet, 'studySessions', { id: 's2', courseId: 'c2', start: '2026-10-13T16:00:00.000Z', minutes: 25 });
  edit(tablet, 'localEvents', 'e1', { title: 'Examen parcial (aula 204)' });
  await sleep(300);
  drop(laptop, 'tasks', 't2');
  add(laptop, 'tasks', { id: 't5', title: 'Mapa conceptual', courseId: 'c2' });
  edit(laptop, 'courses', 'c2', { name: 'Historia del Perú' });
  await settle();
  check(!find(tablet, 'tasks', 't5'), 'sin conexión, la tablet no recibe nada (y no falla)');
  setOffline(tablet, false);
  timing('reconexión → tablet al día', await until(() => !!find(tablet, 'tasks', 't5') && !!find(laptop, 'studySessions', 's2')));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(!!find(laptop, 'studySessions', 's2') && find(laptop, 'localEvents', 'e1')?.title === 'Examen parcial (aula 204)', 'lo hecho sin conexión llega a la laptop');
  check(!find(tablet, 'tasks', 't2') && find(tablet, 'courses', 'c2')?.name === 'Historia del Perú', 'lo hecho en la laptop llega a la tablet');
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo ${JSON.stringify(differences(laptop, tablet))}`);

  // --- 8. Playlists con bibliotecas distintas ---
  console.log('\n 8. Playlists: cada dispositivo con su propia música');
  laptop.frame.songs([
    { id: 'L1', title: 'Alpha', artist: 'Ana', fileName: 'alpha.mp3' },
    { id: 'L2', title: 'Beta', artist: 'Bruno', fileName: 'beta.mp3' },
    { id: 'L3', title: 'Gamma', artist: 'Gala', fileName: 'gamma.mp3' },
  ]);
  tablet.frame.songs([
    { id: 'T9', title: 'ALPHA', artist: 'ana', fileName: 'Alpha (1).mp3' },
    { id: 'T8', title: 'Beta', artist: 'Bruno', fileName: 'beta.m4a' },
    { id: 'T7', title: 'Delta', artist: 'Dora', fileName: 'delta.mp3' },
  ]);
  before = counters();
  laptop.frame.put('playlists', [
    { id: 'p1', name: 'Estudio', songIds: ['L1', 'L2', 'L3'], order: 0 },
    { id: 'p2', name: 'Gimnasio', songIds: ['L2'], order: 1 },
  ]);
  timing('playlist nueva → tablet', await until(() => !!find(tablet, 'playlists', 'p1')));
  check(await settle(), 'se calma');
  const p1 = find(tablet, 'playlists', 'p1');
  check(canonical(p1?.songIds) === canonical(['T9', 'T8', 'k:gamma\u001fgala']), `la tablet la ve con SUS canciones (${JSON.stringify(p1?.songIds)})`);
  tablet.frame.put('playlists', [
    { id: 'p1', name: 'Estudio', songIds: ['T8', 'k:gamma\u001fgala', 'T9', 'T7'], order: 1 },
    { id: 'p2', name: 'Gimnasio', songIds: ['T8'], order: 0 },
  ]);
  timing('orden nuevo → laptop', await until(() => find(laptop, 'playlists', 'p1')?.order === 1));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  const back = find(laptop, 'playlists', 'p1');
  check(canonical(back?.songIds) === canonical(['L2', 'L3', 'L1', 'k:delta\u001fdora']), `la laptop recibe el orden con las suyas (${JSON.stringify(back?.songIds)})`);
  check(find(laptop, 'playlists', 'p2')?.order === 0, 'el orden de las playlists también viaja');
  check(differences(laptop, tablet).length === 0, 'los dos tienen lo mismo (en la forma que viaja)');

  console.log('\n 8b. La tablet importa después una canción que ya estaba en la playlist');
  before = counters();
  tablet.frame.songs([
    { id: 'T9', title: 'ALPHA', artist: 'ana', fileName: 'Alpha (1).mp3' },
    { id: 'T8', title: 'Beta', artist: 'Bruno', fileName: 'beta.m4a' },
    { id: 'T7', title: 'Delta', artist: 'Dora', fileName: 'delta.mp3' },
    { id: 'T6', title: 'Gamma', artist: 'Gala', fileName: 'gamma.flac' },
  ]);
  check(tablet.frame.localize(), 'la clave pasa al id de la canción de aquí');
  check(canonical(find(tablet, 'playlists', 'p1')?.songIds) === canonical(['T8', 'T6', 'T9', 'T7']), `y aparece en su sitio (${JSON.stringify(find(tablet, 'playlists', 'p1')?.songIds)})`);
  check(await settle(), 'se calma');
  m = since(before);
  traffic('tráfico', m);
  check(m.writes === 0 && m.delta === 0, `lo que viaja no cambia: nada que subir (${m.writes} escrituras, ${m.delta} mensajes)`);

  // --- 9. Ajustes de la cuenta ---
  console.log('\n 9. Idioma y proporción de las imágenes');
  before = counters();
  tablet.frame.put('appSettings', { lang: 'en', cardRatio: 1.3333 });
  timing('ajustes → laptop', await until(() => laptop.frame.get('appSettings')?.lang === 'en'));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);

  // --- 9b. Favoritos de la Biblioteca (1.9.2) ---
  console.log('\n 9b. Favoritos de la Biblioteca: marcar en la laptop, quitar en la tablet');
  before = counters();
  const starred = (dev) => (dev.frame.get('loreFavorites') ?? []).map((entry) => entry.id).sort().join(',');
  laptop.frame.put('loreFavorites', [{ id: 'ib-0a1b2c3d4e5f' }, { id: 'ib-112233445566' }]);
  timing('favoritos → tablet', await until(() => starred(tablet) === 'ib-0a1b2c3d4e5f,ib-112233445566'));
  check(await settle(), 'se calma');
  tablet.frame.put('loreFavorites', [{ id: 'ib-112233445566' }]);
  timing('favorito quitado → laptop', await until(() => starred(laptop) === 'ib-112233445566'));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(starred(laptop) === 'ib-112233445566' && starred(tablet) === 'ib-112233445566', 'los dos acaban con el mismo favorito');
  check(cloud.row?.data?.meta?.collections?.loreFavorites?.['ib-0a1b2c3d4e5f']?.d !== undefined, 'y la nube guarda la lápida del que se quitó');
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);

  // --- 10. Mensaje ajeno en el canal ---
  console.log('\n10. Un mensaje que no es de la cuenta llega al canal');
  before = counters();
  for (const channel of bus.of(tablet)) bus.deliver(channel, 'delta', { v: 1, from: 'intruso', iv: 'AAAAAAAAAAAAAAAA', c: 'SG9sYQ==' });
  check(await settle(), 'se calma');
  check(differences(laptop, tablet).length === 0, 'se ignora: nada cambia');
  add(laptop, 'tasks', { id: 't6', title: 'Después del intruso', courseId: 'c1' });
  timing('cambio siguiente → tablet', await until(() => !!find(tablet, 'tasks', 't6')));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));

  // --- 11. Android duerme la app ---
  console.log('\n11. La tablet pasa a segundo plano (Android cierra el canal)');
  putToSleep(tablet);
  await sleep(300);
  before = counters();
  edit(laptop, 'habits', 'h1', { log: ['2026-10-12', '2026-10-13'] });
  await settle();
  check(find(tablet, 'habits', 'h1')?.log?.length === 1, 'dormida, no recibe');
  wakeUp(tablet);
  timing('al volver al frente → tablet al día', await until(() => find(tablet, 'habits', 'h1')?.log?.length === 2));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);

  // --- 12. Quietos: nada viaja ---
  console.log('\n12. Diez segundos sin tocar nada');
  before = counters();
  await sleep(10_000);
  m = since(before);
  traffic('tráfico', m);
  check(m.writes === 0 && m.reads === 0, 'sin cambios no se sube ni se baja nada');

  check(laptop.frame.reported().length === 0 && tablet.frame.reported().length === 0, 'ningún fallo anotado en el registro de errores');
  shutdown();
}

async function threeDevices() {
  console.log('\n▶ Tres dispositivos (laptop, tablet y celular)');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet');
  const phone = device('celular');
  load(laptop, fixture());
  laptop.frame.start();
  await sleep(100);
  tablet.frame.start();
  phone.frame.start();
  check(await settle(), 'se calma');
  check(differences(laptop, tablet).length === 0 && differences(laptop, phone).length === 0, 'los tres tienen lo mismo');

  console.log('\n 1. Un cambio llega a los otros dos');
  let before = counters();
  add(laptop, 'localEvents', { id: 'e2', title: 'Feria de ciencias', start: '2026-10-30', allDay: true });
  timing('evento nuevo → tablet', await until(() => !!find(tablet, 'localEvents', 'e2')));
  timing('evento nuevo → celular', await until(() => !!find(phone, 'localEvents', 'e2')));
  check(await settle(), 'se calma');
  const m = since(before);
  traffic('tráfico', m);
  check(m.writes === 1 && m.reads === 0, `una escritura y nadie baja el respaldo (${m.writes} escrituras, ${m.reads} lecturas)`);
  check(differences(laptop, tablet).length === 0 && differences(laptop, phone).length === 0, 'los tres tienen lo mismo');

  console.log('\n 2. El celular, sin conexión, edita una tarea que luego se borra en la laptop');
  setOffline(phone, true);
  await sleep(200);
  before = counters();
  edit(phone, 'tasks', 't3', { title: 'Ensayo (editado sin conexión)' });
  await sleep(500);
  drop(laptop, 'tasks', 't3');
  drop(tablet, 'habits', 'h1');
  await settle();
  setOffline(phone, false);
  timing('reconexión → celular al día', await until(() => !find(phone, 'habits', 'h1') && !find(phone, 'tasks', 't3')));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(
    [laptop, tablet, phone].every((dev) => !find(dev, 'tasks', 't3')),
    'gana el borrado, que fue posterior a la edición (la marca es la hora de la edición, no la de la reconexión)'
  );
  check(differences(laptop, tablet).length === 0 && differences(laptop, phone).length === 0, `los tres tienen lo mismo ${JSON.stringify(differences(laptop, phone))}`);
  shutdown();
}

async function clockSkew() {
  console.log('\n▶ Relojes distintos: la tablet va dos minutos atrasada');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet', 'actual', { clockOffset: -120_000 });
  load(laptop, fixture());
  laptop.frame.start();
  await sleep(100);
  tablet.frame.start();
  check(await settle(), 'se calma');

  console.log('\n 1. La tablet edita lo último que llegó de la laptop');
  const before = counters();
  edit(laptop, 'tasks', 't1', { title: 'Primero en la laptop' });
  await until(() => find(tablet, 'tasks', 't1')?.title === 'Primero en la laptop');
  await settle();
  edit(tablet, 'tasks', 't1', { title: 'Después en la tablet' });
  timing('edición de la tablet → laptop', await until(() => find(laptop, 'tasks', 't1')?.title === 'Después en la tablet'));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(
    [laptop, tablet].every((dev) => find(dev, 'tasks', 't1')?.title === 'Después en la tablet'),
    'gana la edición de la tablet aunque su reloj la haga «anterior» (la editó después de verla)'
  );
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);

  console.log('\n 2. Un celular con el reloj un día adelantado (2.0.5): la hora la pone la nube');
  const ahead = device('celular', 'actual', { clockOffset: 86_400_000 });
  ahead.frame.start();
  check(await settle(), 'se calma');
  setOffline(ahead, true);
  edit(ahead, 'tasks', 't2', { title: 'Celular, por la mañana' });
  await sleep(700);
  edit(laptop, 'tasks', 't2', { title: 'Laptop, por la tarde' });
  await settle();
  setOffline(ahead, false);
  check(await settle(), 'se calma');
  check([laptop, tablet, ahead].every((dev) => find(dev, 'tasks', 't2')?.title === 'Laptop, por la tarde'), 'gana lo que se hizo después, diga lo que diga su reloj');
  const reads = cloud.reads;
  edit(laptop, 'tasks', 't2', { title: 'Al instante' });
  check((await until(() => find(ahead, 'tasks', 't2')?.title === 'Al instante', 1500)) !== null, 'y le llega al instante por el canal');
  check((await settle()) && cloud.reads === reads, `sin bajar la cuenta entera (${cloud.reads - reads} lecturas)`);

  console.log('\n 3. Setenta días adelantado: no tira las lápidas de los demás');
  const lost = device('viejo', 'actual', { clockOffset: 70 * 86_400_000 });
  drop(laptop, 'tasks', 't3');
  await settle();
  lost.frame.start();
  await settle();
  edit(lost, 'tasks', 't2', { title: 'Desde el del reloj loco' });
  check(await settle(), 'se calma');
  check(!!cloud.row.data.meta.collections.tasks.t3?.d, 'la lápida de lo recién borrado sigue en la nube');
  check(cloud.row.updated_at < new Date(Date.now() + 60_000).toISOString(), 'y la fila lleva la hora de verdad');
  shutdown();
}

async function withOldVersion() {
  console.log('\n▶ Convivencia: laptop con la 1.6.9 y tablet aún con la 1.6.7 (móvil 1.1.3)');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet-1.6.7', '1.6.7');
  load(laptop, fixture());
  // La tablet ya sincronizaba con la 1.6.7: tiene lo mismo (sin lo nuevo de la 1.6.8).
  const old = fixture();
  delete old.studyVideos;
  delete old.imageRefs;
  delete old.appSettings;
  load(tablet, old);
  laptop.frame.songs([{ id: 'L1', title: 'Alpha', artist: 'Ana', fileName: 'alpha.mp3' }]);
  laptop.frame.put('playlists', [{ id: 'p1', name: 'Estudio', songIds: ['L1'], order: 0 }]);

  console.log('\n 1. Arrancan los dos');
  let before = counters();
  tablet.frame.start();
  await sleep(300);
  laptop.frame.start();
  const calm = await settle(20_000);
  check(calm, 'se calma (sin escrituras de ida y vuelta entre versiones)');
  let m = since(before);
  traffic('tráfico', m);
  const shared = Object.keys(tablet.frame.cloudForm()).filter((key) => !RETIRED.has(key));
  check(differences(laptop, tablet, shared).length === 0, `los dos tienen lo mismo ${JSON.stringify(differences(laptop, tablet, shared))}`);

  console.log('\n 2. Cambios en cada uno');
  before = counters();
  add(laptop, 'tasks', { id: 't9', title: 'Desde la 1.6.9', courseId: 'c1' });
  timing('1.6.9 → 1.6.7', await until(() => !!find(tablet, 'tasks', 't9')));
  await settle(20_000);
  edit(tablet, 'tasks', 't1', { title: 'Desde la 1.6.7' });
  timing('1.6.7 → 1.6.9', await until(() => find(laptop, 'tasks', 't1')?.title === 'Desde la 1.6.7'));
  check(await settle(20_000), 'se calma');
  m = since(before);
  traffic('tráfico', m);
  check(differences(laptop, tablet, shared).length === 0, 'los dos tienen lo mismo');
  const data = cloud.row?.data?.data ?? {};
  check(Array.isArray(data.studyVideos) && Array.isArray(data.imageRefs) && !!data.appSettings && !!data.syncKey, 'lo nuevo de la 1.6.8 sobrevive a las escrituras de la 1.6.7');
  check(canonical(find(tablet, 'playlists', 'p1')?.songIds) === canonical(['k:alpha\u001fana']), 'la playlist llega a la 1.6.7 con la clave de la canción, intacta');
  check(Array.isArray(tablet.frame.get('classSessions')), 'la 1.6.7 conserva lo suyo retirado');

  console.log('\n 3. Diez segundos sin tocar nada');
  before = counters();
  await sleep(10_000);
  m = since(before);
  traffic('tráfico', m);
  check(m.writes === 0, 'nadie escribe sin cambios');
  shutdown();
}

async function oldPair() {
  console.log('\n▶ Referencia: dos dispositivos con la 1.6.7 (lo que Diego vio)');
  resetWorld();
  const laptop = device('laptop-1.6.7', '1.6.7');
  const tablet = device('tablet-1.6.7', '1.6.7');
  const data = fixture();
  delete data.studyVideos;
  delete data.imageRefs;
  delete data.appSettings;
  load(laptop, data);
  laptop.frame.start();
  tablet.frame.start();
  await settle(8_000);
  const before = counters();
  add(laptop, 'tasks', { id: 't4', title: 'Practicar integrales', courseId: 'c1' });
  timing('1.6.7: tarea nueva → tablet', await until(() => !!find(tablet, 'tasks', 't4')));
  await sleep(8_000);
  const m = since(before);
  traffic('tráfico en 8 s tras UN cambio', m);
  console.log(`    (${m.writes > 4 ? 'se reenvían el respaldo sin parar' : 'se calma'})`);
  shutdown();
}

async function favorites() {
  console.log('\n▶ El corazón de las canciones (1.6.9)');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet');
  load(laptop, fixture());
  laptop.frame.start();
  await sleep(120);
  tablet.frame.start();
  check(await settle(), 'primer encuentro: se calma');

  const alpha = 'k:alpha\u001fana';
  const beta = 'k:beta\u001fbruno';
  const has = (dev, key) => (dev.frame.get('songFavorites') ?? []).some((entry) => entry.id === key);

  console.log('\n 1. Corazón en la laptop');
  let before = counters();
  laptop.frame.put('songFavorites', [{ id: alpha }]);
  timing('corazón → tablet', await until(() => has(tablet, alpha)));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));

  console.log('\n 2. Otro en la tablet y quitar el primero en la laptop');
  before = counters();
  tablet.frame.put('songFavorites', [...(tablet.frame.get('songFavorites') ?? []), { id: beta }]);
  timing('corazón de la tablet → laptop', await until(() => has(laptop, beta)));
  laptop.frame.put('songFavorites', (laptop.frame.get('songFavorites') ?? []).filter((entry) => entry.id !== alpha));
  timing('corazón quitado → tablet', await until(() => !has(tablet, alpha)));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);
  if (differences(laptop, tablet).length > 0) {
    const show = (dev) => `${dev.name}: ${JSON.stringify(dev.frame.get('songFavorites'))} marcas ${JSON.stringify(dev.frame.get('syncMeta')?.collections?.songFavorites ?? null)} base ${JSON.stringify(dev.frame.get('lastSyncedSnapshot')?.collections?.songFavorites ?? null)}`;
    console.log(`    ${show(laptop)}\n    ${show(tablet)}\n    nube: ${JSON.stringify(cloud.row?.data?.data?.songFavorites)} marcas ${JSON.stringify(cloud.row?.data?.meta?.collections?.songFavorites)}`);
  }
  check(has(tablet, beta) && !has(tablet, alpha), 'la tablet tiene el corazón nuevo y no el quitado');

  // Lo que Diego vio el 13-oct (1.7.1): a veces el corazón puesto en la
  // laptop no llegaba al celular, o al revés. Toques seguidos, relojes
  // distintos, los dos a la vez y el celular dormido.
  const toggle = (dev, key, on) =>
    dev.frame.put(
      'songFavorites',
      on
        ? [...(dev.frame.get('songFavorites') ?? []).filter((entry) => entry.id !== key), { id: key }]
        : (dev.frame.get('songFavorites') ?? []).filter((entry) => entry.id !== key)
    );
  const same = (key, on) => [laptop, tablet].every((dev) => has(dev, key) === on);

  console.log('\n 3. Tres toques seguidos en la laptop (poner, quitar, poner) en medio segundo');
  const gamma = 'k:gamma\u001fgaby';
  before = counters();
  toggle(laptop, gamma, true);
  await sleep(150);
  toggle(laptop, gamma, false);
  await sleep(150);
  toggle(laptop, gamma, true);
  timing('corazón → tablet', await until(() => has(tablet, gamma)));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(same(gamma, true), 'los dos acaban con el corazón puesto');
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);

  console.log('\n 4. Poner, quitar y poner en la laptop, esperando a que cada toque llegue');
  before = counters();
  toggle(laptop, gamma, false);
  timing('quitado → tablet', await until(() => !has(tablet, gamma)));
  toggle(laptop, gamma, true);
  timing('puesto otra vez → tablet', await until(() => has(tablet, gamma)));
  toggle(laptop, gamma, false);
  timing('quitado otra vez → tablet', await until(() => !has(tablet, gamma)));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(same(gamma, false), `los dos acaban sin el corazón (laptop ${has(laptop, gamma)}, tablet ${has(tablet, gamma)})`);

  console.log('\n 5. La tablet lo quita y la laptop lo vuelve a poner en el acto');
  const delta = 'k:delta\u001fdiego';
  toggle(laptop, delta, true);
  await until(() => has(tablet, delta));
  check(await settle(), 'se calma');
  before = counters();
  toggle(tablet, delta, false);
  await until(() => !has(laptop, delta));
  toggle(laptop, delta, true);
  timing('puesto de nuevo → tablet', await until(() => has(tablet, delta)));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(same(delta, true), 'manda el último toque: los dos con el corazón');

  console.log('\n 6. Los dos tocan el mismo corazón a la vez');
  const epsilon = 'k:epsilon\u001felena';
  toggle(laptop, epsilon, true);
  await until(() => has(tablet, epsilon));
  check(await settle(), 'se calma');
  before = counters();
  toggle(tablet, epsilon, false);
  toggle(laptop, epsilon, false);
  toggle(laptop, epsilon, true);
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(has(laptop, epsilon) === has(tablet, epsilon), `los dos acaban igual (${has(laptop, epsilon) ? 'con' : 'sin'} corazón)`);
  check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo${differences(laptop, tablet).length ? ` (difieren: ${differences(laptop, tablet).join(', ')})` : ''}`);

  console.log('\n 7. Un celular con el reloj dos minutos atrasado quita lo que la laptop acaba de poner');
  const phone = device('celular', 'actual', { clockOffset: -120_000 });
  phone.frame.start();
  check(await settle(), 'el celular entra y se calma');
  const zeta = 'k:zeta\u001fzoe';
  before = counters();
  toggle(laptop, zeta, true);
  await until(() => has(phone, zeta));
  toggle(phone, zeta, false);
  timing('quitado desde el celular → laptop', await until(() => !has(laptop, zeta)));
  timing('… y → tablet', await until(() => !has(tablet, zeta)));
  toggle(laptop, zeta, true);
  timing('puesto de nuevo en la laptop → celular', await until(() => has(phone, zeta)));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check([laptop, tablet, phone].every((dev) => has(dev, zeta)), 'los tres acaban con el corazón');
  check(differences(laptop, phone).length === 0 && differences(laptop, tablet).length === 0, 'los tres tienen lo mismo');

  console.log('\n 8. El celular dormido mientras la laptop pone y quita');
  const eta = 'k:eta\u001feva';
  before = counters();
  putToSleep(phone);
  toggle(laptop, eta, true);
  await until(() => has(tablet, eta));
  toggle(laptop, zeta, false);
  await until(() => !has(tablet, zeta));
  check(await settle(), 'se calma sin el celular');
  wakeUp(phone);
  timing('al despertar, el corazón nuevo llega', await until(() => has(phone, eta)));
  timing('… y el quitado se quita', await until(() => !has(phone, zeta)));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(differences(laptop, phone).length === 0, 'laptop y celular tienen lo mismo');

  console.log('\n 9. El celular toca y se duerme en el acto');
  const theta = 'k:theta\u001ftomas';
  before = counters();
  toggle(phone, theta, true);
  putToSleep(phone);
  timing('el corazón del celular llega a la laptop', await until(() => has(laptop, theta), 20_000));
  wakeUp(phone);
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check([laptop, tablet, phone].every((dev) => has(dev, theta)), 'los tres acaban con el corazón');
  shutdown();
}

async function withPrevious() {
  console.log('\n▶ Convivencia: laptop con la 1.6.9 y tablet aún con la 1.6.8 (móvil 1.1.4)');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet-1.6.8', '1.6.8');
  load(laptop, fixture());
  load(tablet, fixture());
  const alpha = 'k:alpha\u001fana';

  console.log('\n 1. Arrancan los dos');
  let before = counters();
  tablet.frame.start();
  await sleep(300);
  laptop.frame.start();
  check(await settle(20_000), 'se calma (sin escrituras de ida y vuelta entre versiones)');
  traffic('tráfico', since(before));

  console.log('\n 2. Corazón en la 1.6.9; la 1.6.8 sigue editando');
  before = counters();
  laptop.frame.put('songFavorites', [{ id: alpha }]);
  check(await settle(20_000), 'se calma');
  for (let i = 1; i <= 3; i++) {
    edit(tablet, 'tasks', 't1', { title: `Desde la 1.6.8 (${i})` });
    timing(`edición ${i} de la 1.6.8 → 1.6.9`, await until(() => find(laptop, 'tasks', 't1')?.title === `Desde la 1.6.8 (${i})`));
    check(await settle(20_000), 'se calma');
  }
  const m = since(before);
  traffic('tráfico', m);
  const cloudFavorites = cloud.row?.data?.data?.songFavorites ?? [];
  check(cloudFavorites.some((entry) => entry.id === alpha), 'el corazón sigue en la nube aunque la 1.6.8 suba sin conocerlo');
  check((laptop.frame.get('songFavorites') ?? []).some((entry) => entry.id === alpha), 'y en la laptop');
  // Por cada edición de la 1.6.8: ella sube sin el corazón, la 1.6.9 lo repone
  // y la 1.6.8 vuelve a escribir para aplanar sus marcas (3 en vez de 1). El
  // corazón nuevo: 2. Acotado, y se acaba en cuanto la tablet se actualiza.
  check(m.writes <= 2 + 3 * 3, `escrituras acotadas (${m.writes} de 11 como mucho)`);

  console.log('\n 3. Diez segundos sin tocar nada');
  before = counters();
  await sleep(10_000);
  const quiet = since(before);
  traffic('tráfico', quiet);
  check(quiet.writes === 0, 'nadie escribe sin cambios');
  shutdown();
}

async function futureKeys() {
  console.log('\n▶ Una clave de una versión más nueva (desde la 1.6.9 nadie la pierde)');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet');
  load(laptop, fixture());
  laptop.frame.start();
  await sleep(120);
  tablet.frame.start();
  check(await settle(), 'primer encuentro: se calma');

  // Otro dispositivo, con una versión futura, escribió una colección nueva.
  const row = cloud.row;
  const at = new Date().toISOString();
  row.data.data.futureThing = [{ id: 'f1', v: 1 }];
  row.data.meta.collections.futureThing = { f1: { u: at }, f0: { d: at } };
  row.updated_at = at;
  laptop.frame.setVisible(false);
  laptop.frame.setVisible(true); // al volver al frente, sonda: la nube cambió
  check(await settle(), 'se calma');

  const before = counters();
  edit(laptop, 'tasks', 't1', { title: 'Subida sin bajar' });
  check(await settle(), 'se calma');
  edit(tablet, 'tasks', 't2', { title: 'Y otra desde la tablet' });
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  const after = cloud.row?.data;
  check(canonical(after?.data?.futureThing) === canonical([{ id: 'f1', v: 1 }]), 'sus datos siguen en la nube');
  check(canonical(after?.meta?.collections?.futureThing) === canonical({ f1: { u: at }, f0: { d: at } }), 'con sus marcas y su lápida intactas');
  shutdown();
}

async function images() {
  console.log('\n▶ Imágenes de la galería entre dos dispositivos (asignaturas, colecciones y playlists)');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet');
  const data = fixture();
  delete data.imageRefs;
  load(laptop, data);
  laptop.frame.start();
  await sleep(120);
  tablet.frame.start();
  check(await settle(), 'primer encuentro: se calma');

  const picture = '/native_pictures/ciudades/central-park.webp';
  const crop = [0, 0.126, 1, 0.748];
  const out = [1280, 494];
  const sides = [
    [laptop, tablet, 'courseImage_c1', 'asignatura'],
    [tablet, laptop, 'spaceImage_sp1', 'colección'],
    [laptop, tablet, 'playlistImage_p1', 'playlist'],
  ];
  for (const [from, to, key, what] of sides) {
    console.log(`\n Imagen de ${what}: ${from.name} → ${to.name}`);
    const before = counters();
    await from.frame.setImage(key, 'data:image/jpeg;base64,ZWxlZ2lkYQ==', { native: picture, crop, out });
    const ms = await until(async () => to.frame.imageEvents().includes(key) && (await to.frame.image(key)));
    timing(`imagen de ${what} → ${to.name}`, ms);
    const record = await to.frame.image(key);
    const drawn = record ? JSON.parse(atob(record.dataUrl.split(',')[1])) : null;
    check(!!record && JSON.stringify(drawn?.box) === JSON.stringify([0, 83, 1280, 494, 0, 0, 1280, 494]), `${to.name} rehace el mismo encuadre (${JSON.stringify(drawn)})`);
    check(await settle(), 'se calma');
    traffic('tráfico', since(before));
  }

  console.log('\n Quitar la imagen de la asignatura en la tablet');
  await tablet.frame.setImage('courseImage_c1', null);
  const gone = await until(async () => (await laptop.frame.image('courseImage_c1')) === null);
  timing('quitar imagen → laptop', gone);
  check((await laptop.frame.image('courseImage_c1')) === null, 'la laptop también la quita');
  check(await settle(), 'se calma');
  shutdown();
}

// ------------------------------------------------------------
// Playlists entre tres dispositivos (1.7.3): lo que hace la interfaz
// ------------------------------------------------------------
// Cada dispositivo tiene SU música (ids distintos; en la laptop y el celular,
// dos copias de «Intro» de la misma banda, como un disco doble). Los mandos de
// abajo hacen lo mismo que la interfaz: `persistOrder` de
// PlaylistDetailsClient y `reorderPlaylists` de CourseContext.

function setLibrary(dev, list) {
  dev.library = Object.fromEntries(list.map((song) => [song.id, song]));
  dev.frame.songs(list);
  dev.frame.localize();
}

/** Como `byOrder` de CourseContext: por `order` y, a igualdad, como vienen. */
const byOrder = (list) =>
  list
    .map((playlist, index) => ({ playlist, index }))
    .sort((a, b) => (a.playlist.order ?? Infinity) - (b.playlist.order ?? Infinity) || a.index - b.index)
    .map(({ playlist }) => playlist);

/** Arrastrar canciones en una playlist: se reordenan los huecos de las que se ven. */
function reorderSongs(dev, playlistId, visibleOrder) {
  const lists = dev.frame.get('playlists') ?? [];
  const playlist = lists.find((p) => p.id === playlistId);
  let next = 0;
  const songIds = playlist.songIds.map((id) => (dev.library?.[id] ? visibleOrder[next++] ?? id : id));
  dev.frame.put('playlists', lists.map((p) => (p.id === playlistId ? { ...p, songIds } : p)));
}

/** Arrastrar playlists en el menú: lo de la interfaz (solo cambian las que se mueven). */
function reorderPlaylistsAs(dev, orderedIds) {
  const lists = byOrder(dev.frame.get('playlists') ?? []);
  const minimal = dev.frame.reorderPlaylists(lists, orderedIds);
  if (minimal) return dev.frame.put('playlists', minimal);
  // Hasta la 1.7.2: se renumeraban todas.
  const byId = new Map(lists.map((p) => [p.id, p]));
  const next = orderedIds.map((id) => byId.get(id)).filter(Boolean);
  for (const p of lists) if (!orderedIds.includes(p.id)) next.push(p);
  dev.frame.put('playlists', next.map((p, order) => (p.order === order ? p : { ...p, order })));
}

const titlesIn = (dev, playlistId) =>
  (find(dev, 'playlists', playlistId)?.songIds ?? [])
    .filter((id) => dev.library?.[id])
    .map((id) => dev.library[id].title + (dev.library[id].disc ?? ''));
const playlistOrder = (dev) => byOrder(dev.frame.get('playlists') ?? []).map((p) => p.id);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function playlistsAcross() {
  console.log('\n▶ Playlists entre tres dispositivos (laptop, tablet y celular)');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet');
  const phone = device('celular');
  const devices = [laptop, tablet, phone];
  setLibrary(laptop, [
    { id: 'L1', title: 'Alpha', artist: 'Ana', fileName: 'alpha.mp3' },
    { id: 'L2', title: 'Beta', artist: 'Bruno', fileName: 'beta.mp3' },
    { id: 'L3', title: 'Gamma', artist: 'Gala', fileName: 'gamma.mp3' },
    { id: 'L4', title: 'Delta', artist: 'Dora', fileName: 'delta.mp3' },
    { id: 'L5', title: 'Intro', artist: 'Banda', fileName: 'CD1/01 - Intro.mp3', disc: ' (CD1)' },
    { id: 'L6', title: 'Intro', artist: 'Banda', fileName: 'CD2/01 - Intro.mp3', disc: ' (CD2)' },
  ]);
  setLibrary(tablet, [
    { id: 'T1', title: 'Alpha', artist: 'Ana', fileName: 'alpha.m4a' },
    { id: 'T2', title: 'Beta', artist: 'Bruno', fileName: 'beta.m4a' },
    { id: 'T3', title: 'Gamma', artist: 'Gala', fileName: 'gamma.m4a' },
    { id: 'T4', title: 'Delta', artist: 'Dora', fileName: 'delta.m4a' },
  ]);
  setLibrary(phone, [
    { id: 'P1', title: 'Alpha', artist: 'Ana', fileName: 'Alpha.mp3' },
    { id: 'P2', title: 'Beta', artist: 'Bruno', fileName: 'Beta.mp3' },
    { id: 'P3', title: 'Gamma', artist: 'Gala', fileName: 'Gamma.mp3' },
    { id: 'P4', title: 'Delta', artist: 'Dora', fileName: 'Delta.mp3' },
    { id: 'P5', title: 'Intro', artist: 'Banda', fileName: 'CD1/01 - Intro.mp3', disc: ' (CD1)' },
    { id: 'P6', title: 'Intro', artist: 'Banda', fileName: 'CD2/01 - Intro.mp3', disc: ' (CD2)' },
  ]);
  load(laptop, {
    ...fixture(),
    playlists: [
      { id: 'p1', name: 'Estudio', songIds: ['L1', 'L2', 'L3', 'L4'], order: 0 },
      { id: 'p2', name: 'Gimnasio', songIds: ['L2', 'L4'], order: 1 },
      { id: 'p3', name: 'Viaje', songIds: ['L3'], order: 2 },
    ],
  });
  laptop.frame.start();
  await sleep(100);
  tablet.frame.start();
  phone.frame.start();
  check(await settle(), 'se calma');
  const allEqual = () => differences(laptop, tablet).length === 0 && differences(laptop, phone).length === 0;
  check(allEqual(), 'los tres tienen lo mismo');
  check(same(titlesIn(phone, 'p1'), ['Alpha', 'Beta', 'Gamma', 'Delta']), `el celular ve la playlist con SUS canciones (${titlesIn(phone, 'p1')})`);

  console.log('\n 1. La laptop reordena las canciones de una playlist');
  let before = counters();
  reorderSongs(laptop, 'p1', ['L4', 'L1', 'L3', 'L2']);
  const wanted = ['Delta', 'Alpha', 'Gamma', 'Beta'];
  timing('orden de canciones → celular', await until(() => same(titlesIn(phone, 'p1'), wanted)));
  timing('orden de canciones → tablet', await until(() => same(titlesIn(tablet, 'p1'), wanted)));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(devices.every((dev) => same(titlesIn(dev, 'p1'), wanted)), 'los tres ven el orden nuevo');
  check(allEqual(), 'los tres tienen lo mismo');

  console.log('\n 2. La laptop reordena las playlists del menú');
  before = counters();
  reorderPlaylistsAs(laptop, ['p3', 'p1', 'p2']);
  timing('orden de playlists → celular', await until(() => same(playlistOrder(phone), ['p3', 'p1', 'p2'])));
  timing('orden de playlists → tablet', await until(() => same(playlistOrder(tablet), ['p3', 'p1', 'p2'])));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(devices.every((dev) => same(playlistOrder(dev), ['p3', 'p1', 'p2'])), 'los tres ven el menú en el orden nuevo');
  check(allEqual(), 'los tres tienen lo mismo');

  console.log('\n 3. A la vez: el celular reordena una playlist y la tablet mueve otra en el menú');
  before = counters();
  reorderSongs(phone, 'p2', ['P4', 'P2']);
  reorderPlaylistsAs(tablet, ['p1', 'p2', 'p3']);
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(devices.every((dev) => same(titlesIn(dev, 'p2'), ['Delta', 'Beta'])), `el orden del celular llega a todos (${devices.map((d) => titlesIn(d, 'p2')).join(' | ')})`);
  check(devices.every((dev) => same(playlistOrder(dev), ['p1', 'p2', 'p3'])), `el menú de la tablet llega a todos (${devices.map(playlistOrder).join(' | ')})`);
  check(allEqual(), 'los tres tienen lo mismo');

  console.log('\n 4. A la vez: la laptop y el celular reordenan la MISMA playlist');
  before = counters();
  reorderSongs(laptop, 'p1', ['L2', 'L3', 'L1', 'L4']);
  await sleep(15);
  reorderSongs(phone, 'p1', ['P1', 'P2', 'P3', 'P4']);
  check(await settle(), 'se calma (sin ida y vuelta)');
  traffic('tráfico', since(before));
  const finalOrder = titlesIn(laptop, 'p1');
  check(same(finalOrder, ['Alpha', 'Beta', 'Gamma', 'Delta']), `gana el último que la tocó, el celular (${finalOrder})`);
  check(devices.every((dev) => same(titlesIn(dev, 'p1'), finalOrder)), 'los tres acaban igual');
  check(allEqual(), 'los tres tienen lo mismo');

  console.log('\n 5. El celular sin conexión reordena; mientras, la laptop reordena otra y la tablet añade una canción');
  setOffline(phone, true);
  await sleep(200);
  before = counters();
  reorderSongs(phone, 'p1', ['P4', 'P3', 'P2', 'P1']);
  await sleep(300);
  reorderSongs(laptop, 'p2', ['L2', 'L4']);
  edit(tablet, 'playlists', 'p3', { songIds: ['T3', 'T1'] });
  check(await settle(), 'se calma sin el celular');
  setOffline(phone, false);
  timing(
    'reconexión → celular al día',
    await until(() => same(titlesIn(phone, 'p2'), ['Beta', 'Delta']) && same(titlesIn(phone, 'p3'), ['Gamma', 'Alpha']))
  );
  timing('… y su orden llega a la laptop', await until(() => same(titlesIn(laptop, 'p1'), ['Delta', 'Gamma', 'Beta', 'Alpha'])));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(devices.every((dev) => same(titlesIn(dev, 'p1'), ['Delta', 'Gamma', 'Beta', 'Alpha'])), 'el orden hecho sin conexión llega a todos');
  check(devices.every((dev) => same(titlesIn(dev, 'p2'), ['Beta', 'Delta'])), 'y el de la laptop también');
  check(devices.every((dev) => same(titlesIn(dev, 'p3'), ['Gamma', 'Alpha'])), 'y la canción que añadió la tablet');
  check(allEqual(), `los tres tienen lo mismo ${JSON.stringify(differences(laptop, phone))}`);

  console.log('\n 6. El celular dormido mientras la laptop reordena');
  putToSleep(phone);
  await sleep(200);
  before = counters();
  reorderSongs(laptop, 'p1', ['L1', 'L4', 'L2', 'L3']);
  reorderPlaylistsAs(laptop, ['p1', 'p2', 'p3']);
  check(await settle(), 'se calma sin el celular');
  wakeUp(phone);
  timing(
    'al despertar, el orden llega',
    await until(() => same(titlesIn(phone, 'p1'), ['Alpha', 'Delta', 'Beta', 'Gamma']) && same(playlistOrder(phone), ['p1', 'p2', 'p3']))
  );
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(allEqual(), 'los tres tienen lo mismo');

  console.log('\n 7. Dos canciones con el mismo título y artista (disco doble)');
  before = counters();
  add(laptop, 'playlists', { id: 'p4', name: 'Disco doble', songIds: ['L5', 'L1', 'L6'], order: 3 });
  timing('playlist → celular', await until(() => !!find(phone, 'playlists', 'p4')));
  check(await settle(), 'se calma');
  check(titlesIn(phone, 'p4').length === 3, `el celular ve las tres (${titlesIn(phone, 'p4')})`);
  const shown = (find(phone, 'playlists', 'p4')?.songIds ?? []).filter((id) => phone.library[id]);
  reorderSongs(phone, 'p4', ['P1', ...shown.filter((id) => id !== 'P1')]);
  timing('orden del celular → laptop', await until(() => (find(laptop, 'playlists', 'p4')?.songIds ?? [])[0] === 'L1'));
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  const p4 = find(laptop, 'playlists', 'p4')?.songIds ?? [];
  check(p4.length === 3 && p4.includes('L5') && p4.includes('L6'), `la laptop conserva las dos copias (${JSON.stringify(p4)})`);
  check(find(tablet, 'playlists', 'p4')?.songIds.length === 3, `la tablet, sin esas canciones, les guarda el sitio (${JSON.stringify(find(tablet, 'playlists', 'p4')?.songIds)})`);
  check(allEqual(), `los tres tienen lo mismo ${JSON.stringify(differences(laptop, phone))}`);

  console.log('\n 8. Los tres cambian cosas distintas en el mismo instante');
  before = counters();
  add(laptop, 'tasks', { id: 't-laptop', title: 'Tarea de la laptop', courseId: 'c1' });
  add(tablet, 'tasks', { id: 't-tablet', title: 'Tarea de la tablet', courseId: 'c2' });
  add(phone, 'tasks', { id: 't-celular', title: 'Tarea del celular', courseId: 'c1' });
  reorderSongs(laptop, 'p1', ['L3', 'L2', 'L4', 'L1']);
  edit(tablet, 'playlists', 'p3', { name: 'Viaje largo' });
  reorderSongs(phone, 'p2', ['P4', 'P2']);
  check(await settle(), 'se calma');
  traffic('tráfico', since(before));
  check(
    devices.every((dev) => ['t-laptop', 't-tablet', 't-celular'].every((id) => !!find(dev, 'tasks', id))),
    'las tres tareas nuevas están en los tres'
  );
  check(devices.every((dev) => same(titlesIn(dev, 'p1'), ['Gamma', 'Beta', 'Delta', 'Alpha'])), 'el orden de la laptop llega a todos');
  check(devices.every((dev) => find(dev, 'playlists', 'p3')?.name === 'Viaje largo'), 'el nombre de la tablet llega a todos');
  check(devices.every((dev) => same(titlesIn(dev, 'p2'), ['Delta', 'Beta'])), 'el orden del celular llega a todos');
  check(allEqual(), `los tres tienen lo mismo ${JSON.stringify(differences(laptop, phone))}`);
  shutdown();
}

// ------------------------------------------------------------
// Fallos que pasan solos (1.9.2): la sincronización no espera a la sonda
// ------------------------------------------------------------
async function recovery() {
  console.log('\n▶ La nube falla un rato, o la sesión no se puede renovar: la sincronización se recupera sola');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet');
  load(laptop, fixture());
  laptop.frame.start();
  await sleep(120);
  tablet.frame.start();
  check(await settle(), 'se calma');
  const inCloud = (id) => (cloud.row?.data?.data?.tasks ?? []).some((task) => task.id === id);

  console.log('\n 1. El servicio responde con errores a la laptop durante 8 s, justo cuando cambia algo');
  cloud.failing = (dev) => dev === laptop;
  add(laptop, 'tasks', { id: 'r1', title: 'Durante la caída', courseId: 'c1' });
  timing('el cambio llega igual a la tablet, por el canal', await until(() => !!find(tablet, 'tasks', 'r1'), 5_000));
  await sleep(8_000);
  check(!inCloud('r1') && laptop.frame.status()?.phase === 'error', 'la nube aún no lo tiene, y el verificador lo sabe');
  const tries = cloud.failed;
  cloud.failing = null;
  const back = await until(() => inCloud('r1'), 40_000);
  timing('vuelve el servicio → el cambio sube solo', back);
  check(back !== null && back <= 12_000, `sin esperar a la sonda del minuto (${back} ms)`);
  check(tries <= 3, `y sin insistir durante la caída (${tries} peticiones en 8 s)`);
  check(await settle(), 'se calma');
  check(laptop.frame.status()?.phase === 'idle' && differences(laptop, tablet).length === 0, 'todo en orden otra vez, los dos con lo mismo');

  console.log('\n 2. La laptop vuelve de un rato sin red con la llave vencida: no se puede renovar todavía');
  laptop.sessionDown = true;
  add(laptop, 'tasks', { id: 'r2', title: 'Con la llave vencida', courseId: 'c1' });
  await sleep(2_000);
  const status = laptop.frame.status();
  check(status?.phase === 'error' && /fetch/i.test(status?.lastError ?? ''), `cuenta como fallo de red, no como «sesión inválida» (${status?.lastError})`);
  await sleep(38_000); // pasan los tres reintentos cortos (5, 10 y 20 s)
  check(!inCloud('r2'), 'mientras no hay llave, no sube');
  laptop.sessionDown = false;
  laptop.authEvent('TOKEN_REFRESHED');
  const renewed = await until(() => inCloud('r2'), 20_000);
  timing('la llave se renueva → sube al momento', renewed);
  check(renewed !== null && renewed <= 2_000, `sin esperar a la sonda, que ya iba espaciada a minutos (${renewed} ms)`);
  check(await settle(), 'se calma');
  check(differences(laptop, tablet).length === 0, 'los dos tienen lo mismo');
  check(laptop.frame.reported().length === 0, 'y unos fallos de red seguidos no se anotan como error de Frame (solo si duran un cuarto de hora)');

  console.log('\n 3. En la laptop ya no queda sesión ninguna guardada');
  laptop.sessionGone = true;
  add(laptop, 'tasks', { id: 'r3', title: 'Sin sesión', courseId: 'c1' });
  await until(() => laptop.frame.status()?.phase === 'error', 10_000);
  check(laptop.read('frameSessionLost') === UID, 'se dice, con la puerta para volver a conectarla (antes se reintentaba para siempre)');
  shutdown();
}

// ------------------------------------------------------------
// Ajustes → Dispositivos (1.9.2): lo que ve la tarjeta y lo que cuesta
// ------------------------------------------------------------
async function devicesAcross() {
  console.log('\n▶ Dispositivos de la cuenta: laptop, tablet (reloj dos horas adelantado) y celular');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet', 'actual', { clockOffset: 2 * 3_600_000 });
  const phone = device('celular');
  const all = [laptop, tablet, phone];
  laptop.frame.identify('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36');
  tablet.frame.identify('Mozilla/5.0 (Linux; Android 14; SM-X210) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36', [800, 1280]);
  phone.frame.identify('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36', [412, 915]);
  load(laptop, { ...fixture(), imageRefs: [] });

  /** Como layout.tsx: la sincronización, el verificador y los latidos arrancan juntos. */
  const startAll = (dev) => {
    dev.frame.start();
    dev.frame.devices.start();
  };
  const idOf = (dev) => dev.frame.devices.id();
  const rowIn = (viewer, dev) => viewer.frame.devices.view().rows?.find((row) => row.device_id === idOf(dev));
  const stateIn = (viewer, dev) => rowIn(viewer, dev)?.state;
  const inCloud = (dev) => cloud.devices.get(idOf(dev));
  const beats = (from) => all.map((dev) => callsOf(dev, 'device_heartbeat', from));
  const told = () => bus.sent.devices ?? 0;
  /** La tarjeta de `viewer` enseña a estos equipos vinculados y al día. */
  const allSynced = (viewer, devs) => devs.every((dev) => rowIn(viewer, dev)?.linked === true && stateIn(viewer, dev) === 'synced');
  /** Vuelve a mirar ya (lo que hace la tarjeta al abrirse). */
  const look = (dev) => {
    dev.frame.devices.open(false);
    dev.frame.devices.open(true);
  };

  // --- 0. Arranque, sin nadie mirando ---
  console.log('\n 0. Arrancan los tres; nadie tiene la tarjeta abierta');
  startAll(laptop);
  await sleep(120);
  startAll(tablet);
  startAll(phone);
  check(await settle(), 'se calma');
  await sleep(7_000);
  let n = beats(0);
  check(n.every((count) => count >= 1 && count <= 4), `cada equipo se presenta con pocos latidos (${n.join(', ')})`);
  check(cloud.devices.size === 3 && [...cloud.devices.values()].every((row) => row.linked), 'la nube tiene los tres, vinculados');
  let mark = cloud.calls.length;
  await sleep(13_000);
  check(cloud.calls.length === mark, `después, sin cambios, nadie late (${cloud.calls.length - mark} llamadas en 13 s)`);

  console.log('\n 0b. Un cambio sin nadie mirando: se cuenta sin prisa');
  mark = cloud.calls.length;
  add(laptop, 'tasks', { id: 'd0', title: 'Sin nadie mirando', courseId: 'c1' });
  await until(() => !!find(phone, 'tasks', 'd0') && !!find(tablet, 'tasks', 'd0'));
  await sleep(10_000);
  check(cloud.calls.length === mark, `a los 10 s nadie ha latido por ello (${cloud.calls.length - mark})`);
  timing('cambio → los tres lo cuentan a la nube', await until(() => beats(mark).every((count) => count >= 1), 30_000));
  await sleep(1_500);
  n = beats(mark);
  check(n.every((count) => count === 1), `un solo latido por equipo, al medio minuto (${n.join(', ')})`);

  // --- 1. La tarjeta ---
  console.log('\n 1. La laptop abre Ajustes → Dispositivos');
  laptop.frame.devices.open(true);
  timing('abrir la tarjeta → los tres, vinculados y al día', await until(() => allSynced(laptop, all), 8_000));
  let rows = laptop.frame.devices.view().rows ?? [];
  const shape = (dev) => `${rowIn(laptop, dev)?.kind}/${rowIn(laptop, dev)?.platform}`;
  check(rows.length === 3, `ve tres equipos (${rows.length})`);
  check(shape(laptop) === 'laptop/windows' && shape(tablet) === 'tablet/android' && shape(phone) === 'phone/android', `sabe qué es cada uno (${all.map(shape).join(', ')})`);
  check(rows.filter((row) => row.self).length === 1 && rowIn(laptop, laptop)?.self === true, 'y cuál es este');
  check(rows.every((row) => row.seenAgo < 20_000), `«visto hace» sale del reloj del servidor (${rows.map((row) => Math.round(row.seenAgo / 1000)).join(' s, ')} s)`);
  const tabletView = tablet.frame.devices.view();
  check(Math.abs(tabletView.skew - 2 * 3_600_000) < 5_000, `la tablet sabe que su reloj va dos horas adelantado (${Math.round(tabletView.skew / 60_000)} min)`);
  check((tabletView.rows ?? []).every((row) => row.seenAgo < 60_000), 'y aun así no ve a nadie «hace dos horas»');

  // --- 2. Un cambio con la tarjeta abierta ---
  console.log('\n 2. Un cambio en la laptop con la tarjeta abierta');
  const seen = new Set();
  const watcher = setInterval(() => {
    for (const row of laptop.frame.devices.view().rows ?? []) seen.add(row.state);
  }, 20);
  let version = laptop.frame.devices.view().cloudAt;
  add(laptop, 'tasks', { id: 'd1', title: 'Con la tarjeta abierta', courseId: 'c1' });
  await until(() => laptop.frame.devices.view().cloudAt !== version, 5_000);
  timing('la copia de la nube cambia → otra vez los tres al día', await until(() => allSynced(laptop, all), 10_000));

  // --- 3. Versiones selladas por relojes distintos ---
  console.log('\n 3. La tablet (reloj adelantado) cambia algo, y luego la laptop');
  version = laptop.frame.devices.view().cloudAt;
  edit(tablet, 'tasks', 't1', { title: 'Desde la tablet' });
  await until(() => laptop.frame.devices.view().cloudAt !== version, 8_000);
  timing('cambio de la tablet → los tres al día', await until(() => allSynced(laptop, all), 10_000));
  version = laptop.frame.devices.view().cloudAt;
  edit(laptop, 'tasks', 't2', { title: 'Y después desde la laptop' });
  await until(() => laptop.frame.devices.view().cloudAt !== version, 8_000);
  timing('cambio de la laptop (su versión es «anterior» a la de la tablet) → los tres al día', await until(() => allSynced(laptop, all), 10_000));
  clearInterval(watcher);
  check(!seen.has('behind') && !seen.has('unlinked') && !seen.has('inactive'), `en todo ese rato nadie apareció con problemas (${[...seen].join(', ')})`);

  // --- 4. Sin conexión ---
  console.log('\n 4. El celular se queda sin conexión y la laptop cambia algo');
  setOffline(phone, true);
  await sleep(200);
  version = laptop.frame.devices.view().cloudAt;
  add(laptop, 'tasks', { id: 'd2', title: 'Mientras el celular no tiene red', courseId: 'c2' });
  await until(() => laptop.frame.devices.view().cloudAt !== version, 5_000);
  await until(() => allSynced(laptop, [laptop, tablet]), 10_000);
  check(allSynced(laptop, [laptop, tablet]), 'la laptop y la tablet, al día');
  check(stateIn(laptop, phone) === 'waiting', `el celular queda «por ponerse al día», no «con problemas» (${stateIn(laptop, phone)})`);
  setOffline(phone, false);
  timing('vuelve la red → el celular al día en la tarjeta', await until(() => allSynced(laptop, all), 15_000));

  // --- 5. Lo que a un equipo le falta ---
  console.log('\n 5. Una playlist con canciones que la tablet no tiene');
  const songs = [
    { id: 'L1', title: 'Alpha', artist: 'Ana', fileName: 'alpha.mp3' },
    { id: 'L2', title: 'Beta', artist: 'Bruno', fileName: 'beta.mp3' },
    { id: 'L3', title: 'Gamma', artist: 'Gala', fileName: 'gamma.mp3' },
  ];
  setLibrary(laptop, songs);
  laptop.frame.devices.library(songs.map((song) => song.id));
  const phoneSongs = songs.map((song, index) => ({ ...song, id: `P${index + 1}` }));
  setLibrary(phone, phoneSongs);
  phone.frame.devices.library(phoneSongs.map((song) => song.id));
  tablet.frame.devices.library([]);
  add(laptop, 'playlists', { id: 'pd', name: 'Para estudiar', songIds: ['L1', 'L2', 'L3'], order: 0 });
  timing('playlist nueva → la tablet aparece con lo que le falta', await until(() => stateIn(laptop, tablet) === 'behind', 15_000));
  check(rowIn(laptop, tablet)?.sync?.issues?.song === 3, `le faltan 3 canciones (${JSON.stringify(rowIn(laptop, tablet)?.sync?.issues)})`);
  await until(() => allSynced(laptop, [laptop, phone]), 10_000);
  check(allSynced(laptop, [laptop, phone]), 'los que sí las tienen, al día');
  // Llegan a la tablet (por Drive, o importándolas): deja de faltarle nada, sin esperar a la ronda de 2 min.
  const tabletSongs = songs.map((song, index) => ({ ...song, id: `T${index + 1}` }));
  setLibrary(tablet, tabletSongs);
  tablet.frame.devices.library(tabletSongs.map((song) => song.id));
  timing('las canciones llegan a la tablet → al día', await until(() => allSynced(laptop, all), 15_000));
  // Y una que solo tiene la laptop, para lo que sigue.
  setLibrary(laptop, [...songs, { id: 'L4', title: 'Delta', artist: 'Dora', fileName: 'delta.mp3' }]);
  laptop.frame.devices.library(['L1', 'L2', 'L3', 'L4']);
  edit(laptop, 'playlists', 'pd', { songIds: ['L1', 'L2', 'L3', 'L4'] });
  await until(() => stateIn(laptop, tablet) === 'behind' && stateIn(laptop, phone) === 'behind', 15_000);
  check(stateIn(laptop, tablet) === 'behind' && stateIn(laptop, phone) === 'behind', 'una canción que solo tiene la laptop: a los otros dos les falta');
  await sleep(3_000);

  // --- 6. Lo que cuesta mirar ---
  console.log('\n 6. Treinta y cinco segundos con la tarjeta de la laptop abierta, sin tocar nada');
  mark = cloud.calls.length;
  let messages = told();
  await sleep(35_000);
  n = beats(mark);
  check(n.every((count) => count <= 2), `como mucho un latido por equipo cada 30 s (${n.join(', ')})`);
  check(told() - messages <= 2, `y un aviso por ronda (${told() - messages})`);

  console.log('\n 6b. Otros treinta y cinco con la tarjeta abierta también en la tablet');
  tablet.frame.devices.open(true);
  await sleep(3_000);
  mark = cloud.calls.length;
  messages = told();
  await sleep(35_000);
  n = beats(mark);
  check(n.every((count) => count <= 4), `los latidos no se multiplican (${n.join(', ')})`);
  check(told() - messages <= 6, `ni los avisos: nadie contesta a un aviso con otro (${told() - messages})`);
  tablet.frame.devices.open(false);

  // --- 7. «Corregir» ---
  console.log('\n 7. «Corregir» desde la laptop');
  let nows = all.map((dev) => dev.frame.devices.syncNows());
  check((await laptop.frame.devices.repair()) === true, 'el pedido queda guardado en la nube');
  timing('«Corregir» → la tablet y el celular sincronizan todo', await until(() => tablet.frame.devices.syncNows() > nows[1] && phone.frame.devices.syncNows() > nows[2], 10_000));
  await sleep(7_000);
  let after = all.map((dev) => dev.frame.devices.syncNows());
  check(after.every((count, index) => count === nows[index] + 1), `cada equipo lo hace UNA vez, aunque siga latiendo (${after.map((count, index) => count - nows[index]).join(', ')})`);
  mark = cloud.calls.length;
  tablet.frame.devices.stop();
  tablet.frame.devices.start();
  tablet.frame.devices.library(tabletSongs.map((song) => song.id));
  await until(() => callsOf(tablet, 'device_heartbeat', mark) >= 1, 12_000);
  await sleep(500);
  check(tablet.frame.devices.syncNows() === after[1], 'al reabrir Frame no repite un pedido que ya atendió');
  nows = all.map((dev) => dev.frame.devices.syncNows());
  check((await laptop.frame.devices.repair()) === true, 'un segundo pedido');
  timing('segundo «Corregir» → los otros dos, otra vez', await until(() => tablet.frame.devices.syncNows() > nows[1] && phone.frame.devices.syncNows() > nows[2], 10_000));
  await sleep(6_000);

  // --- 8. Cerrar sesión ---
  console.log('\n 8. El celular cierra sesión');
  await phone.frame.devices.unlink();
  cloud.sessions.delete(phone.session);
  phone.frame.stop();
  timing('cerrar sesión → la laptop lo ve desvinculado', await until(() => stateIn(laptop, phone) === 'unlinked', 8_000));
  check(!!rowIn(laptop, phone)?.unlinked_at, 'con la hora en que cerró');

  console.log('\n 8b. Vuelve a entrar (sesión nueva)');
  phone.session = crypto.randomUUID();
  cloud.sessions.add(phone.session);
  startAll(phone);
  phone.frame.devices.library(phoneSongs.map((song) => song.id));
  timing('entrar de nuevo → vinculado otra vez', await until(() => rowIn(laptop, phone)?.linked === true, 15_000));
  check(rowIn(laptop, phone)?.unlinked_at === null, 'sin esperar a que pase el margen de la despedida (es otra sesión)');

  console.log('\n 8c. Un latido que salió antes de «Cerrar sesión» llega después');
  await sleep(2_500);
  cloud.delayRpc = (dev, name) => (dev === phone && name === 'device_heartbeat' ? 1_500 : 0);
  mark = cloud.calls.length;
  look(phone);
  await until(() => callsOf(phone, 'device_heartbeat', mark, true) >= 1, 5_000);
  check(callsOf(phone, 'device_heartbeat', mark, true) === 1 && callsOf(phone, 'device_heartbeat', mark) === 0, 'hay un latido en camino');
  await phone.frame.devices.unlink();
  phone.frame.devices.open(false);
  await until(() => callsOf(phone, 'device_heartbeat', mark) >= 1, 5_000);
  cloud.delayRpc = null;
  check(inCloud(phone)?.linked === false && inCloud(phone)?.unlinked_at !== null, 'llegó después y no lo revivió: la despedida manda');
  await until(() => stateIn(laptop, phone) === 'unlinked', 8_000);
  check(stateIn(laptop, phone) === 'unlinked' && !!rowIn(laptop, phone)?.unlinked_at, 'la laptop lo ve desvinculado, con su hora');

  console.log('\n 8d. Frame se cerró a media salida: la sesión siguió viva y el equipo vuelve a abrirse');
  laptop.frame.devices.open(false);
  await sleep(1_000);
  // Como si la despedida fuera de hace 108 s: a su margen le quedan 12.
  inCloud(phone).unlinked_at = Date.now() - 108_000;
  mark = cloud.calls.length;
  phone.frame.devices.stop();
  phone.frame.devices.start();
  phone.frame.devices.library(phoneSongs.map((song) => song.id));
  await until(() => callsOf(phone, 'device_heartbeat', mark) >= 1, 10_000);
  await sleep(300);
  check(inCloud(phone)?.linked === false, 'dentro del margen, la nube aún lo da por despedido');
  check(rowIn(phone, phone)?.linked === true, 'pero el propio equipo, que tiene sesión, no se ve «desvinculado»');
  timing('pasa el margen → se vincula solo, sin que nadie pregunte', await until(() => inCloud(phone)?.linked === true, 25_000));
  check(inCloud(phone)?.linked === true && inCloud(phone)?.unlinked_at === null, 'vinculado otra vez');
  n = callsOf(phone, 'device_heartbeat', mark);
  check(n <= 3, `con un par de latidos, no insistiendo (${n})`);

  // --- 9. Una sesión cerrada desde fuera ---
  console.log('\n 9. La sesión de la tablet se cierra desde fuera; la tablet sigue abierta');
  laptop.frame.devices.open(true);
  await until(() => allSynced(laptop, [laptop]) && rowIn(laptop, tablet)?.linked === true, 8_000);
  cloud.sessions.delete(tablet.session);
  look(laptop);
  timing('→ la laptop la ve desvinculada', await until(() => stateIn(laptop, tablet) === 'unlinked', 8_000));
  check(rowIn(laptop, tablet)?.unlinked_at === null, 'sin hora de despedida: no llegó a avisar');
  const flicker = new Set();
  const flickerWatch = setInterval(() => flicker.add(stateIn(laptop, tablet)), 20);
  mark = cloud.calls.length;
  look(laptop);
  await until(() => callsOf(tablet, 'device_heartbeat', mark) >= 1, 8_000);
  await sleep(6_000);
  look(laptop);
  await sleep(3_000);
  clearInterval(flickerWatch);
  check(callsOf(tablet, 'device_heartbeat', mark) >= 2, `la tablet siguió latiendo con su llave aún válida (${callsOf(tablet, 'device_heartbeat', mark)})`);
  check(flicker.size === 1 && flicker.has('unlinked'), `y no parpadea entre vinculada y desvinculada (${[...flicker].join(', ')})`);
  check(stateIn(tablet, tablet) === 'unlinked', 'ella misma se ve desvinculada');

  console.log('\n 9b. La laptop la quita de la lista');
  check((await laptop.frame.devices.forget(idOf(tablet))) === true, 'se quita');
  check(!rowIn(laptop, tablet) && !inCloud(tablet), 'desaparece de la tarjeta y de la nube');
  mark = cloud.calls.length;
  look(laptop);
  await until(() => callsOf(tablet, 'device_heartbeat', mark) >= 1, 8_000);
  await sleep(1_500);
  check(!inCloud(tablet) && !rowIn(laptop, tablet), 'y no reaparece aunque siga latiendo con la sesión cerrada');
  laptop.frame.devices.open(false);

  // --- 10. La llave caduca: los latidos fallan ---
  console.log('\n10. La llave de la tablet caduca (sesión perdida): sus latidos fallan');
  tablet.jwt = false;
  mark = cloud.calls.length;
  look(tablet);
  tablet.frame.devices.open(false);
  await until(() => tablet.frame.devices.view().failed === true, 8_000);
  check(tablet.frame.devices.view().failed === true, 'la tarjeta lo dice');
  await sleep(20_000);
  n = callsOf(tablet, 'device_heartbeat', mark, true);
  check(n === 2, `reintenta sola y espaciado: 2 intentos en 20 s, no uno tras otro (${n})`);
  // Vuelve a entrar: el siguiente reintento ya llega.
  tablet.session = crypto.randomUUID();
  cloud.sessions.add(tablet.session);
  tablet.jwt = true;
  timing('con la sesión de vuelta → el reintento llega solo', await until(() => tablet.frame.devices.view().failed === false && rowIn(tablet, tablet)?.linked === true, 35_000));
  check(inCloud(tablet)?.linked === true, 'y vuelve a estar en la lista, vinculada');

  check(all.every((dev) => dev.frame.reported().length === 0), 'ningún fallo anotado en el registro de errores');
  shutdown();
}

async function recordingsAcross() {
  console.log('\n▶ Grabaciones de voz: la ficha viaja con la cuenta; la ruta de su archivo, no (2.0.0)');
  resetWorld();
  const laptop = device('laptop');
  const tablet = device('tablet');
  load(laptop, fixture());
  const here = 'C:\\Users\\alumna\\Documents\\Frame\\Grabaciones\\g1.webm';
  laptop.frame.put('recordings', [{ id: 'g1', name: 'Clase de Historia', importance: 'media', recordedAt: '2026-11-13T15:00:00.000Z', courseId: 'c2', durationSec: 620, mimeType: 'audio/webm', filePath: here }]);
  laptop.frame.start();
  await sleep(120);
  tablet.frame.start();
  check(await settle(), 'primer encuentro: se calma');
  const arrived = tablet.frame.get('recordings') ?? [];
  check(arrived.length === 1 && arrived[0].name === 'Clase de Historia' && arrived[0].durationSec === 620 && !('filePath' in arrived[0]), 'la ficha llega a la tablet, sin la ruta del archivo de la laptop');
  check(!JSON.stringify(cloud.row?.data ?? {}).includes('g1.webm'), 'la ruta no sale del equipo: la nube no la tiene');

  edit(tablet, 'recordings', 'g1', { name: 'Historia: la Guerra Fría', importance: 'alta' });
  check(await settle(), 'se calma');
  const back = (laptop.frame.get('recordings') ?? [])[0];
  check(back?.name === 'Historia: la Guerra Fría' && back?.importance === 'alta' && back?.filePath === here, 'lo cambiado en la tablet llega a la laptop, que conserva su ruta');

  add(tablet, 'recordings', { id: 'g2', name: 'Recordatorio', importance: 'baja', recordedAt: '2026-11-13T16:00:00.000Z', durationSec: 12, mimeType: 'audio/mp4' });
  check(await settle(), 'se calma');
  check((laptop.frame.get('recordings') ?? []).map((r) => r.id).sort().join() === 'g1,g2', 'una grabada en la tablet aparece en la laptop');

  drop(laptop, 'recordings', 'g1');
  check(await settle(), 'se calma');
  check((tablet.frame.get('recordings') ?? []).map((r) => r.id).join() === 'g2', 'borrar una en la laptop la borra en la tablet');
  check((laptop.frame.get('recordings') ?? []).map((r) => r.id).join() === 'g2', 'y no vuelve a la laptop');
  shutdown();
}

/** Cambios a la vez en dos equipos (2.0.5): se juntan campo por campo, y nada de lo escrito se pierde. */
async function crossed() {
  console.log('\n▶ Cruces: los dos equipos cambian lo mismo sin haberse visto');
  const B = 'Introducción\nDesarrollo\nCierre';
  const cruce = async (primero) => {
    resetWorld();
    const laptop = device('laptop');
    const tablet = device('tablet');
    load(laptop, {
      ...fixture(),
      tasks: ['t1', 't2', 't3', 't4', 't5'].map((id, i) => ({ id, name: `Tarea ${i + 1}`, courseId: 'c1', courseName: 'Matemática', description: '', dueDate: null, progress: 0, order: i })),
      notes: [{ id: 'n1', courseId: 'c1', content: B }, { id: 'n2', courseId: 'c1', content: 'Un solo párrafo' }, { id: 'n3', courseId: 'c1', content: 'Para archivar' }],
      archivedTasks: [], archivedNotes: [], completedTasks: 10, completedTasksByCourse: { c1: 10 },
      studyGoals: { monday: 60, tuesday: 60 }, spaces: [{ id: 'sp1', name: 'Proyectos', courseIds: ['c1'] }],
      habits: [{ id: 'h1', name: 'Leer', completedOn: ['2026-12-20'] }],
    });
    laptop.frame.start();
    await sleep(120);
    tablet.frame.start();
    await settle();
    setOffline(laptop, true);
    setOffline(tablet, true);

    edit(laptop, 'tasks', 't1', { name: 'Ensayo de Historia' });
    edit(tablet, 'tasks', 't1', { dueDate: '2027-01-05', description: 'Mínimo tres fuentes' });
    edit(laptop, 'notes', 'n1', { content: `${B}\nBibliografía` });
    edit(tablet, 'notes', 'n1', { content: B.replace('Desarrollo', 'Desarrollo, con ejemplos') });
    edit(laptop, 'notes', 'n2', { content: 'Lo que escribió la laptop' });
    edit(tablet, 'notes', 'n2', { content: 'Lo que escribió la tablet' });
    // Culminar en uno y escribir en el otro.
    const t2 = find(laptop, 'tasks', 't2');
    drop(laptop, 'tasks', 't2');
    add(laptop, 'archivedTasks', { ...t2, progress: 100, archivedAt: '2026-12-24T15:00:00.000Z' });
    edit(tablet, 'tasks', 't2', { description: 'Un párrafo largo' });
    const n3 = find(tablet, 'notes', 'n3');
    drop(tablet, 'notes', 'n3');
    add(tablet, 'archivedNotes', { ...n3, archivedAt: '2026-12-24T15:00:00.000Z' });
    edit(laptop, 'notes', 'n3', { content: 'Para archivar\ny algo más' });
    // Borrar en uno lo que el otro estaba escribiendo, y lo que solo cambió de sitio.
    drop(laptop, 'tasks', 't3');
    edit(tablet, 'tasks', 't3', { description: 'Esto no se puede perder' });
    drop(tablet, 'tasks', 't4');
    edit(laptop, 'tasks', 't4', { order: 9 });
    laptop.frame.put('completedTasks', 11);
    tablet.frame.put('completedTasks', 12);
    laptop.frame.put('completedTasksByCourse', { c1: 11 });
    tablet.frame.put('completedTasksByCourse', { c1: 11, c2: 1 });
    laptop.frame.put('studyGoals', { monday: 90, tuesday: 60 });
    tablet.frame.put('studyGoals', { monday: 60, tuesday: 30 });
    edit(laptop, 'spaces', 'sp1', { courseIds: ['c1', 'c2'] });
    edit(tablet, 'spaces', 'sp1', { courseIds: ['c1', 'c3'], name: 'Mis proyectos' });
    edit(laptop, 'habits', 'h1', { name: 'Leer 20 minutos' });
    edit(tablet, 'habits', 'h1', { completedOn: ['2026-12-20', '2026-12-24'], dayAt: { '2026-12-24': 1798210000 } });
    edit(laptop, 'studySessions', 's1', { notes: 'Repasé límites' });
    edit(tablet, 'studySessions', 's1', { minutes: 55 });
    edit(laptop, 'tasks', 't5', { name: 'Nombre de la laptop' });
    await sleep(400);
    edit(tablet, 'tasks', 't5', { name: 'Nombre de la tablet' });
    await sleep(400);

    const before = counters();
    const [uno, dos] = primero === 'laptop' ? [laptop, tablet] : [tablet, laptop];
    setOffline(uno, false);
    await settle(8_000, 700);
    setOffline(dos, false);
    check(await settle(), `vuelve antes la ${primero}: se calma`);
    traffic('tráfico', since(before));
    const los2 = (que) => [laptop, tablet].every(que);
    check(differences(laptop, tablet).length === 0, `los dos tienen lo mismo ${JSON.stringify(differences(laptop, tablet))}`);
    const t = (dev, id) => find(dev, 'tasks', id);
    check(los2((d) => t(d, 't1')?.name === 'Ensayo de Historia' && t(d, 't1').dueDate === '2027-01-05' && t(d, 't1').description === 'Mínimo tres fuentes'), 'el nombre de una y la fecha y la descripción de la otra');
    check(los2((d) => find(d, 'notes', 'n1')?.content === 'Introducción\nDesarrollo, con ejemplos\nCierre\nBibliografía'), 'una nota con un párrafo de cada una');
    check(los2((d) => find(d, 'notes', 'n2')?.content.split('\n').sort().join('|') === 'Lo que escribió la laptop|Lo que escribió la tablet'), 'el mismo párrafo en las dos: quedan los dos textos');
    check(los2((d) => !t(d, 't2') && find(d, 'archivedTasks', 't2')?.description === 'Un párrafo largo' && find(d, 'archivedTasks', 't2').progress === 100), 'culminada en una y escrita en la otra: culminada, con lo escrito');
    check(los2((d) => !find(d, 'notes', 'n3') && find(d, 'archivedNotes', 'n3')?.content === 'Para archivar\ny algo más'), 'lo mismo con una nota archivada');
    check(los2((d) => t(d, 't3')?.description === 'Esto no se puede perder'), 'borrada en una mientras la otra la escribía: sigue');
    check(los2((d) => !t(d, 't4')), 'borrada en una y solo movida en la otra: borrada');
    check(los2((d) => d.frame.get('completedTasks') === 13 && d.frame.get('completedTasksByCourse').c1 === 12 && d.frame.get('completedTasksByCourse').c2 === 1), `los contadores suman lo de las dos ${JSON.stringify(laptop.frame.get('completedTasksByCourse'))}`);
    check(los2((d) => d.frame.get('studyGoals').monday === 90 && d.frame.get('studyGoals').tuesday === 30), 'la meta del lunes de una y la del martes de la otra');
    check(los2((d) => find(d, 'spaces', 'sp1').courseIds.slice().sort().join() === 'c1,c2,c3' && find(d, 'spaces', 'sp1').name === 'Mis proyectos'), 'las asignaturas que cada una sumó a la colección');
    check(los2((d) => find(d, 'habits', 'h1').name === 'Leer 20 minutos' && find(d, 'habits', 'h1').completedOn.join() === '2026-12-20,2026-12-24'), 'el nombre de un hábito y su día');
    check(los2((d) => find(d, 'studySessions', 's1').notes === 'Repasé límites' && find(d, 'studySessions', 's1').minutes === 55), 'una sesión: la nota y los minutos');
    check(los2((d) => t(d, 't5').name === 'Nombre de la tablet'), 'el mismo campo en las dos: el último');
    return [laptop, tablet];
  };
  console.log('\n 1. Sin red los dos; vuelve antes la laptop');
  await cruce('laptop');
  console.log('\n 2. Lo mismo; vuelve antes la tablet');
  const [laptop, tablet] = await cruce('tablet');

  console.log('\n 3. En línea: uno sigue lo que acaba de escribir el otro');
  edit(laptop, 'notes', 'n2', { content: 'Primera frase' });
  await until(() => find(tablet, 'notes', 'n2')?.content === 'Primera frase', 3000);
  edit(tablet, 'notes', 'n2', { content: 'Primera línea, y la segunda' });
  check(await settle(), 'se calma');
  check([laptop, tablet].every((d) => find(d, 'notes', 'n2').content === 'Primera línea, y la segunda'), `sin repetir nada ${JSON.stringify(find(laptop, 'notes', 'n2').content)}`);
  edit(laptop, 'tasks', 't1', { description: 'Cambio en la laptop' });
  await until(() => find(tablet, 'tasks', 't1')?.description === 'Cambio en la laptop', 3000);
  drop(tablet, 'tasks', 't1');
  check(await settle(), 'se calma');
  check([laptop, tablet].every((d) => !find(d, 'tasks', 't1')), 'lo que se borra después de verlo, se borra');

  console.log('\n 4. En línea y en el mismo instante');
  edit(laptop, 'notes', 'n1', { content: 'Uno\nIntroducción\nCierre' });
  edit(tablet, 'notes', 'n1', { content: 'Introducción\nDesarrollo, con ejemplos\nCierre\nBibliografía\nAnexo' });
  check(await settle(), 'se calma');
  check([laptop, tablet].every((d) => ['Uno', 'Anexo'].every((x) => find(d, 'notes', 'n1').content.includes(x))), `los dos cambios están ${JSON.stringify(find(laptop, 'notes', 'n1').content)}`);
  check(differences(laptop, tablet).length === 0, 'los dos tienen lo mismo');
  shutdown();
}

/** Lo que un día falló de verdad (diagnóstico de diciembre de 2026): cada caso fue una pérdida o una resurrección. */
async function onceBroken() {
  console.log('\n▶ Lo que ya falló una vez');
  const DAY = 86_400_000;
  const two = async () => {
    resetWorld();
    const laptop = device('laptop');
    const tablet = device('tablet');
    load(laptop, fixture());
    laptop.frame.start();
    await sleep(120);
    tablet.frame.start();
    await settle();
    return [laptop, tablet];
  };
  const inCloud = (key, id) => (cloud.row.data.data[key] ?? []).find((record) => record.id === id);

  console.log('\n 1. Una lista ilegible en el disco de la laptop, y un cambio en otra cosa');
  let [laptop, tablet] = await two();
  laptop.frame.stop();
  alive.delete(laptop);
  laptop.write(`tasks_${UID}`, '[{"id":"t1","title":"Resol');
  laptop = reopen(laptop);
  add(laptop, 'habits', { id: 'h9', name: 'Dormir ocho horas' });
  check(await settle(), 'se calma');
  check(cloud.row.data.data.tasks.length === 3 && !!inCloud('habits', 'h9'), 'la nube no se queda sin tareas');
  check(laptop.frame.get('tasks')?.length === 3 && tablet.frame.get('tasks').length === 3, 'y la laptop las recupera');

  console.log('\n 2. Un mensaje de la tablet llega tarde, cuando la laptop ya cambió lo mismo');
  bus.held = { from: tablet, queue: [] };
  edit(tablet, 'tasks', 't1', { title: 'Primero, desde la tablet' });
  await settle();
  drop(tablet, 'tasks', 't3');
  await settle();
  edit(laptop, 'tasks', 't1', { title: 'Después, desde la laptop' });
  await settle();
  const late = bus.held.queue;
  bus.held = null;
  setOffline(tablet, true); // la tablet ya no puede corregirlo
  late.forEach((arrive) => arrive());
  await settle();
  check(find(laptop, 'tasks', 't1').title === 'Después, desde la laptop' && inCloud('tasks', 't1').title === 'Después, desde la laptop', 'lo atrasado no deshace lo nuevo');
  setOffline(tablet, false);
  check((await settle()) && differences(laptop, tablet).length === 0, 'y acaban iguales');

  console.log('\n 3. Algo creado y borrado mientras su subida va en camino');
  edit(tablet, 'courses', 'c1', { name: 'Matemática II' });
  await settle();
  cloud.onWrite = (dev) => {
    if (dev !== laptop) return;
    cloud.onWrite = null;
    drop(laptop, 'songFavorites', 'k:una');
  };
  add(laptop, 'songFavorites', { id: 'k:una' });
  check(await settle(), 'se calma');
  check(!find(laptop, 'songFavorites', 'k:una') && !find(tablet, 'songFavorites', 'k:una') && !inCloud('songFavorites', 'k:una'), 'no reaparece');

  console.log('\n 4. Editado sin red a las ocho; Frame se cierra y se reabre a las doce');
  setOffline(laptop, true);
  edit(laptop, 'tasks', 't2', { title: 'Laptop, a las ocho' });
  await sleep(700);
  world.shift += 2 * 3_600_000;
  edit(tablet, 'tasks', 't2', { title: 'Tablet, a las diez' });
  await settle();
  world.shift += 2 * 3_600_000;
  laptop = reopen(laptop, true);
  await sleep(700);
  setOffline(laptop, false);
  check(await settle(), 'se calma');
  check([laptop, tablet].every((dev) => find(dev, 'tasks', 't2').title === 'Tablet, a las diez'), 'reabrir no la convierte en la más reciente');

  console.log('\n 5. Un equipo apagado siete meses');
  let old = device('pc');
  old.frame.start();
  await settle();
  setOffline(old, true);
  add(old, 'tasks', { id: 't9', title: 'Apuntada antes de apagarlo', courseId: 'c1' });
  await sleep(700);
  old.frame.stop();
  alive.delete(old);
  drop(laptop, 'tasks', 't2');
  drop(laptop, 'habits', 'h1');
  await settle();
  world.shift += 200 * DAY;
  edit(tablet, 'courses', 'c2', { name: 'Historia mundial' });
  await settle();
  edit(laptop, 'courses', 'c2', { name: 'Historia del mundo' });
  await settle();
  check(!cloud.row.data.meta.collections.tasks.t2, 'la señal de lo borrado ya caducó en la nube');
  world.shift += 10 * DAY;
  old = reopen(old);
  check(await settle(), 'se calma');
  const three = [laptop, tablet, old];
  check(three.every((dev) => !find(dev, 'tasks', 't2') && !find(dev, 'habits', 'h1')), 'lo borrado no resucita');
  // Los otros dos acaban de «despertar» siete meses después: quizá renueven su canal antes de enterarse.
  check((await until(() => three.every((dev) => !!find(dev, 'tasks', 't9')), 40_000)) !== null, 'y lo que se apuntó antes de apagarlo sigue');

  console.log('\n 6. Un título cortado por la mitad de un emoji, y un nulo pegado de un PDF');
  [laptop, tablet] = await two();
  edit(laptop, 'tasks', 't1', { title: 'Repasar 😀'.slice(0, 9), description: 'De un PDF\0, tal cual' });
  await settle();
  check(laptop.frame.status()?.phase === 'idle' && find(tablet, 'tasks', 't1').title === 'Repasar ' && find(tablet, 'tasks', 't1').description === 'De un PDF, tal cual', `la cuenta sigue sincronizando ${JSON.stringify([laptop.frame.status()?.phase, find(tablet, 'tasks', 't1').title])}`);
  const quiet = counters();
  await sleep(6_000);
  check(since(quiet).writes === 0, 'y sin reenviarlo sin fin');

  console.log('\n 7. La tablet avisa por el canal y se apaga antes de subirlo; la laptop sube otra cosa');
  cloud.failing = (dev) => dev === tablet;
  edit(tablet, 'tasks', 't2', { title: 'Lo último que hizo la tablet' });
  await until(() => find(laptop, 'tasks', 't2')?.title === 'Lo último que hizo la tablet', 4_000);
  tablet.frame.stop();
  alive.delete(tablet);
  cloud.failing = null;
  edit(laptop, 'habits', 'h1', { name: 'Leer media hora' });
  await settle();
  check(inCloud('tasks', 't2').title === 'Lo último que hizo la tablet' && inCloud('habits', 'h1').name === 'Leer media hora', 'en la nube están las dos cosas');
  const [was, sent] = [counters(), cloud.patches];
  edit(laptop, 'habits', 'h1', { name: 'Leer una hora' });
  await settle();
  check(cloud.patches === sent + 1 && since(was).up < 700 && inCloud('habits', 'h1').name === 'Leer una hora', `y un cambio suelto viaja solo (${since(was).up} letras de ${JSON.stringify(cloud.row.data).length})`);

  console.log('\n 8. Un solo equipo durante un año: las señales de lo borrado no se acumulan');
  resetWorld();
  laptop = device('laptop');
  load(laptop, fixture());
  laptop.frame.start();
  await settle();
  drop(laptop, 'tasks', 't1');
  await settle();
  check(!!cloud.row.data.meta.collections.tasks.t1?.d, 'recién borrado, la señal viaja');
  world.shift += 200 * DAY;
  edit(laptop, 'tasks', 't2', { title: 'Un cambio cualquiera' });
  await settle();
  check(!cloud.row.data.meta.collections.tasks.t1, 'a los doscientos días ya no');
  world.shift = 0;
  shutdown();
}

/**
 * Lo que encontró la última revisión de la 2.0.5: juntar dos versiones exige saber si una salió de la otra. Cada caso repetía un
 * párrafo, devolvía algo eliminado o hacía desaparecer una tarea de todos los equipos.
 */
async function lineage() {
  console.log('\n▶ De qué versión sale cada una');
  const task = (id, more = {}) => ({ id, name: `Tarea ${id}`, courseId: 'c1', courseName: 'Matemática', description: '', dueDate: null, progress: 0, order: 0, ...more });
  const start = async (names, data = {}) => {
    resetWorld();
    const devs = names.map((name) => device(name));
    load(devs[0], { ...fixture(), tasks: [task('t1'), task('t2')], notes: [{ id: 'n1', courseId: 'c1', content: 'Apuntes' }], archivedTasks: [], incompleteTasks: [], archivedNotes: [], completedTasks: 10, ...data });
    for (const dev of devs) { dev.frame.start(); await sleep(300); }
    await settle();
    return devs;
  };
  /** Pasa una ficha de una lista a otra, como hace la app: tal como está ahora. */
  const move = (dev, id, from, to, more = {}) => {
    const { archivedAt: _at, outcome: _outcome, ...record } = find(dev, from, id);
    dev.frame.put(to, [{ ...record, ...more }, ...(dev.frame.get(to) ?? []).filter((x) => x.id !== id)]);
    drop(dev, from, id);
  };
  const close = (dev, id = 't1') => move(dev, id, 'tasks', 'archivedTasks', { archivedAt: new Date().toISOString() });
  const open = (dev, id = 't1') => move(dev, id, 'archivedTasks', 'tasks');
  const where = (dev, id) => ['tasks', 'archivedTasks', 'incompleteTasks', 'notes', 'archivedNotes'].filter((list) => find(dev, list, id)).join();
  const text = (dev) => find(dev, 'notes', 'n1')?.content;
  const loseOne = () => { let left = 1; cloud.loseAnswer = () => left > 0 && left-- > 0; };

  console.log('\n 1. Un solo equipo: la nube guarda y su respuesta se pierde');
  {
    const [laptop] = await start(['laptop']);
    loseOne();
    edit(laptop, 'notes', 'n1', { content: 'Apuntes\nEmpezó en 1947' });
    edit(laptop, 'tasks', 't2', { description: 'algo' });
    laptop.frame.put('completedTasks', 11);
    await sleep(900);
    setOffline(laptop, true);
    edit(laptop, 'notes', 'n1', { content: 'Apuntes\nEmpezó en 1947, en Berlín' });
    drop(laptop, 'tasks', 't2');
    laptop.frame.put('completedTasks', 12);
    await sleep(2_000);
    setOffline(laptop, false);
    await settle();
    check(text(laptop) === 'Apuntes\nEmpezó en 1947, en Berlín', `seguir escribiendo no repite el párrafo ${JSON.stringify(text(laptop))}`);
    check(!find(laptop, 'tasks', 't2') && laptop.frame.get('completedTasks') === 12, 'lo eliminado sigue eliminado, y el contador no se infla');
    loseOne();
    close(laptop);
    await sleep(3_000);
    open(laptop);
    await settle();
    check(where(laptop, 't1') === 'tasks' && !cloud.row.data.data.archivedTasks.length, 'culminar y deshacer: la tarea vuelve');
    loseOne();
    edit(laptop, 'notes', 'n1', { content: `${text(laptop)}\nDe más` });
    await sleep(900);
    edit(laptop, 'notes', 'n1', { content: 'Apuntes\nEmpezó en 1947, en Berlín' });
    const again = reopen(laptop); // antes de que diera tiempo a anotarlo
    await settle();
    check(text(again) === 'Apuntes\nEmpezó en 1947, en Berlín', `quitar lo último y cerrar en el acto: no vuelve ${JSON.stringify(text(again))}`);
  }

  console.log('\n 2. Cerrada en los dos equipos sin haberse visto, y reabierta en uno');
  for (const [what, id, from, to] of [['una tarea culminada', 't1', 'tasks', 'archivedTasks'], ['una que no se pudo completar', 't1', 'tasks', 'incompleteTasks'], ['un recurso archivado', 'n1', 'notes', 'archivedNotes']]) {
    const [laptop, tablet] = await start(['laptop', 'tablet']);
    setOffline(laptop, true);
    move(laptop, id, from, to, { archivedAt: new Date().toISOString() });
    await sleep(5_000);
    move(tablet, id, from, to, { archivedAt: new Date().toISOString() });
    await sleep(4_000);
    move(tablet, id, to, from);
    await settle();
    setOffline(laptop, false);
    await settle();
    check([laptop, tablet].every((dev) => where(dev, id) === from), `${what}: sigue, y abierta (${where(laptop, id)} · ${where(tablet, id)})`);
  }
  {
    const [laptop, tablet] = await start(['laptop', 'tablet']);
    setOffline(tablet, true);
    close(laptop);
    await settle();
    close(tablet);
    await sleep(4_000);
    open(tablet);
    setOffline(tablet, false);
    await settle();
    check(where(laptop, 't1') === where(tablet, 't1') && /^(tasks|archivedTasks)$/.test(where(laptop, 't1')), `culminarla sin red cuando otro ya la culminó, y deshacerlo: sigue, en una sola lista (${where(laptop, 't1')})`);
  }

  console.log('\n 3. Escribir mientras el otro la cierra');
  {
    const [laptop, tablet] = await start(['laptop', 'tablet']);
    edit(laptop, 'tasks', 't1', { description: 'Una hora de apuntes' });
    await sleep(100);
    close(tablet);
    await settle();
    check([laptop, tablet].every((dev) => find(dev, 'archivedTasks', 't1')?.description === 'Una hora de apuntes' && !find(dev, 'tasks', 't1')), 'una décima antes: queda cerrada, con lo escrito');
    setOffline(laptop, true);
    setOffline(tablet, true);
    edit(laptop, 'tasks', 't2', { description: 'De la laptop' });
    edit(tablet, 'tasks', 't2', { description: 'De la tablet' });
    close(laptop, 't2');
    await sleep(900);
    close(tablet, 't2');
    await sleep(900);
    setOffline(laptop, false);
    await settle();
    setOffline(tablet, false);
    await settle();
    check([laptop, tablet].every((dev) => where(dev, 't2') === 'archivedTasks' && ['De la laptop', 'De la tablet'].every((line) => find(dev, 'archivedTasks', 't2').description.includes(line))), 'cerrada en los dos con textos distintos: queda con los dos');
  }

  console.log('\n 4. El canal trae una ficha escrita sin haber visto la de aquí');
  {
    const [laptop, phone] = await start(['laptop', 'celular']);
    setOffline(phone, true);
    edit(laptop, 'notes', 'n1', { content: 'Apuntes\nEn la laptop, durante la clase' });
    await settle();
    cloud.delayRead = (dev) => (dev === phone ? 6_000 : 0); // red lenta: el canal abre antes de que baje la cuenta
    setOffline(phone, false);
    await sleep(900);
    edit(phone, 'notes', 'n1', { content: `${text(phone)}\nEn el celular, al salir` });
    await sleep(700);
    check(text(laptop).includes('durante la clase'), 'lo de la laptop no se va de la pantalla');
    edit(laptop, 'tasks', 't2', { progress: 50 });
    await sleep(30_000);
    cloud.delayRead = null;
    await settle();
    check([laptop, phone].every((dev) => ['durante la clase', 'al salir'].every((x) => text(dev).includes(x))), `y al final están los dos ${JSON.stringify(text(laptop))}`);
  }

  console.log('\n 5. Con wifi, pero sin internet');
  {
    const [laptop, phone] = await start(['laptop', 'celular']);
    phone.offline = true; // el equipo cree que hay red: nadie se lo dice
    for (const channel of bus.of(phone)) channel.joined = false;
    edit(phone, 'tasks', 't1', { description: 'Media hora escribiendo el esquema' });
    await sleep(5_000);
    drop(laptop, 'tasks', 't1');
    await settle();
    setOffline(phone, false);
    await settle(200_000, 40_000);
    check([laptop, phone].every((dev) => find(dev, 'tasks', 't1')?.description === 'Media hora escribiendo el esquema'), 'eliminada en uno mientras el otro la escribía: sigue');
  }
  shutdown();
}

/** El plan gratis admite 200 canales a la vez: la cuenta de un solo equipo no ocupa ninguno. */
async function onlyOne() {
  console.log('\n▶ Un solo equipo en la cuenta, y luego otro');
  resetWorld();
  const laptop = device('laptop', 'actual', { alone: true });
  load(laptop, { ...fixture(), imageRefs: [] });
  laptop.frame.start();
  laptop.frame.devices.start();
  check(await settle(), 'se calma');
  await sleep(6_500);
  check(bus.of(laptop).length === 0 && cloud.devices.size === 1, `no abre canal (${bus.of(laptop).length})`);
  const probes = cloud.probes;
  await sleep(33_000);
  check(cloud.probes === probes, `ni pregunta a la nube cada medio minuto (${cloud.probes - probes})`);
  add(laptop, 'tasks', { id: 's1', title: 'Con un solo equipo', courseId: 'c1' });
  check(await until(() => JSON.stringify(cloud.row?.data ?? {}).includes('Con un solo equipo'), 5_000), 'lo que cambia sube igual de rápido');

  const phone = device('celular', 'actual', { alone: true });
  phone.frame.start();
  phone.frame.devices.start();
  check(await until(() => !!find(phone, 'tasks', 's1'), 5_000), 'el equipo nuevo trae lo que hay');
  check((await until(() => bus.of(phone).length === 1, 2_000)) !== null, 'y abre canal en el acto: la nube la escribió otro');
  add(phone, 'tasks', { id: 's2', title: 'Desde el nuevo', courseId: 'c1' });
  timing('el de siempre se entera del nuevo', await until(() => !!find(laptop, 'tasks', 's2'), 160_000));
  check((await until(() => bus.of(laptop).length === 1, 5_000)) !== null, 'y desde entonces también tiene canal');
  add(phone, 'tasks', { id: 's3', title: 'Ya en vivo', courseId: 'c1' });
  const live = await until(() => !!find(laptop, 'tasks', 's3'), 5_000);
  timing('lo siguiente, en vivo', live);
  shutdown();
}

const started = Date.now();
// --solo=<grupo> corre solo ese.
const only = process.argv.find((arg) => arg.startsWith('--solo='))?.slice('--solo='.length);
const groups = { uno: onlyOne, dos: twoDevices, tres: threeDevices, playlists: playlistsAcross, relojes: clockSkew, cruces: crossed, fallos: onceBroken, origen: lineage, convivencia: withOldVersion, anterior: withPrevious, futuro: futureKeys, imagenes: images, corazon: favorites, recuperacion: recovery, dispositivos: devicesAcross, grabaciones: recordingsAcross, referencia: oldPair, azar: () => azar({ device, cloud, resetWorld, reopen, setOffline, putToSleep, wakeUp, load, edit, add, drop, find, differences, shutdown, check, sleep }) };
for (const [name, run] of Object.entries(groups)) {
  if (only && only !== name) continue;
  const clock = relojRapido(Date.now());
  globalThis.Date = skewedDate(() => world.shift);
  await clock.mientras(run);
  clock.devolver();
}
if (!only || only === 'cupos') await cupos({ device, cloud, bus, resetWorld, load, shutdown, check }); // con su propio reloj

console.log(`\n${failures.length === 0 ? '✓ Todo en orden' : `✗ ${failures.length} comprobaciones fallidas`} · ${((Date.now() - started) / 1000).toFixed(0)} s · semilla ${process.env.SEMILLA ?? 168}`);
for (const failure of failures) console.log(`  ✗ ${failure}`);
process.exit(failures.length === 0 ? 0 : 1);
