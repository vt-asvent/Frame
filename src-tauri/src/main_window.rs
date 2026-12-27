//! La ventana principal y los ajustes de su motor web (2.0.3).
//!
//! WebView2 publica por su cuenta lo que suena en una sesión
//! «msedgewebview2.exe», sin artista ni portada. Frame publica la suya
//! (media_controls.rs), así que esa se apaga con un ajuste de arranque.
//!
//! El problema de los ajustes: todas las ventanas que comparten carpeta de
//! datos, de este proceso y de cualquier otro, tienen que llevar los MISMOS. Si
//! no, WebView2 no da error: no contesta nunca y la ventana no aparece
//! (comprobado el 17-dic-2026). Pasaría al abrir Frame justo después de
//! actualizar, con el motor de la versión anterior aún cerrándose. Por eso:
//!
//! - Las ventanas propias se crean pasando por `tune`.
//! - Antes de la principal se mira qué motor tiene ya abierta la carpeta
//!   (`engine_in`): si es de otros ajustes se le espera y, si no se va, se usan
//!   los suyos. Frame abre siempre; en ese caso lo que suena lo publica el
//!   motor web.
//! - Si aun así la ventana no llegara, un vigilante reabre Frame sin el ajuste.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{Manager, Runtime, WebviewWindow, WebviewWindowBuilder};

use crate::window_state;

/// Las ventanas que enseñan la interfaz de Frame y comparten lo guardado (crate `comun`).
const OWN: &[&str] = &["main", "minitimer", "schedulepeek"];

/// Apaga la sesión multimedia del motor web.
const OWN_MEDIA: &str = "HardwareMediaKeyHandling";
/// Lo guardado llega al disco en unos 2 s y no en 60: Chromium frena esas
/// escrituras, y un apagón se llevaba el último minuto de trabajo. Android ya
/// lo trae puesto.
const FLUSH: &str = "--enable-aggressive-domstorage-flushing";
/// Los tres primeros y el de reproducción automática son los que Tauri pone por
/// su cuenta: al dar argumentos propios hay que repetirlos.
const ENGINE_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling \
                           --autoplay-policy=no-user-gesture-required --enable-aggressive-domstorage-flushing";
/// Con este argumento Frame abre con los ajustes de siempre (lo usa el vigilante).
const PLAIN_ENGINE: &str = "--motor-normal";

/// Lo que se espera a que termine un motor con otros ajustes.
const OTHER_ENGINE: Duration = Duration::from_secs(6);
/// Un equipo lento en frío tarda bastante en dar la primera ventana: de sobra.
const NO_WINDOW: Duration = Duration::from_secs(45);

/// La página principal ya empezó a cargar: el motor web contestó. Que `build` vuelva
/// bien no lo demuestra: con el motor ocupado vuelve igual y la ventana no llega nunca
/// (comprobado el 24-dic-2026: el vigilante no saltaba).
static READY: AtomicBool = AtomicBool::new(false);

/// ¿Se llegó a ver la ventana?
pub fn opened() -> bool {
    READY.load(Ordering::SeqCst)
}

/// ¿Llevan `ENGINE_ARGS` las ventanas de este proceso? Lo decide la principal.
static TUNED: AtomicBool = AtomicBool::new(false);

/// ¿Está apagada la sesión del motor web? Solo entonces Frame publica la suya.
pub fn owns_media() -> bool {
    TUNED.load(Ordering::SeqCst)
}

/// Los ajustes de la principal, para las ventanas que comparten su carpeta de
/// datos. Las páginas de Google tienen la suya y no pasan por aquí: YouTube
/// conserva su propia sesión en Windows.
pub fn tune<'a, R: Runtime, M: Manager<R>>(builder: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    if owns_media() {
        builder.additional_browser_args(ENGINE_ARGS)
    } else {
        builder
    }
}

