//! El puente entre la página y el disco: pone los datos en la página al servirla y atiende lo que ella guarda.
//!
//! Los datos van dentro de `index.html`, y no en una dirección aparte, a propósito: Frame enseña vídeos de YouTube en un
//! marco, y lo que está en otra dirección lo puede pedir cualquiera que esté en la página. Escribir pide una llave al azar,
//! nueva en cada arranque, que solo se puede leer desde la propia página.

use crate::{Almacen, Falla};
use std::sync::Arc;

/// Donde la página de Windows manda lo que guarda. (La de Android usa un objeto de Kotlin: su motor no enseña el cuerpo de
/// las peticiones.)
pub const RUTA: &str = "/__almacen/";

const PUENTE_JS: &str = include_str!("puente.js");

pub struct Puente {
    almacen: Arc<Almacen>,
    llave: String,
}

/// Comparar sin que el tiempo diga cuántas letras acertó.
fn iguales(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

impl Puente {
    /// `llave`: al azar, de 32 letras o más.
    pub fn nuevo(almacen: Arc<Almacen>, llave: String) -> Self {
        assert!(llave.len() >= 32, "llave corta");
        Self { almacen, llave }
    }

    pub fn almacen(&self) -> &Arc<Almacen> {
        &self.almacen
    }

    /// `index.html` con el almacén delante de todo. `principal`: la ventana donde se trabaja; solo ella manda parches.
    pub fn pagina(&self, html: &str, principal: bool) -> String {
        let mudar = !self.almacen.estrenado();
        if mudar && !principal {
            return html.into(); // Una ventana auxiliar no decide una mudanza: usa lo que haya.
        }
        let (mapa, avisos) = self.almacen.leer();
        let avisos: Vec<_> = avisos.into_iter().map(|a| serde_json::json!({ "caja": a.caja, "de": a.de })).collect();
        let datos = serde_json::json!({ "llave": self.llave, "principal": principal, "mudar": mudar, "mapa": mapa, "avisos": avisos });
        inyectar(html, &datos.to_string())
    }

    /// Una orden de la página. `""`, hecha.
    pub fn pedir(&self, llave: &str, orden: &str, cuerpo: &str) -> &'static str {
        if !iguales(llave, &self.llave) {
            return "llave";
        }
        let hecho = match orden {
            "guardar" => self.almacen.guardar(cuerpo),
            "mudar" if !self.almacen.estrenado() => self.almacen.mudar(cuerpo),
            "olvidar" => self.almacen.olvidar(cuerpo),
            _ => Err(Falla::Lote),
        };
        match hecho {
            Ok(()) => "",
            Err(Falla::SinEspacio) => "espacio",
            Err(Falla::Disco) => "disco",
            Err(Falla::Lote) => "lote",
        }
    }
}

/// Los datos (JSON) y el puente, al principio de la cabecera.
pub fn inyectar(html: &str, datos: &str) -> String {
    // `<` solo puede estar dentro de un texto de JSON, y ahí se puede escribir así: nada cierra la etiqueta antes de tiempo.
    let datos = datos.replace('<', "\\u003c");
    let pieza = format!("<script type=\"application/json\" id=\"frame-almacen\">{datos}</script><script>{PUENTE_JS}</script>");
    match html.find("<head>") {
        Some(i) => format!("{}{}{}", &html[..i + 6], pieza, &html[i + 6..]),
        None => format!("{pieza}{html}"),
    }
}
