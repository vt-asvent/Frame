//! Una caja en el disco: su foto, su diario y sus copias.

use super::Mapa;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::Path;
use std::time::Duration;

const FOTO: &str = "foto";
/// Entera y comprobada, a falta de ocupar su sitio.
const NUEVA: &str = "foto.nueva";
/// La que se está escribiendo.
const TINTA: &str = "foto.tinta";
const ANTES: &str = "foto.antes";
const DIARIO: &str = "diario";
const DIARIO_ANTES: &str = "diario.antes";
const COPIA: &str = "copia-";
const COPIA_NUEVA: &str = "copia.nueva";
/// Cuántas semanas atrás llega una copia, además de las de cada día: siempre hay una de hace un mes.
const SEMANAS: usize = 5;
const MARCA: &str = "frame1";
/// Con un diario así se hace otra foto.
const DIARIO_MAX: u64 = 1024 * 1024;

/// Todo lo de una caja en un momento. `n` es el número del último lote que incluye.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Foto {
    pub n: u64,
    pub mapa: Mapa,
}

// ------------------------------------------------------------
// Los cambios de un lote
// ------------------------------------------------------------

/// Un texto como lo cuenta JavaScript, mientras se le aplican cambios. Ninguno: la clave no está.
type Vivo = Option<Vec<u16>>;

/// La huella de un texto, igual que la calcula puente.js (FNV-1a sobre sus unidades UTF-16).
pub fn huella(texto: impl IntoIterator<Item = u16>) -> u32 {
    texto.into_iter().fold(0x811C_9DC5, |h, c| (h ^ u32::from(c)).wrapping_mul(0x0100_0193))
}

/// Un cambio, como lo manda la página:
/// `["clave", "texto"]` · `["clave", null]` (se borra) · `["clave", ini, fin, "medio", nueva, vieja]`: se queda el principio
/// (`ini`) y el final (`fin`) de lo que había y cambia lo de en medio. Los largos, en unidades UTF-16, que son las de
/// JavaScript. `vieja` y `nueva`: la huella del texto antes y después. Un parche solo vale sobre el texto para el que se
/// hizo, y al leerlo se sabe si lo que salió es lo que la persona tenía delante.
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

    fn clave(c: &Value) -> &str {
        c[0].as_str().unwrap_or_default()
    }

    fn es_parche(c: &Value) -> bool {
        c.as_array().is_some_and(|partes| partes.len() == 6)
    }

    /// Lo aplica. `false`: era un parche que no encaja; no toca nada. Con `mirando`, comprueba que es para este texto.
    fn aplicar(c: &Value, texto: &mut Vivo, mirando: bool) -> bool {
        if !Self::es_parche(c) {
            *texto = c[1].as_str().map(|t| t.encode_utf16().collect());
            return true;
        }
        let (Some(ini), Some(fin), Some(medio), Some(viejo)) = (c[1].as_u64(), c[2].as_u64(), c[3].as_str(), texto) else { return false };
        let (ini, fin) = (ini as usize, fin as usize);
        if ini.saturating_add(fin) > viejo.len() || (mirando && c[5] != huella(viejo.iter().copied())) {
            return false;
        }
        let hasta = viejo.len() - fin;
        viejo.splice(ini..hasta, medio.encode_utf16());
        true
    }

    /// ¿Dejó el último cambio lo que tenía que dejar?
    fn cuadra(c: &Value, texto: &Vivo) -> bool {
        !Self::es_parche(c) || texto.as_ref().is_some_and(|t| c[4] == huella(t.iter().copied()))
    }
}

/// Las cuentas de la sincronización: qué tenía la nube la última vez. Son lo único que el almacén distingue de lo demás,
/// porque comparadas con listas de otro momento mienten: lo que a una lista le falte por un daño parecería borrado por la
/// persona, y se borraría de la nube y de sus otros equipos.
fn es_cuenta(clave: &str) -> bool {
    ["lastSyncedSnapshot_", "syncMeta_", "syncEdits_", "syncCursor_", "syncForeign_"].iter().any(|c| clave.starts_with(c))
}

