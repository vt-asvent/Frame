//! Donde Frame guarda el trabajo de cada persona.
//!
//! Antes vivía en el `localStorage` del motor web: cinco millones de letras de tope, un apagón se llevaba hasta el último
//! minuto y nadie avisaba de que algo no había cabido. Aquí cada persona tiene su carpeta («caja»), con dos piezas:
//!
//! - `foto`: todo lo suyo, comprobado al escribirlo;
//! - `diario`: los cambios desde esa foto, uno detrás de otro.
//!
//! Un cambio entra en el diario antes de que la pantalla diga que está guardado (un cierre brusco no se lleva nada) y llega
//! al plato del disco a los 100 ms (un apagón se lleva, como mucho, eso). Cada lote es de una caja y entra entero o no entra:
//! culminar una tarea son cuatro cosas, y nunca se queda en dos. Lo que le pase a una caja no estorba a las demás.
//!
//! De una lista larga viaja solo el trozo que cambió, con la huella del texto al que se aplica y la del que resulta. Así un
//! trozo nunca cae sobre un texto que no es el suyo, y al abrir se sabe si lo rehecho es lo que la persona tenía delante.
//!
//! Cuando el diario crece se hace otra foto; si no cabe, el diario sigue. En ningún momento hay una sola copia buena: la
//! anterior y su diario se quedan hasta la siguiente vuelta, así que cualquier archivo que aparezca roto se rehace con los
//! demás. Y una copia por día, siete días, y una por semana, un mes, por si lo que estaba mal era lo guardado.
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

pub(crate) use diario::{al_plato, escribir, mover};
pub(crate) use puente::{al_azar, nombre_max};
pub use puente::{inyectar, Puente, RUTA, VER};

use diario::{con_paciencia, Abierto, Cambio, Foto};
use serde_json::Value;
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

/// En la carpeta de datos, quién escribe ([`Mando`]), cuándo acabó la mudanza y el sitio guardado para poder borrar.
const MANDO: &str = "mando";
const MUDADO: &str = "mudado";
const RESERVA: &str = "reserva";
const RESERVA_MIDE: usize = 256 * 1024;
/// En una caja: su dueño la eliminó. Ya no se ve, y lo que no se dejó borrar se borra al abrir Frame.
const BORRAR: &str = "borrar";

/// Lo que puede tardar un cambio en llegar al plato del disco.
const AL_PLATO: Duration = Duration::from_millis(100);
const COPIAS: usize = 7;
const DIA_MS: u64 = 86_400_000;
/// Lo que se conserva el almacén del motor web después de mudarse.
const VIEJO_MS: u64 = 30 * DIA_MS;
/// Lo que se espera a otra Frame que se está cerrando.
const CANDADO: Duration = if cfg!(test) { Duration::from_millis(200) } else { Duration::from_secs(10) };

/// Por qué no se guardó. La página lo enseña: nunca se calla.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Falla {
    /// No cabe: ni Frame ni nadie puede escribir en ese disco.
    SinEspacio,
    /// Cualquier otra cosa (permisos, un antivirus, el disco que falla).
    Disco,
    /// El lote no tiene la forma acordada.
    Lote,
    /// Un parche sobre un texto que ya es otro: hay que mandarlo entero.
    Viejo,
    /// Lo que había que borrar lo tiene abierto otro programa. Ya no se ve en Frame, y se termina de borrar al abrirla.
    EnUso,
    /// Aquí ya escribe otra Frame que llegó después.
    Relevada,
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
    /// Las cajas que están y no se dejaron leer: otro programa las tiene. Sin ellas no se puede empezar.
    pub sin_leer: Vec<String>,
}

#[derive(Default)]
struct Turno {
    /// El diario de cada caja, abierto por el final desde su primer cambio.
    diarios: HashMap<PathBuf, Abierto>,
    /// Las que tienen algo que aún no está en el plato.
    sucias: Vec<PathBuf>,
    /// Los lotes de esta vez: así cada ventana sabe qué es más nuevo.
    n: u64,
    /// Las que no se dejaron leer: nadie sabe qué tienen, así que tampoco se escriben.
    sin_leer: Vec<PathBuf>,
}

impl Turno {
    /// Suelta el diario de una caja: quien va a tocar sus archivos lo necesita cerrado.
    fn soltar(&mut self, dir: &Path) {
        self.sucias.retain(|d| d != dir);
        self.diarios.remove(dir);
    }
}

/// Quién escribe aquí. El candado del sistema basta casi siempre: quien termina lo suelta. Pero un proceso que se quedó a
/// medio morir no lo suelta nunca, y nadie puede pasarse el día sin guardar por él: pasado un rato, manda el último que
/// llegó. Lo deja escrito, y quien ya no se lea ahí deja de escribir (dos a la vez se pisarían los diarios).
struct Mando {
    _candado: Option<File>,
    seña: Option<String>,
}

