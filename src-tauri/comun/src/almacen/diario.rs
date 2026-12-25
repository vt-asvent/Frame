//! Una caja en el disco: su foto, su diario y sus copias.

use super::Mapa;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::Duration;

const FOTO: &str = "foto";
const NUEVA: &str = "foto.nueva";
const ANTES: &str = "foto.antes";
const DIARIO: &str = "diario";
const DIARIO_ANTES: &str = "diario.antes";
const CORTADO: &str = "diario.cortado";
const COPIA: &str = "copia-";
const MARCA: &str = "frame1";
/// Un lote mayor no es un lote: son bytes que ya no significan nada.
const LOTE_MAX: usize = 512 * 1024 * 1024;

/// Todo lo de una caja en un momento. `n` es el número del último lote que incluye.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Foto {
    pub n: u64,
    pub mapa: Mapa,
}

// ------------------------------------------------------------
// Los cambios de un lote
// ------------------------------------------------------------

/// Un cambio, como lo manda la página:
/// `["clave", "texto"]` · `["clave", null]` (se borra) · `["clave", ini, fin, "medio", total, base]`: se queda el principio
/// (`ini`) y el final (`fin`) de lo que había y cambia lo de en medio. Los largos, en unidades UTF-16, que son las de
/// JavaScript. `base`: el último lote que esa página conocía.
pub struct Cambio;

impl Cambio {
    pub fn valido(c: &Value) -> bool {
        let Some(c) = c.as_array() else { return false };
        c.first().is_some_and(Value::is_string)
            && match c.len() {
                2 => c[1].is_string() || c[1].is_null(),
                6 => c[3].is_string() && [1, 2, 4, 5].iter().all(|i| c[*i].is_u64()),
                _ => false,
            }
    }

    /// Un parche vale si nadie tocó ese texto después de lo que su página conocía.
    pub fn al_dia(c: &Value, tocado: &HashMap<String, u64>) -> bool {
        let Some(base) = c[5].as_u64() else { return true };
        c[0].as_str().and_then(|k| tocado.get(k)).is_none_or(|n| *n <= base)
    }

    pub fn claves(cambios: &Value) -> impl Iterator<Item = &str> {
        cambios.as_array().into_iter().flatten().filter_map(|c| c[0].as_str())
    }

    fn aplicar_todos(cambios: &Value, en: &mut Vivo) -> bool {
        cambios.as_array().into_iter().flatten().fold(true, |bien, c| Self::aplicar(c, en) && bien)
    }

    /// Aplica el cambio. `false`: era un parche y no encaja con lo que hay.
    fn aplicar(c: &Value, en: &mut Vivo) -> bool {
        let clave = c[0].as_str().unwrap_or_default();
        if c[1].is_null() {
            en.remove(clave);
        } else if let Some(texto) = c[1].as_str() {
            en.insert(clave.into(), texto.encode_utf16().collect());
        } else {
            let (Some(ini), Some(fin), Some(medio), Some(total)) = (c[1].as_u64(), c[2].as_u64(), c[3].as_str(), c[4].as_u64()) else { return false };
            let Some(viejo) = en.get_mut(clave) else { return false };
            let (ini, fin) = (ini as usize, fin as usize);
            if ini + fin > viejo.len() || ini + fin + medio.encode_utf16().count() != total as usize {
                return false;
            }
            let hasta = viejo.len() - fin;
            viejo.splice(ini..hasta, medio.encode_utf16());
        }
        true
    }
}

/// Los textos como los cuenta JavaScript, mientras se aplican cambios.
type Vivo = BTreeMap<String, Vec<u16>>;

fn a_vivo(mapa: Mapa) -> Vivo {
    mapa.into_iter().map(|(k, v)| (k, v.encode_utf16().collect())).collect()
}

fn a_mapa(vivo: Vivo) -> Mapa {
    vivo.into_iter().map(|(k, v)| (k, String::from_utf16_lossy(&v))).collect()
}

// ------------------------------------------------------------
// Escribir y leer comprobando
// ------------------------------------------------------------

const TABLA: [u32; 256] = {
    let mut t = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 == 1 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            k += 1;
        }
        t[i] = c;
        i += 1;
    }
    t
};

fn crc32(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(!0, |c, b| TABLA[((c ^ *b as u32) & 0xFF) as usize] ^ (c >> 8))
}

fn leer_foto(f: &Path) -> Option<Foto> {
    let mut texto = String::new();
    File::open(f).ok()?.read_to_string(&mut texto).ok()?;
    let (cabeza, cuerpo) = texto.split_once('\n')?;
    let mut partes = cabeza.split(' ');
    let (marca, n, crc) = (partes.next()?, partes.next()?.parse().ok()?, partes.next()?);
    if marca != MARCA || u32::from_str_radix(crc, 16).ok()? != crc32(cuerpo.as_bytes()) {
        return None;
    }
    Some(Foto { n, mapa: serde_json::from_str(cuerpo).ok()? })
}