/// Todos los cambios, en orden. `false`: de alguna clave no se pudo llegar al final, y queda con lo último que era bueno.
/// `hueco`: antes de qué lote faltan otros. Cada lista llega hasta donde puede; las cuentas, hasta ahí: así dicen la verdad
/// de las que se quedaron atrás, y la nube repone lo que les falta.
fn rehacer(mapa: &mut Mapa, lotes: &[Lote], hueco: usize) -> bool {
    let mut por_clave: BTreeMap<&str, Vec<&Value>> = BTreeMap::new();
    for (i, c) in lotes.iter().enumerate().flat_map(|(i, l)| l.cambios.as_array().into_iter().flatten().map(move |c| (i, c))) {
        if i < hueco || !es_cuenta(Cambio::clave(c)) {
            por_clave.entry(Cambio::clave(c)).or_default().push(c);
        }
    }
    let mut todas = true;
    for (clave, cambios) in por_clave {
        let antes = || mapa.get(clave).map(|t| t.encode_utf16().collect::<Vec<u16>>());
        // Lo de antes del último texto entero ya no cuenta. Y mirar la huella en cada paso costaría leer la lista entera por
        // cada cambio: basta con la del final.
        let desde = cambios.iter().rposition(|c| !Cambio::es_parche(c)).unwrap_or(0);
        let mut texto = antes();
        cambios[desde..].iter().for_each(|c| {
            Cambio::aplicar(c, &mut texto, false);
        });
        let ultimo = cambios[cambios.len() - 1];
        if !Cambio::cuadra(ultimo, &texto) {
            // Algo falta en medio: otra vez, y solo con lo que encaja de verdad.
            texto = antes();
            cambios.iter().for_each(|c| {
                Cambio::aplicar(c, &mut texto, true);
            });
            todas &= Cambio::cuadra(ultimo, &texto);
        }
        match texto {
            Some(t) => mapa.insert(clave.into(), String::from_utf16_lossy(&t)),
            None => mapa.remove(clave),
        };
    }
    todas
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

/// Un antivirus o una copia de seguridad que está mirando un archivo lo suelta enseguida: se vuelve a probar un momento.
/// (32 y 33 son los de Windows para «lo tiene otro», que la biblioteca no traduce a ninguna clase.)
pub fn con_paciencia<T>(hacer: impl Fn() -> io::Result<T>) -> io::Result<T> {
    insistir(10, hacer)
}

fn insistir<T>(veces: u32, hacer: impl Fn() -> io::Result<T>) -> io::Result<T> {
    let mut intentos = 0;
    loop {
        match hacer() {
            Err(e) if intentos < veces && (e.kind() == io::ErrorKind::PermissionDenied || cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33))) => {
                intentos += 1;
                std::thread::sleep(Duration::from_millis(25));
            }
            otro => return otro,
        }
    }
}

/// Lo que hay en un archivo; nada, si no existe. Si está y no se deja leer, el error: no es lo mismo que vacío. Se insiste
/// más que al escribir: sin leerlo no se puede empezar.
fn leer(f: &Path) -> io::Result<Vec<u8>> {
    match insistir(if cfg!(test) { 4 } else { 80 }, || fs::read(f)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        otro => otro,
    }
}

/// La foto de un archivo, si está entera.
fn leer_foto(f: &Path) -> io::Result<Option<Foto>> {
    Ok(entender(leer(f)?))
}

