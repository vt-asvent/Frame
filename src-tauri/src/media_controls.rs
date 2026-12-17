//! Lo que suena en Frame, en los controles multimedia de Windows (2.0.3).
//!
//! Es la misma vía que usa Spotify (System Media Transport Controls): Windows
//! recibe título, artista, álbum, portada, duración y posición, y los enseña en
//! su panel, en la pantalla de bloqueo y a cualquier app que los lea. Por ahí
//! vuelven también las teclas multimedia y los botones de los auriculares.
//!
//! - Solo si la sesión del motor web está apagada (main_window.rs): si no,
//!   habría dos y la interfaz publica por esa.
//! - Un hilo propio habla con Windows: la interfaz solo deja el estado en un
//!   canal y sigue, aunque el servicio de Windows tarde.
//! - La interfaz manda siempre el estado COMPLETO (lib/now-playing) y aquí se
//!   aplica solo lo que cambió. Un mensaje perdido o una sesión rehecha se
//!   corrigen solos con el siguiente.
//! - Nada de `unwrap`: en la versión publicada un pánico cierra la app entera.

use serde::{Deserialize, Serialize};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;

// ------------------------------------------------------------
// Lo que manda la interfaz
// ------------------------------------------------------------

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    /// Identifica la pieza: si cambia, es otra canción aunque se llame igual.
    id: String,
    video: bool,
    title: String,
    artist: String,
    album: String,
    /// Clave de la portada; los datos llegan aparte y solo cuando cambia.
    cover_key: Option<String>,
    playing: bool,
    /// Segundos. `duration` 0 = no se sabe.
    position: f64,
    duration: f64,
    rate: f64,
    can_next: bool,
    can_previous: bool,
    can_seek: bool,
    /// `None`: lo que suena no tiene aleatorio o repetición.
    shuffle: Option<bool>,
    repeat: Option<bool>,
}

impl NowPlaying {
    fn same_piece(&self, other: &Self) -> bool {
        self.id == other.id
            && self.video == other.video
            && self.title == other.title
            && self.artist == other.artist
            && self.album == other.album
            && self.cover_key == other.cover_key
    }
}

/// Lo que se pulsó en Windows, tal como lo recibe la interfaz.
#[derive(Serialize, Clone, Debug)]
struct Control {
    action: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    position: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    on: Option<bool>,
}

enum Message {
    Show(Box<NowPlaying>, Option<String>),
    Clear,
}

static WORKER: Mutex<Option<Sender<Message>>> = Mutex::new(None);

fn send(message: Message) -> Result<(), String> {
    let mut worker = WORKER.lock().unwrap_or_else(|e| e.into_inner());
    let sent = worker.as_ref().is_some_and(|tx| tx.send(message).is_ok());
    if sent {
        return Ok(());
    }
    *worker = None;
    Err("media-closed".into())
}

