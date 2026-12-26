//! Una petición con WinHTTP.

use super::{Pedido, Saco, AGENTE};
use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::OnceLock;
use windows_sys::Win32::Networking::WinHttp::*;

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
    texto.encode_utf16().chain([0]).collect()
}

fn fallo() -> String {
    format!("Sin conexión: WinHTTP {}", std::io::Error::last_os_error().raw_os_error().unwrap_or_default())
}

fn cabecera(peticion: &Asa, cual: u32) -> String {
    // La dirección firmada de un almacén puede pasar de dos mil letras.
    let (mut hueco, mut mide) = (vec![0u16; 1 << 14], 1u32 << 15);
    // SAFETY: `mide` dice los bytes que caben en `hueco`, y a la vuelta los que hay.
    let hay = unsafe { WinHttpQueryHeaders(peticion.0, cual, null(), hueco.as_mut_ptr().cast(), &mut mide, null_mut()) } != 0;
    if hay { String::from_utf16_lossy(&hueco[..mide as usize / 2]) } else { String::new() }
}

/// Una sola, sin seguir redirecciones: el estado y, si redirige, adónde.
pub(super) fn una(pedido: &Pedido, url: &str, sitio: &str, saco: &mut Saco) -> Result<(u16, String), String> {
    static SESION: OnceLock<Option<Asa>> = OnceLock::new();
    let abrir = || {
        // SAFETY: textos acabados en cero que viven durante la llamada.
        let con = |como, cual| Asa::nueva(unsafe { WinHttpOpen(ancho(AGENTE).as_ptr(), como, cual, null(), 0) }).ok();
        // El proxy de Windows, salvo que quien abre Frame diga otro (así las pruebas la dejan sin internet) y WinHTTP lo entienda.
        let otro = std::env::var("HTTPS_PROXY").ok().map(|p| ancho(p.trim_start_matches("http://").trim_end_matches('/')));
        otro.and_then(|p| con(WINHTTP_ACCESS_TYPE_NAMED_PROXY, p.as_ptr())).or_else(|| con(WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, null()))
    };
    let sesion = SESION.get_or_init(abrir).as_ref().ok_or("Sin conexión.")?;
    let cuerpo = pedido.cuerpo.unwrap_or_default();
    let verbo = ancho(if pedido.cuerpo.is_some() { "POST" } else { "GET" });
    let ruta = ancho(&url["https://".len() + sitio.len()..]);
    let cabeceras = ancho(&pedido.cabeceras.iter().map(|(nombre, valor)| format!("{nombre}: {valor}\r\n")).collect::<String>());
    // SAFETY: cada asa se comprueba antes de usarla, los textos acaban en cero y todo vive hasta el final.
    let peticion = unsafe {
        let conexion = Asa::nueva(WinHttpConnect(sesion.0, ancho(sitio).as_ptr(), 443, 0))?;
        let peticion = Asa::nueva(WinHttpOpenRequest(conexion.0, verbo.as_ptr(), ruta.as_ptr(), null(), null(), null(), WINHTTP_FLAG_SECURE))?;
        // Y sin galletas: con ellas, un sitio uniría todo lo que se le pregunta mientras Frame está abierta.
        for (opcion, valor) in [
            (WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER),
            (WINHTTP_OPTION_DECOMPRESSION, WINHTTP_DECOMPRESSION_FLAG_GZIP | WINHTTP_DECOMPRESSION_FLAG_DEFLATE),
            (WINHTTP_OPTION_DISABLE_FEATURE, WINHTTP_DISABLE_COOKIES),
        ] {
            WinHttpSetOption(peticion.0, opcion, (&raw const valor).cast(), 4);
        }
        let espera = pedido.plazo.as_millis().min(60_000) as i32;
        WinHttpSetTimeouts(peticion.0, 10_000, 10_000, espera, espera);
        let (texto, largo) = if pedido.cabeceras.is_empty() { (null(), 0) } else { (cabeceras.as_ptr(), u32::MAX) };
        let mide = cuerpo.len() as u32;
        if WinHttpSendRequest(peticion.0, texto, largo, cuerpo.as_ptr().cast(), mide, mide, 0) == 0 || WinHttpReceiveResponse(peticion.0, null_mut()) == 0 {
            return Err(fallo());
        }
        peticion
    };
    let estado = cabecera(&peticion, WINHTTP_QUERY_STATUS_CODE).parse().unwrap_or(0);
    if (300..400).contains(&estado) {
        return Ok((estado, cabecera(&peticion, WINHTTP_QUERY_LOCATION)));
    }
    let total = cabecera(&peticion, WINHTTP_QUERY_CONTENT_LENGTH).parse().ok();
    let mut trozo = vec![0u8; 1 << 16];
    loop {
        let mut leidos = 0;
        // SAFETY: caben 64 KB en `trozo`, y es lo que se pide.
        if unsafe { WinHttpReadData(peticion.0, trozo.as_mut_ptr().cast(), trozo.len() as u32, &mut leidos) } == 0 {
            return Err(fallo());
        }
        if leidos == 0 {
            return Ok((estado, String::new()));
        }
        saco(estado, &trozo[..leidos as usize], total)?;
    }
}
