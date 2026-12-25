//! El almacén dentro de una app de Tauri: dónde está y cómo llega a cada ventana. Lo usan Windows y Android.
//!
//! Los datos viajan dentro de `index.html`, y lo que se guarda vuelve por la misma dirección de la página. Las ventanas de
//! Frame comparten lo guardado: lo que escribe una se les dice a las demás, como hacía `localStorage`.

use crate::{Almacen, Puente, RUTA};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::http::{header, HeaderValue};
use tauri::{AppHandle, Manager, Runtime, WebviewWindowBuilder};

static PUENTE: OnceLock<Puente> = OnceLock::new();

/// Una vez, antes de crear ninguna ventana. `datos`: la carpeta de esta app en la que guardar.
pub fn abrir(datos: PathBuf) {
    PUENTE.get_or_init(|| Puente::nuevo(Almacen::abrir(datos)));
    // La copia de cada día, sin estorbar al arranque ni depender de que Frame se cierre.
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_secs(90));
        if let Some(puente) = PUENTE.get() {
            puente.almacen().copia_del_dia();
        }
        std::thread::sleep(Duration::from_secs(3600));
    });
}

/// Al salir, o cuando el sistema se la va a llevar: lo último, al plato del disco.
pub fn al_plato() {
    if let Some(puente) = PUENTE.get() {
        puente.almacen().al_plato();
    }
}

/// Una orden de la página. En Android llega por un objeto de Kotlin: su motor no enseña el cuerpo de las peticiones.
pub fn pedir(llave: &str, orden: &str, cuerpo: &str) -> String {
    PUENTE.get().map_or_else(|| "disco".into(), |puente| puente.pedir(llave, orden, cuerpo))
}

/// Una ventana de Frame (`quien`), con los datos puestos en su página. `todas`: las que comparten lo guardado.
pub fn con_datos<'a, R: Runtime, M: Manager<R>>(
    ventana: WebviewWindowBuilder<'a, R, M>,
    app: &AppHandle<R>,
    quien: &'static str,
    todas: &'static [&'static str],
) -> WebviewWindowBuilder<'a, R, M> {
    let app = app.clone();
    ventana.on_web_resource_request(move |pedido, respuesta| {
        let cabecera = |nombre: &str| pedido.headers().get(nombre).and_then(|v| v.to_str().ok());
        if let Some(orden) = pedido.uri().path().strip_prefix(RUTA) {
            let cuerpo = std::str::from_utf8(pedido.body()).unwrap_or_default();
            let hecho = pedir(cabecera("x-frame-llave").unwrap_or_default(), orden, cuerpo);
            if orden == "guardar" && hecho.parse::<u64>().is_ok() {
                let aviso = format!("window.__almacen&&window.__almacen.llega({hecho},{cuerpo})");
                for otra in todas.iter().filter(|v| **v != quien).filter_map(|v| app.get_webview_window(v)) {
                    let _ = otra.eval(&aviso);
                }
            }
            respuesta.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));
            *respuesta.body_mut() = hecho.into_bytes().into();
            return;
        }
        // Solo la página de la ventana: un marco que la pidiera dentro de otra recibe la interfaz sin nada.
        let es_pagina = respuesta.headers().get(header::CONTENT_TYPE).is_some_and(|t| t.as_bytes().starts_with(b"text/html"));
        if es_pagina && cabecera("sec-fetch-dest").is_none_or(|d| d == "document") {
            if let (Some(puente), Ok(html)) = (PUENTE.get(), std::str::from_utf8(respuesta.body())) {
                let pagina = puente.pagina(html, quien == "main");
                *respuesta.body_mut() = pagina.into_bytes().into();
            }
        }
    })
}
