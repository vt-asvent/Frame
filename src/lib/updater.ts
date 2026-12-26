// ============================================================
// Actualización de Frame, en Windows y en Android.
//
// LA APP NUNCA SE ACTUALIZA SOLA. Los sondeos solo MIRAN si hay versión nueva
// y, si la hay, encienden el testigo junto al perfil y la entrada de la
// campana. Pulsar cualquiera de los dos abre el recuadro de actualización
// (UpdateDialog): peso, tiempo estimado y pasos. La descarga empieza solo al
// pulsar «Actualizar ahora» dentro de ese recuadro, y nadie más la dispara.
//
// La razón es simple: cerrarse es lo más invasivo que puede hacer una app. Que
// ocurra sin avisar, aunque sea al arrancar, es una decisión que le corresponde
// a quien la está usando. Con una sesión de estudio, música sonando o una
// grabación a medias, tampoco se instala.
//
// Va en pasos separados para poder contarlos y medirlos: descargar → verificar
// → instalar (→ reiniciar, en Windows). Cada uno se cronometra y se guarda en
// este equipo, y la estimación de la siguiente parte de esas medidas reales.
// De dónde sale la versión y quién la instala, en update-channel.ts.
// ============================================================
import { toast } from '@/hooks/use-toast';
import { IS_ANDROID } from '@/lib/platform';
import { APP_VERSION } from '@/lib/version';
import { isNewerVersion } from '@/lib/version-order';
import { intlLocale, tr } from '@/lib/i18n';
import {
  downloadRelease, dropRelease, findRelease, installAllowed, installRelease, isTampered, TYPICAL, UPDATES_HERE, UPDATE_STEPS,
  type Release, type UpdateStep,
} from '@/lib/update-channel';

export { UPDATE_STEPS, type UpdateStep };

/** `ready`: descargada y verificada, a la espera de que acabe la sesión de
 *  estudio, la música o la grabación (o, en Android, de que la persona vuelva a
 *  pulsar «Instalar ahora»). `permission`: Android espera a que se permita
 *  instalar desde Frame. */
export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'permission';

/** De dónde sale la velocidad con la que se estima la descarga. */
export type SpeedSource = 'medida' | 'anterior' | 'conexion' | 'supuesta';

export interface UpdateState {
  phase: UpdatePhase;
  /** versión disponible; null si no hay ninguna */
  version: string | null;
  /** 0–1 mientras se descarga; null si no aplica */
  progress: number | null;
  /** Bytes descargados en esta actualización. */
  downloaded: number;
  /** Peso exacto del instalador en bytes (del manifiesto o de la descarga); null si aún no se sabe. */
  size: number | null;
  /** Velocidad medida en vivo (bytes/s, media móvil); null antes de la primera muestra. */
  speed: number | null;
  /** Momento (performance.now) en que empezó el paso actual; null fuera de la actualización. */
  stepStartedAt: number | null;
  /** ¿Está abierto el recuadro de actualización? */
  dialogOpen: boolean;
  /** Último fallo, para mostrarlo en el recuadro. `tampered`: lo bajado no es lo publicado. */
  /** `failed`: la conexión. Otro texto: lo que dijo quien falló (sin espacio, un archivo que ya no está…). */
  error: 'tampered' | 'failed' | (string & {}) | null;
  /**
   * Actualización OBLIGATORIA (1.7.2): esta versión ya no se puede usar. El
   * manifiesto publica en `frame.minimum` la versión mínima admitida (la
   * publicación pone la recién publicada: todas las anteriores deben
   * actualizar para seguir usando Frame). El recuadro se abre solo y no se
   * puede cerrar hasta instalar.
   */
  required: boolean;
}

let state: UpdateState = {
  phase: 'idle',
  version: null,
  progress: null,
  downloaded: 0,
  size: null,
  speed: null,
  stepStartedAt: null,
  dialogOpen: false,
  error: null,
  required: false,
};

