//! Lo que pesa: canciones, portadas, grabaciones, fotos, documentos.
//!
//! Vivía en la base del motor web, que el sistema puede vaciar cuando falta sitio, entera y sin avisar. Aquí cada cosa es un
//! archivo en la carpeta de su persona, `archivos/<clase>/<id>.<tipo>`. No hay índice que pueda decir otra cosa: lo que hay
//! es lo que está. Y eliminar una cuenta es eliminar su carpeta.
//!
//! Los documentos llevan además su nombre, `<clase>/<id>/<nombre>`: Word los abre AQUÍ, y lo que la persona corrige queda en
//! Frame. Un documento que la persona dejó enlazado al suyo es solo su dirección, `<clase>/<id>.enlace`.
//!
//! Un archivo llega a trozos a `<nombre>.parte`, y toma su nombre cuando está entero y en el plato del disco: nunca hay
//! medio. El de una grabación en curso va llegando mientras se graba; si Frame muere, ahí está lo grabado hasta entonces.

use super::diario::{al_directorio, al_plato, con_paciencia, mover};
use super::{es_persona, Falla};
use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const CARPETA: &str = "archivos";
const PARTE: &str = ".parte";
const ENLACE: &str = ".enlace";
/// La única clase que puede ser un enlace. Los enlaces solo los hace el programa (`enlazar`), nunca la página.
const ENLAZABLE: &str = "adjunto";
/// Las clases cuyos archivos conservan su nombre, cada uno en su carpeta.
const CON_NOMBRE: &[&str] = &["documento", "adjunto"];
/// La que se escribe mientras ocurre: cada trozo, al plato.
const EN_VIVO: &str = "grabacion";
/// Lo que se lee de una vez.
const TROZO: u64 = 8 * 1024 * 1024;
const RESTO_VIEJO: Duration = Duration::from_secs(86_400);

/// Por clase y nombre: cuántos bytes mide y cuándo cambió (ms).
pub type Lista = BTreeMap<String, BTreeMap<String, (u64, u64)>>;

/// Dónde está algo de una persona. Todo lo que llega de la página se mira aquí antes de tocar el disco.
pub struct Sitio {
    dir: PathBuf,
    clase: String,
    id: String,
    /// En el disco. En las clases con nombre, el de verdad.
    nombre: String,
}

/// Letras sin acento, cifras y `-_@.%`: lo demás viaja como `%C3%B1`.
fn escrito_bien(texto: &str) -> bool {
    (1..=200).contains(&texto.len()) && !texto.starts_with('.') && texto.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_@.%".contains(&b))
}

/// Un nombre que Windows y Android admiten, sin carpetas ni nada que no se vea.
fn nombre_real(nombre: &str) -> bool {
    let raiz = nombre.split('.').next().unwrap_or_default().trim_end().to_ascii_lowercase();
    let puerto = raiz.len() == 4 && (raiz.starts_with("com") || raiz.starts_with("lpt")) && raiz.ends_with(|c: char| c.is_ascii_digit());
    (1..=200).contains(&nombre.len())
        && !nombre.chars().any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
        && !nombre.ends_with(['.', ' '])
        && !nombre.starts_with(['.', ' '])
        && !matches!(raiz.as_str(), "con" | "prn" | "aux" | "nul")
        && !puerto
}

/// Un archivo de un disco de este equipo. Con una ruta de red (`\\equipo\carpeta`), solo mirar si existe ya hace que Windows se
/// identifique ante ese equipo: esos se guardan como copia.
fn se_puede_enlazar(destino: &Path) -> bool {
    destino.is_absolute() && (cfg!(not(windows)) || !destino.to_string_lossy().starts_with(['\\', '/']))
}

pub(crate) fn sin_porcentajes(texto: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(texto.len());
    let mut resto = texto.as_bytes();
    while let [primero, siguen @ ..] = resto {
        if *primero == b'%' {
            bytes.push(u8::from_str_radix(std::str::from_utf8(siguen.get(..2)?).ok()?, 16).ok()?);
            resto = &siguen[2..];
        } else {
            bytes.push(*primero);
            resto = siguen;
        }
    }
    String::from_utf8(bytes).ok()
}

