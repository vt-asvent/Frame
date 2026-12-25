//! Donde Frame guarda el trabajo de cada persona.
//!
//! Antes vivía en el `localStorage` del motor web: cinco millones de letras de tope, un apagón se llevaba hasta el último
//! minuto y nadie avisaba de que algo no había cabido. Aquí cada persona tiene su carpeta («caja»), con dos piezas:
//!
//! - `foto`: todo lo suyo, comprobado al escribirlo;
//! - `diario`: los cambios desde esa foto, uno detrás de otro.
//!
//! Un cambio entra en el diario antes de que la pantalla diga que está guardado (un cierre brusco no se lleva nada) y llega
//! al plato del disco a los 100 ms (un apagón se lleva, como mucho, eso). Cada lote entra entero o no entra: culminar una
//! tarea son cuatro cosas, y nunca se queda en dos.
//!
//! Cuando el diario crece se hace otra foto. En ningún momento hay una sola copia buena: la anterior y su diario se quedan
//! hasta la siguiente vuelta, así que cualquier archivo que aparezca roto se rehace con los demás. Y una copia por día,
//! siete días, por si lo que estaba mal era lo guardado.
//!
//! Dos cajas no son de nadie: `equipo` (el tema, quién entró por última vez) y `llaves` (la sesión), que no guarda ni
//! historia ni copias: una sesión cerrada no puede seguir en un archivo de hace tres días.
//!
//! Lo que pesa (canciones, grabaciones, fotos) va aparte, cada cosa en su archivo: archivos.rs.
//!
//! El almacén no sabe qué guarda: son nombres y textos. De quién es cada uno lo dice su nombre (`tareas_<id>`), y lo
//! reparte el puente de la página (puente.js).

#[cfg(feature = "app")]
pub mod app;
pub mod archivos;
mod diario;
mod puente;

pub use puente::{inyectar, Puente, RUTA, VER};

use diario::{Abierto, Cambio, Foto};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Lo que guarda una caja: nombre y texto.
pub type Mapa = BTreeMap<String, String>;

pub const EQUIPO: &str = "equipo";
pub const LLAVES: &str = "llaves";

/// Con un diario así se hace otra foto.
const DIARIO_MAX: u64 = 1024 * 1024;
/// Lo que puede tardar un cambio en llegar al plato del disco.
const AL_PLATO: Duration = Duration::from_millis(100);
const COPIAS: usize = 7;
const DIA_MS: u64 = 86_400_000;
/// Lo que se conserva el almacén del motor web después de mudarse.
const VIEJO_MS: u64 = 30 * DIA_MS;
/// Otra Frame que se está cerrando suelta el candado enseguida.
const CANDADO: Duration = Duration::from_secs(10);

/// Por qué no se guardó. La página lo enseña: nunca se calla.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Falla {
    /// No cabe: ni Frame ni nadie puede escribir en ese disco.
    SinEspacio,
    /// Cualquier otra cosa (permisos, un antivirus, el disco que falla).
    Disco,
    /// El lote no tiene la forma acordada.
    Lote,
    /// Un parche sobre un texto que otra ventana ya cambió: hay que mandarlo entero.
    Viejo,
}

impl From<io::Error> for Falla {
    fn from(e: io::Error) -> Self {
        match e.kind() {
            io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => Falla::SinEspacio,
            _ => Falla::Disco,
        }
    }
}

/// Una caja que al abrirla no estaba bien, y con qué se rehízo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Aviso {
    pub caja: String,
    pub de: String,
}

/// Todo lo guardado, como lo recibe una página al abrirse.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Todo {
    pub mapa: Mapa,
    /// Hasta qué lote incluye.
    pub n: u64,
    pub avisos: Vec<Aviso>,
}

#[derive(Default)]
struct Turno {
    /// El diario de cada caja, abierto por el final desde su primer cambio.
    diarios: HashMap<PathBuf, Abierto>,
    /// Las que tienen algo que aún no está en el plato.
    sucias: Vec<PathBuf>,
    /// Los lotes de esta vez, y cuál tocó por última vez cada nombre: así se sabe si un parche es de lo que hay.
    n: u64,
    tocado: HashMap<String, u64>,
}

pub struct Almacen {
    raiz: PathBuf,
    /// Una escritura cada vez.
    turno: Mutex<Turno>,
    aviso: Arc<(Mutex<bool>, Condvar)>,
    /// Mientras viva, ninguna otra Frame escribe aquí. Sin él no se escribe: dos a la vez se pisarían los diarios.
    _candado: Option<File>,
}

fn nombre_valido(caja: &str) -> bool {
    caja == EQUIPO || caja == LLAVES || es_persona(caja)
}

/// El id de una cuenta (un UUID) o el de un invitado (doce cifras).
pub(crate) fn es_persona(caja: &str) -> bool {
    match caja.len() {
        12 => caja.bytes().all(|b| b.is_ascii_digit()),
        36 => caja.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'),
        _ => false,
    }
}

