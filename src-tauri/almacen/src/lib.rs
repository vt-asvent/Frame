//! Donde Frame guarda el trabajo de cada persona.
//!
//! Antes vivía en el `localStorage` del motor web: cinco millones de letras de
//! tope, un apagón se llevaba hasta el último minuto y nadie avisaba de que algo
//! no había cabido. Aquí cada persona tiene su carpeta («caja»), con dos piezas:
//!
//! - `foto`: todo lo suyo, comprobado al escribirlo;
//! - `diario`: los cambios desde esa foto, uno detrás de otro.
//!
//! Un cambio entra en el diario antes de que la pantalla diga que está guardado
//! (un cierre brusco no se lleva nada) y llega al plato del disco a los 100 ms (un
//! apagón se lleva, como mucho, eso). Cada lote entra entero o no entra: culminar
//! una tarea son cuatro cosas, y nunca se queda en dos.
//!
//! Cuando el diario crece se hace otra foto. En ningún momento hay una sola copia
//! buena: la anterior y su diario se quedan hasta la siguiente vuelta, así que
//! cualquier archivo que aparezca roto se rehace con los demás. Y una copia por
//! día, siete días, por si lo que estaba mal era lo guardado.
//!
//! Este crate no sabe qué guarda: son nombres y textos. Quién es cada persona lo
//! dice el nombre (`tareas_<id>`), y lo reparte el puente de la página (puente.js).

mod diario;
mod puente;

pub use puente::{inyectar, Puente, RUTA};

use diario::{Abierto, Cambio, Foto};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Lo que guarda una caja: nombre y texto.
pub type Mapa = BTreeMap<String, String>;

/// Lo de este equipo y de nadie en particular (el tema, quién entró por última vez).
pub const EQUIPO: &str = "equipo";

/// Con un diario así se hace otra foto.
const DIARIO_MAX: u64 = 1024 * 1024;
/// Lo que puede tardar un cambio en llegar al plato del disco.
const AL_PLATO: Duration = Duration::from_millis(100);
const COPIAS: usize = 7;
const DIA_MS: u128 = 86_400_000;

/// Por qué no se guardó. La página lo enseña: nunca se calla.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Falla {
    /// No cabe: ni Frame ni nadie puede escribir en ese disco.
    SinEspacio,
    /// Cualquier otra cosa (permisos, un antivirus, el disco que falla).
    Disco,
    /// El lote no tiene la forma acordada.
    Lote,
}

impl From<io::Error> for Falla {
    fn from(e: io::Error) -> Self {
        // 112 y 39: ERROR_DISK_FULL y ERROR_HANDLE_DISK_FULL (Windows). 28 y 122: ENOSPC y EDQUOT.
        let lleno = match e.raw_os_error() {
            Some(n) if cfg!(windows) => n == 112 || n == 39,
            Some(n) => n == 28 || n == 122,
            None => false,
        };
        if lleno {
            Falla::SinEspacio
        } else {
            Falla::Disco
        }
    }
}

/// Lo que se encontró al abrir y no estaba bien.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Aviso {
    pub caja: String,
    /// Se rehízo con la foto anterior o con una copia de hace días.
    pub de: String,
}

#[derive(Default)]
struct Turno {
    /// El diario de cada caja, abierto por el final desde su primer cambio.
    diarios: HashMap<PathBuf, Abierto>,
    /// Las que tienen algo que aún no está en el plato.
    sucias: Vec<PathBuf>,
}

pub struct Almacen {
    raiz: PathBuf,
    /// Una escritura cada vez.
    turno: Mutex<Turno>,
    aviso: Arc<(Mutex<bool>, Condvar)>,
}