fn entender(bytes: Vec<u8>) -> Option<Foto> {
    let texto = String::from_utf8(bytes).ok()?;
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

/// `[largo, 4 bytes][crc32, 4 bytes][n, cuándo, cambios]`. Y cuánto ocupa.
fn leer_lote(bytes: &[u8]) -> Option<(Lote, usize)> {
    let u32_en = |i: usize| bytes.get(i..i + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    let (largo, crc) = (u32_en(0)? as usize, u32_en(4)?);
    let cuerpo = bytes.get(8..8usize.checked_add(largo)?)?;
    if cuerpo.first() != Some(&b'[') || cuerpo.last() != Some(&b']') || crc32(cuerpo) != crc {
        return None;
    }
    let Value::Array(mut lote) = serde_json::from_slice(cuerpo).ok()? else { return None };
    let (cambios, n) = (lote.pop()?, lote.first()?.as_u64()?);
    Some((Lote { n, cambios }, 8 + largo))
}

struct Diario {
    lotes: Vec<Lote>,
    /// Hasta dónde llega el último lote bueno.
    hasta: u64,
    /// Había algo ilegible con lotes buenos detrás: no es un corte, es un daño.
    roto: bool,
}

/// Los lotes de un diario. Lo que quedó a medias al final (un corte) no cuenta; de un daño en medio, se salta lo ilegible.
fn leer_diario(f: &Path) -> io::Result<Diario> {
    let bytes = leer(f)?;
    let mut d = Diario { lotes: Vec::new(), hasta: 0, roto: false };
    let mut i = 0;
    while i + 8 < bytes.len() {
        let Some((lote, ocupa)) = leer_lote(&bytes[i..]) else {
            i += 1;
            continue;
        };
        d.roto |= i as u64 != d.hasta;
        i += ocupa;
        d.hasta = i as u64;
        d.lotes.push(lote);
    }
    Ok(d)
}

/// Lo que hay en la caja. Si algo no estaba bien, qué. Un archivo que está y no se deja leer es un error: empezar sin lo que
/// no se conoce, y escribir detrás, sería perderlo.
pub fn abrir(dir: &Path) -> io::Result<(Foto, Option<String>)> {
    let mut aviso = None;
    // La buena es la más nueva de las que se leen enteras: un corte mientras se hacía otra puede haber dejado cualquiera. Entender una
    // son megas, así que se empieza por la que dice ser la más nueva, y casi siempre basta.
    let mut fotos = Vec::new();
    for f in [FOTO, NUEVA, ANTES] {
        let bytes = leer(&dir.join(f))?;
        fotos.push((bytes.split(|b| *b == b' ').nth(1).and_then(|n| std::str::from_utf8(n).ok()?.parse::<u64>().ok()), bytes));
    }
    fotos.sort_by_key(|(n, _)| std::cmp::Reverse(*n));
    let foto = fotos.into_iter().find_map(|(_, bytes)| entender(bytes)).or_else(|| {
        let copia = copias(dir).into_iter().rev().find_map(|c| leer_foto(&dir.join(c.nombre())).ok()?.map(|f| (c.dia, f)));
        if let Some((dia, _)) = &copia {
            aviso = Some(format!("copia del día {dia}"));
        } else if dir.join(FOTO).exists() || dir.join(ANTES).exists() {
            aviso = Some("nada: no quedaba ninguna foto legible".into());
        }
        copia.map(|(_, f)| f)
    });
    let Foto { n, mut mapa } = foto.unwrap_or_default();
    let mut lotes = Vec::new();
    for nombre in [DIARIO_ANTES, DIARIO] {
        let diario = leer_diario(&dir.join(nombre))?;
        if diario.roto {
            aviso.get_or_insert_with(|| format!("{nombre}, con un trozo ilegible"));
        }
        lotes.extend(diario.lotes.into_iter().filter(|l| l.n > n));
    }
    let hueco = lotes.iter().zip(n + 1..).position(|(l, toca)| l.n != toca);
    if !rehacer(&mut mapa, &lotes, hueco.unwrap_or(usize::MAX)) || hueco.is_some() {
        aviso.get_or_insert_with(|| "el diario, con un hueco".into());
    }
    Ok((Foto { n: lotes.last().map_or(n, |l| l.n), mapa }, aviso))
}

/// El diario abierto por donde va, listo para el siguiente lote.
pub struct Abierto {
    archivo: File,
    n: u64,
    pub largo: u64,
    /// A partir de qué tamaño se intenta otra foto.
    pub otra_foto: u64,
    /// De cada texto, la huella del que está escrito.
    huellas: HashMap<String, u32>,
}

pub fn para_escribir(dir: &Path) -> io::Result<Abierto> {
    fs::create_dir_all(dir)?;
    // Un corte a mitad de una foto deja las piezas cambiadas de sitio (se leen bien igual): se acaba aquella antes de
    // seguir. Son cambios de nombre: no hace falta sitio. Y si no se puede, no pasa nada.
    if dir.join(NUEVA).exists() {
        let de = |f: &str| leer_foto(&dir.join(f)).map(|f| f.map(|f| f.n));
        let _ = if de(NUEVA)? > de(FOTO)? { girar(dir) } else { fs::remove_file(dir.join(NUEVA)) };
    }
    let (foto, _) = abrir(dir)?;
    let Diario { hasta: largo, .. } = leer_diario(&dir.join(DIARIO))?;
    // No «al final»: por donde toca. Un lote que se quedó a medias (sin sitio) se pisa con el siguiente.
    let archivo = con_paciencia(|| OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(DIARIO)))?;
    let _ = archivo.set_len(largo);
    let huellas = foto.mapa.iter().map(|(k, v)| (k.clone(), huella(v.encode_utf16()))).collect();
    Ok(Abierto { archivo, n: foto.n, largo, otra_foto: largo + DIARIO_MAX, huellas })
}

impl Abierto {
    /// ¿Son estos cambios para lo que hay escrito? Un parche sobre un texto que ya es otro no lo es.
    pub fn al_dia(&self, cambios: &[Value]) -> bool {
        cambios.iter().all(|c| !Cambio::es_parche(c) || self.huellas.get(Cambio::clave(c)).is_some_and(|h| c[5] == *h))
    }

    /// Añade un lote. Si falla, no ha entrado: lo siguiente se escribe encima.
    pub fn anotar(&mut self, cambios: &[Value], cuando: u64) -> io::Result<()> {
        let cuerpo = serde_json::to_string(&(self.n + 1, cuando, cambios))?;
        let mut bytes = Vec::with_capacity(cuerpo.len() + 8);
        bytes.extend_from_slice(&(cuerpo.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&crc32(cuerpo.as_bytes()).to_le_bytes());
        bytes.extend_from_slice(cuerpo.as_bytes());
        self.archivo.seek(SeekFrom::Start(self.largo))?;
        if let Err(e) = self.archivo.write_all(&bytes) {
            let _ = self.archivo.set_len(self.largo);
            return Err(e);
        }
        self.n += 1;
        self.largo += bytes.len() as u64;
        for c in cambios {
            let (clave, nueva) = (Cambio::clave(c), c[1].as_str().map(|t| huella(t.encode_utf16())).or_else(|| c[4].as_u64().map(|h| h as u32)));
            match nueva {
                Some(h) => self.huellas.insert(clave.into(), h),
                None => self.huellas.remove(clave),
            };
        }
        Ok(())
    }

    /// Otra mano sobre el mismo archivo, para llevarlo al plato sin hacer esperar a quien escribe.
    pub fn otro(&self) -> Option<File> {
        self.archivo.try_clone().ok()
    }
}

/// Cambia un archivo de nombre, pisando el que hubiera.
pub fn mover(de: &Path, a: &Path) -> io::Result<()> {
    con_paciencia(|| fs::rename(de, a))
}

/// Lo escrito, al plato del disco. En las pruebas no: ahí no se va la luz, y son miles de archivos.
pub fn al_plato(f: &File) -> io::Result<()> {
    if cfg!(test) { Ok(()) } else { f.sync_all() }
}

/// Un archivo entero o el de antes, nunca medio.
pub fn escribir(ruta: &Path, bytes: &[u8]) -> io::Result<()> {
    let nuevo = ruta.with_extension("nuevo");
    let hecho = (|| {
        let mut f = File::create(&nuevo)?;
        f.write_all(bytes)?;
        al_plato(&f)
    })();
    hecho.and_then(|()| mover(&nuevo, ruta)).inspect_err(|_| {
        let _ = fs::remove_file(&nuevo);
    })
}

/// La foto, en `foto.nueva`, y releída: un disco que miente se descubre ahora y no dentro de meses. Si no sale, no queda
/// nada: media foto solo ocuparía el sitio que hace falta para seguir escribiendo.
fn revelar(dir: &Path, foto: &Foto) -> io::Result<()> {
    let tinta = dir.join(TINTA);
    let cuerpo = serde_json::to_string(&foto.mapa)?;
    let hecho = (|| {
        let mut f = File::create(&tinta)?;
        write!(f, "{MARCA} {} {:08x}\n", foto.n, crc32(cuerpo.as_bytes()))?;
        f.write_all(cuerpo.as_bytes())?;
        f.sync_all()?;
        drop(f);
        if leer_foto(&tinta)?.as_ref() == Some(foto) { Ok(()) } else { Err(io::Error::new(io::ErrorKind::InvalidData, "la foto no se lee como se escribió")) }
    })();
    hecho.and_then(|()| mover(&tinta, &dir.join(NUEVA))).inspect_err(|_| {
        let _ = fs::remove_file(&tinta);
    })
}

/// La foto nueva ocupa su sitio. La anterior y su diario se quedan de repuesto.
fn girar(dir: &Path) -> io::Result<()> {
    for (de, a) in [(DIARIO, DIARIO_ANTES), (FOTO, ANTES), (NUEVA, FOTO)] {
        match mover(&dir.join(de), &dir.join(a)) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            otro => otro?,
        }
    }
    al_directorio(dir)
}

/// En Android, un cambio de nombre no está en el plato hasta que lo está su carpeta.
pub fn al_directorio(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    let _ = dir;
    Ok(())
}

/// Otra foto, y el diario empieza de cero.
pub fn fotografiar(dir: &Path, foto: &Foto) -> io::Result<()> {
    revelar(dir, foto)?;
    girar(dir)
}

/// Esta foto y nada más: ni la anterior, ni diarios, ni copias. (Los archivos de la persona, que están en su carpeta, no se tocan.)
pub fn reemplazar(dir: &Path, foto: &Foto) -> io::Result<()> {
    revelar(dir, foto)?;
    mover(&dir.join(NUEVA), &dir.join(FOTO))?;
    for resto in fs::read_dir(dir)?.flatten().filter(|e| e.file_name() != FOTO && !e.path().is_dir()) {
        con_paciencia(|| fs::remove_file(resto.path()))?;
    }
    al_directorio(dir)
}

/// Lo que hay, con estos cambios, y sin que quede nada de lo de antes. `false`: no eran para lo que hay.
pub fn sin_rastro(dir: &Path, cambios: &[Value]) -> io::Result<bool> {
    let Foto { n, mut mapa } = abrir(dir)?.0;
    for c in cambios {
        let mut texto = mapa.remove(Cambio::clave(c)).map(|t| t.encode_utf16().collect());
        if !Cambio::aplicar(c, &mut texto, true) {
            return Ok(false);
        }
        mapa.extend(texto.map(|t| (Cambio::clave(c).to_string(), String::from_utf16_lossy(&t))));
    }
    reemplazar(dir, &Foto { n: n + 1, mapa })?;
    Ok(true)
}

// ------------------------------------------------------------
// Una copia por día, y una por semana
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
    let n = leer_foto(&dir.join(FOTO))?.ok_or(io::ErrorKind::InvalidData)?.n;
    // Con otro nombre hasta que esté entera: una copia cortada no puede pasar por buena.
    let provisional = dir.join(COPIA_NUEVA);
    fs::copy(dir.join(FOTO), &provisional).and_then(|_| mover(&provisional, &dir.join(Copia { n, dia }.nombre()))).inspect_err(|_| {
        let _ = fs::remove_file(&provisional);
    })?;
    // Las `cuantas` últimas y, de las de antes, una por semana: lo de hace un mes también se puede recuperar.
    let todas = copias(dir);
    let (mut semana, mut quedan) = (None, SEMANAS);
    for vieja in todas[..todas.len().saturating_sub(cuantas)].iter().rev() {
        if quedan > 0 && semana != Some(vieja.dia / 7) {
            semana = Some(vieja.dia / 7);
            quedan -= 1;
        } else {
            let _ = fs::remove_file(dir.join(vieja.nombre()));
        }
    }
    Ok(())
}