pub(crate) fn ahora_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn candado(raiz: &Path) -> Option<File> {
    fs::create_dir_all(raiz).ok()?;
    let f = OpenOptions::new().create(true).truncate(false).write(true).open(raiz.join("candado")).ok()?;
    let desde = Instant::now();
    loop {
        match f.try_lock() {
            Ok(()) => return Some(f),
            Err(fs::TryLockError::WouldBlock) if desde.elapsed() < CANDADO => std::thread::sleep(Duration::from_millis(50)),
            Err(fs::TryLockError::WouldBlock) => return None,
            // Un disco que no sabe de candados no puede dejar a nadie sin guardar.
            Err(fs::TryLockError::Error(_)) => return Some(f),
        }
    }
}

impl Almacen {
    /// `raiz`: la carpeta `datos` de Frame.
    pub fn abrir(raiz: impl Into<PathBuf>) -> Arc<Self> {
        let raiz = raiz.into();
        let yo = Arc::new(Self { _candado: candado(&raiz), raiz, turno: Mutex::default(), aviso: Arc::default() });
        // Quien lleva al plato lo que ya está escrito. Se va solo cuando nadie usa el almacén.
        let (debil, aviso) = (Arc::downgrade(&yo), yo.aviso.clone());
        std::thread::spawn(move || loop {
            {
                let (hay, señal) = &*aviso;
                let mut hay = hay.lock().unwrap();
                while !*hay {
                    let (vuelta, _) = señal.wait_timeout(hay, Duration::from_secs(60)).unwrap();
                    hay = vuelta;
                    if debil.strong_count() == 0 {
                        return;
                    }
                }
                *hay = false;
            }
            std::thread::sleep(AL_PLATO);
            match debil.upgrade() {
                Some(yo) => yo.al_plato(),
                None => return,
            }
        });
        yo
    }

    /// ¿Se usó ya? Si no, lo de la persona sigue en el motor web y hay que mudarlo.
    pub fn estrenado(&self) -> bool {
        ["foto", "foto.antes", "foto.nueva"].iter().any(|f| self.raiz.join(EQUIPO).join(f).exists())
    }

    /// ¿Se conserva todavía lo que había en el motor web?
    pub fn queda_lo_viejo(&self) -> bool {
        let desde = fs::read_to_string(self.raiz.join("mudado")).ok().and_then(|t| t.trim().parse::<u64>().ok());
        // Sin fecha no se sabe: se conserva. Con el reloj atrasado, también.
        desde.is_none_or(|d| ahora_ms() < d.saturating_add(VIEJO_MS))
    }