pub(crate) fn con_porcentajes(texto: &str) -> String {
    texto.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// Lo que dice de quién es: hasta la primera `@` (de qué receta salió una imagen) o el primer punto.
pub(crate) fn id_de(nombre: &str) -> &str {
    nombre.split(['@', '.']).next().unwrap_or_default()
}

impl Sitio {
    /// `<persona>/<clase>/<nombre>` o, en las clases con nombre, `<persona>/<clase>/<id>/<nombre>`.
    pub fn de(raiz: &Path, camino: &str) -> Option<Self> {
        let mut partes = camino.split('/');
        let (persona, clase, primero, segundo) = (partes.next()?, partes.next()?, partes.next()?, partes.next());
        if partes.next().is_some() || !es_persona(persona) || !escrito_bien(primero) || !(1..=16).contains(&clase.len()) || !clase.bytes().all(|b| b.is_ascii_lowercase()) {
            return None;
        }
        let carpeta = raiz.join(persona).join(CARPETA).join(clase);
        let id = id_de(primero).to_string();
        let (dir, nombre) = match segundo {
            Some(nombre) if CON_NOMBRE.contains(&clase) && id == primero => (carpeta.join(&id), sin_porcentajes(nombre)?),
            None => (carpeta, primero.to_string()),
            _ => return None,
        };
        (nombre_real(&nombre) && nombre_real(&id) && !nombre.ends_with(PARTE)).then(|| Self { dir, clase: clase.into(), id, nombre })
    }

    /// Lo que es, se llame como se llame su archivo: `<clase>/<id>`.
    pub fn clave(&self) -> String {
        format!("{}/{}", self.clase, self.id)
    }

    fn parte(&self) -> PathBuf {
        self.dir.join(format!("{}{PARTE}", self.nombre))
    }

    /// ¿Es un enlace al archivo de la persona? Solo `adjunto/<id>.enlace`: un documento que se llame «algo.enlace» es un
    /// documento, venga de donde venga, y lo que diga dentro no lleva a ningún sitio.
    pub fn es_enlace(&self) -> bool {
        self.clase == ENLAZABLE && self.dir.file_name() == Some(OsStr::new(ENLAZABLE)) && self.nombre.strip_suffix(ENLACE) == Some(&self.id)
    }

    /// El archivo. De un enlace, el de la persona, allí donde lo tenga.
    pub fn ruta(&self) -> Option<PathBuf> {
        let aqui = self.dir.join(&self.nombre);
        if !self.es_enlace() {
            return Some(aqui);
        }
        Some(PathBuf::from(fs::read_to_string(aqui).ok()?)).filter(|d| se_puede_enlazar(d))
    }

    /// Un trozo, a continuación de los `desde` bytes que ya llegaron. Con `fin` (cuándo cambió), es el último.
    pub fn escribir(&self, desde: u64, bytes: &[u8], fin: Option<u64>) -> Result<(), Falla> {
        fs::create_dir_all(&self.dir)?;
        let parte = self.parte();
        let mut f = match OpenOptions::new().create(desde == 0).truncate(desde == 0).write(true).open(&parte) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(Falla::Viejo),
            otro => otro?,
        };
        if f.metadata()?.len() != desde {
            return Err(Falla::Viejo);
        }
        // Un documento puede venir de cualquier parte: con esta marca, Windows y Office lo abren con cautela, como a una
        // descarga. Al empezarlo, y no al acabar: escribirla cambia la fecha del archivo. Si la persona la quita, no vuelve.
        #[cfg(windows)]
        if desde == 0 && CON_NOMBRE.contains(&self.clase.as_str()) && !self.es_enlace() {
            let mut marca = parte.as_os_str().to_owned();
            marca.push(":Zone.Identifier");
            let _ = fs::write(marca, "[ZoneTransfer]\r\nZoneId=3\r\n");
        }
        let hecho = (|| {
            f.seek(SeekFrom::End(0))?;
            f.write_all(bytes)?;
            match fin {
                Some(_) => al_plato(&f),
                None if self.clase == EN_VIVO => f.sync_data(),
                None => Ok(()),
            }
        })();
        if let Err(e) = hecho {
            // De una grabación vale lo que ya estaba. Lo demás se vuelve a mandar entero, y medio archivo solo ocupa.
            let _ = f.set_len(desde);
            drop(f);
            if self.clase != EN_VIVO {
                let _ = fs::remove_file(&parte);
            }
            return Err(e.into());
        }
        let Some(cuando) = fin else { return Ok(()) };
        self.ocupar(&parte)?;
        // La fecha, ya con su nombre: a medias, una de hace años lo haría pasar por un resto que barrer.
        let _ = f.set_modified(UNIX_EPOCH + Duration::from_millis(cuando));
        Ok(())
    }

    /// Algo que llegó de otro equipo de la persona y ya está entero en `de`: ocupa su sitio con la fecha que tenía allí.
    pub(crate) fn entregar(&self, de: &Path, cuando: u64) -> Result<(u64, u64), Falla> {
        if self.es_enlace() {
            return Err(Falla::Lote);
        }
        fs::create_dir_all(&self.dir)?;
        #[cfg(windows)]
        if CON_NOMBRE.contains(&self.clase.as_str()) {
            let mut marca = de.as_os_str().to_owned();
            marca.push(":Zone.Identifier");
            let _ = fs::write(marca, "[ZoneTransfer]\r\nZoneId=3\r\n");
        }
        self.ocupar(de)?;
        let f = OpenOptions::new().write(true).open(self.dir.join(&self.nombre))?;
        let _ = f.set_modified(UNIX_EPOCH + Duration::from_millis(cuando));
        Ok(medidas(&f.metadata()?))
    }

    /// Lo que ya está entero en `de` ocupa su sitio, y se va el que hubiera con el mismo id.
    fn ocupar(&self, de: &Path) -> io::Result<()> {
        let destino = self.dir.join(&self.nombre);
        if let Err(e) = mover(de, &destino) {
            if self.clase != EN_VIVO {
                let _ = fs::remove_file(self.parte());
            }
            return Err(e);
        }
        al_directorio(&self.dir)?;
        for otro in self.hermanos().filter(|r| *r != destino) {
            let _ = borrar(&otro);
        }
        Ok(())
    }

    /// Todo lo que hay con este id: otro tipo, a medias, su carpeta, su enlace.
    fn hermanos(&self) -> impl Iterator<Item = PathBuf> + '_ {
        let carpeta = if self.dir.file_name() == Some(OsStr::new(&self.id)) { self.dir.parent().unwrap_or(&self.dir) } else { &self.dir };
        // La carpeta de un documento que se está escribiendo no sobra: es la suya.
        fs::read_dir(carpeta).into_iter().flatten().flatten().filter(|e| id_de(&e.file_name().to_string_lossy()) == self.id).map(|e| e.path()).filter(|r| *r != self.dir)
    }

    pub fn quitar(&self) -> Result<(), Falla> {
        for resto in self.hermanos().collect::<Vec<_>>() {
            borrar(&resto)?;
        }
        if self.dir.file_name() == Some(OsStr::new(&self.id)) {
            borrar(&self.dir)?;
        }
        Ok(())
    }

    /// Lo deja enlazado al archivo de la persona, donde ella lo tiene.
    pub fn enlazar(&self, destino: &Path) -> Result<(), Falla> {
        if !self.es_enlace() || !se_puede_enlazar(destino) || !destino.is_file() {
            return Err(Falla::Lote);
        }
        self.escribir(0, destino.to_string_lossy().as_bytes(), Some(super::ahora_ms()))
    }

    /// Un archivo que ya está en el equipo entra de un golpe. `mio`: era de Frame, y cambia de sitio sin copiarse.
    pub fn traer(&self, origen: &Path, mio: bool) -> Result<u64, Falla> {
        fs::create_dir_all(&self.dir)?;
        let mide = fs::metadata(origen)?.len();
        if mio && self.ocupar(origen).is_ok() {
            return Ok(mide);
        }
        // Los bytes, y no el archivo: con él vendrían su «solo lectura» y su fecha.
        let parte = self.parte();
        let copiado = File::open(origen).and_then(|de| {
            let mut a = File::create(&parte)?;
            io::copy(&mut io::BufReader::with_capacity(1 << 20, de), &mut a)?;
            a.sync_all()
        });
        if let Err(e) = copiado {
            let _ = fs::remove_file(&parte);
            return Err(e.into());
        }
        self.ocupar(&parte)?;
        if mio {
            let _ = fs::remove_file(origen);
        }
        Ok(mide)
    }
}

