import { tr } from '@/lib/i18n';
import { BACKGROUND } from './ext-data';
import { MANIFEST_FORMAT, type ExtensionManifest } from './manifest';

// ============================================================
// Catálogo oficial de extensiones (1.7.3). Su código viene dentro de Frame;
// el usuario decide cuáles instala, y al instalar acepta sus permisos.
// Las de terceros entran por archivo (manifest.ts) y son solo datos.
// ============================================================

export type OfficialId = typeof BACKGROUND | 'frame.aklore' | 'frame.ia';

interface OfficialExtension {
  id: OfficialId;
  manifest: () => ExtensionManifest;
  /**
   * Solo la ven las cuentas con correo (no los invitados): para usarla hay que
   * activarla en la nube de Frame (la Biblioteca, con el correo institucional).
   */
  needsAccount?: boolean;
  /** Sin instalar, solo aparece al buscarla por su nombre (como las del catálogo). */
  searchOnly?: boolean;
}

const official = (
  id: OfficialId,
  name: string | (() => string),
  description: () => string,
  permissions: ExtensionManifest['permissions']
): (() => ExtensionManifest) => () => ({
  format: MANIFEST_FORMAT,
  id,
  name: typeof name === 'function' ? name() : name,
  version: '1.0.0',
  author: 'Asvent',
  description: description(),
  permissions,
});

export const OFFICIAL_EXTENSIONS: OfficialExtension[] = [
  {
    id: BACKGROUND,
    manifest: official(
      BACKGROUND,
      () => tr('Fondo de la app'),
      () => tr('Pon una imagen tuya detrás del contenido de Frame, con el encuadre y la claridad que elijas.'),
      ['appearance', 'files.pick']
    ),
  },
  {
    id: 'frame.ia',
    manifest: official(
      'frame.ia',
      () => tr('Conexiones con IA'),
      () =>
        tr('Deja que Claude, ChatGPT, Gemini y otras IA manejen Frame, en este equipo o desde la web: tareas, asignaturas, hábitos, calendario, sesiones, informes y música. Para borrar, Frame te pide confirmación.'),
      ['data.read', 'data.write']
    ),
  },
  {
    id: 'frame.aklore',
    manifest: official(
      'frame.aklore',
      () => tr('Biblioteca'),
      () =>
        tr('Guías, exámenes pasados, esquemas de calificación y ejemplos del Programa del Diploma, con buscador, filtros, favoritos y descarga por colección. Se activa con tu correo institucional.'),
      ['school.account']
    ),
    needsAccount: true,
    searchOnly: true,
  },
];

export const officialById = (id: string): OfficialExtension | undefined => OFFICIAL_EXTENSIONS.find((e) => e.id === id);