struct Lote {
    n: u64,
    cambios: Value,
}

/// Los lotes enteros de un diario y hasta qué byte llegan. Lo que haya detrás es un lote cortado.
fn leer_diario(f: &Path) -> (Vec<Lote>, u64) {
    let bytes = fs::read(f).unwrap_or_default();
    let (mut lotes, mut i) = (Vec::new(), 0usize);
    let u32_en = |i: usize| bytes.get(i..i + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    while let (Some(largo), Some(crc)) = (u32_en(i), u32_en(i + 4)) {
        let largo = largo as usize;
        let Some(cuerpo) = (largo <= LOTE_MAX).then(|| bytes.get(i + 8..i + 8 + largo)).flatten() else { break };
        if crc32(cuerpo) != crc {
            break;
        }
        let Ok(Value::Array(mut lote)) = serde_json::from_slice::<Value>(cuerpo) else { break };
        let (Some(cambios), Some(n)) = (lote.pop(), lote.first().and_then(Value::as_u64)) else { break };
        lotes.push(Lote { n, cambios });
        i += 8 + largo;
    }
    (lotes, i as u64)
}

/// Lo que hay en la caja. Si algo no estaba bien, de dónde se rehízo.
pub fn abrir(dir: &Path) -> (Foto, Option<String>) {
    let mut aviso = None;
    // La buena es la más nueva de las que se leen enteras. Un corte mientras se hacía otra puede haber dejado cualquiera.
    let foto = [FOTO, NUEVA, ANTES].iter().filter_map(|f| leer_foto(&dir.join(f))).max_by_key(|f| f.n);
    let foto = foto.or_else(|| {
        let copia = copias(dir).into_iter().rev().find_map(|c| leer_foto(&dir.join(c.nombre())).map(|f| (c.dia, f)));
        if let Some((dia, _)) = &copia {
            aviso = Some(format!("copia del día {dia}"));
        } else if dir.join(FOTO).exists() || dir.join(ANTES).exists() {
            aviso = Some("nada: no quedaba ninguna foto legible".into());
        }
        copia.map(|(_, f)| f)
    });
    let Foto { mut n, mapa } = foto.unwrap_or_default();
    let mut vivo = a_vivo(mapa);
    for diario in [DIARIO_ANTES, DIARIO] {
        for lote in leer_diario(&dir.join(diario)).0 {
            if lote.n <= n {
                continue;
            }
            if !Cambio::aplicar_todos(&lote.cambios, &mut vivo) {
                aviso.get_or_insert_with(|| "el diario, con un hueco".into());
            }
            n = lote.n;
        }
    }
    (Foto { n, mapa: a_mapa(vivo) }, aviso)
}

/// El diario abierto por el final, listo para el siguiente lote.
pub struct Abierto {
    archivo: File,
    pub n: u64,
    pub largo: u64,
}

pub fn para_escribir(dir: &Path) -> io::Result<Abierto> {
    fs::create_dir_all(dir)?;
    // Un corte a mitad de una foto deja las piezas cambiadas de sitio (se leen bien igual): se acaba aquella antes de
    // seguir, para que siempre haya dos juegos completos.
    if dir.join(NUEVA).exists() || (!dir.join(DIARIO).exists() && dir.join(DIARIO_ANTES).exists()) {
        fotografiar(dir, &abrir(dir).0)?;
    }
    let ruta = dir.join(DIARIO);
    let (_, largo) = leer_diario(&ruta);
    let archivo = OpenOptions::new().create(true).append(true).open(&ruta)?;
    // Lo que quedó a medias al cortarse se quita: detrás de un lote roto no se leería ninguno.
    if archivo.metadata()?.len() != largo {
        let _ = fs::copy(&ruta, dir.join(CORTADO));
        OpenOptions::new().write(true).open(&ruta)?.set_len(largo)?;
    }
    Ok(Abierto { archivo, n: abrir(dir).0.n, largo })
}

impl Abierto {
    /// Añade un lote. Si falla, el diario queda como estaba.
    pub fn anotar(&mut self, cambios: &Value, cuando: u64) -> io::Result<()> {
        let cuerpo = format!("[{},{},{}]", self.n + 1, cuando, cambios);
        let mut bytes = Vec::with_capacity(cuerpo.len() + 8);
        bytes.extend_from_slice(&(cuerpo.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&crc32(cuerpo.as_bytes()).to_le_bytes());
        bytes.extend_from_slice(cuerpo.as_bytes());
        if let Err(e) = self.archivo.write_all(&bytes) {
            let _ = self.archivo.set_len(self.largo);
            return Err(e);
        }
        self.n += 1;
        self.largo += bytes.len() as u64;
        Ok(())
    }

    /// Otra mano sobre el mismo archivo, para llevarlo al plato sin hacer esperar a quien escribe.
    pub fn otro(&self) -> Option<File> {
        self.archivo.try_clone().ok()
    }
}

/// Cambia un archivo de nombre, pisando el que hubiera. Un antivirus que lo está mirando lo suelta enseguida.
pub fn mover(de: &Path, a: &Path) -> io::Result<()> {
    let mut intentos = 0;
    loop {
        match fs::rename(de, a) {
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied && intentos < 8 => {
                intentos += 1;
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => return Ok(()),
        }
    }
}

/// Un archivo entero o el de antes, nunca medio.
pub fn escribir(ruta: &Path, bytes: &[u8]) -> io::Result<()> {
    let nuevo = ruta.with_extension("nuevo");
    let mut f = File::create(&nuevo)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    drop(f);
    mover(&nuevo, ruta)
}

/// La foto, en `foto.nueva`, y releída: un disco que miente se descubre ahora y no dentro de meses.
fn revelar(dir: &Path, foto: &Foto) -> io::Result<()> {
    let nueva = dir.join(NUEVA);
    let cuerpo = serde_json::to_string(&foto.mapa)?;
    let mut f = File::create(&nueva)?;
    write!(f, "{MARCA} {} {:08x}\n", foto.n, crc32(cuerpo.as_bytes()))?;
    f.write_all(cuerpo.as_bytes())?;
    f.sync_all()?;
    drop(f);
    if leer_foto(&nueva).as_ref() == Some(foto) {
        return Ok(());
    }
    let _ = fs::remove_file(&nueva);
    Err(io::Error::new(io::ErrorKind::InvalidData, "la foto no se lee como se escribió"))
}

/// Otra foto, y el diario empieza de cero. La anterior y su diario se quedan de repuesto.
pub fn fotografiar(dir: &Path, foto: &Foto) -> io::Result<()> {
    revelar(dir, foto)?;
    for (de, a) in [(DIARIO, DIARIO_ANTES), (FOTO, ANTES), (NUEVA, FOTO)] {
        mover(&dir.join(de), &dir.join(a))?;
    }
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    Ok(())
}

/// Esta foto y nada más: ni la anterior, ni diarios, ni copias.
pub fn reemplazar(dir: &Path, foto: &Foto) -> io::Result<()> {
    revelar(dir, foto)?;
    mover(&dir.join(NUEVA), &dir.join(FOTO))?;
    for resto in fs::read_dir(dir)?.flatten().filter(|e| e.file_name() != FOTO) {
        fs::remove_file(resto.path())?;
    }
    Ok(())
}

/// Lo que hay, con estos cambios, y sin que quede nada de lo de antes.
pub fn sin_rastro(dir: &Path, cambios: Option<&Value>) -> io::Result<()> {
    let Foto { n, mapa } = abrir(dir).0;
    let mut vivo = a_vivo(mapa);
    cambios.map(|c| Cambio::aplicar_todos(c, &mut vivo));
    reemplazar(dir, &Foto { n: n + 1, mapa: a_mapa(vivo) })
}

// ------------------------------------------------------------
// Una copia por día
// ------------------------------------------------------------

/// `copia-<lote>-<día>`. Se ordenan por el lote, que solo crece: un reloj mal puesto no hace vieja a la de hoy.
struct Copia {
    n: u64,
    dia: u64,
}

impl Copia {
    fn nombre(&self) -> String {
        format!("{COPIA}{}-{}", self.n, self.dia)
    }
}

/// De la más vieja a la más nueva.
fn copias(dir: &Path) -> Vec<Copia> {
    let leer = |nombre: &str| {
        let (n, dia) = nombre.strip_prefix(COPIA)?.split_once('-')?;
        Some(Copia { n: n.parse().ok()?, dia: dia.parse().ok()? })
    };
    let mut todas: Vec<Copia> = fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| leer(e.file_name().to_str()?)).collect();
    todas.sort_unstable_by_key(|c| (c.n, c.dia));
    todas
}

pub fn hay_copia(dir: &Path, dia: u64) -> bool {
    copias(dir).iter().any(|c| c.dia == dia)
}

pub fn copia_del_dia(dir: &Path, dia: u64, cuantas: usize) -> io::Result<()> {
    if hay_copia(dir, dia) {
        return Ok(());
    }
    let n = leer_foto(&dir.join(FOTO)).ok_or(io::ErrorKind::InvalidData)?.n;
    // Con otro nombre hasta que esté entera: una copia cortada no puede pasar por buena.
    let provisional = dir.join("copia.nueva");
    fs::copy(dir.join(FOTO), &provisional)?;
    mover(&provisional, &dir.join(Copia { n, dia }.nombre()))?;
    let todas = copias(dir);
    for vieja in &todas[..todas.len().saturating_sub(cuantas)] {
        let _ = fs::remove_file(dir.join(vieja.nombre()));
    }
    Ok(())
}
