//! Estado de la ventana principal (1.7.3): al reabrir, Frame vuelve tal como
//! se cerró. Maximizada o en pantalla completa si lo estaba; si no, con el
//! mismo tamaño y en la misma posición. Si el monitor donde estaba ya no
//! existe (portátil sin la pantalla externa), vuelve centrada en el principal.
//!
//! - Se recuerda siempre el tamaño «normal» (el de antes de maximizar), así
//!   que al desmaximizar tras reabrir vuelve a ese, no a uno inventado.
//! - Posición en píxeles físicos del escritorio (es lo que entiende Windows
//!   entre monitores); tamaño en píxeles lógicos, para que un cambio de
//!   escala (125 % → 150 %) no encoja ni agrande la ventana.
//! - Se guarda en `%APPDATA%\com.frame.app\window-state.json` cada vez que
//!   cambia (con un respiro de 1,5 s) y al cerrar. Así sobrevive también a
//!   un cierre brusco o a la actualización, que cierra la app sin preguntar.
//! - La ventana nace ya así: no se ve el salto desde el tamaño de fábrica.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, Runtime, WebviewWindow, WebviewWindowBuilder, Window};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct WindowState {
    /// Esquina superior izquierda del marco, en píxeles físicos.
    x: i32,
    y: i32,
    /// Tamaño del contenido, en píxeles lógicos.
    width: f64,
    height: f64,
    maximized: bool,
    fullscreen: bool,
}

static STATE: Mutex<Option<WindowState>> = Mutex::new(None);
static DIRTY: AtomicBool = AtomicBool::new(false);
const FILE: &str = "window-state.json";
/// Por debajo de esto, un tamaño guardado se considera roto y se ignora.
const MIN_W: f64 = 400.0;
const MIN_H: f64 = 300.0;

fn state_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(FILE))
}

fn load<R: Runtime>(app: &AppHandle<R>) -> Option<WindowState> {
    let text = std::fs::read_to_string(state_path(app)?).ok()?;
    let st: WindowState = serde_json::from_str(&text).ok()?;
    let sane = st.width.is_finite() && st.height.is_finite() && st.width >= MIN_W && st.height >= MIN_H;
    sane.then_some(st)
}

/// Escribe el estado si cambió desde la última vez. Escritura atómica: un
/// cierre a mitad no deja un archivo partido.
pub fn save<R: Runtime>(app: &AppHandle<R>) {
    if !DIRTY.swap(false, Ordering::SeqCst) {
        return;
    }
    let Some(st) = *STATE.lock().unwrap_or_else(|e| e.into_inner()) else { return };
    let Some(path) = state_path(app) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let Ok(json) = serde_json::to_string(&st) else { return };
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, json).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

/// Toma nota del estado actual (en cada `Moved`/`Resized` de la principal).
/// Minimizada no cuenta: al reabrir, Frame vuelve como estaba antes.
pub fn capture<R: Runtime>(window: &Window<R>) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let mut st = guard.unwrap_or(WindowState { x: 0, y: 0, width: 0.0, height: 0.0, maximized, fullscreen });
    st.maximized = maximized;
    st.fullscreen = fullscreen;
    if !maximized && !fullscreen {
        if let (Ok(pos), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) {
            let logical = size.to_logical::<f64>(scale);
            if logical.width >= MIN_W && logical.height >= MIN_H {
                st.x = pos.x;
                st.y = pos.y;
                st.width = logical.width;
                st.height = logical.height;
            }
        }
    }
    if *guard != Some(st) {
        *guard = Some(st);
        if !DIRTY.swap(true, Ordering::SeqCst) {
            let app = window.app_handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(1500));
                save(&app);
            });
        }
    }
}

/// El monitor donde se ve la barra de título. Basta un trozo de 120 × 24 px
/// lógicos dentro del área de trabajo para poder agarrarla y moverla.
fn home(monitors: tauri::Result<Vec<Monitor>>, st: &WindowState) -> Option<Monitor> {
    monitors.ok()?.into_iter().find(|m| {
        let scale = m.scale_factor();
        let area = m.work_area();
        let (ax, ay) = (area.position.x as f64, area.position.y as f64);
        let (aw, ah) = (area.size.width as f64, area.size.height as f64);
        let left = (st.x as f64).max(ax);
        let right = (st.x as f64 + st.width * scale).min(ax + aw);
        let top = (st.y as f64).max(ay);
        let bottom = (st.y as f64 + 32.0 * scale).min(ay + ah);
        right - left >= 120.0 * scale && bottom - top >= 24.0 * scale
    })
}

/// La ventana, como se cerró. La primera vez, en el centro y con el tamaño de tauri.conf.json.
pub fn as_it_was<'a, R: Runtime, M: Manager<R>>(window: WebviewWindowBuilder<'a, R, M>, app: &AppHandle<R>) -> WebviewWindowBuilder<'a, R, M> {
    let saved = load(app);
    *STATE.lock().unwrap_or_else(|e| e.into_inner()) = saved;
    let Some(st) = saved else { return window.center() };
    let window = if let Some(m) = home(app.available_monitors(), &st) {
        let scale = m.scale_factor();
        window.position(st.x as f64 / scale, st.y as f64 / scale).inner_size(st.width, st.height)
    } else {
        // El monitor de antes ya no está: al principal, sin pasarse de él.
        let area = app.primary_monitor().ok().flatten().map(|m| m.work_area().size.to_logical::<f64>(m.scale_factor()));
        let (w, h) = area.map_or((st.width, st.height), |a| (st.width.min(a.width * 0.9), st.height.min(a.height * 0.9)));
        window.inner_size(w.max(MIN_W), h.max(MIN_H)).center()
    };
    window.fullscreen(st.fullscreen).maximized(st.maximized && !st.fullscreen)
}

/// Al crearla, el sitio se dice en píxeles lógicos, y entre monitores de distinta escala puede errar. Si no nació donde
/// se cerró, se lleva.
pub fn settle<R: Runtime>(window: &WebviewWindow<R>) {
    let Some(st) = *STATE.lock().unwrap_or_else(|e| e.into_inner()) else { return };
    let Some(m) = home(window.available_monitors(), &st) else { return };
    let filled = st.maximized || st.fullscreen;
    let there = if filled {
        window.current_monitor().ok().flatten().is_some_and(|now| now.position() == m.position())
    } else {
        let size = LogicalSize::new(st.width, st.height).to_physical::<u32>(m.scale_factor());
        window.outer_position().is_ok_and(|p| p == PhysicalPosition::new(st.x, st.y)) && window.inner_size().is_ok_and(|s| s == size)
    };
    if there {
        return;
    }
    if filled {
        let _ = window.set_fullscreen(false);
        let _ = window.unmaximize();
    }
    // Primero la posición (lleva la ventana a su monitor, con su
    // escala) y después el tamaño lógico.
    let _ = window.set_position(PhysicalPosition::new(st.x, st.y));
    let _ = window.set_size(LogicalSize::new(st.width, st.height));
    if st.fullscreen {
        let _ = window.set_fullscreen(true);
    } else if st.maximized {
        let _ = window.maximize();
    }
}
