//! El puente entre la página y el disco: pone los datos en la página al servirla y atiende lo que ella guarda.
//!
//! Los datos van dentro de `index.html`, y no en una dirección aparte, a propósito: Frame enseña vídeos de YouTube en un
//! marco, y lo que está en otra dirección lo puede pedir cualquiera que esté en la página. Escribir pide una llave al azar,
//! nueva en cada arranque, que solo se puede leer desde la propia página.

use super::archivos::{self, Sitio, Vista};
use super::{es_persona, Almacen, Falla};
use base64::Engine;
use std::fmt::Write;
use std::sync::{Arc, Mutex};

/// Donde la página de Windows manda lo que guarda. (La de Android usa un objeto de Kotlin: su motor no enseña el cuerpo de
/// las peticiones.)
pub const RUTA: &str = "/__almacen/";

/// Donde la página ve los archivos: `ver/<llave>/<persona>/<clase>/<nombre>`.
pub const VER: &str = "ver/";

const PUENTE_JS: &str = include_str!("puente.js");

pub struct Puente {
    almacen: Arc<Almacen>,
    llave: String,
    /** Lo que deja entrar en la página el guion de `pagina`, y ningún otro (`permiso`). */
    sello: String,
    /** Los datos de la primera página, si ya están hechos. */
    primera: Mutex<Primera>,
}

#[derive(Default)]
enum Primera {
    #[default]
    SinHacer,
    /** Con cuántos lotes escritos se hicieron: si luego hubo otro, ya no valen. */
    Hecha(u64, String),
    Servida,
}

/// Lo largo que puede ser el nombre de un documento: Word lo abre donde está, y Excel no admite una ruta de más de 218 letras.
pub(crate) fn nombre_max(raiz: &std::path::Path) -> usize {
    if !cfg!(windows) {
        return 150;
    }
    let delante = raiz.to_string_lossy().encode_utf16().count() + "/00000000-0000-0000-0000-000000000000/archivos/documento/00000000-0000-0000-0000-000000000000/".len();
    215usize.saturating_sub(delante).clamp(24, 150)
}

/// Comparar sin que el tiempo diga cuántas letras acertó.
fn iguales(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// Treinta y dos letras al azar, del generador del sistema.
pub(crate) fn al_azar() -> String {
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
        Self::con_llave(almacen, al_azar())
    }

    #[doc(hidden)]
    pub fn con_llave(almacen: Arc<Almacen>, llave: String) -> Self {
        Self { almacen, llave, sello: al_azar(), primera: Mutex::default() }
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
        let datos = match std::mem::replace(&mut *self.primera.lock().unwrap(), Primera::Servida) {
            Primera::Hecha(n, datos) if n == self.almacen.lotes() => datos,
            _ => self.datos(mudar),
        };
        inyectar(html, &datos, &self.sello)
    }

    /// Deja hechos los datos de la primera página mientras el motor web arranca, que es lo que más tarda: cuando la pide, ya están.
    pub fn preparar(&self) {
        let mut primera = self.primera.lock().unwrap();
        if matches!(*primera, Primera::SinHacer) && self.almacen.estrenado() {
            *primera = Primera::Hecha(self.almacen.lotes(), self.datos(false));
        }
    }

    fn datos(&self, mudar: bool) -> String {
        let todo = self.almacen.leer();
        let avisos: Vec<_> = todo.avisos.iter().map(|a| serde_json::json!({ "caja": a.caja, "de": a.de })).collect();
        let resto = serde_json::json!({
            "tilde": "ñ", "llave": self.llave, "mudar": mudar, "viejo": self.almacen.queda_lo_viejo(), "desde": self.almacen.desde(), "n": todo.n, "avisos": avisos, "sinLeer": todo.sin_leer,
            "archivos": self.almacen.archivos(), "nombre": nombre_max(self.almacen.raiz()), "raiz": if cfg!(target_os = "android") { self.almacen.raiz().to_string_lossy() } else { "".into() },
        });
        // Lo de la persona, que son megas, se escribe una sola vez. Y delante: `tilde` va detrás (ver `inyectar`).
        format!("{{\"mapa\":{},{}", serde_json::to_string(&todo.mapa).unwrap_or_else(|_| "{}".into()), &resto.to_string()[1..])
    }

    /// La política de seguridad con que se sirve esa página (Content-Security-Policy), ampliada para el guion que se le puso. Sin
    /// esto el motor lo calla sin decir nada, y Frame guardaría en el almacén del motor web, donde no hay nada de la persona.
    pub fn permiso(&self, politica: &str) -> String {
        let parte = |d: &str| if d.trim_start().starts_with("script-src ") { format!("{d} 'nonce-{}'", self.sello) } else { d.to_string() };
        politica.split(';').map(parte).collect::<Vec<_>>().join(";")
    }

    /// Una orden de la página. Contesta un número (el del lote; de un archivo, 1 si ya está entero) o por qué no se pudo.
    pub fn pedir(&self, llave: &str, orden: &str, cuerpo: &str) -> String {
        if !iguales(llave, &self.llave) {
            return "llave".into();
        }
        let hecho = match orden {
            "guardar" => self.almacen.guardar(cuerpo),
            "aligerar" => self.almacen.aligerar(cuerpo),
            "mudar" if !self.almacen.estrenado() => self.almacen.mudar(cuerpo).map(|()| 0),
            "releer" => return if self.almacen.se_deja_leer() { "1" } else { "0" }.into(),
            "olvidar" => self.almacen.olvidar(cuerpo).map(|()| 0),
            "vaciar" => self.almacen.vaciar().map(|()| 0),
            "archivo" => self.archivo(cuerpo),
            // A sus otros equipos hay que decirles que lo borró la persona, y no que se perdió.
            #[cfg(any(windows, target_os = "android"))]
            "quitar-archivo" => self
                .sitio(cuerpo.trim_end())
                .and_then(|s| crate::reparto::quitar_y_decirlo(&self.almacen.carpeta(cuerpo.split('/').next().unwrap_or_default()), &s.clave(), || s.quitar()))
                .map(|()| 1),
            #[cfg(not(any(windows, target_os = "android")))]
            "quitar-archivo" => self.sitio(cuerpo.trim_end()).and_then(|s| s.quitar()).map(|()| 1),
            "adoptar-canciones" => self.adoptar(cuerpo).map(|()| 1),
            "pasar-archivos" => self.pasar(cuerpo).map(|()| 1),
            // Lo que hay de una persona, tal como está ahora en el disco.
            "lista" if es_persona(cuerpo) => return serde_json::to_string(&archivos::lista(&self.almacen.carpeta(cuerpo))).unwrap_or_default(),
            // Cuántos bytes quedan libres en este disco. Nada, si no se sabe.
            "libre" => return crate::disco::libre(self.almacen.raiz()).map(|n| n.to_string()).unwrap_or_default(),
            _ => Err(Falla::Lote),
        };
        contestar(hecho)
    }
}