/**
 * Lo último que se supo de la versión publicada (`frameUpdateKnown`): al
 * arrancar, el testigo (o el recuadro obligatorio) se enciende con ello en el
 * acto, sin esperar a la consulta. Un sondeo que diga «al día» lo borra.
 */
const KNOWN_KEY = 'frameUpdateKnown';

interface KnownUpdate {
  version: string;
  size: number | null;
  minimum: string | null;
  at: number;
}

function rememberKnown(known: KnownUpdate | null): void {
  try {
    if (known) localStorage.setItem(KNOWN_KEY, JSON.stringify(known));
    else localStorage.removeItem(KNOWN_KEY);
  } catch {
    /* sin almacenamiento: el siguiente sondeo lo vuelve a saber */
  }
}

function readKnown(): KnownUpdate | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KNOWN_KEY) ?? 'null') as Partial<KnownUpdate> | null;
    if (!raw || typeof raw.version !== 'string' || !/^\d+(\.\d+){1,3}$/.test(raw.version)) return null;
    return {
      version: raw.version,
      size: typeof raw.size === 'number' && raw.size > 0 ? raw.size : null,
      minimum: typeof raw.minimum === 'string' && /^\d+(\.\d+){1,3}$/.test(raw.minimum) ? raw.minimum : null,
      at: typeof raw.at === 'number' ? raw.at : 0,
    };
  } catch {
    return null;
  }
}

/** ¿`minimum` exige actualizar esta versión? */
const requiredBy = (minimum: string | null): boolean => minimum !== null && isNewerVersion(minimum, APP_VERSION);

/**
 * Con una actualización obligatoria el recuadro se abre solo, salvo con una
 * sesión de estudio, música o una grabación en marcha (no se puede instalar
 * entonces, y cerrarlo sería imposible): se abre en cuanto se liberan.
 */
function openIfRequired(): void {
  if (state.required && state.version && !state.dialogOpen && !busyGuard?.()) setState({ dialogOpen: true });
}

/** Al arrancar: lo que se supo la última vez, antes de volver a consultar. */
function restoreKnown(): void {
  const known = readKnown();
  if (!known) return;
  if (!isNewerVersion(known.version, APP_VERSION)) {
    rememberKnown(null); // ya se instaló (o es esta misma)
    return;
  }
  if (state.phase !== 'idle') return;
  setState({ phase: 'available', version: known.version, size: known.size, required: requiredBy(known.minimum) });
  openIfRequired();
}

/** Devuelve true si hay trabajo en curso que un reinicio interrumpiría (una
 *  sesión de estudio, música sonando, una grabación a medias). La registra el
 *  layout, que es quien conoce el estado de la app. Mientras devuelva true, el
 *  recuadro no deja actualizar y lo dice; `startUpdateInstall` lo vuelve a
 *  comprobar, y una descarga que acaba entonces queda en `ready`. */
let busyGuard: (() => boolean) | null = null;

export function setUpdateBusyGuard(guard: (() => boolean) | null): void {
  busyGuard = guard;
}

/** La última versión encontrada, si es más nueva que esta. */
let release: Release | null = null;
/** Ya descargada y verificada (fase `ready`): solo falta instalar. */
let verified = false;
/** Sondeo en marcha: quien quiera instalar lo espera en vez de pisarlo. */
let checkInFlight: Promise<void> | null = null;
/** Descarga o instalación en marcha. */
let installing = false;

const listeners = new Set<() => void>();

