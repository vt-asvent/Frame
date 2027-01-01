//! Pedir algo por internet con lo que el sistema ya trae: WinHTTP en Windows y `HttpURLConnection` en Android, con su cifrado,
//! sus certificados y el proxy del colegio. Solo https y solo a los sitios de una lista, también si redirigen: el núcleo no pide
//! nada a quien no conoce. Casi todo lo pide la propia página; esto es para los sitios que no la dejan y para las descargas.

#[cfg_attr(windows, path = "windows.rs")]
#[cfg_attr(target_os = "android", path = "android.rs")]
mod sistema;
#[cfg(target_os = "android")]
pub use sistema::preparar;

#[cfg(feature = "app")]
pub mod ordenes;

use std::io::Read;
use std::time::{Duration, Instant};

/// Con quién dice que habla. Sin la palabra «Android»: con ella, YouTube manda a su web para celulares, que no trae los datos.
const AGENTE: &str = concat!("Frame/", env!("CARGO_PKG_VERSION"), " (Asvent)");

/// GitHub y los almacenes a los que manda cada archivo de un release. Cualquiera de los suyos: en abril de 2025 cambió de uno a
/// otro, y quien solo conociera el de antes no podría actualizarse nunca más.
pub const GITHUB: [&str; 2] = ["github.com", ".githubusercontent.com"];

pub struct Pedido<'a> {
    pub url: &'a str,
    /// A quién se le puede pedir, también si redirige. Con un punto delante, a cualquiera que acabe así.
    pub sitios: &'a [&'a str],
    pub cabeceras: &'a [(&'a str, &'a str)],
    /// Con cuerpo es un POST.
    pub cuerpo: Option<&'a str>,
    /// Lo más que se admite de respuesta, en bytes.
    pub tope: u64,
    pub plazo: Duration,
}

/// Adonde va lo que llega: el estado, cada trozo y, si se sabe, cuánto es todo. Si dice que no, se deja de pedir.
type Saco<'a> = dyn FnMut(u16, &[u8], Option<u64>) -> Result<(), String> + 'a;

/// Qué se pide y qué se manda: el verbo, y lo que alguien va dando (una canción que se lee del disco) con cuánto mide.
pub struct Envio<'a> {
    pub verbo: &'a str,
    pub cuerpo: &'a mut dyn Read,
    pub mide: u64,
}

/// Lo que contestaron: el estado y las cabeceras que se pidieron, en su orden (vacía la que no vino).
type Respuesta = (u16, Vec<String>);

/// Lo que se mandaba acabó antes de lo que se dijo: el archivo cambió mientras se leía.
const A_MEDIAS: &str = "El archivo cambió mientras se leía.";

/// El sitio de una dirección `https://sitio/…`, si es uno de estos.
fn sitio_de<'a>(url: &'a str, sitios: &[&str]) -> Option<&'a str> {
    // Un servidor de este equipo, solo en las pruebas (reparto/drive.rs).
    #[cfg(test)]
    if let Some(resto) = url.strip_prefix("http://").filter(|r| r.starts_with("127.0.0.1:")) {
        return Some(&resto[..resto.find('/').unwrap_or(resto.len())]);
    }
    let resto = url.strip_prefix("https://")?;
    let sitio = &resto[..resto.find(['/', '?', '#']).unwrap_or(resto.len())];
    let limpio = sitio.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') && !url.contains(|c: char| c.is_whitespace() || c.is_control());
    (limpio && sitios.iter().any(|s| sitio == *s || s.starts_with('.') && sitio.ends_with(s))).then_some(sitio)
}

/// Pide y espera. Devuelve el estado y adonde llegó, o adonde apuntaba una redirección que no se siguió.
pub fn pedir(pedido: &Pedido, saco: &mut Saco) -> Result<(u16, String), String> {
    let fin = Instant::now() + pedido.plazo;
    let mut url = pedido.url.trim().to_string();
    let mut vuelta = 0;
    loop {
        let sitio = sitio_de(&url, pedido.sitios).ok_or("Servicio no permitido.")?;
        let (mut van, mut son) = (0, None);
        let (estado, a) = una(pedido, &url, sitio, None, &["Location"], fin, &mut |estado, trozo, total| {
            van += trozo.len() as u64;
            son = total;
            saco(estado, trozo, total)
        })?;
        let a = a.into_iter().next().unwrap_or_default();
        if !(300..400).contains(&estado) {
            // Hay servidores que cortan a medias y se despiden bien.
            return if son.is_some_and(|son| van < son) { Err("Sin conexión.".into()) } else { Ok((estado, url)) };
        }
        let a = if a.starts_with('/') { format!("https://{sitio}{a}") } else { a };
        vuelta += 1;
        if vuelta > 5 || sitio_de(&a, pedido.sitios).is_none() {
            return Ok((estado, a));
        }
        url = a;
    }
}