/// Las canciones de la carpeta de música que Android tenía junto a esta: cambian de sitio todas a la vez, sin copiarse. Las
/// que ya estén aquí se quedan como están. Se puede repetir.
pub fn adoptar(caja: &Path, origen: &Path, nombres: &[&str]) -> Result<(), Falla> {
    let destino = caja.join(CARPETA).join("cancion");
    fs::create_dir_all(&destino)?;
    let hay: Vec<String> = fs::read_dir(&destino)?.flatten().map(|e| id_de(&e.file_name().to_string_lossy()).to_string()).collect();
    let mut hecho = Ok(());
    for nombre in nombres.iter().filter(|n| !hay.iter().any(|id| id == id_de(n))) {
        if let Err(e) = mover(&origen.join(nombre), &destino.join(nombre)) {
            hecho = Err(e.into());
        }
    }
    al_directorio(&destino)?;
    hecho
}

fn borrar(ruta: &Path) -> io::Result<()> {
    match con_paciencia(|| if ruta.is_dir() { fs::remove_dir_all(ruta) } else { fs::remove_file(ruta) }) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn medidas(m: &fs::Metadata) -> (u64, u64) {
    (m.len(), m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64))
}

/// Cuánto mide y cuándo cambió (ms) un archivo de la persona. Nada, si no se deja mirar.
pub(crate) fn medidas_de(ruta: &Path) -> Option<(u64, u64)> {
    fs::metadata(ruta).ok().filter(|m| m.is_file()).map(|m| medidas(&m))
}

