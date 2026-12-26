//! Dejar algo donde la persona lo ve: Descargas, Documentos.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Un nombre que Windows y Android admiten, sin carpetas; si no queda nada, `respaldo`.
pub fn nombre_limpio(nombre: &str, respaldo: &str) -> String {
    let limpio: String = nombre.chars().filter(|c| !c.is_control() && !r#"\/:*?"<>|"#.contains(*c)).collect();
    let limpio = limpio.trim().trim_end_matches(['.', ' ']);
    let limpio = if limpio.is_empty() { respaldo } else { limpio };
    let raiz = limpio.split('.').next().unwrap_or_default().trim_end().to_ascii_lowercase();
    let puerto = raiz.len() == 4 && (raiz.starts_with("com") || raiz.starts_with("lpt")) && raiz.ends_with(|c: char| c.is_ascii_digit());
    if puerto || matches!(raiz.as_str(), "con" | "prn" | "aux" | "nul") {
        format!("_{limpio}")
    } else {
        limpio.to_string()
    }
}

/// El primero que no exista: «Ensayo.docx», «Ensayo (2).docx»… Lo ocupa al crearlo: dos a la vez no se pisan.
fn hueco(dir: &Path, nombre: &str) -> io::Result<(PathBuf, File)> {
    fs::create_dir_all(dir)?;
    let (base, tipo) = nombre.rfind('.').filter(|i| *i > 0).map_or((nombre, ""), |i| nombre.split_at(i));
    let mut n = 1u32;
    loop {
        let ruta = dir.join(if n == 1 { nombre.to_string() } else { format!("{base} ({n}){tipo}") });
        match OpenOptions::new().write(true).create_new(true).open(&ruta) {
            Ok(f) => return Ok((ruta, f)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => n += 1,
            Err(e) => return Err(e),
        }
    }
}

/// Copia un archivo de Frame a una carpeta de la persona. Si no cabe, no deja medio.
pub fn copiar(origen: &Path, dir: &Path, nombre: &str) -> io::Result<PathBuf> {
    let (ruta, f) = hueco(dir, nombre)?;
    drop(f);
    fs::copy(origen, &ruta).map(|_| ruta.clone()).inspect_err(|_| {
        let _ = fs::remove_file(&ruta);
    })
}

pub fn escribir(dir: &Path, nombre: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    let (ruta, mut f) = hueco(dir, nombre)?;
    f.write_all(bytes).map(|()| ruta.clone()).inspect_err(|_| {
        let _ = fs::remove_file(&ruta);
    })
}

/// Lo que la Biblioteca sirve: documentos, imágenes, audio y vídeo. Nada que se ejecute.
const DE_BIBLIOTECA: &[&str] = &[
    "pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "odt", "ods", "odp", "epub", "txt", "md", "csv", "json", "jpg", "jpeg", "png", "webp", "gif", "mp3", "m4a", "aac", "ogg", "wav", "mp4",
    "webm", "mov",
];

/// Dónde va un archivo de la Biblioteca dentro de Descargas. La carpeta la fija Frame: la página solo dice la asignatura.
pub fn de_biblioteca(descargas: &Path, asignatura: &str, nombre: &str) -> io::Result<PathBuf> {
    let nombre = nombre_limpio(nombre, "Archivo.pdf");
    if !nombre.rsplit_once('.').is_some_and(|(_, tipo)| DE_BIBLIOTECA.contains(&tipo.to_ascii_lowercase().as_str())) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Formato no admitido."));
    }
    let asignatura: String = asignatura.replace(['/', '\\'], " ").chars().take(80).collect();
    Ok(descargas.join("Biblioteca de Frame").join(nombre_limpio(&asignatura, "").trim_start_matches('.')).join(nombre))
}

/// Un archivo que llega por trozos crece en «x.pdf.parte» y solo entero toma su nombre: a medias no parece bajado.
pub fn escribir_trozo(ruta: &Path, bytes: &[u8], primero: bool, ultimo: bool) -> io::Result<()> {
    let mut parte = ruta.as_os_str().to_owned();
    parte.push(".parte");
    if primero {
        fs::create_dir_all(ruta.parent().unwrap_or(ruta))?;
        fs::write(&parte, bytes)?;
    } else {
        OpenOptions::new().append(true).open(&parte)?.write_all(bytes)?;
    }
    if ultimo {
        fs::rename(&parte, ruta)?;
    }
    Ok(())
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn los_nombres_valen_en_cualquier_disco() {
        for (de, a) in [("Ensayo: ¿final?.docx", "Ensayo ¿final.docx"), ("..\\..\\x", "....x"), ("con.txt", "_con.txt"), ("COM1", "_COM1"), ("  ", "Archivo"), ("a. . ", "a"), ("consola.txt", "consola.txt")] {
            assert_eq!(nombre_limpio(de, "Archivo"), a);
        }
    }

    #[test]
    fn la_biblioteca_no_sale_de_su_carpeta_ni_deja_nada_a_medias() {
        let d = std::env::temp_dir().join(format!("biblioteca-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        let dentro = d.join("Biblioteca de Frame");
        assert_eq!(de_biblioteca(&d, "Inglés/Francés", "Guía.pdf").unwrap(), dentro.join("Inglés Francés").join("Guía.pdf"));
        assert!(["..", "../..", "", "."].iter().all(|a| de_biblioteca(&d, a, "x.pdf").unwrap().parent().unwrap() == dentro));
        assert!(["x.exe", "x", "x.pdf.lnk"].iter().all(|n| de_biblioteca(&d, "Física", n).is_err()));
        assert_eq!(de_biblioteca(&d, "Física", "..").unwrap(), dentro.join("Física").join("Archivo.pdf"));

        let guia = de_biblioteca(&d, "Física", "Guía.pdf").unwrap();
        escribir_trozo(&guia, b"uno ", true, false).unwrap();
        assert!(!guia.exists());
        escribir_trozo(&guia, b"dos", false, true).unwrap();
        assert_eq!(fs::read(&guia).unwrap(), b"uno dos");
        escribir_trozo(&guia, b"otra", true, true).unwrap();
        assert_eq!(fs::read(&guia).unwrap(), b"otra");
        assert!(escribir_trozo(&guia, b"suelto", false, true).is_err());
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn nunca_pisa_el_que_ya_estaba() {
        let d = std::env::temp_dir().join(format!("visible-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        escribir(&d, "Informe.pdf", b"el primero").unwrap();
        // Hasta la 2.0.3, a partir de quinientos con el mismo nombre se pisaba el último.
        (2..=505).for_each(|n| fs::write(d.join(format!("Informe ({n}).pdf")), b"de antes").unwrap());
        assert_eq!(escribir(&d, "Informe.pdf", b"otro").unwrap(), d.join("Informe (506).pdf"));
        assert_eq!(fs::read(d.join("Informe.pdf")).unwrap(), b"el primero");
        assert_eq!(fs::read(d.join("Informe (505).pdf")).unwrap(), b"de antes");
        assert!(copiar(&d.join("no está"), &d, "copia").is_err() && !d.join("copia").exists());
        fs::remove_dir_all(&d).unwrap();
    }
}
