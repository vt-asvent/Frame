import { useEffect, useRef, useState } from 'react';
import { Download, FileAudio, FolderOpen, FolderInput, LoaderCircle, Plus, Puzzle } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { EchoHeader } from '@/components/shared/EchoWord';
import MusicSourceDialog from '@/components/extensions/MusicSourceDialog';
import { useContributions } from '@/lib/extensions/store';
import { MUSIC_ADD_ROUTE } from '@/lib/extensions/yt-mp3-downloads';
import { useCourse } from '@/context/CourseContext';
import { activeProfileId } from '@/lib/active-profile';
import { useToast } from '@/hooks/use-toast';
import {
  formatBytes,
  keepScreenOn,
  pickMusic,
  planMusicImport,
  releasePickedMusic,
  storeImportedSongs,
  type ImportOutcome,
  type MusicImportPlan,
  type PickedSource,
} from '@/lib/music-import';
import { errorText, tr } from '@/lib/i18n';
import { IS_ANDROID } from '@/lib/platform';

// ============================================================
// Botón «Importar» de Música (ver lib/music-import.ts). Desde la 1.7.3
// pregunta de dónde:
//   · «Archivos locales»: canciones sueltas o una carpeta entera, con el
//     explorador de Windows (lo de siempre);
//   · «Descargar»: la página de un programa de descargas de este equipo, que
//     aporta una extensión «fuente de música» (Ajustes → Extensiones). Lo
//     que descarga se trae de su carpeta con esta misma importación.
// Con una fuente «yt-mp3/1» (1.8.1) es «+ Añadir» y lleva a su página
// (/music/anadir, 1.9.0): YouTube incrustado, la cola de descargas y el CSV
// (components/extensions/MusicAdd.tsx). Desde allí, «Añadir archivos locales»
// vuelve aquí y abre el explorador (estado `importLocal` de la navegación).
//
// En Android el menú es el mismo sin elegir programa: solo hay uno.
//
// El recuadro vive en el botón de arriba, que siempre está. El del centro (la
// biblioteca vacía) solo lo pide: al entrar la primera canción desaparece, y con
// él se iban el avance, «Detener» y el resumen.
// ============================================================

type Stage = 'idle' | 'reading' | 'confirm' | 'importing' | 'done';

