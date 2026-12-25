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
    fn nunca_pisa_el_que_ya_estaba() {
        let d = std::env::temp_dir().join(format!("visible-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        for n in 1..=600 {
            escribir(&d, "Informe.pdf", format!("{n}").as_bytes()).unwrap();
        }
        assert_eq!(fs::read_dir(&d).unwrap().count(), 600);
        assert_eq!(fs::read(d.join("Informe.pdf")).unwrap(), b"1");
        assert_eq!(fs::read(d.join("Informe (600).pdf")).unwrap(), b"600");
        assert!(copiar(&d.join("no está"), &d, "copia").is_err() && !d.join("copia").exists());
        fs::remove_dir_all(&d).unwrap();
    }
}