/// Una ventana con la interfaz de Frame: los mismos ajustes y los mismos datos.
pub fn frame_window<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    app: &tauri::AppHandle<R>,
    label: &'static str,
) -> WebviewWindowBuilder<'a, R, M> {
    let builder = tune(builder)
        // Lo que un vídeo de estudio abre aparte (el título, el logo de YouTube), en el navegador: el motor lo tiraba callando.
        .on_new_window(|url, _| {
            if url.scheme() == "https" {
                let _ = crate::shell::open(url.as_str(), "");
            }
            tauri::webview::NewWindowResponse::Deny
        });
    comun::almacen::app::con_datos(builder, app, label, OWN)
}

/// Lo que se ve hasta que la página pinta: su mismo fondo (`--background` de globals.css).
fn backdrop(theme: Option<&str>) -> tauri::webview::Color {
    match theme {
        Some("light") => LIGHT,
        Some("system") if apps_are_light() => LIGHT,
        _ => DARK, // el de fábrica
    }
}

const LIGHT: tauri::webview::Color = tauri::webview::Color(236, 232, 223, 255);
const DARK: tauri::webview::Color = tauri::webview::Color(27, 27, 29, 255);

/// ¿Tiene Windows las aplicaciones en claro?
fn apps_are_light() -> bool {
    use windows_sys::{w, Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD}};
    let (mut light, mut size) = (1u32, 4u32);
    // SAFETY: escribe como mucho los cuatro bytes de `light`.
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"), w!("AppsUseLightTheme"), RRF_RT_REG_DWORD, std::ptr::null_mut(), (&raw mut light).cast(), &mut size);
    }
    light != 0
}

/// Crea la ventana principal de tauri.conf.json (`"create": false`). Nace a la vista, como se cerró y con el fondo de la página: encender
/// el motor web dura medio segundo, y no hay por qué esperarlo sin ver nada. `theme`: el elegido en Frame.
pub fn create(app: &tauri::App, theme: Option<&str>) -> tauri::Result<WebviewWindow> {
    let config = app.config().app.windows.iter().find(|w| w.label == "main").ok_or(tauri::Error::WindowNotFound)?;
    let build = || {
        // El logo de la barra de título lleva margen (1.7.6): si no, se ve más grande que el texto «Frame». La barra de tareas usa el del programa.
        let builder = WebviewWindowBuilder::from_config(app.handle(), config)?.icon(tauri::include_image!("icons/titlebar.png"))?.background_color(backdrop(theme));
        frame_window(window_state::as_it_was(builder, app.handle()), app.handle(), "main")
            .on_page_load(|_, _| READY.store(true, Ordering::SeqCst))
            .build()
    };

    let plain = std::env::args().any(|arg| arg == PLAIN_ENGINE);
    TUNED.store(cfg!(windows) && choose(!plain, || engine_in(&data_folder(app)?), OTHER_ENGINE), Ordering::SeqCst);

    // También con los ajustes de siempre: un motor con unos distintos de los dos deja
    // igual a Frame sin ventana. Relanzada, espera el doble antes de volver a probar.
    let patience = if plain { NO_WINDOW * 2 } else { NO_WINDOW };
    {
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(patience);
            if !READY.load(Ordering::SeqCst) {
                // Antes de relanzar: si no, la nueva ve viva a esta, le cede el paso y se cierra.
                tauri_plugin_single_instance::destroy(&handle);
                if let Ok(exe) = std::env::current_exe() {
                    let _ = std::process::Command::new(exe).arg(PLAIN_ENGINE).spawn();
                }
                std::process::exit(1);
            }
        });
    }
    build().or_else(|error| {
        if !owns_media() {
            return Err(error);
        }
        eprintln!("[ventana] sin el ajuste propio: {error}");
        TUNED.store(false, Ordering::SeqCst);
        build()
    }).inspect(|window| {
        window_state::settle(window);
        crate::links::listen(window, OWN);
    })
}