    pub fn cajas(&self) -> Vec<String> {
        let Ok(lista) = fs::read_dir(&self.raiz) else { return Vec::new() };
        let mut nombres: Vec<String> = lista.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| nombre_valido(n)).collect();
        nombres.sort();
        nombres
    }

    /// Todo lo guardado, junto, y lo que hubo que rehacer.
    pub fn leer(&self) -> Todo {
        let turno = self.turno.lock().unwrap();
        let mut todo = Todo { n: turno.n, ..Todo::default() };
        for caja in self.cajas() {
            let (foto, de) = diario::abrir(&self.raiz.join(&caja));
            if let Some(de) = de {
                todo.avisos.push(Aviso { caja: caja.clone(), de });
            }
            todo.mapa.extend(foto.mapa);
        }
        todo
    }

    /// Un lote: por cada caja, sus cambios. Al volver sin error, está escrito. Devuelve su número.
    pub fn guardar(&self, lote: &str) -> Result<u64, Falla> {
        let lote: serde_json::Value = serde_json::from_str(lote).map_err(|_| Falla::Lote)?;
        let cajas = lote.as_object().ok_or(Falla::Lote)?;
        if self._candado.is_none() {
            return Err(Falla::Disco);
        }
        let mut turno = self.turno.lock().unwrap();
        // Primero se mira entero: un lote a medias no debe dejar una caja escrita y otra no.
        for (caja, cambios) in cajas {
            let lista = cambios.as_array().ok_or(Falla::Lote)?;
            if !nombre_valido(caja) || !lista.iter().all(Cambio::valido) {
                return Err(Falla::Lote);
            }
            if !lista.iter().all(|c| Cambio::al_dia(c, &turno.tocado)) {
                return Err(Falla::Viejo);
            }
        }
        for (caja, cambios) in cajas {
            let dir = self.raiz.join(caja);
            if caja == LLAVES {
                fs::create_dir_all(&dir)?;
                diario::sin_rastro(&dir, Some(cambios))?;
                continue;
            }
            if !turno.diarios.contains_key(&dir) {
                turno.diarios.insert(dir.clone(), diario::para_escribir(&dir)?);
            }
            let abierto = turno.diarios.get_mut(&dir).expect("recién puesto");
            abierto.anotar(cambios, ahora_ms())?;
            if abierto.largo > DIARIO_MAX {
                // Si no se puede (sin sitio para la foto nueva), el diario sigue creciendo: nada se pierde.
                turno.diarios.remove(&dir);
                let _ = fotografiar(&dir);
            } else if !turno.sucias.contains(&dir) {
                turno.sucias.push(dir);
            }
        }
        turno.n += 1;
        let n = turno.n;
        for clave in cajas.values().flat_map(Cambio::claves) {
            turno.tocado.insert(clave.into(), n);
        }
        drop(turno);
        let (hay, señal) = &*self.aviso;
        *hay.lock().unwrap() = true;
        señal.notify_one();
        Ok(n)
    }

    /// La primera vez: todo lo que había en el motor web, de golpe y comprobado.
    pub fn mudar(&self, todo: &str) -> Result<(), Falla> {
        let mut cajas: BTreeMap<String, Mapa> = serde_json::from_str(todo).map_err(|_| Falla::Lote)?;
        let equipo = cajas.remove(EQUIPO).ok_or(Falla::Lote)?;
        if !cajas.keys().all(|c| nombre_valido(c)) {
            return Err(Falla::Lote);
        }
        if self._candado.is_none() {
            return Err(Falla::Disco);
        }
        let _turno = self.turno.lock().unwrap();
        diario::escribir(&self.raiz.join("mudado"), ahora_ms().to_string().as_bytes())?;
        // La del equipo, la última: es la que dice que la mudanza acabó.
        for (caja, mapa) in cajas.into_iter().chain([(EQUIPO.to_string(), equipo)]) {
            let dir = self.raiz.join(caja);
            fs::create_dir_all(&dir)?;
            diario::fotografiar(&dir, &Foto { n: 1, mapa })?;
        }
        Ok(())
    }

    /// La persona eliminó su cuenta: su carpeta entera, con sus copias. Y del equipo queda lo de ahora, sin historia: ahí
    /// estuvieron su nombre y su correo.
    pub fn olvidar(&self, caja: &str) -> Result<(), Falla> {
        if !es_persona(caja) {
            return Err(Falla::Lote);
        }
        let mut turno = self.turno.lock().unwrap();
        for nombre in [caja, EQUIPO] {
            let dir = self.raiz.join(nombre);
            turno.sucias.retain(|d| *d != dir);
            turno.diarios.remove(&dir);
        }
        borrar_carpeta(&self.raiz.join(caja))?;
        let equipo = self.raiz.join(EQUIPO);
        if equipo.exists() {
            diario::sin_rastro(&equipo, None)?;
        }
        Ok(())
    }

    /// Todo, de todos (la única persona del equipo eliminó su cuenta). Queda una caja vacía: Frame sabe que ya se mudó.
    pub fn vaciar(&self) -> Result<(), Falla> {
        let mut turno = self.turno.lock().unwrap();
        turno.diarios.clear();
        turno.sucias.clear();
        for caja in self.cajas().iter().filter(|c| *c != EQUIPO) {
            borrar_carpeta(&self.raiz.join(caja))?;
        }
        let equipo = self.raiz.join(EQUIPO);
        fs::create_dir_all(&equipo)?;
        // Primero la vacía y después lo demás: un corte aquí no puede dejar a Frame como recién instalada.
        diario::reemplazar(&equipo, &Foto { n: diario::abrir(&equipo).0.n + 1, mapa: Mapa::new() })?;
        Ok(())
    }

    /// La carpeta de una caja. (En la de cada persona están también sus archivos.)
    pub fn carpeta(&self, caja: &str) -> PathBuf {
        self.raiz.join(caja)
    }

    pub fn raiz(&self) -> &Path {
        &self.raiz
    }

    /// Los archivos de cada persona que tiene algo aquí.
    pub fn archivos(&self) -> BTreeMap<String, archivos::Lista> {
        self.cajas().into_iter().filter(|c| es_persona(c)).map(|c| (archivos::lista(&self.raiz.join(&c)), c)).filter(|(l, _)| !l.is_empty()).map(|(l, c)| (c, l)).collect()
    }

    /// Lo escrito, al plato del disco. También al salir de Frame.
    pub fn al_plato(&self) {
        let archivos: Vec<File> = {
            let mut turno = self.turno.lock().unwrap();
            let sucias = std::mem::take(&mut turno.sucias);
            sucias.iter().filter_map(|dir| turno.diarios.get(dir)?.otro()).collect()
        };
        // Fuera del turno: un disco lento no hace esperar a quien escribe.
        for archivo in archivos {
            let _ = archivo.sync_data();
        }
    }

    /// Una copia al día aunque el diario sea pequeño: así la hay de cada día en que se usó Frame.
    pub fn copia_del_dia(&self) {
        for caja in self.cajas().iter().filter(|c| es_persona(c)) {
            archivos::barrer(&self.raiz.join(caja));
        }
        let mut turno = self.turno.lock().unwrap();
        for caja in self.cajas().iter().filter(|c| *c != LLAVES) {
            let dir = self.raiz.join(caja);
            if !diario::hay_copia(&dir, ahora_ms() / DIA_MS) {
                turno.diarios.remove(&dir);
                let _ = fotografiar(&dir);
            }
        }
    }
}

fn fotografiar(dir: &Path) -> io::Result<()> {
    diario::fotografiar(dir, &diario::abrir(dir).0)?;
    diario::copia_del_dia(dir, ahora_ms() / DIA_MS, COPIAS)
}

fn borrar_carpeta(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod pruebas;