/// Un número si se hizo, o por qué no.
fn contestar(hecho: Result<u64, Falla>) -> String {
    match hecho {
        Ok(n) => return n.to_string(),
        Err(Falla::SinEspacio) => "espacio",
        Err(Falla::Disco) => "disco",
        Err(Falla::Lote) => "lote",
        Err(Falla::Viejo) => "viejo",
        Err(Falla::EnUso) => "en-uso",
        Err(Falla::Relevada) => "relevada",
    }
    .into()
}

// ------------------------------------------------------------
// Los archivos
// ------------------------------------------------------------

impl Puente {
    /// Dónde está algo de una persona, si el camino es de los que se admiten.
    pub fn sitio(&self, camino: &str) -> Result<Sitio, Falla> {
        Sitio::de(self.almacen.raiz(), camino).ok_or(Falla::Lote)
    }

    /// Dónde escribir algo que manda la página, o que ella nombra. Un enlace no: los hace el programa con lo que la persona elige.
    pub fn sitio_nuevo(&self, camino: &str) -> Result<Sitio, Falla> {
        self.sitio(camino).and_then(|s| if s.es_enlace() { Err(Falla::Lote) } else { Ok(s) })
    }

    /// `camino\ndesde total cuando\nbase64`. Con `-` de total, aún no se sabe cuánto medirá: sigue llegando.
    fn archivo(&self, cuerpo: &str) -> Result<u64, Falla> {
        let mut lineas = cuerpo.splitn(3, '\n');
        let (camino, medidas, base64) = (lineas.next().ok_or(Falla::Lote)?, lineas.next().ok_or(Falla::Lote)?, lineas.next().unwrap_or_default());
        let bytes = base64::engine::general_purpose::STANDARD.decode(base64).map_err(|_| Falla::Lote)?;
        self.escribir(camino, medidas, &bytes)
    }

