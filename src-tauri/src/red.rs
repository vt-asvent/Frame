//! Pedir algo por internet con lo que Windows ya trae (WinHTTP): su cifrado, sus certificados y el proxy del colegio o la empresa.
//! Solo https, y las redirecciones solo dentro de la lista de cada petición: el núcleo no pide nada a quien no conoce.

use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use windows_sys::Win32::Networking::WinHttp::*;

pub struct Pedido<'a> {
    pub url: &'a str,
    /// A quién se le puede pedir, también si redirige.
    pub sitios: &'a [&'a str],
    pub cabeceras: String,
    /// Con cuerpo es un POST.
    pub cuerpo: Option<Vec<u8>>,
    /// Lo más que se admite de respuesta.
    pub tope: usize,
    pub plazo: Duration,
}

impl<'a> Pedido<'a> {
    pub fn nuevo(url: &'a str, sitios: &'a [&'a str]) -> Self {
        Self { url, sitios, cabeceras: String::new(), cuerpo: None, tope: 32 << 20, plazo: Duration::from_secs(25) }
    }
}

pub struct Respuesta {
    pub estado: u16,
    /// Adonde llegó, o adonde apuntaba una redirección que no se siguió.
    pub url: String,
    pub tipo: String,
    pub cuerpo: Vec<u8>,
}

/// Un asa de WinHTTP: se cierra sola.
struct Asa(*mut c_void);
// SAFETY: WinHTTP deja usar sus asas desde cualquier hilo.
unsafe impl Send for Asa {}
unsafe impl Sync for Asa {}
impl Asa {
    fn nueva(asa: *mut c_void) -> Result<Self, String> {
        if asa.is_null() { Err(fallo()) } else { Ok(Self(asa)) }
    }
}
impl Drop for Asa {
    fn drop(&mut self) {
        // SAFETY: es un asa abierta, y nadie más la tiene.
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

fn ancho(texto: &str) -> Vec<u16> {
    texto.encode_utf16().chain(Some(0)).collect()
}

fn fallo() -> String {
    format!("sin conexión ({})", std::io::Error::last_os_error().raw_os_error().unwrap_or_default())
}

/// `https://sitio/ruta?…` en sus dos partes, si es de la lista.
fn partir<'u>(url: &'u str, sitios: &[&str]) -> Option<(&'u str, &'u str)> {
    let resto = url.strip_prefix("https://")?;
    let (sitio, ruta) = resto.split_at(resto.find(['/', '?']).unwrap_or(resto.len()));
    (sitios.contains(&sitio) && !ruta.contains(char::is_whitespace)).then_some((sitio, ruta))
}

fn cabecera(peticion: &Asa, cual: u32) -> String {
    let (mut hueco, mut mide) = ([0u16; 2048], 4096u32);
    // SAFETY: `mide` dice los bytes que caben en `hueco`, y a la vuelta los que hay.
    let hay = unsafe { WinHttpQueryHeaders(peticion.0, cual, null(), hueco.as_mut_ptr().cast(), &mut mide, null_mut()) } != 0;
    if hay { String::from_utf16_lossy(&hueco[..mide as usize / 2]) } else { String::new() }
}

/// Pide y espera. `van`: cuántos bytes han llegado y cuántos son, si se sabe.
pub fn pedir(pedido: &Pedido, van: &mut dyn FnMut(usize, Option<usize>)) -> Result<Respuesta, String> {
    static SESION: OnceLock<Option<Asa>> = OnceLock::new();
    let sesion = SESION
        .get_or_init(|| {
            let agente = ancho(concat!("Frame/", env!("CARGO_PKG_VERSION"), " (Asvent)"));
            // SAFETY: textos acabados en cero que viven durante la llamada.
            Asa::nueva(unsafe { WinHttpOpen(agente.as_ptr(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, null(), null(), 0) }).ok()
        })
        .as_ref()
        .ok_or("sin red")?;
    let fin = Instant::now() + pedido.plazo;
    let mut url = pedido.url.trim().to_string();
    for vuelta in 0.. {
        let (sitio, ruta) = partir(&url, pedido.sitios).ok_or("Servicio no permitido.")?;
        let verbo = ancho(if pedido.cuerpo.is_some() { "POST" } else { "GET" });
        let cuerpo = pedido.cuerpo.as_deref().unwrap_or_default();
        let (sitio_w, ruta_w, cabeceras) = (ancho(sitio), ancho(ruta), ancho(&pedido.cabeceras));
        // SAFETY: cada asa se comprueba antes de usarla, los textos acaban en cero y todo vive hasta el final de la vuelta.
        let peticion = unsafe {
            let conexion = Asa::nueva(WinHttpConnect(sesion.0, sitio_w.as_ptr(), 443, 0))?;
            let peticion = Asa::nueva(WinHttpOpenRequest(conexion.0, verbo.as_ptr(), ruta_w.as_ptr(), null(), null(), null(), WINHTTP_FLAG_SECURE))?;
            for (opcion, valor) in [(WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER), (WINHTTP_OPTION_DECOMPRESSION, WINHTTP_DECOMPRESSION_FLAG_GZIP | WINHTTP_DECOMPRESSION_FLAG_DEFLATE)] {
                WinHttpSetOption(peticion.0, opcion, (&raw const valor).cast(), 4);
            }
            let espera = pedido.plazo.as_millis().min(60_000) as i32;
            WinHttpSetTimeouts(peticion.0, 10_000, 10_000, espera, espera);
            let (texto, largo) = if pedido.cabeceras.is_empty() { (null(), 0) } else { (cabeceras.as_ptr(), u32::MAX) };
            if WinHttpSendRequest(peticion.0, texto, largo, cuerpo.as_ptr().cast(), cuerpo.len() as u32, cuerpo.len() as u32, 0) == 0 || WinHttpReceiveResponse(peticion.0, null_mut()) == 0 {
                return Err(fallo());
            }
            peticion
        };
        let estado: u16 = cabecera(&peticion, WINHTTP_QUERY_STATUS_CODE).parse().unwrap_or(0);
        if (300..400).contains(&estado) {
            let a = cabecera(&peticion, WINHTTP_QUERY_LOCATION);
            let a = if a.starts_with('/') { format!("https://{sitio}{a}") } else { a };
            if vuelta < 5 && partir(&a, pedido.sitios).is_some() {
                url = a;
                continue;
            }
            return Ok(Respuesta { estado, url: a, tipo: String::new(), cuerpo: Vec::new() });
        }
        // Con compresión, lo anunciado no es lo que va a salir: entonces no se cuenta.
        let total = cabecera(&peticion, WINHTTP_QUERY_CONTENT_LENGTH).parse().ok();
        if total.is_some_and(|t: usize| t > pedido.tope) {
            return Err("La respuesta es demasiado grande.".into());
        }
        let mut todo = Vec::with_capacity(total.unwrap_or(1 << 16));
        let mut trozo = vec![0u8; 1 << 16];
        loop {
            let mut leidos = 0u32;
            // SAFETY: caben 64 KB en `trozo`, y es lo que se pide.
            if unsafe { WinHttpReadData(peticion.0, trozo.as_mut_ptr().cast(), trozo.len() as u32, &mut leidos) } == 0 {
                return Err(fallo());
            }
            if leidos == 0 {
                let tipo = cabecera(&peticion, WINHTTP_QUERY_CONTENT_TYPE);
                // Cortada a medias: WinHTTP lo da por bueno si el otro lado cierra bien.
                return if total.is_some_and(|t| todo.len() < t) { Err("la descarga se cortó".into()) } else { Ok(Respuesta { estado, url, tipo, cuerpo: todo }) };
            }
            todo.extend_from_slice(&trozo[..leidos as usize]);
            if todo.len() > pedido.tope {
                return Err("La respuesta es demasiado grande.".into());
            }
            if Instant::now() > fin {
                return Err("tardó demasiado".into());
            }
            van(todo.len(), total);
        }
    }
    unreachable!()
}

/// GitHub y los almacenes a los que manda cada archivo de un release.
pub const GITHUB: [&str; 3] = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

/// Un archivo de GitHub, entero y con tres intentos: un corte de la red o un 5xx no deja a nadie sin él.
pub fn de_github(url: &str, tope: usize, plazo: Duration, van: &mut dyn FnMut(usize, Option<usize>)) -> Result<Vec<u8>, String> {
    let mut ultimo = String::new();
    for intento in 0..3 {
        std::thread::sleep(Duration::from_secs(3 * intento));
        match pedir(&Pedido { tope, plazo, ..Pedido::nuevo(url, &GITHUB) }, van) {
            Ok(r) if (200..300).contains(&r.estado) => return Ok(r.cuerpo),
            // Lo mandó a un sitio que no es suyo, o no existe: repetir no lo arregla.
            Ok(r) if r.estado < 500 => return Err(format!("HTTP {}", r.estado)),
            Ok(r) => ultimo = format!("HTTP {}", r.estado),
            Err(e) => ultimo = e,
        }
    }
    Err(ultimo)
}

/// ¿Lo firmó quien tiene esta llave? (minisign, las dos en el formato del actualizador de Tauri)
pub fn firmado(bytes: &[u8], firma: &str, llave: &str) -> bool {
    use base64::Engine as _;
    let texto = |b64: &str| String::from_utf8(base64::engine::general_purpose::STANDARD.decode(b64.trim()).ok()?).ok();
    let firma = texto(firma).and_then(|t| minisign_verify::Signature::decode(&t).ok());
    let llave = texto(llave).and_then(|t| minisign_verify::PublicKey::decode(&t).ok());
    matches!((firma, llave), (Some(firma), Some(llave)) if llave.verify(bytes, &firma, true).is_ok())
}

/// Lo mismo, sin ocupar el hilo de la app.
pub async fn en_segundo_plano<T: Send + 'static>(hacer: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(hacer).await.map_err(|e| e.to_string())?
}