/// Lo que Word y otros dejan al lado de lo que tienen abierto.
fn de_paso(nombre: &str) -> bool {
    nombre.starts_with(['~', '.']) || nombre.to_ascii_lowercase().ends_with(".tmp")
}

/// Todo lo de una persona, como está en el disco.
pub fn lista(caja: &Path) -> Lista {
    let mut todo = Lista::new();
    for clase in fs::read_dir(caja.join(CARPETA)).into_iter().flatten().flatten() {
        let Ok(nombre_clase) = clase.file_name().into_string() else { continue };
        let en_esta = todo.entry(nombre_clase).or_default();
        for e in fs::read_dir(clase.path()).into_iter().flatten().flatten() {
            let (Ok(nombre), Ok(m)) = (e.file_name().into_string(), e.metadata()) else { continue };
            if !m.is_dir() {
                en_esta.insert(nombre, medidas(&m));
                continue;
            }
            for dentro in fs::read_dir(e.path()).into_iter().flatten().flatten() {
                let (Ok(real), Ok(m)) = (dentro.file_name().into_string(), dentro.metadata()) else { continue };
                if !m.is_dir() && !de_paso(&real) {
                    en_esta.insert(format!("{nombre}/{}", con_porcentajes(&real)), medidas(&m));
                }
            }
        }
    }
    todo.retain(|_, archivos| !archivos.is_empty());
    todo
}

/// Al abrir Frame: lo que se quedó a medias hace días. Lo de una grabación no: la persona dirá.
pub fn barrer(caja: &Path) {
    let hoy = SystemTime::now();
    let viejo = |r: &Path| fs::metadata(r).and_then(|m| m.modified()).is_ok_and(|t| hoy.duration_since(t).is_ok_and(|d| d > RESTO_VIEJO));
    for clase in fs::read_dir(caja.join(CARPETA)).into_iter().flatten().flatten().filter(|c| c.file_name() != EN_VIVO) {
        let carpetas = fs::read_dir(clase.path()).into_iter().flatten().flatten().map(|e| e.path());
        for r in carpetas.flat_map(|r| if r.is_dir() { fs::read_dir(r).into_iter().flatten().flatten().map(|e| e.path()).collect() } else { vec![r] }) {
            if r.to_string_lossy().ends_with(PARTE) && viejo(&r) {
                let _ = fs::remove_file(r);
            }
        }
    }
}

/// Lo de un invitado pasa a su cuenta. Lo que la cuenta ya tiene se queda como está. Lo que no se deje mover (un documento
/// abierto en Word) no detiene lo demás: se dice, y se repite otro día.
pub fn pasar(de: &Path, a: &Path) -> Result<(), Falla> {
    let mut hecho = Ok(());
    for clase in fs::read_dir(de.join(CARPETA)).into_iter().flatten().flatten() {
        let destino = a.join(CARPETA).join(clase.file_name());
        fs::create_dir_all(&destino)?;
        let hay: Vec<String> = fs::read_dir(&destino)?.flatten().map(|e| id_de(&e.file_name().to_string_lossy()).to_string()).collect();
        for e in fs::read_dir(clase.path())?.flatten() {
            let nombre = e.file_name();
            if !hay.iter().any(|id| id == id_de(&nombre.to_string_lossy())) && mover(&e.path(), &destino.join(&nombre)).is_err() {
                hecho = Err(Falla::EnUso);
            }
        }
    }
    hecho
}

