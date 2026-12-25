import { lazy, Suspense, useEffect } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import MainLayout from '@/app/(main)/layout';
import DashboardPage from '@/app/(main)/page';
import PageLoader from '@/components/layout/PageLoader';
import { IS_ANDROID } from '@/lib/platform';

// Mapa de rutas de Frame, resueltas en cliente.
//
// Inicio va en el paquete de arranque; cada otra interfaz es un trozo aparte
// que se lee al abrirla. En la computadora, para que abrirla siga siendo
// instantáneo, todos se precargan en cuanto el equipo queda libre tras el
// arranque; en Android no: leer y compilar las quince a la vez son segundos con
// la pantalla congelada, y el sistema da por colgada a la app que no responde.
const pages = {
  tareas: () => import('@/app/(main)/tareas/page'),
  habitos: () => import('@/app/(main)/habitos/page'),
  temporizador: () => import('@/app/(main)/temporizador/page'),
  calendario: () => import('@/app/(main)/calendario/page'),
  youtube: () => import('@/app/(main)/youtube/page'),
  music: () => import('@/app/(main)/music/page'),
  musicAdd: () => import('@/app/(main)/music/anadir/page'),
  playlists: () => import('@/app/(main)/playlists/page'),
  cursos: () => import('@/app/(main)/cursos/page'),
  knowledge: () => import('@/app/(main)/knowledge/page'),
  biblioteca: () => import('@/app/(main)/biblioteca/page'),
  settings: () => import('@/app/(main)/settings/page'),
  extensiones: () => import('@/app/(main)/extensiones/page'),
};
/** Las páginas de Google incrustadas: Android no puede (GoogleEmbed.tsx). */
const google = IS_ANDROID
  ? null
  : {
      gmail: () => import('@/app/(main)/gmail/page'),
      classroom: () => import('@/app/(main)/classroom/page'),
      drive: () => import('@/app/(main)/drive/page'),
    };

const TareasPage = lazy(pages.tareas);
const HabitosPage = lazy(pages.habitos);
const TemporizadorPage = lazy(pages.temporizador);
const CalendarioPage = lazy(pages.calendario);
const YoutubePage = lazy(pages.youtube);
const MusicPage = lazy(pages.music);
const MusicAddPage = lazy(pages.musicAdd);
const PlaylistsPage = lazy(pages.playlists);
const CursosPage = lazy(pages.cursos);
const KnowledgePage = lazy(pages.knowledge);
const BibliotecaPage = lazy(pages.biblioteca);
const SettingsPage = lazy(pages.settings);
const ExtensionesPage = lazy(pages.extensiones);
const GmailPage = google && lazy(google.gmail);
const ClassroomPage = google && lazy(google.classroom);
const DrivePage = google && lazy(google.drive);

function usePrefetchPages() {
  useEffect(() => {
    if (IS_ANDROID) return;
    const load = () => Object.values({ ...pages, ...google }).forEach((page) => void page().catch(() => undefined));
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
  return (
    <MainLayout>
      <Suspense fallback={IS_ANDROID ? <PageLoader /> : null}>
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/tareas" element={<TareasPage />} />
          <Route path="/habitos" element={<HabitosPage />} />
          <Route path="/temporizador" element={<TemporizadorPage />} />
          <Route path="/calendario" element={<CalendarioPage />} />
          {GmailPage && <Route path="/gmail" element={<GmailPage />} />}
          <Route path="/youtube" element={<YoutubePage />} />
          {ClassroomPage && <Route path="/classroom" element={<ClassroomPage />} />}
          {DrivePage && <Route path="/drive" element={<DrivePage />} />}
          <Route path="/music" element={<MusicPage />} />
          <Route path="/music/anadir" element={<MusicAddPage />} />
          <Route path="/playlists" element={<PlaylistsPage />} />
          <Route path="/cursos" element={<CursosPage />} />
          <Route path="/knowledge" element={<KnowledgePage />} />
          <Route path="/biblioteca" element={<BibliotecaPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/extensiones" element={<ExtensionesPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </MainLayout>
  );
}
