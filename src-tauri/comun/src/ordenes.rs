//! Las órdenes de la página que las dos apps cumplen igual. Lo que cada sistema hace a su manera —dónde están Descargas y las
//! grabaciones, cómo se abre un archivo, qué se ve al volver de Google— lo dice la app al arrancar (`Sistema`).

use crate::guardas::{en_alguna_de, es_ejecutable, es_grabacion, respuesta};
use crate::{almacen, fallo, reloj, visible};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub struct Sistema {
    /// Donde la persona busca lo que guarda. Si en la primera no se puede escribir, en la siguiente.
    pub descargas: fn(&AppHandle) -> Vec<PathBuf>,
    /// Igual, para las copias de las grabaciones.
    pub grabaciones: fn(&AppHandle) -> Vec<PathBuf>,
    /// Con el programa que el sistema tenga para ese archivo. `editable`: lo que la persona guarde ahí se queda en Frame.
    pub abrir: fn(&AppHandle, &Path, bool) -> Result<(), String>,
    /// Un enlace, en el navegador o en la app que lo entienda.
    pub enlace: fn(&AppHandle, &str) -> Result<(), String>,
    /// La página que queda en el navegador cuando Google ya respondió. `true`: con el código.
    pub vuelta_de_google: fn(&AppHandle, bool) -> String,
}
static SISTEMA: OnceLock<Sistema> = OnceLock::new();

/// Una vez, antes de crear ninguna ventana.
pub fn preparar(sistema: Sistema) {
    let _ = SISTEMA.set(sistema);
}
fn sistema() -> &'static Sistema {
    SISTEMA.get().expect("ordenes::preparar va antes que las ventanas")
}

const NO_ESTA: &str = if cfg!(windows) { "El archivo ya no está en el disco." } else { "El archivo ya no está en el dispositivo." };

fn texto(ruta: &Path) -> String {
    ruta.to_string_lossy().into_owned()
}

// ---------------------------------------------------------------- guardas (guardas.rs)

/// ¿Es algo que Frame dejó a la vista: en Descargas, en Documentos o entre las grabaciones?
pub fn suyo(app: &AppHandle, ruta: &Path) -> bool {
    let mut dirs = (sistema().descargas)(app);
    dirs.extend((sistema().grabaciones)(app));
    dirs.extend(app.path().document_dir());
    en_alguna_de(&dirs, ruta)
}

/// Un archivo guardado en Frame, por el camino que usa la página.
fn guardado(camino: &str) -> Result<PathBuf, String> {
    almacen::app::archivo(camino).filter(|p| p.is_file()).ok_or_else(|| NO_ESTA.into())
}

