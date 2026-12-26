import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { Maximize, Pause, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { publishMedia } from '@/lib/now-playing/players';
import { formatDuration } from '@/lib/recordings';
import { tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/** Lo que un audio o un vídeo va contando de sí mismo. Los webm de la grabadora dicen durar infinito: manda lo que se midió al grabar. */
export const mediaEvents = (playing: (on: boolean) => void, time: (at: number) => void, duration: (seconds: number) => void) => ({
  onPlay: () => playing(true),
  onPause: () => playing(false),
  onEnded: () => playing(false),
  onTimeUpdate: (e: SyntheticEvent<HTMLMediaElement>) => time(e.currentTarget.currentTime),
  onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => {
    const d = e.currentTarget.duration;
    if (Number.isFinite(d) && d > 0) duration(d);
  },
});

/** Un audio o un vídeo con los controles de Frame (los del navegador hablan el idioma de Windows). Sale en los controles del sistema. */
export default function MediaPreview({ src, title, video = false, autoPlay = false }: { src: string; title: string; video?: boolean; autoPlay?: boolean }) {
  const mediaRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  useEffect(() => {
    if (mediaRef.current) return publishMedia(mediaRef.current, () => ({ title, video }));
  }, [src, title, video]);

  const toggle = () => {
    const media = mediaRef.current;
    if (!media) return;
    if (media.paused) void media.play().catch(() => undefined);
    else media.pause();
  };
  const Media = video ? 'video' : ('audio' as 'video');

  return (
    <div className={cn('flex w-full items-center gap-3', video ? 'h-full flex-col p-3' : 'max-w-md')}>
      <Media
        ref={mediaRef}
        src={src}
        preload="metadata"
        autoPlay={autoPlay}
        onClick={toggle}
        className={video ? 'min-h-0 w-full flex-1 cursor-pointer bg-black object-contain' : undefined}
        {...mediaEvents(setPlaying, setTime, setDuration)}
      />
      <div className={cn('flex items-center gap-3', video ? 'w-full shrink-0' : 'min-w-0 flex-1')}>
        <Button size="icon" className="h-10 w-10 shrink-0 rounded-full" onClick={toggle} aria-label={playing ? tr('Pausar') : tr('Reproducir')}>
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 pl-0.5" />}
        </Button>
        <div className="min-w-0 flex-1">
          <Slider
            value={[Math.min(time, duration)]}
            min={0}
            max={duration || 1}
            step={0.5}
            disabled={!duration}
            onValueChange={([value]) => {
              if (mediaRef.current) mediaRef.current.currentTime = value;
              setTime(value);
            }}
            aria-label={tr('Posición del audio')}
          />
          <div className="mt-1.5 flex justify-between text-[11px] tabular-nums text-muted-foreground">
            <span>{formatDuration(time)}</span>
            <span>{formatDuration(duration)}</span>
          </div>
        </div>
        {video && (
          <Button size="icon" variant="ghost" className="h-9 w-9 shrink-0" onClick={() => void mediaRef.current?.requestFullscreen().catch(() => undefined)} aria-label={tr('Pantalla completa')}>
            <Maximize className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );
}