/// Una sola petición, sin seguir redirecciones, con el tope y el plazo de `pedido`.
fn una(pedido: &Pedido, url: &str, sitio: &str, envio: Option<Envio>, pide: &[&str], fin: Instant, saco: &mut Saco) -> Result<Respuesta, String> {
    let mut van = 0;
    sistema::una(pedido, url, sitio, envio, pide, &mut |estado, trozo, total| {
        van += trozo.len() as u64;
        if van.max(total.unwrap_or(0)) > pedido.tope {
            return Err("La página es demasiado grande.".into());
        }
        if Instant::now() > fin {
            return Err("Sin conexión.".into());
        }
        saco(estado, trozo, total)
    })
}

/// Para hablar con una API: el verbo que sea, lo que haya que mandar y las cabeceras de la respuesta que interesan (`pide`).
pub fn hablar(pedido: &Pedido, envio: Envio, pide: &[&str], saco: &mut Saco) -> Result<Respuesta, String> {
    let sitio = sitio_de(pedido.url, pedido.sitios).ok_or("Servicio no permitido.")?;
    una(pedido, pedido.url, sitio, Some(envio), pide, Instant::now() + pedido.plazo, saco)
}

/// Un archivo de GitHub, con tres intentos: un corte de la red o un 5xx no deja a nadie sin él.
pub fn de_github(url: &str, tope: u64, plazo: Duration, saco: &mut dyn FnMut(Llega) -> Result<(), String>) -> Result<(), String> {
    let mut ultimo = String::new();
    for intento in 0..3 {
        std::thread::sleep(Duration::from_secs(3 * intento));
        saco(Llega::Empieza)?;
        let pedido = Pedido { url, sitios: &GITHUB, cabeceras: &[], cuerpo: None, tope, plazo };
        let mut lleno = false;
        // La página de un error no es el archivo.
        match pedir(&pedido, &mut |estado, trozo, total| if estado == 200 { saco(Llega::Trozo(trozo, total)).inspect_err(|_| lleno = true) } else { Ok(()) }) {
            Ok((200, _)) => return Ok(()),
            // No existe, o lo mandó a un sitio que no es suyo: repetir no lo arregla.
            Ok((estado, _)) if estado < 500 => return Err(format!("HTTP {estado}")),
            Ok((estado, _)) => ultimo = format!("HTTP {estado}"),
            // No es la red: quien lo guarda no pudo.
            Err(e) if lleno => return Err(e),
            Err(e) => ultimo = e,
        }
    }
    Err(ultimo)
}

/// Lo que va pasando con una descarga: empieza (de cero, también si es un reintento) o llega un trozo.
pub enum Llega<'a> {
    Empieza,
    Trozo(&'a [u8], Option<u64>),
}

/// El archivo entero, a la memoria. `van`: cuántos bytes han llegado y cuántos son, si se sabe.
pub fn a_la_memoria(url: &str, tope: u64, plazo: Duration, van: &mut dyn FnMut(u64, Option<u64>)) -> Result<Vec<u8>, String> {
    let mut todo = Vec::new();
    de_github(url, tope, plazo, &mut |llega| {
        match llega {
            Llega::Empieza => todo.clear(),
            Llega::Trozo(trozo, total) => {
                todo.extend_from_slice(trozo);
                van(todo.len() as u64, total);
            }
        }
        Ok(())
    })?;
    Ok(todo)
}

