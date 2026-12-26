import { trackEvent } from '@/lib/telemetry';

// ============================================================
// Reporte de errores.
//
// Cada fallo que llega aquí viaja como evento 'error' de la telemetría y, en
// el servidor, un disparador lo agrupa en `error_log` (migración 0008): misma
// huella, mismo error, con sus veces, versiones y estudiantes. Así nadie
// tiene que mirar una lista: el registro se ordena solo.
//
// Para que un error se pueda ARREGLAR sin pedir más datos a nadie, va con:
//   · su mensaje, sin nada de la persona: ni textos citados, ni rutas de su
//     equipo, ni direcciones, ni identificadores;
//   · la ruta donde ocurrió, sin identificadores (/cursos/:id);
//   · la pila compacta: solo «función (archivo:línea:col)», nunca contenido.
//     Con los mapas de fuente que guarda cada compilación
//     (scripts/guardar-mapas.mjs) se traduce a la línea real del código.
// ============================================================

/** Avisos del navegador que no rompen nada y solo hacen ruido. */
const BENIGN = [/ResizeObserver loop/i, /^Script error\.?$/i];

function isBenignError(message: string | null | undefined): boolean {
  const text = (message ?? '').trim();
  return BENIGN.some((re) => re.test(text));
}

/**
 * El mensaje de un fallo cita a veces lo que se estaba leyendo («"Ana le esc"… is not valid JSON») o el archivo que no abre,
 * con el nombre de usuario de Windows y el título. Se queda en qué falló. Los nombres de propiedades y de funciones, que
 * son del código, siguen.
 */
export function withoutContent(message: string): string {
  return message
    .replace(/\b(?:https?|wss?):\/\/([^\s/'"»]+)[^\s'"»)]*/gi, '$1/…')
    .replace(/(?:\b[a-z]:[\\/]|\\\\|\bcontent:\/\/|\bfile:\/\/|(?<![\w.…])\/(?:data|storage|sdcard|users|home|mnt|tmp)\/)[^:"'»\n]*/gi, '…')
    .replace(/(?<!\b(?:reading|setting|execute|on|of|property|element) )(["`«“])[^\n]*?["`»”]|(?<!\b(?:reading|setting|execute|on|of|property|element) |\w)'[^\n]*?'(?!\w)/gi, '…')
    .replace(/[^\s@]+@[^\s@]+\.[a-z]+/gi, '…')
    .replace(/(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f-]{27}(?![0-9a-f])|(?<!\d)\d{12}(?!\d)/gi, ':id');
}

/** Ruta actual sin identificadores: `/cursos/9f2c…` → `/cursos/:id`. */
function currentRoute(): string {
  try {
    const raw = (window.location.hash.replace(/^#/, '') || window.location.pathname || '/').split('?')[0];
    return raw
      .split('/')
      .map((part) => (part.length >= 8 && /\d/.test(part) ? ':id' : part))
      .join('/')
      .slice(0, 120);
  } catch {
    return '';
  }
}

/** Deja de cada marco solo la función y «archivo:línea:col». */
function frames(stack: string | null | undefined, max: number): string[] {
  if (!stack) return [];
  return stack
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .slice(0, max)
    .map((line) => line.replace(/(?:https?|tauri|file):\/\/[^\s)]*\/([^/\s)]+:\d+:\d+)/g, '$1'));
}

/** Pila compacta (JS + componentes de React), con tope de 1 400 caracteres. */
function compactStack(stack?: string | null, componentStack?: string | null): string | undefined {
  const js = frames(stack, 8);
  const react = frames(componentStack, 6);
  const text = [...js, ...(react.length ? ['— componentes —', ...react] : [])].join('\n');
  return text ? text.slice(0, 1400) : undefined;
}

interface ErrorInput {
  scope: 'root' | 'interface' | 'window' | 'promise' | 'sync' | 'almacen' | 'access' | 'programa';
  name?: string;
  message?: string;
  stack?: string | null;
  componentStack?: string | null;
}

/** Reporta un fallo. Nunca lanza; los avisos inofensivos se descartan. */
export function reportError({ scope, name, message, stack, componentStack }: ErrorInput) {
  try {
    // En desarrollo, la recarga en caliente provoca fallos que no existen en
    // la app instalada (un contexto recargado a medias): no se reportan.
    if (import.meta.env.DEV || isBenignError(message)) return;
    trackEvent('error', {
      scope,
      name: name || 'Error',
      message: withoutContent(message ?? ''),
      route: currentRoute(),
      stack: compactStack(stack, componentStack),
    });
  } catch {
    /* el reporte jamás debe causar otro fallo */
  }
}