function setState(next: Partial<UpdateState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

export function getUpdateState(): UpdateState {
  return state;
}

export function subscribeUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Abre el recuadro de actualización (testigo junto al perfil o campana). */
export function openUpdateDialog(): void {
  if (!state.version) return;
  setState({ dialogOpen: true });
}

export function closeUpdateDialog(): void {
  // Obligatoria y sin nada en marcha que lo impida: no se cierra.
  if (state.required && !busyGuard?.()) return;
  setState({ dialogOpen: false });
}

/** Versión ya anunciada: evita repetir el aviso en cada sondeo. */
const ANNOUNCED_KEY = 'lastAnnouncedUpdate';

/**
 * Consulta si hay versión nueva. NUNCA instala: como mucho enciende el testigo
 * y avisa una vez. `silent` calla el aviso de "ya estás al día" en los sondeos
 * de fondo, para no molestar cada media hora.
 */
function checkForUpdates(options?: { silent?: boolean }): Promise<void> {
  // Instalando, o con una ya descargada a la espera, consultar la soltaría.
  if (!UPDATES_HERE || installing || ['ready', 'permission', 'installing'].includes(state.phase)) return Promise.resolve();
  if (checkInFlight) return checkInFlight;
  checkInFlight = runCheck(options).finally(() => {
    checkInFlight = null;
  });
  return checkInFlight;
}

async function runCheck(options?: { silent?: boolean }): Promise<void> {
  setState({ phase: state.version ? 'available' : 'checking' });
  try {
    const latest = await findRelease();
    if (latest?.version !== release?.version) verified = false;
    release = latest;

    if (!latest) {
      rememberKnown(null);
      setState({ phase: 'idle', version: null, progress: null, size: null, dialogOpen: false, error: null, required: false });
      if (!options?.silent) {
        toast({ title: tr('Frame está actualizado'), description: tr('Ya tienes la última versión.') });
      }
      return;
    }

    // El peso que ya se sabía solo vale si sigue siendo la misma versión.
    const sameVersion = latest.version === state.version;
    const required = requiredBy(latest.minimum);
    setState({
      phase: 'available',
      version: latest.version,
      progress: null,
      size: latest.size ?? (sameVersion ? state.size : null),
      required,
      // Un sondeo que llega bien desmiente el fallo de conexión de antes; el de
      // una descarga alterada sigue en pie mientras la versión sea la misma.
      error: sameVersion && state.error === 'tampered' ? state.error : null,
    });
    rememberKnown({ version: latest.version, size: state.size, minimum: latest.minimum, at: Date.now() });
    openIfRequired();

    // Aviso UNA vez por versión: en cada sondeo posterior el testigo del
    // sidebar sigue encendido, pero no se vuelve a interrumpir al usuario.
    const alreadyAnnounced = localStorage.getItem(ANNOUNCED_KEY) === latest.version;
    if (!alreadyAnnounced || !options?.silent) {
      localStorage.setItem(ANNOUNCED_KEY, latest.version);
      toast({
        title: tr('Frame {version} disponible', { version: latest.version }),
        description: required
          ? tr('Para seguir usando Frame hace falta actualizar.')
          : tr('Pulsa el icono de descarga junto a tu perfil para ver cuánto pesa y cuánto tarda.'),
      });
    }
  } catch (e) {
    // Sin red o GitHub caído: silencio absoluto, se reintenta después.
    console.warn('checkForUpdates failed', e);
    setState({ phase: state.version ? 'available' : 'idle' });
  }
}

// ============================================================
// Estimación
//
// Lo que tarda una actualización hasta poder usar la versión nueva es la suma
// de sus pasos, y cada uno se estima con lo mejor que haya:
//
//  - Descargar: peso ÷ velocidad, más lo que tarda en llegar el primer byte.
//    El peso lo publica cada versión; si falta, vale el de la última
//    actualización, y al empezar la descarga se sabe exacto. La velocidad es
//    la medida en la última descarga de este equipo (el mismo servidor y,
//    casi siempre, la misma red); sin ella, la que el navegador estima de la
//    conexión. En cuanto empieza la descarga manda la medida en vivo: una
//    media móvil exponencial de los bytes por segundo reales.
//  - Verificar: un instante; se mide y se guarda.
//  - Instalar (y reiniciar): ocurre fuera de Frame, así que se mide al volver.
//    Antes se deja una marca con la hora. En Windows, el tramo hasta que se
//    abre la ventana nueva es «instalar» y el que va de ahí a poder usar
//    Frame, «reiniciar». Android no la vuelve a abrir solo: la medida cuenta
//    si fue corta; si no, incluye lo que tardó la persona.
// ============================================================

const TIMINGS_KEY = 'frameUpdateTimings';
const LANDING_KEY = 'frameUpdateLanding';

interface UpdateTimings {
  /** bytes/s de la última descarga completa */
  speed?: number;
  /** Cuándo se midió (Date.now()). */
  speedAt?: number;
  /** ms desde pedir la descarga hasta el primer byte */
  latencyMs?: number;
  verifyMs?: number;
  /** ms desde lanzar el instalador hasta que se abre la ventana nueva */
  installMs?: number;
  /** ms desde que se abre la ventana nueva hasta poder usar Frame */
  bootMs?: number;
  /** último peso conocido del instalador */
  size?: number;
}

/** 1,5 MB/s: una conexión doméstica modesta. */
const FALLBACK_SPEED = 1.5 * 1024 * 1024;
const DEFAULT_LATENCY_MS = 900;
/** Por encima de esto, en Android, lo medido es cuánto tardó la persona en abrir Frame. */
const ANDROID_INSTALL_MAX_MS = 2 * 60_000;
/** Una velocidad medida hace más de esto ya no dice mucho de la red de hoy. */
const SPEED_STALE_MS = 45 * 86_400_000;
/** Constante de tiempo de la media móvil de la velocidad. */
const SPEED_TAU_MS = 2500;
/** Cada cuánto se toma una muestra de velocidad. */
const SAMPLE_MS = 250;
/** Cada cuánto, como mucho, se avisa del avance (el plugin manda un aviso por trozo). */
const EMIT_MS = 100;
/** Un minuto sin recibir nada: la descarga está estancada, no lenta. */
const STALL_MS = 60_000;

function readTimings(): UpdateTimings {
  try {
    const raw = JSON.parse(localStorage.getItem(TIMINGS_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? (raw as UpdateTimings) : {};
  } catch {
    return {};
  }
}

function forget(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* almacenamiento vetado: nada que limpiar */
  }
}

function saveTimings(next: Partial<UpdateTimings>) {
  try {
    localStorage.setItem(TIMINGS_KEY, JSON.stringify({ ...readTimings(), ...next }));
  } catch {
    /* sin almacenamiento: la próxima estimación usará los valores de base */
  }
}

/** Mezcla una medida nueva con la anterior: un arranque lento aislado no descoloca la siguiente. */
const blend = (old: number | undefined, measured: number) =>
  old && Number.isFinite(old) ? Math.round(old * 0.4 + measured * 0.6) : Math.round(measured);

const positive = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

/** Velocidad de partida, antes de medir nada en esta descarga. */
function priorSpeed(timings: UpdateTimings): { speed: number; source: SpeedSource } {
  const stored = positive(timings.speed);
  const fresh = stored !== null && Date.now() - (timings.speedAt ?? 0) < SPEED_STALE_MS;
  // `downlink` (Mb/s) es la estimación de la red que hace el propio
  // navegador; Chromium la topa en 10, así que por encima solo dice «rápida».
  const connection = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
  const downlink = positive(connection?.downlink);
  // Un 85 %: la descarga real nunca llega al ancho de banda nominal.
  const fromConnection = downlink !== null ? (downlink * 1_000_000 * 0.85) / 8 : null;

  if (stored !== null && fresh) {
    // Si la red de ahora es claramente más lenta que la de la última vez
    // (otra wifi), manda la de ahora.
    if (fromConnection !== null && downlink! < 10 && fromConnection < stored * 0.5) {
      return { speed: fromConnection, source: 'conexion' };
    }
    return { speed: stored, source: 'anterior' };
  }
  if (fromConnection !== null) return { speed: fromConnection, source: 'conexion' };
  if (stored !== null) return { speed: stored, source: 'anterior' };
  return { speed: FALLBACK_SPEED, source: 'supuesta' };
}

interface UpdateEstimate {
  /** Peso con el que se calcula (bytes). */
  size: number;
  /** ¿Peso exacto o supuesto? */
  sizeKnown: boolean;
  /** Velocidad con la que se calcula (bytes/s). */
  speed: number;
  speedSource: SpeedSource;
  /** Duración prevista de cada paso, en ms (la del paso en curso, lo que le queda). */
  steps: Record<UpdateStep, number>;
  /** ms que faltan hasta poder usar la versión nueva. */
  remainingMs: number;
  /** Paso en curso; null antes de confirmar. */
  current: UpdateStep | null;
}

/** Estado de la descarga en curso, para la estimación en vivo. */
const live = {
  /** performance.now() al recibir el primer byte */
  startedAt: 0,
  /** Media de toda la descarga (bytes/s), más estable que la móvil. */
  average: 0,
};

/**
 * Cuánto falta, paso a paso. Se llama antes de confirmar (todo previsto) y
 * durante la actualización (lo que queda, con la velocidad medida en vivo).
 */
export function estimateUpdate(now: number = performance.now()): UpdateEstimate {
  const timings = readTimings();
  const prior = priorSpeed(timings);
  const size = state.size ?? positive(timings.size) ?? TYPICAL.size;
  const sizeKnown = state.size !== null;

  // En vivo: la media móvil, templada con la media de toda la descarga.
  let speed = prior.speed;
  let speedSource = prior.source;
  if (state.phase === 'downloading' && state.speed !== null) {
    speed = live.average > 0 ? state.speed * 0.7 + live.average * 0.3 : state.speed;
    speedSource = 'medida';
  }

  const latency = positive(timings.latencyMs) ?? DEFAULT_LATENCY_MS;
  const verify = positive(timings.verifyMs) ?? TYPICAL.verifyMs;
  const install = positive(timings.installMs) ?? TYPICAL.installMs;
  const boot = positive(timings.bootMs) ?? TYPICAL.bootMs;
  const elapsed = state.stepStartedAt !== null ? Math.max(0, now - state.stepStartedAt) : 0;

  const steps: Record<UpdateStep, number> = {
    download: latency + (size / speed) * 1000,
    verify,
    install,
    restart: boot,
  };
  let current: UpdateStep | null = null;

  if (state.phase === 'downloading') {
    current = 'download';
    const left = Math.max(0, size - state.downloaded);
    // Sin el primer byte todavía, queda la espera de conexión.
    const waiting = state.downloaded === 0 ? Math.max(0, latency - elapsed) : 0;
    steps.download = waiting + (left / speed) * 1000;
  } else if (state.phase === 'verifying') {
    current = 'verify';
    steps.download = 0;
    steps.verify = Math.max(0, verify - elapsed);
  } else if (state.phase === 'ready' || state.phase === 'permission') {
    // Bajada y verificada: queda instalar, aún sin empezar.
    current = 'install';
    steps.download = 0;
    steps.verify = 0;
  } else if (state.phase === 'installing') {
    current = 'install';
    steps.download = 0;
    steps.verify = 0;
    steps.install = Math.max(0, install - elapsed);
  }

  const remainingMs = UPDATE_STEPS.reduce((sum, step) => sum + steps[step], 0);
  return { size, sizeKnown, speed, speedSource, steps, remainingMs, current };
}

/**
 * Descarga, verifica e instala la versión nueva. ES EL ÚNICO CAMINO QUE
 * INSTALA, y solo lo llama «Actualizar ahora» (o «Instalar ahora») del
 * recuadro: nada lo dispara por su cuenta.
 */
export async function startUpdateInstall(): Promise<void> {
  if (!UPDATES_HERE || installing) return;
  // El recuadro ya lo dice y deja el botón apagado; esto es solo la última red.
  if (busyGuard?.()) return;

  installing = true;
  try {
    if (!verified) {
      // Un sondeo a medias cambiaría la versión en plena descarga: se espera.
      if (checkInFlight) await checkInFlight;
      if (!release) {
        setState({ phase: 'downloading', progress: 0, downloaded: 0, speed: null, stepStartedAt: performance.now(), error: null });
        release = await findRelease(); // sin red falla, y se dice abajo: no es lo mismo que no haber versión nueva
      }
      if (!release) {
        rememberKnown(null);
        setState({ phase: 'idle', version: null, progress: null, size: null, stepStartedAt: null, dialogOpen: false, error: null, required: false });
        toast({ title: tr('Frame está actualizado'), description: tr('No hay nada que instalar.') });
        return;
      }
      await downloadMeasuring(release);
      verified = true;
      // Si mientras bajaba empezó una sesión de estudio, sonó música o se puso a
      // grabar, no se instala en medio: queda lista y el recuadro espera.
      if (busyGuard?.()) {
        setState({ phase: 'ready', progress: 1, speed: null, stepStartedAt: null, dialogOpen: true });
        return;
      }
      // La ocultó para seguir con lo suyo: tampoco se cierra Frame en medio.
      if (!state.dialogOpen) {
        setState({ phase: 'ready', progress: 1, speed: null, stepStartedAt: null });
        toast({ title: tr('Frame {version} lista para instalar', { version: state.version ?? '' }), description: tr('Cuando te venga bien, desde el icono de descarga junto a tu perfil.'), duration: 12000 });
        return;
      }
    }
    await handOver();
  } catch (e) {
    console.warn('startUpdateInstall failed', e);
    forget(LANDING_KEY);
    // Lo bajado o su asa ya pudo quedar gastado: el próximo intento consulta de nuevo.
    verified = false;
    release = null;
    dropRelease();
    setState({ phase: 'available', progress: null, downloaded: 0, speed: null, stepStartedAt: null, error: isTampered(e) ? 'tampered' : FULL.test(String(e)) ? 'El dispositivo no tiene espacio libre.' : OFFLINE.test(String(e)) ? 'failed' : String((e as Error)?.message ?? e) });
  } finally {
    installing = false;
  }
}

/** Con esto, lo que hay que mirar es la conexión; con lo demás, decirlo sería mandar a la persona a buscar donde no es. */
const FULL = /os error (28|112)|no space|not enough space|espacio libre/i;
const OFFLINE = /conexi|red\b|cort|recibir datos|HTTP|network|request|connect|dns|time(d )?\s?out|fetch/i;

/** Descarga midiendo el avance real, para la estimación en vivo y la de la próxima vez. */
async function downloadMeasuring(target: Release): Promise<void> {
  const requestedAt = performance.now();
  live.startedAt = 0;
  live.average = 0;
  setState({ phase: 'downloading', version: target.version, progress: 0, downloaded: 0, speed: null, stepStartedAt: requestedAt, error: null });

  let downloaded = 0;
  let total = state.size ?? 0;
  let sampledBytes = 0;
  let sampledAt = 0;
  let ema: number | null = null;
  let lastEmit = 0;
  let finishedAt = 0;

  // Vigía: una conexión viva pero muda (un proxy, un antivirus que inspecciona
  // HTTPS) no hace fallar la descarga nunca, y el recuadro se quedaba en
  // «Descargando» sin poder reintentar. Si en STALL_MS no llega ni un byte, se
  // da por fallida; lo que esa descarga abandonada avise después, no cuenta.
  let abandoned = false;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let stall: (reason: Error) => void = () => undefined;
  const stalled = new Promise<never>((_, reject) => {
    stall = reject;
  });
  const watch = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      abandoned = true;
      stall(new Error('La descarga dejó de recibir datos'));
    }, STALL_MS);
  };

  watch();
  const download = downloadRelease(target, {
    onStart: (size) => {
      if (abandoned) return;
      watch();
      const now = performance.now();
      live.startedAt = now;
      sampledAt = now;
      if (positive(size)) setState({ size: (total = size!) });
      saveTimings({ latencyMs: blend(readTimings().latencyMs, now - requestedAt) });
    },
    onBytes: (done, size) => {
      if (abandoned) return;
      watch();
      const now = performance.now();
      if (positive(size)) total = size!;
      downloaded = done;
      const dt = now - sampledAt;
      if (dt >= SAMPLE_MS) {
        // Media móvil exponencial por tiempo: el peso de cada muestra depende
        // de lo que duró, no de cuántos trozos llegaron.
        const instant = (done - sampledBytes) / (dt / 1000);
        ema = ema === null ? instant : ema + (1 - Math.exp(-dt / SPEED_TAU_MS)) * (instant - ema);
        sampledBytes = done;
        sampledAt = now;
      }
      live.average = downloaded / Math.max(0.001, (now - live.startedAt) / 1000);
      if (now - lastEmit >= EMIT_MS) {
        lastEmit = now;
        setState({ downloaded, progress: total > 0 ? Math.min(1, downloaded / total) : null, speed: ema });
      }
    },
    onVerify: () => {
      if (abandoned || finishedAt) return;
      clearTimeout(stallTimer); // lo que queda es local
      finishedAt = performance.now();
      setState({ phase: 'verifying', downloaded, progress: 1, speed: ema, stepStartedAt: finishedAt });
    },
  });
  try {
    await Promise.race([download, stalled]);
  } finally {
    clearTimeout(stallTimer);
  }

  const verifiedAt = performance.now();
  const learned: Partial<UpdateTimings> = { size: downloaded || total || undefined };
  if (finishedAt) learned.verifyMs = blend(readTimings().verifyMs, verifiedAt - finishedAt);
  // Solo descargas que duraron algo: en medio segundo la velocidad aún no dice nada.
  const span = (finishedAt || verifiedAt) - live.startedAt;
  if (live.startedAt && span > 500 && downloaded > 0) {
    learned.speed = Math.round(downloaded / (span / 1000));
    learned.speedAt = Date.now();
  }
  saveTimings(learned);
}

