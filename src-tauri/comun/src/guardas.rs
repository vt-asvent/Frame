//! Las órdenes reciben rutas y nombres de la página. La página es nuestra, pero enseña contenido que no lo es (adjuntos, textos
//! pegados, páginas incrustadas): abrir «lo que me digan» y borrar «lo que me digan» es lo que un fallo suyo necesitaría para
//! salir del navegador, así que nada de lo que llega se da por bueno.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Lo que se EJECUTA al abrirlo. Frame abre documentos, nunca programas: un adjunto «tarea.pdf.exe» no se lanza desde aquí.
const EJECUTABLES: &[&str] = &[
    "exe", "com", "scr", "pif", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "msi", "msp", "lnk", "reg", "dll", "cpl", "jar", "scf", "url", "inf", "msc",
    "application", "gadget", "appref-ms",
    // Intérpretes que se lanzan si están instalados.
    "py", "pyw", "pyc", "pyz", "pyzw", "rb", "pl", "php", "sh", "wsc", "ws", "vb", "sct", "shb", "shs", "psc1", "ps1xml", "ps2", "ps2xml", "msh", "msh1", "msh2", "mshxml", "xbap", "chm", "hlp",
    "ade", "adp", "mde", "ins", "isp", "its", "jnlp", "diagcab", "settingcontent-ms", "library-ms", "search-ms", "searchconnector-ms", "website", "msh1xml", "msh2xml", "cdxml", "osd",
    // Instaladores, ajustes de Windows y discos.
    "msu", "mst", "ppkg", "wsb", "theme", "themepack", "deskthemepack", "vsix", "vsto", "appx", "appxbundle", "msix", "msixbundle", "appinstaller", "iso", "img", "vhd", "vhdx", "apk", "apks", "apkm", "xapk", "aab",
    // Documentos de Office CON macros.
    "docm", "dotm", "xlsm", "xlsb", "xltm", "xlam", "xla", "xlm", "pptm", "potm", "ppam", "ppa", "ppsm", "sldm", "xll", "wll", "accda", "accde", "accdr", "mda", "mam",
    // Conexiones que se abren solas.
    "rdp", "ica", "iqy", "dqy", "oqy", "rqy", "odc", "udl", "slk",
];

