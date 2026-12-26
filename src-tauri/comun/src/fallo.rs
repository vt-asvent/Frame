//! Si el programa se cae, queda escrito por qué: al abrir otra vez, Frame lo cuenta como cualquier otro error.

use std::fs;
use std::path::{Path, PathBuf};

const ARCHIVO: &str = "ultimo-fallo.txt";

/// Desde aquí, todo pánico queda escrito en `dir`. `avisar` lo recibe también, por si aún no hay ventana que lo enseñe.
pub fn vigilar(dir: PathBuf, avisar: impl Fn(&str) + Send + Sync + 'static) {
    let antes = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let que = sin_carpetas(&info.to_string());
        let _ = fs::create_dir_all(&dir);
        let _ = fs::write(dir.join(ARCHIVO), &que);
        avisar(&que);
        antes(info);
    }));
}

/// Lo que quedó escrito la última vez. Se cuenta una sola.
pub fn ultimo(dir: &Path) -> Option<String> {
    let archivo = dir.join(ARCHIVO);
    let que = fs::read_to_string(&archivo).ok()?;
    let _ = fs::remove_file(archivo);
    Some(que.chars().take(600).collect())
}

/// Las rutas llevan el nombre de la persona: se quedan en su último tramo.
fn sin_carpetas(texto: &str) -> String {
    let corta = |palabra: &str| match palabra.rfind(['/', '\\']) {
        Some(i) if palabra.contains(":\\") || palabra.contains(":/") || palabra.starts_with(['/', '\\', '"', '\'', '`']) => palabra[i + 1..].to_string(),
        _ => palabra.to_string(),
    };
    texto.split(' ').map(corta).collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn queda_escrito_sin_el_nombre_de_nadie_y_se_cuenta_una_vez() {
        let dir = std::env::temp_dir().join(format!("fallo-{}", std::process::id()));
        vigilar(dir.clone(), |_| {});
        let _ = std::panic::catch_unwind(|| panic!("no se pudo abrir C:\\Users\\ana\\AppData\\datos.bin (os error 5)"));
        let que = ultimo(&dir).unwrap();
        assert!(que.contains("no se pudo abrir datos.bin (os error 5)") && !que.contains("ana"), "{que}");
        assert_eq!(ultimo(&dir), None);
        let _ = fs::remove_dir_all(dir);
    }
}
