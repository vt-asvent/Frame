//! El almacén dentro de una app de Tauri: dónde está y cómo llega a cada ventana. Lo usan Windows y Android.
//!
//! Los datos viajan dentro de `index.html`, y lo que se guarda vuelve por la misma dirección de la página. Las ventanas de
//! Frame comparten lo guardado: lo que escribe una se les dice a las demás, como hacía `localStorage`.

use super::{Almacen, Puente, EQUIPO, RUTA, VER};
use crate::reparto;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::http::{header, HeaderName, HeaderValue, StatusCode};
use tauri::{AppHandle, Manager, Runtime, WebviewWindowBuilder};

static PUENTE: OnceLock<Puente> = OnceLock::new();
/// Las que comparten lo guardado.
static VENTANAS: OnceLock<&[&str]> = OnceLock::new();

/// Una vez, antes de crear ninguna ventana. `datos`: la carpeta de esta app en la que guardar. Devuelve el tema elegido (lib/theme.ts),
/// para el fondo de la ventana.
pub fn abrir(datos: PathBuf) -> Option<String> {
    let puente = PUENTE.get_or_init(|| Puente::nuevo(Almacen::abrir(datos)));
    let tema = puente.almacen().dato(EQUIPO, "frameTheme");
    std::thread::spawn(|| puente.preparar());
    // La copia de cada día, sin estorbar al arranque ni depender de que Frame se cierre.
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_secs(90));
        if let Some(puente) = PUENTE.get() {
            puente.almacen().copia_del_dia();
        }
        std::thread::sleep(Duration::from_secs(3600));
    });
    tema
}

/// Al salir, o cuando el sistema se la va a llevar: lo último, al plato del disco.
pub fn al_plato() {
    if let Some(puente) = PUENTE.get() {
        puente.almacen().al_plato();
    }
}

/// Una orden de la página. En Android llega por un objeto de Kotlin: su motor no enseña el cuerpo de las peticiones.
pub fn pedir(llave: &str, orden: &str, cuerpo: &str) -> String {
    let hecho = PUENTE.get().map_or_else(|| "disco".into(), |puente| puente.pedir(llave, orden, cuerpo));
    // Un archivo que llegó o se fue, y la lista de canciones, van a los demás equipos de la persona.
    if matches!(orden, "archivo" | "quitar-archivo") && hecho == "1" || orden == "guardar" && cuerpo.contains("\"songs_") {
        reparto::app::despertar();
    }
    hecho
}

/// Dónde está en el disco un archivo guardado, para que el programa lo abra, lo copie o lo escriba. `camino`: el que usa la página.
pub fn archivo(camino: &str) -> Option<PathBuf> {
    PUENTE.get()?.sitio(camino).ok()?.ruta()
}

/// Mete en su sitio un archivo que ya está en el equipo. Devuelve lo que mide.
pub fn traer(camino: &str, origen: &Path, mover: bool) -> Result<u64, String> {
    let puente = PUENTE.get().ok_or("sin almacén")?;
    let hecho = puente.sitio_nuevo(camino).and_then(|s| s.traer(origen, mover)).map_err(|e| match e {
        super::Falla::SinEspacio => "El dispositivo no tiene espacio libre.".to_string(),
        otra => format!("No se pudo escribir el audio: {otra:?}"),
    });
    reparto::app::despertar();
    hecho
}

/// Deja un adjunto enlazado al archivo de la persona, y lo dice en todas las ventanas.
pub fn enlazar<R: Runtime>(app: &AppHandle<R>, ventanas: &[&str], persona: &str, id: &str, destino: &Path) -> bool {
    let camino = format!("{persona}/adjunto/{id}.enlace");
    let hecho = PUENTE.get().and_then(|p| p.sitio(&camino).ok()).is_some_and(|s| s.enlazar(destino).is_ok());
    if hecho {
        let mide = destino.to_string_lossy().len();
        decir(app, ventanas, "archivo", &format!("{camino}\n0 {mide} {}", super::ahora_ms()));
    } else {
        decir(app, ventanas, "quitar-archivo", &camino); // que nadie se quede esperando
    }
    hecho
}

/// Un archivo que llegó de otro equipo de la persona (lo que mide y su fecha), o que se fue: lo saben todas las ventanas.
pub fn cambio<R: Runtime>(app: &AppHandle<R>, camino: &str, medidas: Option<(u64, u64)>) {
    let ventanas = VENTANAS.get().copied().unwrap_or_default();
    match medidas {
        Some((mide, cuando)) => decir(app, ventanas, "archivo", &format!("{camino}\n0 {mide} {cuando}")),
        None => decir(app, ventanas, "quitar-archivo", camino),
    }
}

/// Pudo cambiar cualquier archivo de una persona: que las ventanas lo miren otra vez.
pub fn releer<R: Runtime>(app: &AppHandle<R>, persona: &str) {
    decir(app, VENTANAS.get().copied().unwrap_or_default(), "adoptar-canciones", persona);
}

