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

/// Treinta y dos letras al azar, del generador del sistema.
fn al_azar() -> String {
    let mut bytes = [0u8; 16];
    #[cfg(windows)]
    {
        #[link(name = "bcryptprimitives", kind = "raw-dylib")]
        extern "system" {
            fn ProcessPrng(donde: *mut u8, cuantos: usize) -> i32;
        }
        // SAFETY: escribe justo los bytes que se le dicen, y no falla nunca (así lo documenta Windows).
        unsafe { ProcessPrng(bytes.as_mut_ptr(), bytes.len()) };
    }
    #[cfg(unix)]
    std::io::Read::read_exact(&mut std::fs::File::open("/dev/urandom").expect("sin azar"), &mut bytes).expect("sin azar");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

impl Puente {
    pub fn nuevo(almacen: Arc<Almacen>) -> Self {
        Self { almacen, llave: al_azar() }
    }

    #[doc(hidden)]
    pub fn con_llave(almacen: Arc<Almacen>, llave: String) -> Self {
        Self { almacen, llave }
    }

    pub fn almacen(&self) -> &Arc<Almacen> {
        &self.almacen
    }

    /// `index.html` con el almacén delante de todo. `principal`: la ventana donde se trabaja.
    pub fn pagina(&self, html: &str, principal: bool) -> String {
        let mudar = !self.almacen.estrenado();
        if mudar && !principal {
            return html.into(); // Una ventana auxiliar no decide una mudanza: usa lo que haya.
        }
        let todo = self.almacen.leer();
        let avisos: Vec<_> = todo.avisos.iter().map(|a| serde_json::json!({ "caja": a.caja, "de": a.de })).collect();
        let datos = serde_json::json!({
            "llave": self.llave, "mudar": mudar, "viejo": self.almacen.queda_lo_viejo(), "n": todo.n, "mapa": todo.mapa, "avisos": avisos,
        });
        inyectar(html, &datos.to_string())
    }

    /// Una orden de la página. Contesta un número (el del lote, o 0 si no lo tiene) o por qué no se pudo.
    pub fn pedir(&self, llave: &str, orden: &str, cuerpo: &str) -> String {
        if !iguales(llave, &self.llave) {
            return "llave".into();
        }
        let hecho = match orden {
            "guardar" => self.almacen.guardar(cuerpo),
            "mudar" if !self.almacen.estrenado() => self.almacen.mudar(cuerpo).map(|()| 0),
            "olvidar" => self.almacen.olvidar(cuerpo).map(|()| 0),
            "vaciar" => self.almacen.vaciar().map(|()| 0),
            _ => Err(Falla::Lote),
        };
        match hecho {
            Ok(n) => n.to_string(),
            Err(Falla::SinEspacio) => "espacio".into(),
            Err(Falla::Disco) => "disco".into(),
            Err(Falla::Lote) => "lote".into(),
            Err(Falla::Viejo) => "viejo".into(),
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