export default function MusicImportButton({ variant = 'button' }: { variant?: 'button' | 'empty' }) {
  const { songs, addSongs, mergePlaylistSongs, userProfile } = useCourse();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const sources = useContributions('musicSource');
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [noSource, setNoSource] = useState(false);
  const activeSource = sources.find((s) => s.id === sourceId) ?? null;
  // Con una fuente que Frame sabe manejar (1.7.6), «Importar» abre su ventana directamente.
  const engineSource = sources.find((s) => s.value.engine) ?? null;
  const [stage, setStage] = useState<Stage>('idle');
  const [plan, setPlan] = useState<MusicImportPlan | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0, title: '' });
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const stopRef = useRef(false);

  const picked = useRef<PickedSource | null>(null);
  const release = () => {
    void releasePickedMusic(picked.current);
    picked.current = null;
  };

  const finish = () => {
    release();
    setStage('idle');
    setPlan(null);
    setOutcome(null);
  };

  const choose = async (folder: boolean) => {
    if (variant === 'empty') return navigate(location.pathname, { state: { importLocal: folder ? 'folder' : 'files' } });
    // El selector de Android tapa el recuadro y, al volver de una carpeta grande, recorrerla tarda unos segundos.
    if (IS_ANDROID) setStage('reading');
    try {
      const source = await pickMusic(folder);
      if (!source) return setStage('idle');
      release();
      picked.current = source;
      if (source.more) toast({ title: tr('Son demasiados archivos de una vez'), description: tr('Se leyeron los primeros {n}. Importa el resto carpeta por carpeta.', { n: source.files.length }), duration: 15_000 });
      await importFrom(source, false);
    } catch (error) {
      release();
      setStage('idle');
      toast({ variant: 'destructive', title: tr('No se pudo abrir'), description: errorText(error).slice(0, 160) });
    }
  };

  /** Planifica lo elegido (o lo que dejó una fuente de descargas) y pide confirmar. */
  const importFrom = async (source: PickedSource, quiet: boolean) => {
    try {
      setStage('reading');
      const next = await planMusicImport(source, songs);
      // Nada nuevo, ni playlists ni letras que poner al día: no hay nada que confirmar.
      if (next.entries.length === 0 && next.playlists.length === 0 && next.existingLyrics.length === 0) {
        release();
        setStage('idle');
        // Al cerrar «Descargar» sin bajar nada: no hay nada que decir.
        if (quiet) return;
        const formats = formatsOf(next.unsupported);
        toast({
          title: next.existing.size > 0 ? tr('Ya tienes esas canciones') : tr('No hay canciones que Frame pueda reproducir'),
          description:
            next.existing.size > 0
              ? tr('Todo lo elegido ya estaba en tu biblioteca.')
              : next.unsupported.length > 0
                ? tr('Lo elegido está en {formats}, que Frame no reproduce. Frame importa MP3, M4A, AAC, OGG, Opus, FLAC, WAV y WebM.', { formats })
                : tr('Frame importa MP3, M4A, AAC, OGG, Opus, FLAC, WAV y WebM.'),
        });
        return;
      }
      setPlan(next);
      setStage('confirm');
    } catch (error) {
      release();
      setStage('idle');
      toast({ variant: 'destructive', title: tr('No se pudo abrir'), description: errorText(error).slice(0, 160) });
    }
  };

  const run = async () => {
    if (!plan || !userProfile) return;
    const owner = userProfile.id;
    stopRef.current = false;
    setStage('importing');
    setProgress({ done: 0, total: plan.entries.length, title: '' });
    keepScreenOn(true);
    // Si guardar falla (disco lleno), el recuadro vuelve a «confirmar»: antes
    // se quedaba en «importando» para siempre y no había forma de cerrarlo.
    try {
      const result = await storeImportedSongs(
        plan,
        songs,
        owner,
        (done, total, title) => setProgress({ done, total, title }),
        (batch) => addSongs(batch),
        // Entró otra persona: hasta aquí. Lo que ya entró es de quien empezó.
        () => stopRef.current || activeProfileId() !== owner
      );
      if (activeProfileId() === owner)
        for (const playlist of plan.playlists) mergePlaylistSongs(playlist.name, playlist.songIds.flatMap((id) => result.ids.get(id) ?? []));
      setOutcome(result);
      setStage('done');
    } catch (error) {
      setStage('confirm');
      toast({
        variant: 'destructive',
        title: tr('La importación se detuvo'),
        description: tr('{error} Vuelve a intentarlo: lo ya importado no se repite.', { error: errorText(error) }),
        duration: 12000,
      });
    } finally {
      keepScreenOn(false);
    }
  };

  const importLocal = (location.state as { importLocal?: string } | null)?.importLocal;
  useEffect(() => {
    if (variant !== 'button' || (importLocal !== 'files' && importLocal !== 'folder')) return;
    navigate(location.pathname, { replace: true, state: null });
    void choose(importLocal === 'folder');
    // `choose` cambia en cada render; lo que importa es la petición.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [importLocal, variant]);

  const formatsOf = (list: { format: string }[]) => [...new Set(list.map((file) => file.format))].join(', ');

  const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <>
      {engineSource && !IS_ANDROID ? (
        variant === 'empty' ? (
          <Button className="mt-2" onClick={() => navigate(MUSIC_ADD_ROUTE)}>
            <Plus className="mr-2 h-4 w-4" />
            {tr('Añadir música')}
          </Button>
        ) : (
          <Button onClick={() => navigate(MUSIC_ADD_ROUTE)} title={tr('Descargar canciones de YouTube o de un CSV, o añadirlas de tu equipo')}>
            <Plus className="h-4 w-4" />
            {tr('Añadir')}
          </Button>
        )
      ) : (
      /* No modal: abrir el menú no bloquea el resto de la pantalla. */
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          {/* Con SongVerse (2.0.1, Diego) es «Añadir»: descargar o traer del dispositivo. */}
          {variant === 'empty' ? (
            <Button className="mt-2 android:h-11">
              {engineSource ? <Plus className="mr-2 h-4 w-4" /> : <FolderInput className="mr-2 h-4 w-4" />}
              {engineSource ? tr('Añadir música') : tr('Importar música')}
            </Button>
          ) : (
            <Button
              className="android:h-11"
              title={engineSource ? tr('Descargar canciones o añadirlas del dispositivo') : tr(IS_ANDROID ? 'Importar canciones o una carpeta del dispositivo' : 'Importar canciones o una carpeta de tu equipo')}
            >
              {engineSource ? <Plus className="h-4 w-4" /> : <FolderInput className="h-4 w-4" />}
              {engineSource ? tr('Añadir') : tr('Importar')}
            </Button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {!IS_ANDROID && <DropdownMenuLabel className="text-xs text-muted-foreground">{tr('Archivos locales')}</DropdownMenuLabel>}
          {IS_ANDROID && engineSource && (
            <DropdownMenuItem className="py-2.5" onSelect={() => navigate(MUSIC_ADD_ROUTE)}>
              <Download className="mr-2 h-4 w-4 text-primary" />
              <span className="flex flex-col">
                {tr('Descargar canciones…')}
                <span className="text-[11px] text-muted-foreground">{tr('Con el enlace de una canción o de una lista')}</span>
              </span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className="android:py-2.5" onSelect={() => void choose(false)}>
            <FileAudio className="mr-2 h-4 w-4 text-primary" />
            <span className="flex flex-col">
              {tr('Canciones…')}
              <span className="text-[11px] text-muted-foreground">{tr('Con sus letras y portadas, si las tienes')}</span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem className="android:py-2.5" onSelect={() => void choose(true)}>
            <FolderOpen className="mr-2 h-4 w-4 text-primary" />
            <span className="flex flex-col">
              {tr('Una carpeta…')}
              <span className="text-[11px] text-muted-foreground">{tr('Con todas sus subcarpetas')}</span>
            </span>
          </DropdownMenuItem>
          {!IS_ANDROID && <DropdownMenuSeparator />}
          {!IS_ANDROID && <DropdownMenuLabel className="text-xs text-muted-foreground">{tr('Descargar')}</DropdownMenuLabel>}
          {IS_ANDROID ? null : sources.length > 0 ? (
            sources.map((source) => (
              <DropdownMenuItem key={source.id} onSelect={() => setSourceId(source.id)}>
                <Download className="mr-2 h-4 w-4 text-primary" />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{source.manifest.name}…</span>
                  <span className="text-[11px] text-muted-foreground">
                    {source.value.label ?? tr('Busca una canción o sube una lista')}
                  </span>
                </span>
              </DropdownMenuItem>
            ))
          ) : (
            <DropdownMenuItem onSelect={() => setNoSource(true)}>
              <Download className="mr-2 h-4 w-4 text-primary" />
              <span className="flex flex-col">
                {tr('Buscar y descargar…')}
                <span className="text-[11px] text-muted-foreground">{tr('Con una extensión de descargas')}</span>
              </span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      )}

      {!IS_ANDROID && activeSource && !activeSource.value.engine && (
        <MusicSourceDialog
          id={activeSource.id}
          manifest={activeSource.manifest}
          source={activeSource.value}
          open={!!activeSource}
          onOpenChange={(open) => !open && setSourceId(null)}
          onImport={(picked, quiet) => void importFrom(picked, quiet)}
        />
      )}

      <Dialog open={noSource} onOpenChange={setNoSource}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-center text-xl font-bold text-primary">{tr('Descargar música')}</DialogTitle>
            <DialogDescription className="text-center">
              {tr('Para buscar canciones o subir una lista y descargarlas, instala una extensión de descargas: un programa de este equipo que trae su archivo de extensión para Frame.')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="sm:justify-center">
            <Button
              onClick={() => {
                setNoSource(false);
                navigate('/extensiones');
              }}
            >
              <Puzzle className="mr-2 h-4 w-4" />
              {tr('Ir a Extensiones')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={stage !== 'idle'} onOpenChange={(open) => !open && stage !== 'importing' && stage !== 'reading' && finish()}>
        <DialogContent className="sm:max-w-md">
          <EchoHeader word={tr('Importar')}>
            <DialogHeader>
              <DialogTitle className="text-center text-xl font-bold text-primary">{tr('Importar música')}</DialogTitle>
              <DialogDescription className="text-center">
                {stage === 'reading' && tr('Leyendo lo que elegiste…')}
                {stage === 'confirm' &&
                  plan &&
                  (IS_ANDROID && plan.source.kind === 'files' ? tr('Las canciones que elegiste.') : tr('Desde «{name}».', { name: plan.source.name }))}
                {stage === 'importing' && tr('Copiando tus canciones dentro de Frame…')}
                {stage === 'done' && tr('Listo.')}
              </DialogDescription>
            </DialogHeader>
          </EchoHeader>

          {stage === 'reading' && (
            <div className="flex justify-center py-6">
              <LoaderCircle className="h-8 w-8 animate-spin text-primary" />
            </div>
          )}

          {stage === 'confirm' && plan && (
            <div className="space-y-2 py-2 text-sm">
              <p>
                <span className="font-bold text-foreground">{plan.entries.length}</span>{' '}
                {plan.entries.length === 1 ? tr('canción nueva') : tr('canciones nuevas', { n: plan.entries.length })}
                {plan.bytes > 0 && ` · ${formatBytes(plan.bytes)}`}
              </p>
              {plan.existing.size > 0 && (
                <p className="text-muted-foreground">
                  {plan.existing.size === 1
                    ? tr('1 ya estaba en tu biblioteca: no se duplica.')
                    : tr('{count} ya estaban en tu biblioteca: no se duplican.', { count: plan.existing.size })}
                </p>
              )}
              {plan.lyricFiles > 0 && (
                <p className="text-muted-foreground">
                  {plan.lyricFiles === 1
                    ? tr('1 trae su letra en un archivo aparte.')
                    : tr('{count} traen su letra en un archivo aparte.', { count: plan.lyricFiles })}
                </p>
              )}
              {plan.playlists.length > 0 && (
                <p className="text-muted-foreground">
                  {plan.playlists.length === 1 ? tr('También su playlist.') : tr('También sus {count} playlists.', { count: plan.playlists.length })}
                </p>
              )}
              {plan.unsupported.length > 0 && (
                <p className="text-muted-foreground">
                  {plan.unsupported.length === 1
                    ? tr('1 archivo queda fuera: está en {formats}, que Frame no reproduce.', { formats: formatsOf(plan.unsupported) })
                    : tr('{count} archivos quedan fuera: están en {formats}, que Frame no reproduce.', { count: plan.unsupported.length, formats: formatsOf(plan.unsupported) })}
                </p>
              )}
              {plan.missing.length > 0 && (
                <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                  {plan.missing.length === 1
                    ? tr('Falta 1 audio en la carpeta (¿se copió entera?). El resto se importa igual.')
                    : tr('Faltan {count} audios en la carpeta (¿se copió entera?). El resto se importa igual.', { count: plan.missing.length })}
                </p>
              )}
              {IS_ANDROID && <p className="text-xs text-muted-foreground">{tr('Se copian dentro de Frame: siguen aquí al cerrar la app o la sesión.')}</p>}
            </div>
          )}

          {stage === 'importing' && (
            <div className="space-y-2 py-2">
              <Progress value={percent} />
              <p className="flex justify-between gap-3 text-xs text-muted-foreground">
                <span className="truncate">{progress.title}</span>
                <span className="shrink-0 tabular-nums">
                  {progress.done} / {progress.total}
                </span>
              </p>
              {IS_ANDROID && <p className="text-[11px] text-muted-foreground">{tr('No cierres Frame mientras tanto. Lo importado ya queda guardado aunque se corte.')}</p>}
            </div>
          )}

          {stage === 'done' && outcome && (
            <div className="space-y-1.5 py-2 text-sm">
              <p>
                <span className="font-bold text-foreground">{outcome.imported}</span>{' '}
                {outcome.imported === 1 ? tr('canción importada') : tr('canciones importadas', { n: outcome.imported })}
                {outcome.cancelled && tr(' (cancelaste el resto)')}
              </p>
              {outcome.imported > 0 && (
                <p className="text-xs text-muted-foreground">
                  {outcome.covers}{' '}{tr('con portada ·')}{' '}{outcome.lyrics}{' '}{tr('con letra')}
                </p>
              )}
              {outcome.stoppedFor && (
                <p className="text-xs text-destructive">
                  {tr('Se detuvo porque')}{' '}{outcome.stoppedFor}.{IS_ANDROID && ` ${tr('Libera espacio y vuelve a importar: solo se copiará lo que falta.')}`}
                </p>
              )}
              {outcome.skipped.length > 0 && (
                <div className="space-y-0.5 pt-1 text-xs text-muted-foreground">
                  <p className="font-semibold text-foreground">
                    {outcome.skipped.length === 1 ? tr('Una no entró:') : tr('{length} no entraron:', { length: outcome.skipped.length })}
                  </p>
                  <ul className="max-h-32 space-y-0.5 overflow-y-auto">
                    {outcome.skipped.slice(0, 50).map((item, index) => (
                      <li key={`${item.name}-${index}`} className="truncate" title={`${item.name}: ${item.reason}`}>
                        {tr('«{name}»: {reason}', { name: item.name, reason: item.reason })}
                      </li>
                    ))}
                  </ul>
                  {outcome.skipped.length > 50 && <p>{tr('y {count} más.', { count: outcome.skipped.length - 50 })}</p>}
                </div>
              )}
            </div>
          )}

          <DialogFooter className="android:gap-2">
            {stage === 'confirm' && plan && (
              <>
                <Button variant="gris" className="android:h-11" onClick={finish}>
                  {tr('Cancelar')}
                </Button>
                <Button className="android:h-11" onClick={() => void run()}>
                  {plan.entries.length > 0 ? tr('Importar') : tr('Actualizar playlists')}
                </Button>
              </>
            )}
            {stage === 'importing' && (
              <Button variant="gris" className="android:h-11" onClick={() => (stopRef.current = true)}>
                {tr('Detener')}
              </Button>
            )}
            {stage === 'done' && (
              <Button className="android:h-11" onClick={finish}>
                {tr('Cerrar')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
