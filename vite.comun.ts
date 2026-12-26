import react from '@vitejs/plugin-react';
import path from 'node:path';
import type { UserConfig } from 'vite';
import { capas } from './scripts/capa';
import { idiomas } from './scripts/idiomas';
import { mapasAparte } from './scripts/mapas';
import { paquete } from './scripts/paquete';
import { pdfjsAssets } from './scripts/pdfjs-assets';
import { podaPdfjs } from './scripts/poda-pdfjs';

/** Lo que cambia de una app a otra. El código, las librerías, las imágenes y las fuentes son los mismos. */
export interface App {
  /** Su versión (package.json de cada una): una sola fuente para la pantalla de información y la telemetría. */
  version: string;
  android: boolean;
  /** El `src/` de la app, encima del de esta base. */
  capa?: string;
  /** El motor web más viejo que la abre: uno alto da menos código de compatibilidad, que se lee en cada arranque. */
  motor: string;
}

const BASE = path.resolve(__dirname, 'src');

export const configuracion = ({ version, android, capa, motor }: App): UserConfig => ({
  plugins: [capas(capa ? [capa, BASE] : [BASE]), idiomas(path.join(BASE, 'lib')), react(), podaPdfjs(), pdfjsAssets(android), mapasAparte(version), paquete()],
  // El ayudante de pdf.js, que trabaja aparte de la pantalla.
  worker: { format: 'es', plugins: () => [podaPdfjs()] },
  publicDir: path.resolve(__dirname, 'public'),
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __ANDROID__: JSON.stringify(android),
    // Fecha de compilación: la usan los documentos legales como fecha de entrada en vigor, para no actualizarla a mano.
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
  // Tauri espera un puerto fijo en dev y no debe limpiar la pantalla.
  clearScreen: false,
  server: { port: 9002, strictPort: true, fs: { allow: [path.resolve(__dirname), ...(capa ? [path.dirname(capa)] : [])] } },
  // Solo las variables públicas de Tauri (TAURI_ENV_*): con «TAURI_» bastaría citar la clave de firma en el código para
  // meterla en el paquete (1.7.0).
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    target: motor,
    minify: 'esbuild',
    sourcemap: 'hidden', // scripts/mapas.ts los aparta
    chunkSizeWarningLimit: 1500,
  },
});
