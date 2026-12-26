# Frame

**Tu sistema operativo de estudio.** Una app para Windows y Android que reúne en un solo lugar las asignaturas, las tareas, los hábitos, las sesiones de estudio, la música y los servicios de Google que usa un estudiante. Gratis, sin funciones de pago y pensada primero para estudiantes de Perú y Latinoamérica.

Un producto de **Asvent**, entidad de desarrollo de software (en formación).

- Página oficial y descarga: https://vt-asvent.github.io/frame-app/ (ahí está siempre la versión vigente)
- Windows 10 y 11 de 64 bits, y Android 8 o superior.

## Qué hace

- **Inicio:** horario leído de una foto, clima, tareas que vencen, racha y la semana en datos.
- **Asignaturas:** cursos con sus tareas, notas, materiales y grabaciones; las 10 áreas del Currículo Nacional (CNEB) listas para añadir.
- **Estudio:** temporizador y cronómetro, registro de sesiones con autoevaluación, grabaciones de voz y vídeos de YouTube para estudiar.
- **Tareas, hábitos y calendario:** prioridades, fechas de entrega, avance real, recordatorios y constancia.
- **Música:** tus propios archivos (MP3, M4A, AAC, OGG, Opus, FLAC, WAV y WebM), con su portada, su letra sincronizada y tus playlists.
- **Google:** Gmail, Classroom, Drive y YouTube integrados.
- **Informes** en PDF, Word y Markdown, copias de seguridad y sincronización opcional entre tus dispositivos.

Funciona **sin conexión** desde el primer momento: los datos viven en el equipo y la nube es opcional. En ocho idiomas.

## Cómo está hecha

| Capa | Tecnología |
|---|---|
| Programa | [Tauri 2](https://tauri.app): núcleo nativo en Rust, con el motor web del sistema |
| Interfaz | React 19, TypeScript, Vite, Tailwind, Radix UI |
| Datos | Un archivo por dato en el disco, con copia de la escritura anterior (`src-tauri/comun`): un apagón no los rompe |
| Nube opcional | Supabase (cuentas, Postgres con RLS, tiempo real) y Cloudflare Workers (IA y Biblioteca, `nube-ia/`) |
| Actualizaciones | Firmadas con Ed25519 y publicadas en GitHub Releases |

**Un solo código para las dos apps.** `src/` es la base de Windows y de Android; lo que solo existe en una se elige al compilar (`src/lib/platform.ts`).

**Sincronización.** Cada cambio viaja cifrado por el canal en vivo de la cuenta y llega en unos 250 ms; la nube lo confirma recibiendo solo lo que cambió. Si dos equipos tocan lo mismo sin conexión, se junta campo por campo con el reloj de la nube, y nada se pisa. Lo que añade una versión más nueva viaja intacto por las anteriores.

**Seguridad.** Las políticas RLS de Supabase protegen los datos de cada cuenta; la página solo ejecuta código del paquete; el programa solo lee los archivos que la persona eligió y solo habla con una lista cerrada de servicios.

## Estructura

```
src/                 Interfaz (React + TypeScript), la misma en Windows y en Android
src-tauri/           Programa de Windows en Rust; `comun/` es el almacén de datos de las dos apps
nube-ia/             Worker de Cloudflare: IA, Biblioteca y puente con los chats de IA
supabase/migrations/ Esquema de la base de datos y sus políticas
metricas/            Panel de uso del responsable
pruebas/, scripts/   Pruebas, publicación y utilidades
```

## Desarrollo

Requisitos: Node 22 o superior, Rust estable y, en Windows, WebView2 (viene con Windows 11).

```bash
npm install
cp .env.example .env          # rellena los valores; sin Supabase, la app funciona solo en local
git config core.hooksPath scripts/ganchos   # revisa cada push: ni claves ni datos personales
npm run tauri:dev             # la app
npm run dev                   # solo la interfaz, en el navegador (http://localhost:9002)
node pruebas/todas.mjs        # todas las pruebas; GitHub las repite en cada push
node scripts/publicar.mjs     # compilar, publicar y comprobar desde fuera (sin argumentos, la ayuda)
```

Cada fallo que una app informa se agrupa por huella en la nube; cada noche se convierte en una incidencia para quien mantiene Frame. `node scripts/resolver-pila.mjs <versión> <archivo con la pila>` lo traduce a archivo y línea con los mapas de esa versión.

## Historia

Frame nació como **[Aether OS](https://github.com/vt-asvent/Aether-OS)** (2026), una primera versión hecha con Electron y Next.js. Frame la reescribió desde cero sobre Tauri y Rust para que fuera más ligera, más rápida y más segura, y desde entonces ha crecido versión a versión.

## Licencia

© 2026 Asvent. Todos los derechos reservados. El código se publica para consulta; no se permite redistribuir la app ni obras derivadas sin permiso.