/// Marca de «descargado de Internet»: un adjunto puede venir de cualquier parte, y con ella Windows y Office lo tratan con cautela
/// (SmartScreen, Vista protegida), como a cualquier descarga.
fn marcar_de_fuera(ruta: &Path) {
    #[cfg(windows)]
    {
        let mut marca = ruta.as_os_str().to_owned();
        marca.push(":Zone.Identifier");
        let _ = std::fs::write(marca, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    #[cfg(not(windows))]
    let _ = ruta;
}

/// En la primera carpeta en que se pueda. Si en ninguna, lo que dijo la primera, que es donde se quería: «no hay espacio», y no
/// que en la otra no está lo que se dejó a medias en esta.
fn en_alguna<T>(dirs: Vec<PathBuf>, hacer: impl Fn(&Path) -> std::io::Result<T>) -> Result<T, String> {
    let mut fallo = None;
    for dir in dirs {
        match hacer(&dir) {
            Ok(hecho) => return Ok(hecho),
            Err(e) => drop(fallo.get_or_insert(e)),
        }
    }
    Err(fallo.map_or("No se pudo leer la carpeta.".into(), |e| e.to_string()))
}

/// Lo que puede tardar, en un hilo que se deja ocupar.
async fn aparte<T: Send + 'static>(hacer: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(hacer).await.map_err(|e| e.to_string())?
}

fn de_base64(datos: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(datos).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- abrir

/// Abre un archivo guardado en Frame. Es el de verdad, no una copia: lo que la persona corrija y guarde ahí se queda.
#[tauri::command(async)]
pub fn open_stored_file(app: AppHandle, path: String) -> Result<(), String> {
    let file = guardado(&path)?;
    if es_ejecutable(&file) {
        return Err("Por seguridad, Frame no abre programas ni scripts adjuntos.".into());
    }
    (sistema().abrir)(&app, &file, path.split('/').nth(1).is_some_and(|clase| matches!(clase, "documento" | "adjunto")))
}

/// Abre algo que Frame dejó a la vista (un informe, una grabación): ni cualquier ruta, ni la carpeta de datos.
#[tauri::command(async)]
pub fn open_local_file(app: AppHandle, path: String) -> Result<(), String> {
    let file = PathBuf::from(path);
    if !suyo(&app, &file) || !file.exists() {
        return Err(NO_ESTA.into());
    }
    if es_ejecutable(&file) {
        return Err("Por seguridad, Frame no abre programas ni scripts.".into());
    }
    (sistema().abrir)(&app, &file, false)
}

/// Abre un enlace fuera de Frame. Solo lo que es un enlace: nunca una ruta ni un programa.
#[tauri::command(async)]
pub fn open_link(app: AppHandle, url: String) -> Result<(), String> {
    if !["https://", "http://", "mailto:", "tel:"].iter().any(|modo| url.get(..modo.len()).is_some_and(|m| m.eq_ignore_ascii_case(modo))) {
        return Err("Dirección no válida.".into());
    }
    (sistema().enlace)(&app, &url)
}

// ---------------------------------------------------------------- dejar algo a la vista

/// Una copia en Descargas de un archivo guardado en Frame. De disco a disco: ni pasa por la página ni la congela.
#[tauri::command]
pub async fn save_stored_copy(app: AppHandle, from: String, file_name: String) -> Result<String, String> {
    aparte(move || {
        let (file, name) = (guardado(&from)?, visible::nombre_limpio(&file_name, "Archivo"));
        let path = en_alguna((sistema().descargas)(&app), |dir| visible::copiar(&file, dir, &name))?;
        marcar_de_fuera(&path);
        Ok(texto(&path))
    })
    .await
}

/// Guarda un informe en Descargas para que el aviso de «informe listo» pueda ABRIRLO. Solo los formatos de informe: con cualquier
/// extensión, sumado a `open_local_file`, era una forma de dejar un programa en Descargas y lanzarlo.
#[tauri::command(async)]
pub fn save_report_file(app: AppHandle, file_name: String, data_base64: String) -> Result<String, String> {
    let name = visible::nombre_limpio(&file_name, "Informe.docx");
    if ![".docx", ".pdf", ".md", ".html", ".txt", ".csv"].iter().any(|tipo| name.to_ascii_lowercase().ends_with(tipo)) {
        return Err("Formato de informe no admitido.".into());
    }
    let bytes = de_base64(&data_base64).map_err(|e| format!("Informe ilegible: {e}"))?;
    en_alguna((sistema().descargas)(&app), |dir| visible::escribir(dir, &name, &bytes)).map(|path| texto(&path))
}

/// Una copia en Descargas de algo que solo está en la página (la descarga del motor web avisa en el idioma del sistema, y en
/// Android ni sabe hacerla). Admite cualquier extensión porque es de la propia persona, y por eso Frame nunca lo abre.
#[tauri::command(async)]
pub fn save_file_copy(app: AppHandle, file_name: String, data_base64: String) -> Result<String, String> {
    let (bytes, name) = (de_base64(&data_base64).map_err(|e| format!("Informe ilegible: {e}"))?, visible::nombre_limpio(&file_name, "Archivo"));
    let path = en_alguna((sistema().descargas)(&app), |dir| visible::escribir(dir, &name, &bytes))?;
    marcar_de_fuera(&path);
    Ok(texto(&path))
}

/// «Tu paquete» de la Biblioteca: cada archivo va a `Descargas/Biblioteca de Frame/<asignatura>/`, por trozos, y reemplaza el de
/// una bajada anterior.
#[tauri::command(async)]
pub fn save_file_in_folder(app: AppHandle, subject: String, file_name: String, data_base64: String, first: bool, last: bool) -> Result<(), String> {
    let bytes = de_base64(&data_base64)?;
    let path = en_alguna((sistema().descargas)(&app), |dir| {
        let path = visible::de_biblioteca(dir, &subject, &file_name)?;
        visible::escribir_trozo(&path, &bytes, first, last).map(|()| path)
    })?;
    if last {
        marcar_de_fuera(&path);
    }
    Ok(())
}

/// De lo que se bajó de la Biblioteca, qué sigue en Descargas: la persona pudo borrarlo.
#[tauri::command(async)]
pub fn library_files_there(app: AppHandle, subject: String, file_names: Vec<String>) -> Vec<bool> {
    let dirs = (sistema().descargas)(&app);
    let there = |name: &String| dirs.iter().any(|dir| visible::de_biblioteca(dir, &subject, name).is_ok_and(|path| path.is_file()));
    file_names.iter().map(there).collect()
}

// ---------------------------------------------------------------- grabaciones

/// Una copia de la grabación donde la persona la ve, en el formato en que la grabó el motor web: M4A (AAC) donde se puede, WebM
/// (Opus) si no. Devuelve dónde quedó y en qué formato.
#[tauri::command]
pub async fn save_recording(app: AppHandle, from: String, file_name: String) -> Result<(String, &'static str), String> {
    aparte(move || {
        let file = guardado(&from)?;
        let format = if file.extension().is_some_and(|e| e == "m4a") { "m4a" } else { "webm" };
        let name = format!("{}.{format}", visible::nombre_limpio(&file_name, "Grabacion"));
        let path = en_alguna((sistema().grabaciones)(&app), |dir| visible::copiar(&file, dir, &name)).map_err(|e| format!("No se pudo escribir el audio: {e}"))?;
        Ok((texto(&path), format))
    })
    .await
}

/// Al cambiarle el nombre en la app, también a su archivo. Devuelve la ruta nueva.
#[tauri::command(async)]
pub fn rename_recording_file(app: AppHandle, path: String, new_name: String) -> Result<String, String> {
    let old = PathBuf::from(&path);
    match es_grabacion(&(sistema().grabaciones)(&app), &old) {
        Some(true) => {}
        Some(false) => return Err("Ese archivo no es una grabación de Frame.".into()),
        None => return Err("El archivo original ya no existe".into()),
    }
    let ext = old.extension().and_then(|e| e.to_str()).unwrap_or("mp3");
    let stem = visible::nombre_limpio(&new_name, "Grabacion");
    let mut target = old.with_file_name(format!("{stem}.{ext}"));
    let mut n = 2;
    while target.exists() && target != old {
        target.set_file_name(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    if target != old {
        std::fs::rename(&old, &target).map_err(|e| format!("No se pudo renombrar: {e}"))?;
    }
    Ok(texto(&target))
}

/// La ruta viene guardada en los datos de la página: solo se borra lo que vive en la carpeta de grabaciones.
#[tauri::command(async)]
pub fn delete_recording_file(app: AppHandle, path: String) -> Result<(), String> {
    let file = PathBuf::from(&path);
    match es_grabacion(&(sistema().grabaciones)(&app), &file) {
        Some(true) => std::fs::remove_file(&file).map_err(|e| e.to_string()),
        Some(false) => Err("Ese archivo no es una grabación de Frame.".into()),
        None => Ok(()),
    }
}

// ---------------------------------------------------------------- reloj y caídas

/// Milisegundos desde que se encendió el equipo, dormido incluido: nadie lo puede cambiar de hora.
#[tauri::command]
pub fn steady_clock() -> u64 {
    reloj::desde_encendido()
}

/// Despertador del reloj de estudio. Con la ventana oculta, Chromium estrangula los temporizadores de la página y el fin de la
/// sesión llegaba tarde; un evento nativo no se estrangula. Los de más son inofensivos: la página solo recalcula el reloj.
#[tauri::command]
pub fn schedule_wake(app: AppHandle, ms: u64) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(ms.min(24 * 60 * 60 * 1000)));
        let _ = app.emit("frame-wake", ());
    });
}