/// Con nadie usándola (lib/attention.ts), el motor web suelta la memoria que esta página no necesita para seguir: la música, el reloj y la
/// sincronización siguen.
#[tauri::command]
pub fn rest(webview: tauri::Webview, resting: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL};
    use windows::core::Interface;
    let level = if resting { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
    let _ = webview.with_webview(move |webview| {
        // SAFETY: en su hilo, con sus propios objetos. Un motor anterior a 2023 no lo tiene, y sigue como siempre.
        if let Ok(core) = unsafe { webview.controller().CoreWebView2() }.and_then(|core| core.cast::<ICoreWebView2_19>()) {
            let _ = unsafe { core.SetMemoryUsageTargetLevel(level) };
        }
    });
}

/// ¿Con el ajuste propio o sin él? Lo preferido, salvo que otro motor tenga la
/// carpeta abierta de la otra forma y no se vaya a tiempo: entonces, la suya.
fn choose(preferred: bool, engine: impl Fn() -> Option<bool>, patience: Duration) -> bool {
    let start = Instant::now();
    loop {
        match engine() {
            Some(other) if other != preferred => {
                if start.elapsed() >= patience {
                    return other;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            _ => return preferred,
        }
    }
}

/// Donde el motor web guarda los datos de Frame. La variable es de WebView2 y
/// manda sobre lo que diga la app.
fn data_folder(app: &tauri::App) -> Option<PathBuf> {
    let base = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER")
        .map(PathBuf::from)
        .or_else(|| app.path().app_local_data_dir().ok())?;
    Some(base.join("EBWebView"))
}

/// El valor de `--user-data-dir` en una línea de comandos, con o sin comillas.
fn data_dir_of(command: &str) -> Option<&str> {
    let value = command.split_once("--user-data-dir=")?.1;
    match value.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next(),
        None => value.split(" --").next().map(str::trim_end),
    }
}

/// Si `command` es el proceso principal de un motor web sobre esa carpeta, dice
/// si lleva el ajuste propio. Los auxiliares (`--type=`) no cuentan.
fn engine_command(command: &str, folder: &Path) -> Option<bool> {
    let same = data_dir_of(command)?.to_lowercase() == folder.to_str()?.to_lowercase();
    (same && !command.contains("--type=")).then(|| command.contains(OWN_MEDIA) && command.contains(FLUSH))
}

/// ¿Hay ya un motor web con esa carpeta abierta? ¿Lleva el ajuste propio?
fn engine_in(folder: &Path) -> Option<bool> {
    // Mientras un motor tiene abierta la carpeta hay en ella un cerrojo, que se va con él: sin cerrojo no hace falta mirar programa a programa.
    if !folder.join("lockfile").exists() {
        return None;
    }
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    let mut pids = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            let end = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            if String::from_utf16_lossy(&entry.szExeFile[..end]).eq_ignore_ascii_case("msedgewebview2.exe") {
                pids.push(entry.th32ProcessID);
            }
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    pids.into_iter().find_map(|pid| engine_command(&command_line(pid)?, folder))
}

/// La línea de comandos de otro proceso del usuario.
fn command_line(pid: u32) -> Option<String> {
    use windows::Wdk::System::Threading::{NtQueryInformationProcess, PROCESSINFOCLASS};
    use windows::Win32::Foundation::{CloseHandle, UNICODE_STRING};
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    /// ProcessCommandLineInformation: un UNICODE_STRING seguido de su texto.
    const COMMAND_LINE: PROCESSINFOCLASS = PROCESSINFOCLASS(60);
    // Una línea de comandos no pasa de 32 767 caracteres. En u64 por la alineación.
    let mut buffer = vec![0u64; (32_768 * 2 + 64) / 8];
    let bytes = buffer.len() * 8;
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut written = 0u32;
        let status = NtQueryInformationProcess(process, COMMAND_LINE, buffer.as_mut_ptr().cast(), bytes as u32, &mut written);
        let _ = CloseHandle(process);
        status.ok().ok()?;
        let text = &*(buffer.as_ptr() as *const UNICODE_STRING);
        // El texto tiene que estar dentro de lo que se pidió.
        let offset = (text.Buffer.0 as usize).checked_sub(buffer.as_ptr() as usize)?;
        let length = text.Length as usize;
        if offset % 2 != 0 || offset.checked_add(length)? > bytes {
            return None;
        }
        Some(String::from_utf16_lossy(std::slice::from_raw_parts(text.Buffer.0, length / 2)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const FOLDER: &str = r"C:\Users\Ana María\AppData\Local\com.frame.app\EBWebView";

    #[test]
    fn recognises_the_engine_of_this_folder() {
        let folder = Path::new(FOLDER);
        let line = |features: &str, dir: &str, more: &str| {
            format!(r#""C:\x\msedgewebview2.exe" --embedded-browser-webview=1 --user-data-dir="{dir}" --disable-features={features} {more}"#)
        };
        assert!(ENGINE_ARGS.contains(OWN_MEDIA) && ENGINE_ARGS.contains(FLUSH));
        assert_eq!(engine_command(&line("a,HardwareMediaKeyHandling", FOLDER, FLUSH), folder), Some(true));
        // Uno anterior, sin la escritura rápida: no es igual, y mezclarlos deja a Frame sin ventana.
        assert_eq!(engine_command(&line("a,HardwareMediaKeyHandling", FOLDER, ""), folder), Some(false));
        assert_eq!(engine_command(&line("a", &FOLDER.to_uppercase(), ""), folder), Some(false));
        // El de otra app, el de las páginas de Google y los procesos auxiliares no cuentan.
        assert_eq!(engine_command(&line("a", r"C:\otra\EBWebView", ""), folder), None);
        assert_eq!(engine_command(&line("a", r"C:\Users\Ana María\AppData\Local\com.frame.app\embeds\1\EBWebView", ""), folder), None);
        assert_eq!(engine_command(&line("a", FOLDER, "--type=renderer"), folder), None);
        assert_eq!(engine_command("msedgewebview2.exe --flag", folder), None);
        assert_eq!(data_dir_of(r"x --user-data-dir=C:\sin\comillas --otro"), Some(r"C:\sin\comillas"));
    }

    #[test]
    fn the_backdrop_is_the_one_of_the_page() {
        // `--background: 40 27% 90%;`, el claro y el oscuro, en ese orden.
        let css = include_str!("../../src/app/globals.css");
        let of = |line: &str| {
            let n: Vec<f64> = line.trim_end_matches(';').split_whitespace().map(|p| p.trim_end_matches('%').parse().unwrap()).collect();
            let (h, s, l) = (n[0], n[1] / 100.0, n[2] / 100.0);
            let part = |k: f64| {
                let k = (k + h / 30.0) % 12.0;
                ((l - s * l.min(1.0 - l) * (k - 3.0).min(9.0 - k).clamp(-1.0, 1.0)) * 255.0).round() as u8
            };
            tauri::webview::Color(part(0.0), part(8.0), part(4.0), 255)
        };
        let page: Vec<_> = css.lines().filter_map(|l| l.trim().strip_prefix("--background: ")).map(of).collect();
        assert_eq!(page, [LIGHT, DARK]);
        assert_eq!([backdrop(None), backdrop(Some("dark")), backdrop(Some("light"))], [DARK, DARK, LIGHT]);
    }

    #[test]
    fn waits_for_the_other_engine_and_then_adapts() {
        let patience = Duration::from_millis(400);
        assert!(choose(true, || None, patience));
        assert!(choose(true, || Some(true), patience));
        assert!(!choose(false, || None, patience));
        // Se va a tiempo: lo preferido.
        let left = Cell::new(2);
        assert!(choose(true, || (left.replace(left.get() - 1) > 0).then_some(false), patience));
        // Se queda: lo suyo, en cualquiera de los dos sentidos.
        assert!(!choose(true, || Some(false), patience));
        assert!(choose(false, || Some(true), patience));
    }

    #[test]
    fn reads_the_command_line_of_a_process() {
        let own = command_line(std::process::id()).expect("la propia siempre se puede leer");
        assert!(own.to_lowercase().contains("frame_lib"), "{own}");
        assert_eq!(command_line(0), None);
    }
}