pub fn es_ejecutable(ruta: &Path) -> bool {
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

/// Una ruta de red (`\\equipo\carpeta`) se rechaza antes de tocar el disco: solo mirar si existe ya hace que Windows se identifique ante ese
/// equipo. Salvo que cuelgue de una carpeta de la persona, que un colegio con servidor puede tener ahí.
fn se_puede_mirar(dir: &Path, ruta: &Path) -> bool {
    let de_red = cfg!(windows) && matches!(ruta.as_os_str().as_encoded_bytes().get(..2), Some([b'\\' | b'/', b'\\' | b'/']));
    !de_red || ruta.starts_with(dir)
}

/// ¿Cuelga de alguna de estas carpetas?
pub fn en_alguna_de(dirs: &[PathBuf], ruta: &Path) -> bool {
    dirs.iter().any(|dir| se_puede_mirar(dir, ruta) && dentro(dir, ruta))
}

/// ¿Es una de estas grabaciones? `None`: no está, y ahí es donde habría estado.
pub fn es_grabacion(dirs: &[PathBuf], ruta: &Path) -> Option<bool> {
    let a_mano = dirs.iter().any(|dir| se_puede_mirar(dir, ruta));
    (!a_mano || ruta.exists()).then(|| en_alguna_de(dirs, ruta))
}

/// Lo que trae una visita, si es la respuesta que se espera: un código o un error, con la seña de Frame. Un favicon.ico, un sondeo cualquiera
/// o una página que quisiera hacerse pasar por Google no terminan la espera.
pub fn respuesta(linea: &str, state: &str) -> Option<HashMap<String, String>> {
    // «GET /callback?code=…&state=… HTTP/1.1»
    let (camino, busqueda) = linea.strip_prefix("GET ")?.split_whitespace().next()?.split_once('?')?;
    let params: HashMap<_, _> = busqueda.split('&').filter_map(|par| par.split_once('=')).map(|(k, v)| (sin_porcientos(k), sin_porcientos(v))).collect();
    (camino == "/callback" && params.get("state")? == state && (params.contains_key("code") || params.contains_key("error"))).then_some(params)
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
    use std::time::{Duration, Instant};

    #[test]
    fn los_programas_no_se_abren_se_llamen_como_se_llamen() {
        for malo in ["tarea.exe", "tarea.pdf.exe", "tarea.EXE. .", "nota.txt:oculto.exe", "a.apk", "a.docm", "a.lnk ", "a.vsto", "a.ppkg", "a.MSU", "a.wsb", "a.xlsb", "a.ppa", "a.theme"] {
            assert!(es_ejecutable(Path::new(malo)), "{malo}");
        }
        for bueno in ["tarea.pdf", "exe", "Guía 2.1.docx", "foto.jpg", "a.xls", "a.ggb", "a.sb3", "a.one", "a.zip", "a.accdb"] {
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
    fn una_ruta_de_red_ni_se_mira() {
        let d = std::env::temp_dir().join(format!("grabaciones-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("clase.webm"), "x").unwrap();
        let dirs = [d.clone()];
        assert_eq!(es_grabacion(&dirs, &d.join("clase.webm")), Some(true));
        assert_eq!(es_grabacion(&dirs, &d.join("no está.webm")), None);
        assert_eq!(es_grabacion(&dirs, &std::env::temp_dir()), Some(false));
        if cfg!(windows) {
            // Preguntar por un equipo que no contesta tarda segundos: así se nota si se mira.
            let desde = Instant::now();
            for red in [r"\\192.0.2.1\c\clase.webm", "//192.0.2.1/c/clase.webm", r"/\192.0.2.1\c\clase.webm"] {
                assert_eq!(es_grabacion(&dirs, Path::new(red)), Some(false), "{red}");
                // Y con las carpetas de la persona en la red, tampoco las de otro equipo.
                assert_eq!(es_grabacion(&[PathBuf::from(r"\\colegio\ana\Documentos")], Path::new(red)), Some(false), "{red}");
            }
            assert!(se_puede_mirar(Path::new(r"\\colegio\ana\Documentos"), Path::new(r"\\colegio\ana\Documentos\Frame\clase.webm")));
            assert!(desde.elapsed() < Duration::from_millis(500));
        }
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn solo_vale_la_respuesta_a_lo_que_se_pregunto() {
        let r = |linea: &str| respuesta(linea, "mi-seña");
        assert_eq!(r("GET /callback?code=4%2F0A&state=mi-se%C3%B1a&scope=a+b HTTP/1.1").unwrap()["code"], "4/0A");
        assert_eq!(r("GET /callback?error=access_denied&state=mi-se%C3%B1a HTTP/1.1").unwrap()["error"], "access_denied");
        for otra in [
            "GET /callback?error=access_denied HTTP/1.1", "GET /callback?code=4&state=otra HTTP/1.1", "GET /otra?code=4&state=mi-se%C3%B1a HTTP/1.1", "POST /callback?code=4&state=mi-se%C3%B1a HTTP/1.1",
            "GET /callback?state=mi-se%C3%B1a HTTP/1.1", "GET /favicon.ico HTTP/1.1", "",
        ] {
            assert!(r(otra).is_none(), "{otra}");
        }
    }

    #[test]
    fn lo_que_google_manda_se_lee_entero() {
        assert_eq!(sin_porcientos("4%2F0Ab%2Dc+d%C3%A9%"), "4/0Ab-c dé%");
        assert_eq!(sin_porcientos("100%zz%4"), "100%zz%4");
    }
}