impl Mando {
    fn tomar(raiz: &Path) -> Self {
        let _ = fs::create_dir_all(raiz);
        let candado = OpenOptions::new().create(true).truncate(false).write(true).open(raiz.join("candado")).ok();
        let desde = Instant::now();
        while candado.as_ref().is_some_and(|f| matches!(f.try_lock(), Err(fs::TryLockError::WouldBlock))) && desde.elapsed() < CANDADO {
            std::thread::sleep(Duration::from_millis(50));
        }
        let seña = format!("{}-{}", std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos()));
        // Con el disco lleno puede no caber ni esto. Entonces no se mira: vale el candado.
        let escrita = diario::escribir(&raiz.join(MANDO), seña.as_bytes()).is_ok();
        Self { _candado: candado, seña: escrita.then_some(seña) }
    }

    fn es_mio(&self, raiz: &Path) -> bool {
        self.seña.as_ref().is_none_or(|yo| fs::read_to_string(raiz.join(MANDO)).map_or(true, |quien| quien == *yo))
    }
}

pub struct Almacen {
    raiz: PathBuf,
    /// Una escritura cada vez.
    turno: Mutex<Turno>,
    aviso: Arc<(Mutex<bool>, Condvar)>,
    mando: Mando,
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

impl Almacen {
    /// `raiz`: la carpeta `datos` de Frame.
    pub fn abrir(raiz: impl Into<PathBuf>) -> Arc<Self> {
        let raiz = raiz.into();
        let yo = Arc::new(Self { mando: Mando::tomar(&raiz), raiz, turno: Mutex::default(), aviso: Arc::default() });
        yo.terminar_de_borrar();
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
        self.raiz.join(MUDADO).exists()
    }

    /// Cuándo se estrenó. Nada, si no se sabe.
    pub fn desde(&self) -> Option<u64> {
        fs::read_to_string(self.raiz.join(MUDADO)).ok()?.trim().parse().ok()
    }

    /// ¿Se conserva todavía lo que había en el motor web?
    pub fn queda_lo_viejo(&self) -> bool {
        // Sin fecha no se sabe: se conserva. Con el reloj atrasado, también.
        self.desde().is_none_or(|d| ahora_ms() < d.saturating_add(VIEJO_MS))
    }

    /// Las que se ven: las que su dueño eliminó ya no son de nadie.
    pub fn cajas(&self) -> Vec<String> {
        self.todas().into_iter().filter(|c| !self.raiz.join(c).join(BORRAR).exists()).collect()
    }

    /// Lo que su dueño eliminó cuando algo suyo estaba abierto en otro programa.
    fn terminar_de_borrar(&self) {
        for dir in self.todas().iter().map(|c| self.raiz.join(c)).filter(|d| d.join(BORRAR).exists()) {
            borrar_caja(&dir);
        }
    }

    fn todas(&self) -> Vec<String> {
        let Ok(lista) = fs::read_dir(&self.raiz) else { return Vec::new() };
        let mut nombres: Vec<String> = lista.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| nombre_valido(n)).collect();
        nombres.sort();
        nombres
    }

    /// Todo lo guardado, junto, y lo que hubo que rehacer.
    pub fn leer(&self) -> Todo {
        let mut turno = self.turno.lock().unwrap();
        let mut todo = Todo { n: turno.n, ..Todo::default() };
        turno.sin_leer.clear();
        for caja in self.cajas() {
            let dir = self.raiz.join(&caja);
            match diario::abrir(&dir) {
                Ok((foto, de)) => {
                    todo.mapa.extend(foto.mapa);
                    todo.avisos.extend(de.map(|de| Aviso { caja, de }));
                }
                Err(_) => {
                    turno.sin_leer.push(dir);
                    todo.sin_leer.push(caja);
                }
            }
        }
        todo
    }

    /// Un texto suelto de una caja.
    pub fn dato(&self, caja: &str, clave: &str) -> Option<String> {
        let _turno = self.turno.lock().unwrap();
        diario::abrir(&self.raiz.join(caja)).ok()?.0.mapa.remove(clave)
    }

    /// Cuántos lotes se han escrito desde que se abrió.
    pub(super) fn lotes(&self) -> u64 {
        self.turno.lock().unwrap().n
    }

    /// ¿Se dejan leer ya las que no se dejaban? La página, entonces, se vuelve a cargar.
    pub fn se_deja_leer(&self) -> bool {
        self.turno.lock().unwrap().sin_leer.iter().all(|dir| diario::abrir(dir).is_ok())
    }