/** Espera a que Frame vuelva al frente (tras un ajuste o un aviso de Android). */
function onceVisible(callback: () => void): void {
  const handler = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', handler);
    callback();
  };
  document.addEventListener('visibilitychange', handler);
}

/** Entrega lo verificado al instalador. En Windows, Frame se cierra aquí. */
async function handOver(): Promise<void> {
  setState({ phase: 'installing', progress: 1, stepStartedAt: performance.now() });
  // La marca que se lee al volver (recordUpdateLanding): de aquí en adelante
  // todo ocurre fuera de Frame.
  try {
    localStorage.setItem(LANDING_KEY, JSON.stringify({ to: state.version, at: Date.now() }));
  } catch {
    /* sin almacenamiento: se pierde solo la medida */
  }
  // Un instante para que el recuadro llegue a mostrar «Instalar» antes de cerrarse.
  await new Promise((resolve) => setTimeout(resolve, 150));

  if ((await installRelease()) === 'permission') {
    forget(LANDING_KEY);
    setState({ phase: 'permission', stepStartedAt: null, dialogOpen: true });
    onceVisible(() => {
      void installAllowed().then((allowed) => {
        if (allowed) return startUpdateInstall();
        setState({ phase: 'ready', stepStartedAt: null });
        toast({
          variant: 'destructive',
          title: tr('Sin permiso para instalar'),
          description: tr('Sin él, Android no deja que Frame se actualice. Puedes darlo cuando quieras desde «Instalar ahora».'),
          duration: 12000,
        });
      });
    });
    return;
  }
  // Si se cierra el aviso de Android sin instalar, se vuelve aquí: sigue bajada
  // y verificada, y «Instalar ahora» la entrega otra vez. Si se instala, Frame
  // se cierra y esto no ocurre.
  onceVisible(() =>
    setTimeout(() => {
      if (state.phase === 'installing') setState({ phase: 'ready', stepStartedAt: null });
    }, 1500)
  );
}