    /// Lo mismo que la orden «archivo», con los bytes tal cual detrás de sus dos líneas: la página lo manda sin quedarse
    /// esperando. Contesta igual que [`Puente::pedir`], con esas dos líneas para decírselas a las demás ventanas.
    pub fn trozo<'a>(&self, llave: &str, cuerpo: &'a [u8]) -> (String, &'a str) {
        let salto = |desde: usize| cuerpo[desde..].iter().position(|b| *b == b'\n').map(|i| desde + i);
        let Some((uno, dos)) = salto(0).and_then(|uno| Some((uno, salto(uno + 1)?))) else { return ("lote".into(), "") };
        let Ok(cabeza) = std::str::from_utf8(&cuerpo[..dos]) else { return ("lote".into(), "") };
        if !iguales(llave, &self.llave) {
            return ("llave".into(), "");
        }
        (contestar(self.escribir(&cabeza[..uno], &cabeza[uno + 1..], &cuerpo[dos + 1..])), cabeza)
    }

    fn escribir(&self, camino: &str, medidas: &str, bytes: &[u8]) -> Result<u64, Falla> {
        let mut n = medidas.split(' ');
        let (desde, total, cuando) = (n.next().and_then(|t| t.parse::<u64>().ok()).ok_or(Falla::Lote)?, n.next().ok_or(Falla::Lote)?, n.next().and_then(|t| t.parse().ok()).unwrap_or(0));
        let hasta = desde + bytes.len() as u64;
        let entero = match total.parse::<u64>() {
            Ok(total) if hasta > total => return Err(Falla::Lote),
            Ok(total) => hasta == total,
            Err(_) => false,
        };
        self.sitio_nuevo(camino)?.escribir(desde, bytes, entero.then_some(cuando))?;
        Ok(entero.into())
    }

    /// `persona\n<id>.<tipo>\n<id>.<tipo>…`
    fn adoptar(&self, cuerpo: &str) -> Result<(), Falla> {
        let mut lineas = cuerpo.lines().filter(|l| !l.is_empty());
        let persona = lineas.next().unwrap_or_default();
        let nombres: Vec<&str> = lineas.collect();
        for nombre in &nombres {
            self.sitio_nuevo(&format!("{persona}/cancion/{nombre}"))?;
        }
        let musica = self.almacen.raiz().parent().ok_or(Falla::Disco)?.join("musica");
        archivos::adoptar(&self.almacen.carpeta(persona), &musica, &nombres)
    }

    fn pasar(&self, cuerpo: &str) -> Result<(), Falla> {
        let mut lineas = cuerpo.lines();
        let (de, a) = (lineas.next().unwrap_or_default(), lineas.next().unwrap_or_default());
        if !es_persona(de) || !es_persona(a) || de == a {
            return Err(Falla::Lote);
        }
        archivos::pasar(&self.almacen.carpeta(de), &self.almacen.carpeta(a))
    }

    /// Un archivo para la página. `camino`: lo que sigue a [`VER`], con la llave delante. `trozo`: de qué byte a cuál.
    pub fn ver(&self, camino: &str, trozo: Option<&str>) -> Vista {
        let nada = Vista { estado: 404, tipo: "text/plain", ..Vista::default() };
        let Some((llave, camino)) = camino.split_once('/') else { return nada };
        if !iguales(llave, &self.llave) {
            return nada;
        }
        self.sitio(camino).map_or(nada, |sitio| sitio.ver(trozo))
    }

    /// `v=…&de=0&hasta=99` → `bytes=0-99`.
    pub fn trozo_de(pregunta: Option<&str>) -> Option<String> {
        let uno = |nombre: &str| pregunta?.split('&').find_map(|p| p.strip_prefix(nombre)?.strip_prefix('=')).map(str::to_string);
        Some(format!("bytes={}-{}", uno("de")?, uno("hasta").unwrap_or_default()))
    }
}

/// Los datos (JSON) y el puente, al principio de la cabecera. Y antes que ellos, en qué están escritos: la línea que lo dice va
/// detrás, a megas de distancia, y el motor no la espera: leía mal todas las tildes hasta llegar a ella (2.0.4 y 2.0.5). `data-tilde` y
/// `tilde`, una delante y otra detrás de los datos: con ellas el puente sabe que lo de en medio se leyó bien.
pub fn inyectar(html: &str, datos: &str, sello: &str) -> String {
    let (delante, detras) = html.split_at(html.find("<head>").map_or(0, |i| i + 6));
    let mut pagina = String::with_capacity(html.len() + PUENTE_JS.len() + datos.len() + datos.len() / 32 + 512);
    pagina.push_str(delante);
    pagina.push_str("<meta charset=\"utf-8\"><script type=\"application/json\" id=\"frame-almacen\" data-tilde=\"ñ\">");
    // `<` solo puede estar dentro de un texto de JSON, y ahí se puede escribir así: nada cierra la etiqueta antes de tiempo.
    for (i, parte) in datos.split('<').enumerate() {
        pagina.push_str(if i == 0 { "" } else { "\\u003c" });
        pagina.push_str(parte);
    }
    let _ = write!(pagina, "</script><script nonce=\"{sello}\">{PUENTE_JS}</script>{detras}");
    pagina
}