#[test]
fn solo_a_los_sitios_de_la_lista() {
    let sitio = |url| sitio_de(url, &GITHUB);
    assert_eq!(sitio("https://github.com/a/b?c=d"), Some("github.com"));
    // Los almacenes de GitHub, también el que estrene mañana.
    for suyo in ["release-assets", "objects", "objects-origin", "github-releases", "otro.nuevo"] {
        assert!(sitio_de(&format!("https://{suyo}.githubusercontent.com/x?y=z"), &GITHUB).is_some(), "{suyo}");
    }
    for malo in ["https://malogithubusercontent.com/", "https://githubusercontent.com.malo.com/", "https://malo.com\\.githubusercontent.com/", "https://malo.com%x.githubusercontent.com/", "https://malo.com#.githubusercontent.com"] {
        assert!(sitio_de(&malo.replace('%', "@"), &GITHUB).is_none(), "{malo}");
    }
    for malo in ["http://github.com/a", "https://github.com.malo.com/", "https://malo.com/github.com", "https://yo%github.com/", "https://github.com:81/", "https://github.com /", "https://github.com/a\r\nHost: malo.com", "https://GITHUB.com", "github.com"] {
        assert!(sitio_de(&malo.replace('%', "@"), &GITHUB).is_none(), "{malo}");
    }
}

/// `cargo test --release red -- --ignored`: contra internet de verdad.
#[test]
#[ignore = "pide a internet"]
fn de_verdad() {
    let pedir_a = |url: &str, sitios: &[&str], cuerpo: Option<&str>, tope| {
        let mut todo = Vec::new();
        let pedido = Pedido { url, sitios, cabeceras: &[("Accept-Language", "es"), ("Content-Type", "application/json")], cuerpo, tope, plazo: Duration::from_secs(25) };
        pedir(&pedido, &mut |_, trozo, _| Ok(todo.extend_from_slice(trozo))).map(|(estado, url)| (estado, url, String::from_utf8_lossy(&todo).into_owned()))
    };
    // Dos redirecciones, la segunda a otro sitio de la lista.
    let mut avisos = 0;
    let indice = a_la_memoria("https://github.com/vt-asvent/frame-app/releases/latest/download/latest.json", 1 << 20, Duration::from_secs(20), &mut |van, total| {
        avisos += 1;
        assert!(van <= total.unwrap());
    });
    assert!(String::from_utf8(indice.unwrap()).unwrap().contains("windows-x86_64") && avisos > 0);
    // Fuera de la lista no se sigue, pero se dice adónde iba.
    let (estado, a, _) = pedir_a("https://github.com/vt-asvent/frame-app/releases/latest/download/latest.json", &["github.com"], None, 1 << 20).unwrap();
    assert!(estado == 302 && a.starts_with("https://release-assets.githubusercontent.com/"), "{estado} {a}");
    // Comprimida, y entera.
    let (estado, _, pagina) = pedir_a("https://www.youtube.com/results?search_query=fracciones", &["www.youtube.com"], None, 8 << 20).unwrap();
    assert!(estado == 200 && pagina.contains("\"videoRenderer\"") && pagina.trim_end().ends_with("</html>"), "{estado} {}", pagina.len());
    // Un POST con cuerpo: YouTube contesta con su propio error, no con el de un cuerpo vacío.
    let (estado, _, dice) = pedir_a("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false", &["www.youtube.com"], Some(r#"{"context":{"client":{"clientName":"WEB","clientVersion":"2.20260101.00.00"}},"browseId":"FEtrending"}"#), 8 << 20).unwrap();
    assert!(dice.contains("responseContext") || estado == 400, "{estado} {dice:.200}");
    assert_eq!(pedir_a("https://github.com/no-existe-nadie-asi/nada", &["github.com"], None, 1 << 20).unwrap().0, 404);
    assert!(pedir_a("https://www.youtube.com/", &["www.youtube.com"], None, 1000).unwrap_err().contains("demasiado grande"));
    assert!(pedir_a("https://no-existe.invalid/", &["no-existe.invalid"], None, 1).unwrap_err().starts_with("Sin conexión: "));
    assert!(a_la_memoria("https://github.com/no-existe-nadie-asi/nada", 1 << 20, Duration::from_secs(9), &mut |_, _| panic!("la página del error no es el archivo")).unwrap_err().contains("404"));
    // Quien guarda no pudo: no se repite.
    let mut veces = 0;
    let lleno = de_github("https://github.com/vt-asvent/frame-app/releases/latest/download/latest.json", 1 << 20, Duration::from_secs(20), &mut |llega| match llega {
        Llega::Empieza => { veces += 1; Ok(()) }
        Llega::Trozo(..) => Err("lleno".into()),
    });
    assert_eq!((lleno, veces), (Err("lleno".into()), 1));
}
