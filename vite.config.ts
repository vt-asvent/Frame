import { createRequire } from 'node:module';
import { defineConfig } from 'vite';
import { configuracion } from './vite.comun';

const { version } = createRequire(import.meta.url)('./package.json') as { version: string };

// Frame para Windows. WebView2 se actualiza solo: siempre es un Chromium reciente.
export default defineConfig(configuracion({ version, android: false, motor: 'chrome120' }));