fn nombre_valido(caja: &str) -> bool {
    caja == EQUIPO || (caja.len() == 36 && caja.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
}

fn ahora_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

impl Almacen {
    /// `raiz`: la carpeta `datos` de Frame.
    pub fn abrir(raiz: impl Into<PathBuf>) -> Arc<Self> {
        let yo = Arc::new(Self { raiz: raiz.into(), turno: Mutex::default(), aviso: Arc::default() });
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
        self.raiz.join(EQUIPO).join("foto").exists() || self.raiz.join(EQUIPO).join("foto.antes").exists()
    }

    pub fn cajas(&self) -> Vec<String> {
        let Ok(lista) = fs::read_dir(&self.raiz) else { return Vec::new() };
        let mut nombres: Vec<String> = lista.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| nombre_valido(n)).collect();
        nombres.sort();
        nombres
    }

    /// Todo lo guardado, junto, y lo que hubo que rehacer.
    pub fn leer(&self) -> (Mapa, Vec<Aviso>) {
        let _turno = self.turno.lock().unwrap();
        let (mut todo, mut avisos) = (Mapa::new(), Vec::new());
        for caja in self.cajas() {
            let (foto, de) = diario::abrir(&self.raiz.join(&caja));
            if let Some(de) = de {
                avisos.push(Aviso { caja: caja.clone(), de });
            }
            todo.extend(foto.mapa);
        }
        (todo, avisos)
    }

    /// Un lote: por cada caja, sus cambios. Al volver sin error, está escrito.
    pub fn guardar(&self, lote: &str) -> Result<(), Falla> {
        let lote: serde_json::Value = serde_json::from_str(lote).map_err(|_| Falla::Lote)?;
        let cajas = lote.as_object().ok_or(Falla::Lote)?;
        // Primero se mira entero: un lote a medias no debe dejar una caja escrita y otra no.
        for (caja, cambios) in cajas {
            let lista = cambios.as_array().ok_or(Falla::Lote)?;
            if !nombre_valido(caja) || !lista.iter().all(Cambio::valido) {
                return Err(Falla::Lote);
            }
        }
        let mut turno = self.turno.lock().unwrap();
        for (caja, cambios) in cajas {
            let dir = self.raiz.join(caja);
            if !turno.diarios.contains_key(&dir) {
                turno.diarios.insert(dir.clone(), diario::para_escribir(&dir)?);
            }
            let abierto = turno.diarios.get_mut(&dir).expect("recién puesto");
            abierto.anotar(cambios, ahora_ms())?;
            if abierto.largo > DIARIO_MAX {
                // Si no se puede (sin sitio para la foto nueva), el diario sigue creciendo: nada se pierde.
                turno.diarios.remove(&dir);
                let _ = self.fotografiar(&dir);
            }
            if !turno.sucias.contains(&dir) {
                turno.sucias.push(dir);
            }
        }
        drop(turno);
        let (hay, señal) = &*self.aviso;
        *hay.lock().unwrap() = true;
        señal.notify_one();
        Ok(())
    }

    /// La primera vez: todo lo que había en el motor web, de golpe y comprobado.
    pub fn mudar(&self, todo: &str) -> Result<(), Falla> {
        let cajas: BTreeMap<String, Mapa> = serde_json::from_str(todo).map_err(|_| Falla::Lote)?;
        if !cajas.contains_key(EQUIPO) || !cajas.keys().all(|c| nombre_valido(c)) {
            return Err(Falla::Lote);
        }
        let _turno = self.turno.lock().unwrap();
        // La del equipo, la última: es la que dice que la mudanza acabó.
        for (caja, mapa) in cajas.iter().filter(|(c, _)| *c != EQUIPO).chain(cajas.get_key_value(EQUIPO)) {
            let dir = self.raiz.join(caja);
            fs::create_dir_all(&dir)?;
            diario::fotografiar(&dir, &Foto { n: 1, mapa: mapa.clone() })?;
        }
        Ok(())
    }

    /// La persona eliminó su cuenta: su carpeta, entera, con sus copias.
    pub fn olvidar(&self, caja: &str) -> Result<(), Falla> {
        if caja == EQUIPO || !nombre_valido(caja) {
            return Err(Falla::Lote);
        }
        let mut turno = self.turno.lock().unwrap();
        let dir = self.raiz.join(caja);
        turno.sucias.retain(|d| *d != dir);
        turno.diarios.remove(&dir);
        match fs::remove_dir_all(&dir) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    /// Lo escrito, al plato del disco. También al salir de Frame.
    pub fn al_plato(&self) {
        let mut turno = self.turno.lock().unwrap();
        for dir in std::mem::take(&mut turno.sucias) {
            if let Some(abierto) = turno.diarios.get(&dir) {
                let _ = abierto.al_plato();
            }
        }
    }

    fn fotografiar(&self, dir: &Path) -> io::Result<()> {
        let (foto, _) = diario::abrir(dir);
        diario::fotografiar(dir, &foto)?;
        diario::copia_del_dia(dir, (ahora_ms() / DIA_MS) as u64, COPIAS)
    }

    /// Una foto al día aunque el diario sea pequeño: así hay copia de cada día en que se usó Frame.
    pub fn foto_del_dia(&self) {
        let mut turno = self.turno.lock().unwrap();
        let hoy = (ahora_ms() / DIA_MS) as u64;
        for caja in self.cajas() {
            let dir = self.raiz.join(&caja);
            if !diario::hay_copia(&dir, hoy) {
                turno.diarios.remove(&dir);
                let _ = self.fotografiar(&dir);
            }
        }
    }
}

#[cfg(test)]
mod pruebas;
