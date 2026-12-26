//! Las órdenes de la página que las dos apps cumplen igual. Lo que cada sistema hace a su manera —dónde están Descargas y las
//! grabaciones, cómo se abre un archivo, qué se ve al volver de Google— lo dice la app al arrancar (`Sistema`).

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

// ---------------------------------------------------------------- guardas
//
// Las órdenes reciben rutas y nombres de la página. La página es nuestra, pero enseña contenido que no lo es (adjuntos, textos
// pegados, páginas incrustadas): abrir «lo que me digan» y borrar «lo que me digan» es lo que un fallo suyo necesitaría para
// salir del navegador, así que ninguna ruta se da por buena.

/// Lo que se EJECUTA al abrirlo. Frame abre documentos, nunca programas: un adjunto «tarea.pdf.exe» no se lanza desde aquí.
const EJECUTABLES: &[&str] = &[
    "exe", "com", "scr", "pif", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "msi", "msp", "lnk", "reg", "dll", "cpl", "jar", "scf", "url", "inf", "msc",
    "application", "gadget", "appref-ms",
    // Intérpretes que se lanzan si están instalados.
    "py", "pyw", "pyc", "pyz", "pyzw", "rb", "pl", "php", "sh", "wsc", "ws", "vb", "sct", "shb", "shs", "psc1", "ps1xml", "ps2", "ps2xml", "msh", "msh1", "msh2", "mshxml", "xbap", "chm", "hlp",
    "ade", "adp", "mde", "ins", "isp", "its", "jnlp", "diagcab", "settingcontent-ms", "library-ms", "website",
    // Instaladores y discos.
    "appx", "appxbundle", "msix", "msixbundle", "appinstaller", "iso", "img", "vhd", "vhdx", "apk", "apks", "apkm", "xapk", "aab",
    // Documentos de Office CON macros.
    "docm", "dotm", "xlsm", "xltm", "xlam", "pptm", "potm", "ppam", "ppsm", "sldm", "xll", "accde", "accdr",
    // Conexiones que se abren solas.
    "rdp", "iqy", "slk",
];

fn es_ejecutable(ruta: &Path) -> bool {
    // Windows recorta los puntos y espacios finales («tarea.exe » se abre como «tarea.exe»), y un flujo alterno
    // («nota.txt:oculto.exe») se da por ejecutable.
    let Some(nombre) = ruta.file_name().and_then(|n| n.to_str()) else { return true };
    let nombre = nombre.trim_end_matches(['.', ' ']).to_ascii_lowercase();
    nombre.contains(':') || nombre.rsplit_once('.').is_some_and(|(_, tipo)| EJECUTABLES.contains(&tipo.trim()))
}

/// ¿`ruta` está DE VERDAD dentro de `dir`? Se resuelven `..` y enlaces antes de comparar.
fn dentro(dir: &Path, ruta: &Path) -> bool {
    matches!((dir.canonicalize(), ruta.canonicalize()), (Ok(dir), Ok(ruta)) if ruta.starts_with(&dir))
}

/// ¿Es algo que Frame dejó a la vista: en Descargas, en Documentos o entre las grabaciones? Una ruta de red (`\\equipo\carpeta`)
/// se rechaza antes de tocar el disco: solo mirar si existe ya hace que Windows se identifique ante ese equipo. Salvo que
/// Windows tenga ahí las carpetas de la persona (un colegio con servidor): entonces es una de las suyas.
pub fn suyo(app: &AppHandle, ruta: &Path) -> bool {
    let de_red = |ruta: &Path| cfg!(windows) && matches!(&ruta.as_os_str().as_encoded_bytes().get(..2), Some(b"\\\\" | b"//"));
    let mut dirs = (sistema().descargas)(app);
    dirs.extend((sistema().grabaciones)(app));
    dirs.extend(app.path().document_dir());
    dirs.iter().any(|dir| de_red(dir) == de_red(ruta) && dentro(dir, ruta))
}