/**
 * Primer arranque tras actualizar: mide lo que tardaron la instalación y el
 * reinicio (desde la marca que se dejó antes de cerrar) y lo guarda para la
 * próxima estimación. Lo llama el recuadro al montarse, que ocurre cuando
 * Frame ya se puede usar.
 */
export function recordUpdateLanding(): void {
  let mark: { to?: string; at?: number } | null = null;
  try {
    mark = JSON.parse(localStorage.getItem(LANDING_KEY) ?? 'null');
  } catch {
    mark = null;
  }
  if (!mark || typeof mark.at !== 'number') return;
  const now = Date.now();
  const total = now - mark.at;

  if (mark.to !== APP_VERSION) {
    // Sigue la de antes: el instalador no llegó a correr, o se canceló.
    forget(LANDING_KEY);
    if (!IS_ANDROID && total < 15 * 60_000) toast({ variant: 'destructive', title: tr('La actualización no se instaló'), description: tr('Frame sigue en la {version}. Puedes volver a intentarlo.', { version: APP_VERSION }), duration: 12000 });
    return;
  }
  forget(LANDING_KEY);
  const timings = readTimings();
  // `timeOrigin`: cuándo empezó a cargar esta ventana. Antes, el instalador;
  // después, lo que tarda Frame en estar lista.
  const windowAt = performance.timeOrigin;
  if (IS_ANDROID) {
    if (total >= 1000 && total <= ANDROID_INSTALL_MAX_MS) saveTimings({ installMs: blend(timings.installMs, total) });
  } else if (total < 1000 || total > 10 * 60_000) {
    return; // medida absurda (reloj cambiado, equipo suspendido a mitad)
  } else if (windowAt > mark.at && windowAt < now) {
    saveTimings({ installMs: blend(timings.installMs, windowAt - mark.at), bootMs: blend(timings.bootMs, now - windowAt) });
  }
  toast({
    title: tr('Frame {APP_VERSION} instalada', { APP_VERSION }),
    description: IS_ANDROID ? tr('Tus datos y tu música siguen aquí.') : tr('La actualización tardó {duration}.', { duration: formatDuration(total) }),
  });
}

