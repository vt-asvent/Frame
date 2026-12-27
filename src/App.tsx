import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import MainLayout from '@/app/(main)/layout';
import DashboardPage from '@/app/(main)/page';
import PageLoader from '@/components/layout/PageLoader';
import { Navigate, usePathname } from '@/lib/navigation';
import { IS_ANDROID } from '@/lib/platform';

// Inicio va en el paquete de arranque; cada otra interfaz es un trozo aparte
// que se lee al abrirla. En la computadora, para que abrirla siga siendo
// instantáneo, todos se precargan en cuanto el equipo queda libre tras el
// arranque; en Android no: leer y compilar las quince a la vez son segundos con
// la pantalla congelada, y el sistema da por colgada a la app que no responde.
const pages: Record<string, () => Promise<{ default: ComponentType }>> = {
  '/tareas': () => import('@/app/(main)/tareas/page'),
  '/habitos': () => import('@/app/(main)/habitos/page'),
  '/temporizador': () => import('@/app/(main)/temporizador/page'),
  '/calendario': () => import('@/app/(main)/calendario/page'),
  '/youtube': () => import('@/app/(main)/youtube/page'),
  '/music': () => import('@/components/music/MusicLibrary'),
  '/music/anadir': () => import('@/app/(main)/music/anadir/page'),
  '/playlists': () => import('@/app/(main)/playlists/page'),
  '/cursos': () => import('@/app/(main)/cursos/page'),
  '/knowledge': () => import('@/app/(main)/knowledge/page'),
  '/biblioteca': () => import('@/app/(main)/biblioteca/page'),
  '/settings': () => import('@/app/(main)/settings/page'),
  '/extensiones': () => import('@/app/(main)/extensiones/page'),
  // Las páginas de Google incrustadas: Android no puede (GoogleEmbed.tsx).
  ...(IS_ANDROID
    ? null
    : {
        '/gmail': () => import('@/app/(main)/gmail/page'),
        '/classroom': () => import('@/app/(main)/classroom/page'),
        '/drive': () => import('@/app/(main)/drive/page'),
      }),
};
const views: Record<string, ComponentType> = { '/': DashboardPage };
for (const [route, load] of Object.entries(pages)) views[route] = lazy(load);

function usePrefetchPages() {
  useEffect(() => {
    if (IS_ANDROID) return;
    const load = () => Object.values(pages).forEach((page) => void page().catch(() => undefined));
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(load, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(load, 1500);
    return () => window.clearTimeout(id);
  }, []);
}

export default function App() {
  usePrefetchPages();
  const View = views[usePathname()];
  return (
    <MainLayout>
      <Suspense fallback={IS_ANDROID ? <PageLoader /> : null}>
        {View ? <View /> : <Navigate to="/" />}
      </Suspense>
    </MainLayout>
  );
}
