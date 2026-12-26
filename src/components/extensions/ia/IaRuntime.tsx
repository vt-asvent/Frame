import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Bot } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { useCourse } from '@/context/CourseContext';
import { extRead, extWrite, onExtensionTeardown, useExtensionOn } from '@/lib/extensions/store';
import { IA, IA_INSTRUCTIONS, IA_TOOLS, isReadOnly } from '@/lib/extensions/ia/tools';
import type { IaBefore, IaEnv } from '@/lib/extensions/ia/handlers';
import { IA_CLOUD_CHANGED, readCloudOn, revokeCloud, startCloudLink, type CloudReply } from '@/lib/extensions/ia/cloud';
import { IA_PEOPLE_CHANGED, iaAllowed } from '@/lib/extensions/ia/permiso';
import { tr } from '@/lib/i18n';

// ============================================================
// Conexiones con IA (1.7.3), dentro de la ventana principal.
//
// Con la extensión activa y una sesión abierta, abre el puente local
// (ia_bridge.rs) y, si este equipo atiende a los chats de la web (1.8.0),
// la conexión con el relé en la nube (cloud.ts). Las llamadas de los dos
// lados van a la MISMA cola, UNA A UNA: las funciones del contexto capturan
// el estado del último render, así que entre una llamada y la siguiente se
// deja que React aplique los cambios. Lo que borra espera la confirmación
// del usuario (50 s; si no responde, no se borra).
// ============================================================

interface BridgeCall {
  id: number;
  tool: string;
  args: unknown;
  client?: string;
  /** Hasta cuándo espera quien llamó (ms). */
  until?: number;
}

interface Pending {
  client: string;
  what: string;
  resolve: (ok: boolean) => void;
}

export interface IaActivity {
  at: string;
  client: string;
  tool: string;
  ok: boolean;
  /** Llegó por la nube (un chat en la web) y no por el puente local. */
  via?: 'nube';
}

export const IA_ACTIVITY_CHANGED = 'frame-ia-activity';
/** Por debajo de los 60 s tras los que un cliente MCP da la petición por perdida. */
const CONFIRM_MS = 50_000;
/** Lo que se le deja a la respuesta para llegar a tiempo. */
const REPLY_MS = 2000;
const MAX_LOG = 30;

/** El nombre de la IA tal como lo verá el usuario. */
export function clientLabel(raw: string | undefined): string {
  const name = (raw ?? '').toLowerCase();
  if (name.includes('claude')) return 'Claude';
  if (name.includes('gemini')) return 'Gemini';
  if (name.includes('chatgpt') || name.includes('openai')) return 'ChatGPT';
  if (name.includes('cursor')) return 'Cursor';
  if (name.includes('copilot') || name.includes('visual studio') || name.includes('vscode')) return 'Copilot';
  return raw?.trim() ? raw.trim().slice(0, 40) : tr('Una IA');
}

export const readIaActivity = (): IaActivity[] => extRead<IaActivity[]>(IA, 'activity', []);

function logActivity(entry: IaActivity) {
  extWrite(IA, 'activity', [entry, ...readIaActivity()].slice(0, MAX_LOG));
  window.dispatchEvent(new Event(IA_ACTIVITY_CHANGED));
}

// Los textos que cambió una IA, como estaban antes. La clave acaba en `_<uid>`: son de esa
// persona (nadie más los ve) y se van al eliminar su cuenta (account.ts).
const MAX_BEFORE = 20;
const MAX_BEFORE_CHARS = 200_000;
const beforeKey = (uid: string) => `antes_${uid}`;
export const readIaBefore = (uid: string | undefined): IaBefore[] => (uid ? extRead<IaBefore[]>(IA, beforeKey(uid), []) : []);

function keepBefore(uid: string, entry: IaBefore): void {
  let room = MAX_BEFORE_CHARS;
  const list = [entry, ...readIaBefore(uid)].slice(0, MAX_BEFORE).filter((item) => (room -= item.text.length) >= 0);
  extWrite(IA, beforeKey(uid), list);
  // extWrite calla si no cabe: sin copia de lo anterior no se reemplaza nada.
  if (readIaBefore(uid)[0]?.at !== entry.at) throw new Error('no hay espacio para guardar cómo estaba el texto; no se cambió nada.');
  window.dispatchEvent(new Event(IA_ACTIVITY_CHANGED));
}

/** ¿Este equipo atiende a los chats de la web? Cambia en vivo. */
export function useCloudOn(): boolean {
  const [on, setOn] = useState(readCloudOn);
  useEffect(() => {
    const update = () => setOn(readCloudOn());
    window.addEventListener(IA_CLOUD_CHANGED, update);
    return () => window.removeEventListener(IA_CLOUD_CHANGED, update);
  }, []);
  return on;
}

/** ¿Permitió esta persona que las IA de este equipo vean sus datos? Cambia en vivo. */
export function useIaAllowed(uid: string | undefined): boolean {
  const [, repaint] = useState(0);
  useEffect(() => {
    const update = () => repaint((n) => n + 1);
    window.addEventListener(IA_PEOPLE_CHANGED, update);
    return () => window.removeEventListener(IA_PEOPLE_CHANGED, update);
  }, []);
  return iaAllowed(uid);
}

const settle = () => new Promise<void>((resolve) => window.setTimeout(resolve, 120));
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

let teardownRegistered = false;