    /// Un lote: los cambios de UNA caja. Al volver sin error está escrito, entero; con error, no entró nada. Su número.
    pub fn guardar(&self, lote: &str) -> Result<u64, Falla> {
        let lote: BTreeMap<String, Vec<Value>> = serde_json::from_str(lote).map_err(|_| Falla::Lote)?;
        let mut cajas = lote.iter();
        let (Some((caja, cambios)), None) = (cajas.next(), cajas.next()) else { return Err(Falla::Lote) };
        if !nombre_valido(caja) || !cambios.iter().all(Cambio::valido) {
            return Err(Falla::Lote);
        }
        self.puedo()?;
        let dir = self.raiz.join(caja);
        let mut turno = self.turno.lock().unwrap();
        if turno.sin_leer.contains(&dir) {
            return Err(Falla::Disco);
        }
        if caja == LLAVES {
            fs::create_dir_all(&dir)?;
            if !diario::sin_rastro(&dir, cambios)? {
                return Err(Falla::Viejo);
            }
        } else {
            if !turno.diarios.contains_key(&dir) {
                let _ = fs::remove_file(dir.join(BORRAR)); // Vuelve a ser de alguien.
                turno.diarios.insert(dir.clone(), diario::para_escribir(&dir)?);
            }
            let abierto = turno.diarios.get_mut(&dir).expect("recién puesto");
            if !abierto.al_dia(cambios) {
                return Err(Falla::Viejo);
            }
            abierto.anotar(cambios, ahora_ms())?;
            if abierto.largo > abierto.otra_foto {
                // Si no se puede (sin sitio para la foto nueva), el diario sigue creciendo: nada se pierde.
                fotografiar(&mut turno, &dir);
            } else if !turno.sucias.contains(&dir) {
                turno.sucias.push(dir);
            }
        }
        turno.n += 1;
        let n = turno.n;
        drop(turno);
        let (hay, señal) = &*self.aviso;
        *hay.lock().unwrap() = true;
        señal.notify_one();
        Ok(n)
    }

    /// Un lote que solo quita. Tiene que entrar aunque el disco esté lleno: es la manera de hacer sitio desde Frame.
    pub fn aligerar(&self, lote: &str) -> Result<u64, Falla> {
        match self.guardar(lote) {
            Err(Falla::SinEspacio) if fs::remove_file(self.raiz.join(RESERVA)).is_ok() => self.guardar(lote),
            otro => otro,
        }
    }

    fn puedo(&self) -> Result<(), Falla> {
        if self.mando.es_mio(&self.raiz) { Ok(()) } else { Err(Falla::Relevada) }
    }

    /// La primera vez: todo lo que había en el motor web, de golpe y comprobado. Hasta que no está todo no vale nada: si se
    /// corta, lo bueno sigue siendo lo del motor web, y la próxima vez se empieza de cero.
    pub fn mudar(&self, todo: &str) -> Result<(), Falla> {
        let mut cajas: BTreeMap<String, Mapa> = serde_json::from_str(todo).map_err(|_| Falla::Lote)?;
        if !cajas.contains_key(EQUIPO) || !cajas.keys().all(|c| nombre_valido(c)) {
            return Err(Falla::Lote);
        }
        self.puedo()?;
        let mut turno = self.turno.lock().unwrap();
        for resto in self.cajas() {
            cajas.entry(resto).or_default();
        }
        for (caja, mapa) in cajas {
            let dir = self.raiz.join(caja);
            turno.soltar(&dir);
            fs::create_dir_all(&dir)?;
            diario::reemplazar(&dir, &Foto { n: 1, mapa })?;
        }
        self.mudada()
    }

    fn mudada(&self) -> Result<(), Falla> {
        Ok(diario::escribir(&self.raiz.join(MUDADO), ahora_ms().to_string().as_bytes())?)
    }

    /// La persona eliminó su cuenta: su carpeta entera, con sus copias. Y del equipo queda lo de ahora, sin historia: ahí
    /// estuvieron su nombre y su correo.
    pub fn olvidar(&self, caja: &str) -> Result<(), Falla> {
        if !es_persona(caja) {
            return Err(Falla::Lote);
        }
        self.puedo()?;
        let mut turno = self.turno.lock().unwrap();
        let (suya, equipo) = (self.raiz.join(caja), self.raiz.join(EQUIPO));
        turno.soltar(&suya);
        turno.soltar(&equipo);
        let borrada = borrar_caja(&suya);
        if equipo.exists() {
            diario::sin_rastro(&equipo, &[])?;
        }
        if borrada { Ok(()) } else { Err(Falla::EnUso) }
    }

