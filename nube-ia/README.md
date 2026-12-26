# Frame · la nube de servicios

Un Worker de Cloudflare (`frame-ia`), en el plan gratis, para lo que Frame no puede hacer sola:

- **Los chats con IA**: MCP remoto para que **claude.ai** (web, escritorio y celular) y los demás chats que admiten conectores usen Frame.
- **El lector de horarios** de Inicio.
- **La Biblioteca**: la carpeta «AK Lore» del Drive de Asvent.

**Aquí no viven los datos de Frame.** Cada llamada de un chat pasa, por el relé de la cuenta, a una Frame abierta y la respuesta vuelve igual. No se guardan argumentos ni respuestas.

| Ruta | Para |
|---|---|
| `/.well-known/*`, `/register`, `/authorize`, `/token` | OAuth 2.1 con registro dinámico y PKCE; se autoriza con el código de 8 letras que muestra Frame (10 min, un uso). |
| `/mcp` | MCP por HTTP (JSON-RPC sin sesiones). |
| `/app/pair`, `/app/ticket`, `/app/status`, `/app/revoke` | Los chats, desde la app y con su sesión de Supabase. |
| `/app/socket?ticket=` | El WebSocket de cada Frame (pase de 1 min y un solo uso). |
| `/app/horario` | Lee las clases de una foto con Workers AI (Qwen; Gemma de respaldo). 6 al día por cuenta. La foto no se guarda. |
| `/app/traducir` | La letra de una canción, para las apps que aún lo piden (1.9.2 a 1.9.8). |
| `/app/lore/{acceso,codigo,activar,retirar}` | Activar la Biblioteca con un código que llega al correo del colegio, y dejarla. |
| `/app/biblioteca`, `/app/biblioteca/{archivo,vista,tarjetas}/…` | El índice, los archivos, las portadas y las tarjetas. |
| `/app/lore`, `/app/lore/{archivo,vista}/…` | La Biblioteca de las apps 1.9.2 a 1.9.6. |
| `/app/cuenta/borrar` | Lo que esta nube guarda de una cuenta, antes de eliminarla. |
| `/salud` | Si todo va bien, sin decir nada de nadie. La revisión de cada noche la mira y abre un aviso. |

## Qué se guarda y dónde

- **El relé** (`src/relay.ts`), uno por cuenta: la lista de herramientas que publicó Frame (los chats la ven con Frame cerrada), qué chats tienen permiso y la generación de permisos. Retirarlos es subirla: corta de una vez los accesos y las llaves ya entregados. Responde la Frame más reciente o la que volvió a primer plano; si no confirma la llamada en 6 s, lo que solo lee prueba con otra y lo que cambia no se repite.
- **Nada**: el registro de un chat, su autorización y sus llaves van firmados y dicen ellos mismos lo que son.
- **D1** (`migraciones/`): los códigos de Frame vivos, las activaciones de la Biblioteca (una huella del correo, nunca el correo), el índice de la carpeta y las cuentas del día (lecturas, descargas, neuronas).

## Los cupos del plan gratis

Son de **toda la cuenta de Cloudflare**, que comparten otros proyectos, y vuelven a medianoche UTC (19:00 en Perú). Por eso:

- lo que pide una persona no espera a que se pueda anotar, y los archivos salen aunque la base no responda;
- los chats conectados no usan la base;
- ni los archivos ni sus portadas se copian: pasan de Drive a la app;
- con el pase que da el índice, cada archivo es una petición y no dos (`src/util.ts`);
- la IA se aparta antes de gastarla (`src/ia.ts`);
- cuando algo no puede ser, se dice con la hora a la que vuelve: `{ "error": "cupo", "vuelve": … }`.

## Trabajar aquí

```bash
npm test            # Miniflare: chats, IA, activación y Biblioteca, con Supabase, Google y la IA de mentira
bash desplegar.sh   # pruebas, migraciones, Worker, secretos y comprobación desde fuera
bash estado.sh      # salud y gasto del día; solo lee
```

Secretos (nunca en el repositorio): `FRAME_IA_KEY` (`../keys/frame-ia.env`), `SUPABASE_URL` y `SUPABASE_ANON_KEY` (`../.env`), `LORE_MAIL_*` (`../keys/biblioteca-correo.env`) y `LORE_SA_JSON` (`../keys/biblioteca-lector.json`). `SECRETOS=1 bash desplegar.sh` los vuelve a subir.