// ------------------------------------------------------------
// Enseñarlo
// ------------------------------------------------------------

/// Lo que se contesta a quien pide ver un archivo.
#[derive(Debug, Default)]
pub struct Vista {
    pub estado: u16,
    pub tipo: &'static str,
    pub cuerpo: Vec<u8>,
    /// `Content-Range`, si se pidió un trozo.
    pub rango: Option<String>,
    /// Cuánto mide entero, cuándo cambió (ms) y cómo se llama de verdad (con `%`): de un enlace, lo del archivo de la persona.
    pub total: u64,
    pub cambio: u64,
    pub nombre: String,
}

impl Vista {
    /// Las cabeceras de la respuesta. Una dirección lleva dentro cuándo cambió: lo que hay en ella no cambia nunca. Y nada de
    /// lo guardado puede hacer de página: ni ejecutar nada ni enseñarse en otra web.
    pub fn cabeceras(&self) -> Vec<(&'static str, String)> {
        let mut todas = vec![
            ("content-type", self.tipo.to_string()),
            ("x-total", self.total.to_string()),
            ("x-cambio", self.cambio.to_string()),
            ("x-nombre", self.nombre.clone()),
            ("accept-ranges", "bytes".into()),
            ("x-content-type-options", "nosniff".into()),
            ("cross-origin-resource-policy", "same-origin".into()),
            ("content-security-policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:".into()),
            ("cache-control", if self.estado == 404 { "no-store" } else { "private, max-age=31536000, immutable" }.into()),
        ];
        todas.extend(self.rango.clone().map(|r| ("content-range", r)));
        todas
    }
}

/// Solo lo que se puede enseñar tal cual. Lo demás son bytes: una página web guardada como documento no se ejecuta aquí.
fn tipo_de(nombre: &str) -> &'static str {
    match nombre.rsplit('.').next().unwrap_or_default().to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "weba" => "audio/webm",
        _ => "application/octet-stream",
    }
}

/// `bytes=100-`, `bytes=100-199` o `bytes=-50`, como los pide un reproductor.
fn rango(texto: &str, total: u64) -> Option<(u64, u64)> {
    let (ini, fin) = texto.strip_prefix("bytes=")?.split(',').next()?.trim().split_once('-')?;
    let ultimo = total.checked_sub(1)?;
    match (ini.parse::<u64>().ok(), fin.parse::<u64>().ok()) {
        (Some(i), f) if i <= ultimo => Some((i, f.unwrap_or(ultimo).min(ultimo).min(i + TROZO - 1))),
        (None, Some(n)) if n > 0 => Some((total.saturating_sub(n), ultimo)),
        _ => None,
    }
}

impl Sitio {
    /// `pedido`: la cabecera `Range`, si la hay.
    pub fn ver(&self, pedido: Option<&str>) -> Vista {
        let leer = || -> io::Result<Vista> {
            let ruta = self.ruta().ok_or(io::ErrorKind::NotFound)?;
            let mut f = File::open(&ruta)?;
            let m = f.metadata()?;
            if m.is_dir() {
                return Err(io::ErrorKind::NotFound.into());
            }
            let (total, cambio) = medidas(&m);
            let tipo = tipo_de(&ruta.to_string_lossy());
            let nombre = con_porcentajes(&ruta.file_name().unwrap_or_default().to_string_lossy());
            let vista = |estado, cuerpo, rango| Vista { estado, tipo, cuerpo, rango, total, cambio, nombre: nombre.clone() };
            let Some(pedido) = pedido else {
                let mut cuerpo = Vec::with_capacity(total as usize);
                f.read_to_end(&mut cuerpo)?;
                return Ok(vista(200, cuerpo, None));
            };
            let Some((ini, fin)) = rango(pedido, total) else {
                return Ok(vista(416, Vec::new(), Some(format!("bytes */{total}"))));
            };
            f.seek(SeekFrom::Start(ini))?;
            let mut cuerpo = Vec::with_capacity((fin - ini + 1) as usize);
            f.take(fin - ini + 1).read_to_end(&mut cuerpo)?;
            Ok(vista(206, cuerpo, Some(format!("bytes {ini}-{fin}/{total}"))))
        };
        leer().unwrap_or(Vista { estado: 404, tipo: "text/plain", ..Vista::default() })
    }
}