    /// Todo, de todos (la única persona del equipo eliminó su cuenta). Queda una caja vacía: Frame sabe que ya se mudó.
    pub fn vaciar(&self) -> Result<(), Falla> {
        self.puedo()?;
        let mut turno = self.turno.lock().unwrap();
        *turno = Turno { n: turno.n, ..Turno::default() };
        let borradas = self.cajas().iter().filter(|c| *c != EQUIPO).fold(true, |todas, c| borrar_caja(&self.raiz.join(c)) && todas);
        let equipo = self.raiz.join(EQUIPO);
        fs::create_dir_all(&equipo)?;
        let n = diario::abrir(&equipo).map_or(0, |(foto, _)| foto.n);
        diario::reemplazar(&equipo, &Foto { n: n + 1, mapa: Mapa::new() })?;
        if !self.estrenado() {
            self.mudada()?;
        }
        if borradas { Ok(()) } else { Err(Falla::EnUso) }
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
        let archivos: Vec<(PathBuf, File)> = {
            let mut turno = self.turno.lock().unwrap();
            let sucias = std::mem::take(&mut turno.sucias);
            sucias.into_iter().filter_map(|dir| turno.diarios.get(&dir)?.otro().map(|f| (dir, f))).collect()
        };
        // Fuera del turno: un disco lento no hace esperar a quien escribe.
        for (dir, archivo) in archivos {
            if archivo.sync_data().is_err() {
                // No llegó. Con lo que se lee, una foto en otro sitio del disco.
                fotografiar(&mut self.turno.lock().unwrap(), &dir);
            }
        }
    }

    /// Una copia al día aunque el diario sea pequeño: así la hay de cada día en que se usó Frame. Y lo que toca limpiar.
    pub fn copia_del_dia(&self) {
        if self.puedo().is_err() {
            return;
        }
        for caja in self.cajas().iter().filter(|c| es_persona(c)) {
            archivos::barrer(&self.raiz.join(caja));
        }
        let mut turno = self.turno.lock().unwrap();
        self.terminar_de_borrar();
        for caja in self.cajas().iter().filter(|c| *c != LLAVES) {
            let dir = self.raiz.join(caja);
            if !diario::hay_copia(&dir, ahora_ms() / DIA_MS) {
                fotografiar(&mut turno, &dir);
            }
        }
        let reserva = self.raiz.join(RESERVA);
        if !reserva.exists() {
            // Ruido, y no ceros: en una carpeta comprimida los ceros no ocuparían nada, y soltarlos no haría sitio.
            let mut x = 0x9E37_79B9_7F4A_7C15_u64;
            let ruido: Vec<u8> = (0..RESERVA_MIDE / 8).flat_map(|_| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; x.to_le_bytes() }).collect();
            let _ = diario::escribir(&reserva, &ruido);
        }
    }
}

/// Lo que guarda una caja, sin abrir el almacén ni esperar a quien escribe: se puede mirar en cualquier momento, también a mitad de
/// una foto, porque siempre está la anterior con su diario.
pub fn asomarse(raiz: &Path, caja: &str) -> Option<Mapa> {
    diario::abrir(&raiz.join(caja)).ok().map(|(foto, _)| foto.mapa)
}

/// Otra foto de una caja y, si toca, la copia del día. Si no se puede, no pasa nada: sigue el diario.
fn fotografiar(turno: &mut Turno, dir: &Path) {
    if let Some(ultimo) = turno.diarios.get(dir).and_then(Abierto::otro) {
        let _ = ultimo.sync_data();
    }
    turno.soltar(dir);
    let _ = diario::abrir(dir).and_then(|(foto, _)| diario::fotografiar(dir, &foto)).and_then(|()| diario::copia_del_dia(dir, ahora_ms() / DIA_MS, COPIAS));
}

/// Borra una caja con todo lo que se deje: primero lo escrito y después los archivos, uno a uno. `false`: algo lo tiene
/// abierto otro programa. Desde ya no se ve, y se termina al abrir Frame.
fn borrar_caja(dir: &Path) -> bool {
    fn vaciar(dir: &Path) -> bool {
        let (carpetas, sueltos): (Vec<PathBuf>, Vec<PathBuf>) = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).partition(|r| r.is_dir());
        let sueltos = sueltos.iter().filter(|r| !r.ends_with(BORRAR)).fold(true, |todo, r| con_paciencia(|| fs::remove_file(r)).is_ok() && todo);
        carpetas.iter().fold(sueltos, |todo, r| vaciar(r) && con_paciencia(|| fs::remove_dir(r)).is_ok() && todo)
    }
    if !dir.exists() {
        return true;
    }
    let _ = File::create(dir.join(BORRAR));
    vaciar(dir) && fs::remove_dir_all(dir).is_ok()
}

#[cfg(test)]
mod pruebas;