fn es_grabacion(app: &AppHandle, ruta: &Path) -> bool {
    (sistema().grabaciones)(app).iter().any(|dir| dentro(dir, ruta))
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
    if !old.exists() {
        return Err("El archivo original ya no existe".into());
    }
    if !es_grabacion(&app, &old) {
        return Err("Ese archivo no es una grabación de Frame.".into());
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
    if !file.exists() {
        return Ok(());
    }
    if !es_grabacion(&app, &file) {
        return Err("Ese archivo no es una grabación de Frame.".into());
    }
    std::fs::remove_file(&file).map_err(|e| e.to_string())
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

/// Escucha en ese puerto hasta que llegue la respuesta de Google, y devuelve lo que trae (`code`, `state`, `error`…).
#[tauri::command]
pub async fn oauth_wait_callback(app: AppHandle, port: u16, timeout_secs: u64) -> Result<HashMap<String, String>, String> {
    aparte(move || {
        let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| e.to_string())?;
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let fin = Instant::now() + Duration::from_secs(timeout_secs);
        loop {
            match listener.accept() {
                Ok((conexion, _)) => {
                    if let Some(params) = atender(&app, conexion) {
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

/// Una visita a ese puerto. Solo la respuesta de Google trae `code` o `error`: un favicon.ico, un sondeo cualquiera o una conexión
/// que no dice nada no terminan la espera.
fn atender(app: &AppHandle, mut conexion: TcpStream) -> Option<HashMap<String, String>> {
    conexion.set_nonblocking(false).ok()?;
    conexion.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    let mut linea = String::new();
    BufReader::new(&conexion).read_line(&mut linea).ok()?;
    // «GET /callback?code=…&state=… HTTP/1.1»
    let (_, busqueda) = linea.split_whitespace().nth(1)?.split_once('?').unwrap_or_default();
    let params: HashMap<_, _> = busqueda.split('&').filter_map(|par| par.split_once('=')).map(|(k, v)| (sin_porcientos(k), sin_porcientos(v))).collect();
    if !params.contains_key("code") && !params.contains_key("error") {
        let _ = conexion.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
        return None;
    }
    let pagina = (sistema().vuelta_de_google)(app, !params.contains_key("error"));
    let _ = write!(conexion, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{pagina}", pagina.len());
    Some(params)
}

/// «a%20b+c» → «a b c».
fn sin_porcientos(texto: &str) -> String {
    let mut bytes = Vec::with_capacity(texto.len());
    let mut resto = texto.as_bytes();
    while let [b, cola @ ..] = resto {
        let hex = cola.get(..2).filter(|h| h.iter().all(u8::is_ascii_hexdigit)).and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok());
        match (b, hex) {
            (b'%', Some(valor)) => {
                bytes.push(valor);
                resto = &cola[2..];
                continue;
            }
            (b'+', _) => bytes.push(b' '),
            _ => bytes.push(*b),
        }
        resto = cola;
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn los_programas_no_se_abren_se_llamen_como_se_llamen() {
        for malo in ["tarea.exe", "tarea.pdf.exe", "tarea.EXE. .", "nota.txt:oculto.exe", "a.apk", "a.docm", "a.lnk "] {
            assert!(es_ejecutable(Path::new(malo)), "{malo}");
        }
        for bueno in ["tarea.pdf", "exe", "Guía 2.1.docx", "foto.jpg"] {
            assert!(!es_ejecutable(Path::new(bueno)), "{bueno}");
        }
    }

    #[test]
    fn dentro_es_dentro_de_verdad() {
        let d = std::env::temp_dir().join(format!("dentro-{}", std::process::id()));
        std::fs::create_dir_all(d.join("a/b")).unwrap();
        std::fs::write(d.join("fuera.txt"), "x").unwrap();
        assert!(dentro(&d.join("a"), &d.join("a/b")) && !dentro(&d.join("a"), &d.join("a/../fuera.txt")) && !dentro(&d.join("a"), &d.join("a/no está")));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn lo_que_google_manda_se_lee_entero() {
        assert_eq!(sin_porcientos("4%2F0Ab%2Dc+d%C3%A9%"), "4/0Ab-c dé%");
        assert_eq!(sin_porcientos("100%zz%4"), "100%zz%4");
    }
}