// ------------------------------------------------------------
// Formatos que comparten el recuadro y el testigo
// ------------------------------------------------------------

const MB = 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / MB).toLocaleString(intlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}

export function formatSpeed(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** «menos de 1 s», «24 s», «1 min 20 s», «12 min». */
export function formatDuration(ms: number): string {
  if (ms < 1000) return tr('menos de 1 s');
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  if (ms >= 10 * 60_000) return `${Math.round(ms / 60_000)} min`;
  // Por encima del minuto, de 5 en 5 segundos: el número no baila.
  const rounded = Math.round(ms / 5000) * 5;
  const minutes = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

/** Entre dos sondeos por volver a la ventana o recuperar la red. */
const RECHECK_GAP_MS = 10 * 60_000;

/**
 * Sondeo: lo último que se supo se enciende en el acto; se consulta al
 * arrancar (a los 2 s), al volver Frame al frente o recuperar la red (como
 * mucho cada 10 min) y cada 6 h (con un margen al azar: miles de equipos no
 * deben preguntar a GitHub a la vez). La 1.7.0 esperaba de 20 a 60 s tras
 * arrancar y, si Frame se cerraba antes, el aviso nunca llegaba a verse
 * (Diego, 13-oct: la tablet). SOLO MIRA Y AVISA; nada se instala solo.
 */
export function startUpdaterLoop(): () => void {
  if (!UPDATES_HERE) return () => {};
  restoreKnown();
  let lastCheckAt = 0;
  const run = () => {
    lastCheckAt = Date.now();
    void checkForUpdates({ silent: true });
  };
  const first = setTimeout(run, 2000);
  const interval = setInterval(run, 6 * 60 * 60 * 1000 + Math.floor(Math.random() * 30 * 60 * 1000));
  const onVisible = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheckAt > RECHECK_GAP_MS) run();
  };
  const onOnline = () => {
    if (Date.now() - lastCheckAt > 30_000) run();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', onOnline);
  return () => {
    clearTimeout(first);
    clearInterval(interval);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('online', onOnline);
  };
}