export default function IaRuntime() {
  const on = useExtensionOn(IA);
  const course = useCourse();
  const ctxRef = useRef(course);
  ctxRef.current = course;
  const uid = course.userProfile?.id;
  const allowed = useIaAllowed(uid);
  // Los chats de la web necesitan una cuenta de Frame: el relé es por cuenta.
  const account = !!uid && course.userProfile?.isGuest !== true;
  const cloudOn = useCloudOn();
  const { toast } = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [pending, setPending] = useState<Pending | null>(null);

  if (!teardownRegistered) {
    teardownRegistered = true;
    onExtensionTeardown(IA, async () => {
      if (isTauri()) await invoke('ia_bridge_stop').catch(() => undefined);
      // Quitar la extensión de un equipo que atendía a los chats de la web les
      // retira el permiso: no quedan accesos colgando.
      if (readCloudOn()) await revokeCloud().catch(() => undefined);
    });
  }

  // Abrir o cerrar el puente.
  useEffect(() => {
    if (!isTauri()) return;
    if (!on || !uid || !allowed) {
      void invoke('ia_bridge_stop').catch(() => undefined);
      return;
    }
    void invoke('ia_bridge_start', { tools: IA_TOOLS, instructions: IA_INSTRUCTIONS }).catch((error) => console.error('[frame.ia] puente', error));
  }, [on, uid, allowed]);

  // Una sola cola para el puente local y la nube.
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const run = queueRef.current.then(job);
    queueRef.current = run.catch((error) => console.error('[frame.ia]', error));
    return run;
  }, []);

  const execute = async (tool: string, args: unknown, rawClient: string | undefined, via?: 'nube', until = Date.now() + CONFIRM_MS + REPLY_MS): Promise<CloudReply> => {
    // Le tocó el turno cuando quien llamó ya lo daba por fallido: hacerlo ahora sería hacerlo dos veces.
    if (Date.now() > until - REPLY_MS) return { ok: false, error: 'Frame no llegó a tiempo y no hizo nada. Inténtalo otra vez.' };
    const client = clientLabel(rawClient);
    const env: IaEnv = {
      client,
      keep: (before) => {
        const owner = ctxRef.current.userProfile?.id;
        if (owner) keepBefore(owner, before);
      },
      ctx: () => ctxRef.current,
      settle,
      confirm: (what) =>
        new Promise<boolean>((resolve, reject) => {
          let done = false;
          /** `null`: nadie contestó, que no es lo mismo que decir que no. */
          const finish = (ok: boolean | null) => {
            if (done) return;
            done = true;
            window.clearTimeout(timer);
            setPending(null);
            if (ok === null) reject(new Error('nadie contestó a la confirmación en Frame, así que no se cambió nada. Pídelo otra vez cuando el usuario esté delante.'));
            else resolve(ok);
          };
          const timer = window.setTimeout(() => finish(null), Math.min(CONFIRM_MS, until - REPLY_MS - Date.now()));
          setPending({ client, what, resolve: finish });
          void invoke('focus_main_window').catch(() => undefined);
        }),
      notice: (what) => toastRef.current({ title: client, description: capitalize(what) }),
    };
    // Las herramientas (y los informes que generan) se cargan con la primera
    // llamada: quien no usa la IA no las lleva en memoria (1.9.0).
    const handlers = await import('@/lib/extensions/ia/handlers').catch(() => null);
    const reply = handlers ? await handlers.runIaTool(tool, args, env) : { ok: false as const, error: 'Frame no pudo cargar sus herramientas.' };
    if (!isReadOnly(tool)) await settle();
    logActivity({ at: new Date().toISOString(), client, tool, ok: reply.ok, ...(via ? { via } : {}) });
    return reply;
  };
  const executeRef = useRef(execute);
  executeRef.current = execute;

  // Atender las llamadas del puente local, en orden.
  useEffect(() => {
    if (!isTauri() || !on || !uid || !allowed) return;
    let disposed = false;
    const unlisten = listen<BridgeCall>('ia-bridge-call', (event) => {
      if (disposed) return;
      const call = event.payload;
      void enqueue(async () => {
        const reply = await executeRef.current(call.tool, call.args, call.client, undefined, call.until);
        await invoke('ia_bridge_reply', { id: call.id, reply }).catch(() => undefined);
      }).catch(() => undefined);
    });
    return () => {
      disposed = true;
      void unlisten.then((stop) => stop());
    };
  }, [on, uid, allowed, enqueue]);

  // Y las de los chats de la web, por el relé (en la misma cola).
  useEffect(() => {
    if (!on || !account || !cloudOn) return;
    return startCloudLink((call) => {
      const until = Date.now() + CONFIRM_MS + REPLY_MS;
      return enqueue(() => executeRef.current(call.tool, call.args, call.client, 'nube', until));
    });
  }, [on, account, cloudOn, uid, enqueue]);

  return (
    <AlertDialog open={!!pending} onOpenChange={(open) => !open && pending?.resolve(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Bot className="h-5 w-5 text-primary" />
            {tr('{client} quiere borrar', { client: pending?.client ?? '' })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {capitalize(pending?.what ?? '')}.{' '}
            {tr('Solo se borra si lo permites. Si no respondes en menos de un minuto, no se borra.')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => pending?.resolve(false)}>{tr('No permitir')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => pending?.resolve(true)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
            {tr('Borrar')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