/// Por qué se cayó Frame la última vez, si se cayó: la interfaz lo cuenta como cualquier otro error.
#[tauri::command]
pub fn last_failure(app: AppHandle) -> Option<String> {
    fallo::ultimo(&app.path().app_local_data_dir().ok()?)
}

// ---------------------------------------------------------------- volver de Google
//
// Google devuelve el código a `http://127.0.0.1:<puerto>/callback`, venga de la ventana de Frame o del navegador.

/// El puerto cuya espera hay que dejar (0: ninguno), si la persona abandona el acceso sin terminar.
static DEJAR: AtomicU16 = AtomicU16::new(0);

#[tauri::command]
pub fn oauth_cancel_wait(port: u16) {
    DEJAR.store(port, Ordering::SeqCst);
}

/// Escucha en ese puerto hasta que llegue la respuesta de Google, y devuelve lo que trae (`code`, `state`, `error`…). `state`: la seña que
/// Frame puso al preguntar.
#[tauri::command]
pub async fn oauth_wait_callback(app: AppHandle, port: u16, state: String, timeout_secs: u64) -> Result<HashMap<String, String>, String> {
    aparte(move || {
        let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| e.to_string())?;
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let fin = Instant::now() + Duration::from_secs(timeout_secs);
        loop {
            match listener.accept() {
                Ok((conexion, _)) => {
                    if let Some(params) = atender(&app, conexion, &state) {
                        return Ok(params);
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if DEJAR.compare_exchange(port, 0, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
                        return Err("Inicio de sesión cancelado.".into());
                    }
                    if Instant::now() > fin {
                        return Err("Tiempo de espera agotado para la autorización.".into());
                    }
                    std::thread::sleep(Duration::from_millis(120));
                }
                Err(e) => return Err(e.to_string()),
            }
        }
    })
    .await
}

/// Una visita a ese puerto. Una conexión que no dice nada tampoco termina la espera.
fn atender(app: &AppHandle, mut conexion: TcpStream, state: &str) -> Option<HashMap<String, String>> {
    conexion.set_nonblocking(false).ok()?;
    conexion.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    let mut linea = String::new();
    BufReader::new(&conexion).read_line(&mut linea).ok()?;
    let Some(params) = respuesta(&linea, state) else {
        let _ = conexion.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
        return None;
    };
    let pagina = (sistema().vuelta_de_google)(app, !params.contains_key("error"));
    let _ = write!(conexion, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{pagina}", pagina.len());
    Some(params)
}