/// Las demás ventanas también se enteran de lo que cambió en los archivos.
fn decir<R: Runtime>(app: &AppHandle<R>, ventanas: &[&str], orden: &str, cabeza: &str) {
    en_ventanas(app, ventanas, &format!("window.__almacen&&window.__almacen.oye({},{})", serde_json::json!(orden), serde_json::json!(cabeza)));
}

fn en_ventanas<R: Runtime>(app: &AppHandle<R>, ventanas: &[&str], que: &str) {
    for ventana in ventanas {
        // En Windows, por su página y no por su ventana: con Gmail, YouTube, Classroom o Drive abiertos, la principal lleva
        // varias dentro y `get_webview_window` contesta que no existe.
        #[cfg(windows)]
        let pagina = app.get_webview(ventana);
        #[cfg(not(windows))]
        let pagina = app.get_webview_window(ventana);
        if let Some(pagina) = pagina {
            let _ = pagina.eval(que);
        }
    }
}

/// Una ventana de Frame (`quien`), con los datos puestos en su página. `todas`: las que comparten lo guardado.
pub fn con_datos<'a, R: Runtime, M: Manager<R>>(
    ventana: WebviewWindowBuilder<'a, R, M>,
    app: &AppHandle<R>,
    quien: &'static str,
    todas: &'static [&'static str],
) -> WebviewWindowBuilder<'a, R, M> {
    let app = app.clone();
    let _ = VENTANAS.set(todas);
    // De aquí no se sale: un enlace soltado o un guion ajeno no se llevan la ventana a otra página.
    let ventana = ventana.on_navigation(|url| matches!(url.scheme(), "about" | "blob" | "data" | "tauri") || matches!(url.host_str(), Some("tauri.localhost" | "localhost")));
    ventana.on_web_resource_request(move |pedido, respuesta| {
        let cabecera = |nombre: &str| pedido.headers().get(nombre).and_then(|v| v.to_str().ok());
        if let Some(camino) = pedido.uri().path().strip_prefix(RUTA).and_then(|r| r.strip_prefix(VER)) {
            // El motor de Android busca el trozo él mismo en lo que se le da: hay que dárselo entero.
            let trozo = Puente::trozo_de(pedido.uri().query()).or_else(|| cabecera("range").filter(|_| cfg!(not(target_os = "android"))).map(str::to_string));
            let Some(puente) = PUENTE.get() else { return };
            let vista = puente.ver(camino, trozo.as_deref());
            *respuesta.status_mut() = StatusCode::from_u16(vista.estado).unwrap_or(StatusCode::NOT_FOUND);
            respuesta.headers_mut().clear();
            for (nombre, valor) in vista.cabeceras() {
                if let Ok(valor) = HeaderValue::from_str(&valor) {
                    respuesta.headers_mut().insert(HeaderName::from_static(nombre), valor);
                }
            }
            *respuesta.body_mut() = vista.cuerpo.into();
            return;
        }
        if let Some(orden) = pedido.uri().path().strip_prefix(RUTA) {
            let llave = cabecera("x-frame-llave").unwrap_or_default();
            let otras: Vec<&str> = todas.iter().filter(|v| **v != quien).copied().collect();
            if let (Some(puente), "trozo") = (PUENTE.get(), orden) {
                let (hecho, cabeza) = puente.trozo(llave, pedido.body());
                if hecho == "1" {
                    decir(&app, &otras, "archivo", cabeza);
                    reparto::app::despertar();
                }
                *respuesta.body_mut() = hecho.into_bytes().into();
                return;
            }
            let cuerpo = std::str::from_utf8(pedido.body()).unwrap_or_default();
            let hecho = pedir(llave, orden, cuerpo);
            if matches!(orden, "guardar" | "aligerar") && hecho.parse::<u64>().is_ok() {
                en_ventanas(&app, &otras, &format!("window.__almacen&&window.__almacen.llega({hecho},{cuerpo})"));
            } else if hecho == "1" || matches!(orden, "pasar-archivos" | "adoptar-canciones") {
                let cabeza: Vec<&str> = cuerpo.splitn(3, '\n').take(2).collect();
                decir(&app, &otras, orden, &cabeza.join("\n"));
            }
            respuesta.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));
            *respuesta.body_mut() = hecho.into_bytes().into();
            return;
        }
        // Solo la página de la ventana: un marco que la pidiera dentro de otra recibe la interfaz sin nada.
        let es_pagina = respuesta.headers().get(header::CONTENT_TYPE).is_some_and(|t| t.as_bytes().starts_with(b"text/html"));
        if es_pagina && cabecera("sec-fetch-dest").is_none_or(|d| d == "document") {
            respuesta.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
            if let (Some(puente), Ok(html)) = (PUENTE.get(), std::str::from_utf8(respuesta.body())) {
                let pagina = puente.pagina(html, quien == "main");
                let politica = respuesta.headers().get(header::CONTENT_SECURITY_POLICY).and_then(|v| v.to_str().ok()).map(|v| puente.permiso(v));
                if let Some(politica) = politica.and_then(|p| HeaderValue::from_str(&p).ok()) {
                    respuesta.headers_mut().insert(header::CONTENT_SECURITY_POLICY, politica);
                }
                *respuesta.body_mut() = pagina.into_bytes().into();
            }
        }
    })
}