/// ¿Puede Frame publicar lo que suena directamente en Windows? Abre el hilo la
/// primera vez. `false`: esta ventana usa el motor web. Error: Windows no
/// contestó (la interfaz lo reintenta).
///
/// Abrirlo necesita el hilo de la ventana (por su identificador), así que aquí
/// nunca se espera con `WORKER` tomado: los otros comandos corren en ese hilo.
#[tauri::command]
pub async fn media_controls_open(app: AppHandle) -> Result<bool, String> {
    static OPENING: Mutex<()> = Mutex::new(());
    if !crate::main_window::owns_media() {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _one_at_a_time = OPENING.lock().unwrap_or_else(|e| e.into_inner());
        if WORKER.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
            return Ok(true);
        }
        let (tx, rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::channel();
        let spawned = std::thread::Builder::new()
            .name("media-controls".into())
            .spawn(move || windows_media::run(app, rx, ready_tx));
        if spawned.is_err() || !ready_rx.recv_timeout(Duration::from_secs(5)).unwrap_or(false) {
            return Err("media-refused".into());
        }
        *WORKER.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// El estado completo de lo que suena. `cover` (base64, JPEG o PNG) solo viene
/// cuando la portada es nueva.
#[tauri::command]
pub fn media_controls_set(now: NowPlaying, cover: Option<String>) -> Result<(), String> {
    send(Message::Show(Box::new(now), cover))
}

/// Ya no hay nada puesto: Frame desaparece de los controles.
#[tauri::command]
pub fn media_controls_clear() {
    let _ = send(Message::Clear);
}

/// Segundos a las unidades de Windows (100 ns). Un valor imposible cuenta como 0.
fn ticks(seconds: f64) -> i64 {
    if seconds.is_finite() && seconds > 0.0 {
        (seconds * 10_000_000.0) as i64
    } else {
        0
    }
}

/// Si la interfaz dice «sonando» y calla todo este tiempo, es que la página se
/// cayó: se retira en vez de dejar botones muertos. Late cada 5 s, pero el motor
/// web puede retrasar a una página oculta y en silencio hasta un minuto.
const SILENCE: Duration = Duration::from_secs(90);
/// Tras un fallo, cada cuánto se vuelve a intentar hablar con Windows.
const RETRY: Duration = Duration::from_secs(5);

/// Windows agrupa las ventanas, encuentra el icono y da nombre a lo que suena
/// por esta identidad: la misma que el instalador pone en los accesos directos.
/// En la Microsoft Store la da el paquete y no se toca.
pub fn declare_identity(identifier: &str) {
    #[cfg(windows)]
    windows_media::declare_identity(identifier);
    #[cfg(not(windows))]
    let _ = identifier;
}

#[cfg(not(windows))]
mod windows_media {
    use super::*;
    pub fn run(_app: AppHandle, _rx: mpsc::Receiver<Message>, ready: Sender<bool>) {
        let _ = ready.send(false);
    }
}

#[cfg(windows)]
mod windows_media {
    use super::*;
    use base64::Engine;
    use std::sync::mpsc::Receiver;
    use std::time::Instant;
    use tauri::{Emitter, Manager};
    use windows::core::{factory, Interface, Ref, Result, HSTRING};
    use windows::Foundation::{TimeSpan, TypedEventHandler};
    use windows::Media::{
        AutoRepeatModeChangeRequestedEventArgs, MediaPlaybackAutoRepeatMode, MediaPlaybackStatus, MediaPlaybackType,
        PlaybackPositionChangeRequestedEventArgs, ShuffleEnabledChangeRequestedEventArgs, SystemMediaTransportControls,
        SystemMediaTransportControlsButton, SystemMediaTransportControlsButtonPressedEventArgs,
        SystemMediaTransportControlsTimelineProperties,
    };
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference};
    use windows::Win32::Foundation::{APPMODEL_ERROR_NO_PACKAGE, HWND};
    use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
    use windows::Win32::System::WinRT::{ISystemMediaTransportControlsInterop, RoInitialize, RO_INIT_MULTITHREADED};
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    use windows_future::IAsyncOperation;

    /// Una portada más grande que esto no se publica (varias apps la rechazan).
    const MAX_COVER: usize = 2 * 1024 * 1024;

    pub fn declare_identity(identifier: &str) {
        unsafe {
            let mut length = 0u32;
            if GetCurrentPackageFullName(&mut length, None) == APPMODEL_ERROR_NO_PACKAGE {
                let _ = SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(identifier));
            }
        }
    }

    /// La sesión de Frame en Windows. Al soltarla, desaparece.
    struct Session {
        controls: SystemMediaTransportControls,
        button: i64,
        seek: i64,
        shuffle: i64,
        repeat: i64,
    }

    impl Session {
        fn connect(app: &AppHandle, hwnd: isize) -> Result<Self> {
            let interop = factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
            let controls: SystemMediaTransportControls = unsafe { interop.GetForWindow(HWND(hwnd as *mut _))? };
            // Invisible hasta que haya algo que enseñar.
            controls.SetIsEnabled(false)?;

            let tell = |app: &AppHandle, action: &'static str, position: Option<f64>, on: Option<bool>| {
                let _ = app.emit_to("main", "media-control", Control { action, position, on });
            };
            let on_button = app.clone();
            let button = controls.ButtonPressed(&TypedEventHandler::new(
                move |_, args: Ref<SystemMediaTransportControlsButtonPressedEventArgs>| {
                    let action = match args.ok()?.Button()? {
                        SystemMediaTransportControlsButton::Play => "play",
                        SystemMediaTransportControlsButton::Pause => "pause",
                        SystemMediaTransportControlsButton::Stop => "stop",
                        SystemMediaTransportControlsButton::Next => "next",
                        SystemMediaTransportControlsButton::Previous => "previous",
                        _ => return Ok(()),
                    };
                    tell(&on_button, action, None, None);
                    Ok(())
                },
            ))?;
            let on_seek = app.clone();
            let seek = controls.PlaybackPositionChangeRequested(&TypedEventHandler::new(
                move |_, args: Ref<PlaybackPositionChangeRequestedEventArgs>| {
                    let seconds = args.ok()?.RequestedPlaybackPosition()?.Duration as f64 / 10_000_000.0;
                    tell(&on_seek, "seek", Some(seconds.max(0.0)), None);
                    Ok(())
                },
            ))?;
            let on_shuffle = app.clone();
            let shuffle = controls.ShuffleEnabledChangeRequested(&TypedEventHandler::new(
                move |_, args: Ref<ShuffleEnabledChangeRequestedEventArgs>| {
                    tell(&on_shuffle, "shuffle", None, Some(args.ok()?.RequestedShuffleEnabled()?));
                    Ok(())
                },
            ))?;
            let on_repeat = app.clone();
            let repeat = controls.AutoRepeatModeChangeRequested(&TypedEventHandler::new(
                move |_, args: Ref<AutoRepeatModeChangeRequestedEventArgs>| {
                    let on = args.ok()?.RequestedAutoRepeatMode()? != MediaPlaybackAutoRepeatMode::None;
                    tell(&on_repeat, "repeat", None, Some(on));
                    Ok(())
                },
            ))?;
            Ok(Session { controls, button, seek, shuffle, repeat })
        }

        fn show(&self, before: Option<&NowPlaying>, now: &NowPlaying, cover: Option<&RandomAccessStreamReference>, redraw: bool) -> Result<()> {
            let controls = &self.controls;
            if redraw || !before.is_some_and(|b| b.same_piece(now)) {
                let display = controls.DisplayUpdater()?;
                display.ClearAll()?;
                if now.video {
                    display.SetType(MediaPlaybackType::Video)?;
                    let video = display.VideoProperties()?;
                    video.SetTitle(&HSTRING::from(&now.title))?;
                    video.SetSubtitle(&HSTRING::from(&now.artist))?;
                } else {
                    display.SetType(MediaPlaybackType::Music)?;
                    let music = display.MusicProperties()?;
                    music.SetTitle(&HSTRING::from(&now.title))?;
                    music.SetArtist(&HSTRING::from(&now.artist))?;
                    music.SetAlbumTitle(&HSTRING::from(&now.album))?;
                }
                if let Some(cover) = cover {
                    display.SetThumbnail(cover)?;
                }
                display.Update()?;
            }
            controls.SetIsPlayEnabled(true)?;
            controls.SetIsPauseEnabled(true)?;
            controls.SetIsStopEnabled(true)?;
            controls.SetIsNextEnabled(now.can_next)?;
            controls.SetIsPreviousEnabled(now.can_previous)?;
            if let Some(on) = now.shuffle {
                controls.SetShuffleEnabled(on)?;
            }
            if let Some(on) = now.repeat {
                controls.SetAutoRepeatMode(if on { MediaPlaybackAutoRepeatMode::Track } else { MediaPlaybackAutoRepeatMode::None })?;
            }
            controls.SetPlaybackRate(if now.rate.is_finite() && now.rate > 0.0 { now.rate } else { 1.0 })?;
            controls.SetPlaybackStatus(if now.playing { MediaPlaybackStatus::Playing } else { MediaPlaybackStatus::Paused })?;

            // Sin duración no hay barra: una línea de tiempo vacía borra la anterior.
            let timeline = SystemMediaTransportControlsTimelineProperties::new()?;
            let end = ticks(now.duration);
            if end > 0 {
                let position = ticks(now.position).min(end);
                timeline.SetEndTime(TimeSpan { Duration: end })?;
                timeline.SetPosition(TimeSpan { Duration: position })?;
                let (from, to) = if now.can_seek { (0, end) } else { (position, position) };
                timeline.SetMinSeekTime(TimeSpan { Duration: from })?;
                timeline.SetMaxSeekTime(TimeSpan { Duration: to })?;
            }
            controls.UpdateTimelineProperties(&timeline)?;
            if before.is_none() {
                controls.SetIsEnabled(true)?;
            }
            Ok(())
        }

        fn hide(&self) -> Result<()> {
            self.controls.SetPlaybackStatus(MediaPlaybackStatus::Closed)?;
            self.controls.SetIsEnabled(false)?;
            let display = self.controls.DisplayUpdater()?;
            display.ClearAll()?;
            display.Update()
        }
    }

    impl Drop for Session {
        fn drop(&mut self) {
            let _ = self.hide();
            let _ = self.controls.RemoveButtonPressed(self.button);
            let _ = self.controls.RemovePlaybackPositionChangeRequested(self.seek);
            let _ = self.controls.RemoveShuffleEnabledChangeRequested(self.shuffle);
            let _ = self.controls.RemoveAutoRepeatModeChangeRequested(self.repeat);
        }
    }

    /// La portada en la memoria de Frame, para que Windows la lea cuando quiera.
    fn load_cover(data: &str) -> Option<RandomAccessStreamReference> {
        let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).ok()?;
        if bytes.is_empty() || bytes.len() > MAX_COVER {
            return None;
        }
        let store = || -> Result<RandomAccessStreamReference> {
            let stream = InMemoryRandomAccessStream::new()?;
            let writer = DataWriter::CreateDataWriter(&stream)?;
            writer.WriteBytes(&bytes)?;
            writer.StoreAsync()?.cast::<IAsyncOperation<u32>>()?.get()?;
            writer.DetachStream()?;
            stream.Seek(0)?;
            RandomAccessStreamReference::CreateFromStream(&stream)
        };
        store().ok()
    }

    /// El hilo que habla con Windows. Vive lo que viva el canal.
    pub fn run(app: AppHandle, rx: Receiver<Message>, ready: Sender<bool>) {
        let hwnd = app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize);
        let Some(hwnd) = hwnd else {
            let _ = ready.send(false);
            return;
        };
        unsafe {
            // Si el hilo ya tuviera un modo, vale el que tenga.
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
        }
        let mut session = match Session::connect(&app, hwnd) {
            Ok(session) => Some(session),
            Err(error) => {
                eprintln!("[controles] Windows no los abre: {error}");
                let _ = ready.send(false);
                return;
            }
        };
        if ready.send(true).is_err() {
            return; // quien lo pidió ya no espera
        }

        // Lo publicado ahora mismo (None: nada) y la última portada recibida.
        let mut shown: Option<NowPlaying> = None;
        let mut cover: Option<(String, RandomAccessStreamReference)> = None;
        let mut failed_at: Option<Instant> = None;

        loop {
            let waited = if shown.as_ref().is_some_and(|s| s.playing) {
                rx.recv_timeout(SILENCE)
            } else {
                rx.recv().map_err(|_| RecvTimeoutError::Disconnected)
            };
            let message = match waited {
                Ok(message) => message,
                Err(RecvTimeoutError::Timeout) => Message::Clear,
                Err(RecvTimeoutError::Disconnected) => return,
            };
            let (now, data) = match message {
                Message::Show(now, data) => (*now, data),
                Message::Clear => {
                    if shown.take().is_some() && session.as_ref().is_some_and(|s| s.hide().is_err()) {
                        session = None;
                    }
                    continue;
                }
            };

            // Portada nueva: se guarda con su clave. Si no se puede leer, la
            // canción sale sin ella.
            let mut redraw = false;
            if let Some(data) = data {
                cover = now.cover_key.clone().zip(load_cover(&data));
                redraw = true;
            }
            // Windows reinició su servicio, o el intento anterior falló: se
            // rehace la sesión y se vuelve a publicar todo.
            for last_try in [false, true] {
                if session.is_none() {
                    if failed_at.is_some_and(|at| at.elapsed() < RETRY) {
                        break;
                    }
                    shown = None;
                    session = Session::connect(&app, hwnd).ok();
                }
                let Some(current) = &session else {
                    failed_at = Some(Instant::now());
                    break;
                };
                let picture = cover.as_ref().filter(|(key, _)| now.cover_key.as_ref() == Some(key)).map(|(_, stream)| stream);
                match current.show(shown.as_ref(), &now, picture, redraw) {
                    Ok(()) => {
                        failed_at = None;
                        shown = Some(now);
                        break;
                    }
                    Err(error) => {
                        eprintln!("[controles] no se pudo publicar: {error}");
                        session = None;
                        shown = None;
                        failed_at = last_try.then(Instant::now);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn piece() -> NowPlaying {
        NowPlaying {
            id: "1".into(),
            video: false,
            title: "The Winner Takes It All".into(),
            artist: "ABBA".into(),
            album: "Super Trouper".into(),
            cover_key: Some("a".into()),
            playing: true,
            position: 1.5,
            duration: 294.0,
            rate: 1.0,
            can_next: true,
            can_previous: true,
            can_seek: true,
            shuffle: Some(false),
            repeat: Some(false),
        }
    }

    #[test]
    fn ticks_reject_impossible_values() {
        assert_eq!(ticks(1.5), 15_000_000);
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -3.0, 0.0] {
            assert_eq!(ticks(bad), 0);
        }
        assert!(ticks(f64::MAX) > 0);
    }

    #[test]
    fn only_the_piece_counts_as_another_song() {
        let now = piece();
        assert!(now.same_piece(&NowPlaying { playing: false, position: 80.0, shuffle: Some(true), ..piece() }));
        assert!(!now.same_piece(&NowPlaying { id: "2".into(), ..piece() }));
        assert!(!now.same_piece(&NowPlaying { album: String::new(), ..piece() }));
        assert!(!now.same_piece(&NowPlaying { cover_key: None, ..piece() }));
    }

    #[test]
    fn reads_what_the_interface_sends() {
        let sent = r#"{"id":"1","video":false,"title":"T","artist":"","album":"","coverKey":null,"playing":true,"position":0,
            "duration":12.5,"rate":1,"canNext":true,"canPrevious":false,"canSeek":true,"shuffle":null,"repeat":true}"#;
        let now: NowPlaying = serde_json::from_str(sent).expect("estado válido");
        assert_eq!((now.duration, now.repeat, now.shuffle), (12.5, Some(true), None));
    }
}
