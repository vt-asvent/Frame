//! El reparto: los archivos de la persona (su música, sus documentos, sus fotos, sus grabaciones), iguales en todos sus equipos.
//!
//! Viajan por su propio Google Drive, que es solo el camino. En la carpeta «Frame» cada equipo tiene su libro, que dice qué hay en
//! él y en qué versión, y deja de paso los paquetes que a otro le faltan. Quien recibe algo lo apunta en su libro: esa es la
//! confirmación. Cuando ya no lo espera nadie, el paquete se quita.
//!
//! Aquí está la vuelta: mirar lo de este equipo, mirar lo de Drive, y hacer lo que se pueda hacer ahora. Se puede cortar en
//! cualquier punto: la siguiente empieza otra vez mirando lo que hay. Las cuentas están en libro.rs; este equipo, en aqui.rs; hablar
//! con Google, en drive.rs; lo que viaja, en paquete.rs; y lo que lo une a la app, en app.rs.

#[cfg(feature = "app")]
pub mod app;
mod aqui;
mod drive;
mod libro;
mod paquete;
#[cfg(test)]
mod pruebas;

pub use aqui::{quitar_y_decirlo, Encargo};
pub use drive::{Drive, Google, Llave, Mal};

use crate::almacen::archivos::{con_porcentajes, id_de, medidas_de, sin_porcentajes, Sitio};
use crate::almacen::{al_azar, al_plato, escribir, mover, nombre_max, Mapa};
use aqui::{hex, huella_de, leido, mirar, seña, Estado, Mia, Pagina};
use drive::{Archivo, Nuevo};
use libro::{cancion_de, es_clave, no_cambia, partes, planear, Entrada, Esta, Libro, Otro, Paquete, Plan, Titulo, Version};
use paquete::{Dentro, Entero, Origen, Pieza};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::thread::Scope;
use std::time::{Duration, Instant};

const DIA: u64 = 86_400_000;
/// Un equipo que no da señales en este tiempo no retiene nada en Drive. Cuando vuelva, lo que le falte sube otra vez.
const ACTIVO: u64 = 14 * DIA;
/// Cada cuánto da señales el que no tiene nada que contar.
const SEÑAL: u64 = DIA / 2;
/// El libro de un equipo que no vuelve.
const OLVIDO: u64 = 180 * DIA;
/// Lo de versiones anteriores, cuando no lo toca nadie en este tiempo.
const SIN_USO: u64 = 8 * DIA;
/// Lo borrado en otro equipo se queda este tiempo en el disco, por si no había que borrarlo.
const PAPELERA: u64 = 15 * DIA;

const BAJAN: usize = 3;
const SUBEN: usize = 2;
/// Por una conexión que se paga (los datos del móvil, o el wifi que comparte), lo que pesa menos que esto va siempre. De lo demás, lo
/// de cada día: unas veinte canciones. Una biblioteca entera espera al wifi, o a que la persona pulse «Sincronizar ahora».
const LIGERO: u64 = 1 << 20;
pub const AL_DIA: u64 = 200 << 20;
/// Lo que puede ocupar en Drive lo que está de paso, a partes iguales entre los que esperan algo: uno que no puede recibir no deja a
/// los demás sin lo nuevo. Y lo que siempre se deja libre allí y en el disco de aquí.
const DE_PASO: u64 = if cfg!(test) { 12 << 20 } else { 3 << 30 };
const LIBRE_ALLI: u64 = 200 << 20;
const LIBRE_AQUI: u64 = 400 << 20;
/// Las cosas pequeñas que van en un mismo paquete: Drive admite treinta apuntes por archivo.
const JUNTAS: usize = 25;
/// Cómo se llaman sus hilos.
const HILO: &str = "reparto";
/// Cada cuánto se guarda lo que va llegando: si se corta entre medias, se vuelve a bajar.
const CADA: Duration = Duration::from_secs(3);

/// Lo que el reparto necesita de quien lo lleva: Frame abierta, o la tarea que corre con Frame cerrada.
pub trait Casa: Sync {
    /// Lo que la página tiene guardado de la persona. Nada, si no se deja leer.
    fn guardado(&self) -> Option<Mapa>;
    /// La hora de este equipo (ms).
    fn ahora(&self) -> u64;
    /// Hay que dejarlo ya: se cierra Frame, la persona lo apagó o toca ceder el sitio.
    fn parar(&self) -> bool;
    /// La carpeta de la persona donde queda la versión de aquí de un documento que cambió en dos equipos a la vez.
    fn aparte(&self) -> Option<PathBuf>;
    /// Un archivo llegó (con lo que mide y su fecha) o se fue: que lo sepa la página.
    fn cambio(&self, _camino: &str, _medidas: Option<(u64, u64)>) {}
    /// Cómo va.
    fn va(&self, _b: &Balance) {}
}

pub struct Modo {
    /// Si la conexión se paga, cuánto se puede gastar hoy en lo que pesa.
    pub tope: Option<u64>,
    /// Cuánto se puede seguir empezando a mover cosas antes de contarlo. Lo que queda va en la vuelta siguiente.
    pub dura: Duration,
}

/// Cómo está un equipo de la persona, visto desde aquí.
#[derive(Debug, Clone, PartialEq)]
pub struct Equipo {
    pub nombre: String,
    /// Las cosas que tiene otro y a él le faltan.
    pub le_falta: usize,
    /// Hace cuánto dio señales (ms).
    pub hace: u64,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Balance {
    /// Se pudo mirar lo de aquí. Mientras la biblioteca se abre o se muda de sitio, no.
    pub listo: bool,
    /// Queda algo que se puede hacer ahora mismo.
    pub sigue: bool,
    /// Lo que falta aquí: lo que ya está en Drive y lo que aún no ha subido quien lo tiene.
    pub bajar: usize,
    pub esperar: usize,
    /// Lo que les falta a los demás y sube este equipo.
    pub subir: usize,
    /// De todo eso, lo que espera al wifi.
    pub wifi: usize,
    pub equipos: Vec<Equipo>,
    /// Lo que no salió, aunque lo demás sí: no cabe en Drive, no cabe aquí.
    pub queja: Option<Mal>,
    /// Hay algo nuevo en Drive que interesa a los demás: un paquete, o que este ya tiene lo suyo.
    pub dijo: bool,
}

/// Lo que hay en Drive, ya entendido.
struct Nube {
    ahora: u64,
    carpeta: String,
    /// El archivo de mi libro, y cuándo cambió.
    mio: Option<(String, u64)>,
    otros: Vec<Otro>,
    paquetes: Vec<Paquete>,
    /// Lo que no hace falta: libros repetidos u olvidados, otra carpeta vacía.
    sobra: Vec<String>,
    /// La carpeta de una versión anterior que ya no usa ningún equipo.
    vieja: Vec<String>,
}

pub struct Reparto {
    raiz: PathBuf,
    persona: String,
    dir: PathBuf,
    /// Cerrado mientras se mira lo que hay: la primera vez, con miles de archivos, puede ser un minuto.
    estado: Mutex<Estado>,
    /// Los encargos aparte, para decirlos en el acto.
    encargos: Mutex<Vec<Encargo>>,
    /// Lo último que se escribió del estado, y cuándo.
    escrito: Mutex<Option<(Estado, Instant)>>,
    /// Lo que no salió, cuántas veces y cuándo fue la última: se reintenta cada vez más tarde.
    fallos: Mutex<HashMap<String, (u32, Instant)>>,
}

fn cerrojo<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Lo mismo en unos cuantos hilos a la vez, hasta que acaban todos.
fn entre_varios<'a>(hilos: &'a Scope<'a, '_>, cuantos: usize, hacer: impl Fn() + Send + Copy + 'a) {
    for _ in 0..cuantos {
        // Sin sitio para otro hilo, lo hacen los que haya.
        let _ = std::thread::Builder::new().name(HILO.into()).spawn_scoped(hilos, hacer);
    }
}

/// Lo que dice de quién es lo de Drive, sin decir quién es.
fn etiqueta(persona: &str) -> String {
    hex(&Sha256::digest(persona))[..16].to_string()
}

fn marcas(que: &str, cuenta: &str, mas: &[(&str, &str)]) -> BTreeMap<String, String> {
    [("frame", que), ("cuenta", cuenta)].iter().chain(mas).map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

fn marca<'a>(a: &'a Archivo, cual: &str) -> &'a str {
    a.marcas.get(cual).map(String::as_str).unwrap_or_default()
}

/// La carpeta de paso que usaban las versiones anteriores a la 2.0.9.
fn de_antes(a: &Archivo) -> bool {
    a.carpeta && !a.marcas.contains_key("frame") && a.marcas.contains_key("user") && a.marcas.values().any(|v| v == "root")
}

impl Reparto {
    /// `raiz`: la carpeta de datos de Frame, con una por persona.
    pub fn abrir(raiz: &Path, persona: &str) -> Self {
        let dir = raiz.join(persona).join(aqui::CARPETA);
        let estado = Estado::leer(&dir);
        Self { raiz: raiz.into(), persona: persona.into(), dir, encargos: Mutex::new(estado.encargos.clone()), estado: Mutex::new(estado), escrito: Mutex::default(), fallos: Mutex::default() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn persona(&self) -> &str {
        &self.persona
    }

    /// Con el candado puesto: lo que dejó escrito quien lo tenía.
    pub fn releer(&self) {
        let mut e = cerrojo(&self.estado);
        *e = Estado::leer(&self.dir);
        *cerrojo(&self.escrito) = None;
        cerrojo(&self.encargos).clone_from(&e.encargos);
    }

    /// ¿Lo encendió la persona en este equipo?
    pub fn encendido(&self) -> bool {
        !cerrojo(&self.estado).equipo.is_empty()
    }

    /// La persona lo enciende: este equipo es uno nuevo entre los suyos, aunque su carpeta venga copiada de otro.
    pub fn encender(&self, nombre: &str) -> Result<(), Mal> {
        fs::create_dir_all(&self.dir)?;
        let mut e = cerrojo(&self.estado);
        *e = Estado::nuevo(&al_azar()[..16], nombre);
        self.guardar(&e, true)
    }

    /// Lo apaga: los demás dejan de esperarlo, y si era el último (o `todo_fuera`) no queda nada en Drive. Lo que hay en el equipo se
    /// queda. `true`: Frame ya no usa ese Drive para nada, tampoco para otra cuenta ni con una versión anterior en otro equipo.
    pub fn apagar(&self, drive: &dyn Drive, todo_fuera: bool) -> Result<bool, Mal> {
        let yo = cerrojo(&self.estado).equipo.clone();
        let (todo, cuenta) = (drive.lista()?.0, etiqueta(&self.persona));
        let suyo = |a: &&Archivo| marca(a, "cuenta") == cuenta;
        let (mios, otros): (Vec<&Archivo>, Vec<&Archivo>) = todo.iter().filter(suyo).filter(|a| marca(a, "frame") == "libro").partition(|a| marca(a, "equipo") == yo);
        let nadie = todo_fuera || otros.is_empty();
        let fuera = if nadie { todo.iter().filter(suyo).filter(|a| marca(a, "frame") == "raiz").collect() } else { mios };
        fuera.iter().try_for_each(|a| drive.quitar(&a.id, false))?;
        Ok(nadie && !todo.iter().any(|a| a.marcas.contains_key("cuenta") && !suyo(&a) || de_antes(a)))
    }

    /// Y aquí no queda rastro de él.
    pub fn olvidar(&self) {
        let mut e = cerrojo(&self.estado);
        *e = Estado::default();
        *cerrojo(&self.escrito) = None;
        let _ = fs::remove_dir_all(&self.dir);
    }

    /// Cómo se llama este equipo para la persona.
    pub fn llamar(&self, nombre: &str) {
        let mut e = cerrojo(&self.estado);
        if !e.equipo.is_empty() && !nombre.is_empty() && e.nombre != nombre {
            e.nombre = nombre.into();
            let _ = self.guardar(&e, true);
        }
    }

    fn guardar(&self, e: &Estado, ya: bool) -> Result<(), Mal> {
        cerrojo(&self.encargos).clone_from(&e.encargos);
        let mut escrito = cerrojo(&self.escrito);
        if !ya && escrito.as_ref().is_some_and(|(_, cuando)| cuando.elapsed() < CADA) {
            return Ok(());
        }
        // Casi siempre es lo mismo: compararlo cuesta mucho menos que escribirlo.
        match &mut *escrito {
            Some((antes, cuando)) if antes.igual(e) => *cuando = Instant::now(),
            otro => {
                e.guardar(&self.dir)?;
                *otro = Some((e.copia(), Instant::now()));
            }
        }
        Ok(())
    }

    // --------------------------------------------------------
    // Lo que tiene que hacer la página
    // --------------------------------------------------------

    pub fn encargos(&self) -> Vec<Encargo> {
        cerrojo(&self.encargos).clone()
    }

    /// La página ya los hizo, y está guardado. Los archivos de una canción borrada o que cambió de nombre se mueven ahora.
    pub fn hechos(&self, cuales: &[u64], casa: &dyn Casa) -> Result<(), Mal> {
        let mut e = cerrojo(&self.estado);
        for n in cuales {
            let Some(i) = e.encargos.iter().position(|uno| uno.n == *n) else { continue };
            let Encargo { que, id, dato, .. } = e.encargos[i].clone();
            match (que.as_str(), dato.as_str()) {
                ("baja", _) => self.mover_cancion(&id, None, casa)?,
                ("gemela", Some(queda)) => {
                    self.mover_cancion(&id, Some(queda), casa)?;
                    e.renombrada(&id, queda, casa.ahora());
                }
                _ => {}
            }
            e.encargos.retain(|uno| uno.n != *n);
        }
        self.guardar(&e, true)
    }

    /// Los archivos de una canción: a otro id, o a la papelera.
    fn mover_cancion(&self, id: &str, a: Option<&str>, casa: &dyn Casa) -> io::Result<()> {
        for clase in ["cancion", "portada", "letra"] {
            let carpeta = self.raiz.join(&self.persona).join("archivos").join(clase);
            for f in fs::read_dir(&carpeta).into_iter().flatten().flatten() {
                let nombre = f.file_name().to_string_lossy().into_owned();
                if id_de(&nombre) != id {
                    continue;
                }
                let destino = match a {
                    Some(a) => carpeta.join(nombre.replacen(id, a, 1)),
                    None => {
                        let papelera = self.dir.join("papelera");
                        fs::create_dir_all(&papelera)?;
                        papelera.join(format!("{} {clase} {nombre}", casa.ahora()))
                    }
                };
                mover(&f.path(), &destino)?;
                casa.cambio(&format!("{}/{clase}/{nombre}", self.persona), None);
                if let (Some(a), Some(medidas)) = (a, medidas_de(&destino)) {
                    casa.cambio(&format!("{}/{clase}/{}", self.persona, nombre.replacen(id, a, 1)), Some(medidas));
                }
            }
        }
        Ok(())
    }

    /// Al empezar: lo que ya no hace falta conservar.
    pub fn barrer(&self, ahora: u64) {
        for f in fs::read_dir(self.dir.join("papelera")).into_iter().flatten().flatten() {
            let cuando = f.file_name().to_string_lossy().split(' ').next().and_then(|n| n.parse::<u64>().ok()).unwrap_or(0);
            if ahora.saturating_sub(cuando) > PAPELERA {
                let _ = fs::remove_file(f.path());
            }
        }
    }

    // --------------------------------------------------------
    // La vuelta
    // --------------------------------------------------------

    pub fn vuelta(&self, drive: &dyn Drive, casa: &dyn Casa, modo: &Modo) -> Result<Balance, Mal> {
        // --- Lo de aquí ---
        let Some(pagina) = self.pagina(casa) else { return Ok(Balance::default()) };
        // Uno recién encendido mira antes qué tienen los demás: así sabe si lo suyo es más nuevo.
        let nuevo = cerrojo(&self.estado).cosas.is_empty();
        let nube = if nuevo { Some(self.mirar_drive(drive)?) } else { None };
        {
            let mut e = cerrojo(&self.estado);
            let creible = mirar(&mut e, &self.raiz, &self.persona, &self.dir, &pagina, casa.ahora());
            self.guardar(&e, true)?;
            if !creible {
                return Ok(Balance::default());
            }
            leido(&self.dir);
        }
        // --- Lo de Drive ---
        let mut nube = nube.map_or_else(|| self.mirar_drive(drive), Ok)?;
        // Lleno, no admite ni el libro. Pero bajar lo que espera y quitar lo que ya no, sí: eso hace sitio.
        let mut lleno = false;
        let mut publicar = |nube: &mut Nube, contar: bool| match self.publicar(drive, nube, contar) {
            Err(Mal::Lleno) => {
                lleno = true;
                Ok(false)
            }
            otro => otro,
        };
        publicar(&mut nube, false)?;
        let plan = self.plan(&nube);
        self.aplicar(&plan, casa)?;

        // --- Mover archivos ---
        let cupo = modo.tope.map_or(u64::MAX, |tope| tope.saturating_sub(cerrojo(&self.estado).gastado_hoy(casa.ahora())));
        let (mut bajas, mut subidas, mut b) = self.repartir(&plan, &nube, drive, cupo)?;
        casa.va(&b);
        let (fin, tocaban) = (Instant::now() + modo.dura, bajas.len() + subidas.len());
        let corte: Mutex<Option<Mal>> = Mutex::default();
        let subido;
        {
            let (cola_baja, cola_sube, cuenta) = (Mutex::new(&mut bajas), Mutex::new(&mut subidas), Mutex::new(&mut b));
            let (nuevos, paquetes, carpeta) = (Mutex::new(Vec::new()), &nube.paquetes, nube.carpeta.as_str());
            let seguir = || !casa.parar() && Instant::now() < fin && cerrojo(&corte).is_none();
            // Lo que no sale de uno no para lo demás, salvo que sea la conexión. Sin sitio, solo se para lo que ocupa.
            let falla = |de: &str, no: Mal| {
                match no {
                    ref no if no.corta() => drop(cerrojo(&corte).get_or_insert(no.clone())),
                    Mal::SinSitio => cerrojo(&cola_baja).clear(),
                    Mal::Lleno => cerrojo(&cola_sube).clear(),
                    _ => {
                        let mut fallos = cerrojo(&self.fallos);
                        let veces = fallos.get(de).map_or(0, |f| f.0) + 1;
                        fallos.insert(de.into(), (veces, Instant::now()));
                    }
                }
                cerrojo(&cuenta).queja = Some(no);
            };
            // Según pasa, y no al acabar: lo que se corta también se paga.
            let gasta = |bytes: usize| if modo.tope.is_some() && bytes > 0 {
                let mut e = cerrojo(&self.estado);
                e.gastar(casa.ahora(), bytes as u64);
                let _ = self.guardar(&e, false);
            };
            let bajar = || while seguir() {
                let Some((id, claves)) = cerrojo(&cola_baja).pop_front() else { break };
                let Some(p) = paquetes.iter().find(|p| p.id == id) else { continue };
                match self.bajar(drive, casa, p, &claves, &gasta) {
                    Ok(()) => {
                        cerrojo(&self.fallos).remove(&id);
                        let mut b = cerrojo(&cuenta);
                        b.bajar = b.bajar.saturating_sub(1);
                        casa.va(&b);
                    }
                    // Otro equipo lo quitó entre la lista y la bajada.
                    Err(Mal::NoEsta) => {}
                    Err(no) => falla(&id, no),
                }
            };
            let subir = || while seguir() {
                let Some(claves) = cerrojo(&cola_sube).pop_front() else { break };
                match self.subir(drive, casa, carpeta, &claves, &gasta) {
                    Ok(p) => {
                        cerrojo(&self.fallos).remove(&claves[0]);
                        cerrojo(&nuevos).push(p);
                        let mut b = cerrojo(&cuenta);
                        b.subir = b.subir.saturating_sub(1);
                        casa.va(&b);
                    }
                    Err(no) => falla(&claves[0], no),
                }
            };
            let (bajan, suben) = (BAJAN.min(cerrojo(&cola_baja).len()), SUBEN.min(cerrojo(&cola_sube).len()));
            std::thread::scope(|hilos| {
                entre_varios(hilos, bajan, &bajar);
                entre_varios(hilos, suben, &subir);
            });
            let nuevos = nuevos.into_inner().unwrap_or_else(|e| e.into_inner());
            subido = !nuevos.is_empty();
            nube.paquetes.extend(nuevos);
        }
        self.guardar(&cerrojo(&self.estado), true)?;
        if let Some(no) = corte.into_inner().unwrap_or_else(|e| e.into_inner()) {
            return Err(no);
        }

        // --- Contarlo, y quitar lo que ya no espera nadie ---
        let contado = publicar(&mut nube, true)?;
        let plan = if contado || subido || lleno { self.plan(&nube) } else { plan };
        let quitar = Mutex::new(plan.quitar.iter().chain(&nube.sobra).map(|id| (id, false)).chain(nube.vieja.iter().map(|id| (id, true))).collect::<Vec<_>>());
        let limpiar = || while !casa.parar() {
            let Some((id, papelera)) = cerrojo(&quitar).pop() else { break };
            // Si no se deja, en otra vuelta: nadie lo echa en falta.
            if drive.quitar(id, papelera).is_err() {
                break;
            }
        };
        let cuantos = 4.min(cerrojo(&quitar).len());
        std::thread::scope(|hilos| entre_varios(hilos, cuantos, &limpiar));
        for f in fs::read_dir(self.dir.join("bajando")).into_iter().flatten().flatten() {
            let nombre = f.file_name().to_string_lossy().into_owned();
            if !plan.bajar.iter().any(|(id, _)| *id == nombre) {
                let _ = fs::remove_file(f.path());
            }
        }

        if lleno && !plan.quitar.is_empty() && self.publicar(drive, &mut nube, true).is_ok() {
            lleno = false;
        }

        let quedan = bajas.len() + subidas.len();
        if lleno {
            b.queja = Some(Mal::Lleno);
        }
        let mut b = Balance { sigue: quedan > 0 && quedan < tocaban, dijo: subido || contado, queja: b.queja, wifi: b.wifi, ..self.balance(&plan, &nube) };
        if casa.parar() {
            b.sigue = false;
        }
        casa.va(&b);
        Ok(b)
    }

    fn balance(&self, plan: &Plan, nube: &Nube) -> Balance {
        let equipos = nube
            .otros
            .iter()
            .map(|o| Equipo { nombre: o.libro.nombre.clone(), le_falta: plan.les_falta.get(&o.libro.equipo).copied().unwrap_or(0), hace: o.hace })
            .collect();
        Balance { listo: true, bajar: plan.bajar.len(), esperar: plan.esperando, subir: plan.subir.len(), equipos, ..Balance::default() }
    }

    fn pagina(&self, casa: &dyn Casa) -> Option<Pagina> {
        Pagina::de(&casa.guardado()?, &self.persona)
    }

    fn plan(&self, nube: &Nube) -> Plan {
        planear(&cerrojo(&self.estado).libro(), &nube.otros, &nube.paquetes)
    }

    /// Todo lo de Drive en una consulta, y los libros que cambiaron desde la última vez.
    fn mirar_drive(&self, drive: &dyn Drive) -> Result<Nube, Mal> {
        let (todo, ahora) = drive.lista()?;
        let cuenta = etiqueta(&self.persona);
        let de = |que: &'static str| todo.iter().filter(|a| marca(a, "cuenta") == cuenta).filter(move |a| marca(a, "frame") == que);
        let (yo, mut sobra) = (cerrojo(&self.estado).equipo.clone(), Vec::new());

        // Dos equipos que empiezan a la vez ponen una carpeta cada uno: vale la primera, y la otra se va en un rato.
        let mut carpetas: Vec<&Archivo> = de("raiz").filter(|a| a.carpeta).collect();
        carpetas.sort_unstable_by_key(|a| (a.creado, &a.id));
        let carpeta = match carpetas.first() {
            Some(a) => a.id.clone(),
            None => drive.crear(&Nuevo { nombre: "Frame", padre: "", marcas: &marcas("raiz", &cuenta, &[]) }, true)?.id,
        };
        let quieta = |a: &Archivo, rato: u64| todo.iter().filter(|x| x.padre == a.id).chain([a]).all(|x| ahora.saturating_sub(x.cambiado.max(x.creado)) > rato);
        sobra.extend(carpetas.iter().skip(1).filter(|a| quieta(a, DIA / 144) && !todo.iter().any(|x| x.padre == a.id)).map(|a| a.id.clone()));

        let mut libros: BTreeMap<&str, &Archivo> = BTreeMap::new();
        for a in de("libro") {
            let equipo = marca(a, "equipo");
            let vale = ahora.saturating_sub(a.cambiado) < OLVIDO && (equipo != yo || a.padre == carpeta);
            match libros.get(equipo) {
                _ if !vale => sobra.push(a.id.clone()),
                Some(otro) if (otro.cambiado, &otro.id) > (a.cambiado, &a.id) => sobra.push(a.id.clone()),
                otro => {
                    sobra.extend(otro.map(|o| o.id.clone()));
                    libros.insert(equipo, a);
                }
            }
        }
        let mio = libros.remove(yo.as_str()).map(|a| (a.id.clone(), a.cambiado));
        let mut nuevos = Vec::new();
        for (equipo, a) in &libros {
            // Uno que solo dio señales dice lo mismo que antes: no se baja.
            if cerrojo(&self.estado).otros.get(&a.id).is_some_and(|(huella, _)| !huella.is_empty() && *huella == a.huella) {
                continue;
            }
            match drive.leer(&a.id) {
                // Uno a medio estrenar está vacío: todavía no se sabe qué tiene ese equipo.
                Ok(bytes) => nuevos.extend(Libro::leer(&bytes).filter(|l| l.equipo == *equipo).map(|l| (a.id.clone(), (a.huella.clone(), l)))),
                Err(Mal::NoEsta) => {}
                Err(no) => return Err(no),
            }
        }
        let mut e = cerrojo(&self.estado);
        let antes = e.otros.len();
        e.otros.retain(|id, _| libros.values().any(|a| a.id == *id));
        if antes != e.otros.len() || !nuevos.is_empty() {
            e.otros.extend(nuevos);
            e.guardar_otros(&self.dir)?;
        }
        let otros = libros
            .values()
            .filter_map(|a| {
                let hace = ahora.saturating_sub(a.cambiado);
                Some(Otro { libro: e.otros.get(&a.id)?.1.clone(), activo: hace < ACTIVO, hace })
            })
            .collect();
        drop(e);

        let paquetes = de("paquete")
            .map(|a| {
                let mut p = Paquete { id: a.id.clone(), de: marca(a, "de").into(), lleva: vec![], canciones: BTreeMap::new(), mide: a.mide, huella: a.huella.clone(), creado: a.creado };
                for apunte in (0..JUNTAS).filter_map(|i| a.marcas.get(&i.to_string())) {
                    let mut dice = apunte.split('|');
                    let (Some(clave), Some(v)) = (dice.next().filter(|c| es_clave(c)), dice.next().and_then(Version::leer)) else { continue };
                    p.canciones.extend(dice.next().and_then(Titulo::leer).map(|t| (partes(clave).1.to_string(), t)));
                    p.lleva.push((clave.into(), v));
                }
                p
            })
            .collect();
        // La de versiones anteriores, a la papelera de Drive: ahí la persona la puede recuperar durante un mes. Si pidió que algo se
        // quedara en ella para siempre, no se toca.
        let para_siempre = |a: &Archivo| todo.iter().any(|x| x.padre == a.id && marca(x, "permanent") == "1");
        let vieja = todo.iter().filter(|a| de_antes(a)).filter(|a| quieta(a, SIN_USO) && !para_siempre(a)).map(|a| a.id.clone()).collect();
        Ok(Nube { ahora, carpeta, mio, otros, paquetes, sobra, vieja })
    }

    /// Mi libro, en Drive, si dice algo nuevo o si hace mucho que no doy señales. Antes de mover nada (`contar` falso) basta con estar.
    fn publicar(&self, drive: &dyn Drive, nube: &mut Nube, contar: bool) -> Result<bool, Mal> {
        let con_señal = nube.mio.as_ref().is_some_and(|(_, cuando)| nube.ahora.saturating_sub(*cuando) < SEÑAL);
        if con_señal && !contar {
            return Ok(false);
        }
        let (libro, puesto) = {
            let e = cerrojo(&self.estado);
            (e.libro(), e.puesto.clone())
        };
        let texto = libro.texto();
        let huella = hex(&Sha256::digest(&texto));
        if con_señal && huella == puesto {
            return Ok(false);
        }
        let id = match &nube.mio {
            Some((id, _)) => id.clone(),
            None => {
                let nombre = format!("Equipo · {}", libro.nombre);
                let id = drive.crear(&Nuevo { nombre: &nombre, padre: &nube.carpeta, marcas: &marcas("libro", &etiqueta(&self.persona), &[("equipo", &libro.equipo)]) }, false)?.id;
                nube.mio = Some((id.clone(), 0)); // y que no haya otro, si no se deja escribir
                id
            }
        };
        let cuando = drive.cambiar(&id, texto.as_bytes())?;
        nube.mio = Some((id, cuando));
        let mut e = cerrojo(&self.estado);
        e.puesto = huella;
        self.guardar(&e, true)?;
        Ok(true)
    }

    /// Lo que no es mover archivos: lo borrado en otro equipo y las canciones que son la misma.
    fn aplicar(&self, plan: &Plan, casa: &dyn Casa) -> Result<(), Mal> {
        let mut e = cerrojo(&self.estado);
        for (clave, v) in &plan.borrar {
            if let (None, Some(m)) = (clave.strip_prefix("cancion/"), e.cosas.get(clave)) {
                let camino = format!("{}/{}/{}", self.persona, partes(clave).0, m.nombre);
                if Sitio::de(&self.raiz, &camino).is_some_and(|s| s.quitar().is_ok()) {
                    casa.cambio(&camino, None);
                }
            }
            e.borrar_aqui(clave, v.clone());
        }
        for (clave, v) in &plan.vuelven {
            e.cosas.entry(clave.clone()).and_modify(|m| m.e.v = v.clone());
        }
        for (sobra, queda) in &plan.gemelas {
            if !e.encargado(sobra, &["gemela"]) {
                e.encargar("gemela", sobra, json!(queda));
            }
        }
        self.guardar(&e, true)
    }

    fn descansa(&self, que: &str) -> bool {
        // Uno, dos, cuatro… minutos, hasta una hora.
        cerrojo(&self.fallos).get(que).is_some_and(|(veces, cuando)| cuando.elapsed() < Duration::from_secs(60 << (veces - 1).min(6)))
    }

    /// Lo que toca mover ahora, en orden: lo pequeño primero, y de lo demás lo más nuevo, suba o baje, mientras quepa en `cupo`.
    #[allow(clippy::type_complexity)]
    fn repartir(&self, plan: &Plan, nube: &Nube, drive: &dyn Drive, mut cupo: u64) -> Result<(VecDeque<(String, Vec<String>)>, VecDeque<Vec<String>>, Balance), Mal> {
        let mut b = self.balance(plan, nube);
        // Cuánto pesa, de cuándo es, de qué paquete hay que bajarlo (o nada, si sube) y qué es.
        let mut tocan: Vec<(u64, u64, Option<&str>, &[String])> = Vec::new();
        for (id, claves) in &plan.bajar {
            tocan.extend(nube.paquetes.iter().find(|p| p.id == *id).map(|p| (p.mide, p.creado, Some(id.as_str()), claves.as_slice())));
        }
        {
            let e = cerrojo(&self.estado);
            for (claves, _) in &plan.subir {
                let mias = || claves.iter().filter_map(|c| e.cosas.get(c));
                tocan.push((mias().map(|m| m.mide).sum(), mias().map(|m| m.cambio).max().unwrap_or(0), None, claves));
            }
        }
        tocan.retain(|(_, _, de, claves)| !self.descansa(de.unwrap_or(&claves[0])));
        tocan.sort_by_key(|(mide, cuando, ..)| (*mide > LIGERO, std::cmp::Reverse(*cuando)));

        let (mut bajas, mut juntos) = (VecDeque::new(), VecDeque::<(u64, Vec<String>)>::new());
        for (mide, _, de, claves) in tocan {
            let pesa = mide > LIGERO;
            if pesa && mide > cupo {
                b.wifi += 1;
                continue;
            }
            cupo -= if pesa { mide } else { 0 };
            match (de, juntos.back_mut()) {
                (Some(id), _) => bajas.push_back((id.to_string(), claves.to_vec())),
                // Lo pequeño que sube va junto, en los paquetes que hagan falta.
                (None, Some((ya, otras))) if !pesa && otras.len() + claves.len() <= JUNTAS && *ya + mide <= 8 * LIGERO => {
                    *ya += mide;
                    otras.extend_from_slice(claves);
                }
                _ => juntos.push_back((mide, claves.to_vec())),
            }
        }
        // Y ni llena el Drive de la persona ni le deja más que lo que cabe de paso.
        if !juntos.is_empty() {
            let mut alli = drive.cabe()?.map_or(u64::MAX, |n| n.saturating_sub(LIBRE_ALLI));
            let (mut ocupa, parte) = (plan.ocupa.clone(), DE_PASO / plan.ocupa.len().max(1) as u64);
            let esperan: HashMap<&String, &BTreeSet<String>> = plan.subir.iter().map(|(claves, para)| (&claves[0], para)).collect();
            juntos.retain(|(mide, claves)| {
                if *mide > alli {
                    b.queja = Some(Mal::Lleno);
                    return false;
                }
                let para: BTreeSet<&String> = claves.iter().filter_map(|c| esperan.get(c)).copied().flatten().collect();
                let va = para.iter().any(|o| ocupa.get(*o).is_none_or(|ya| *ya == 0 || ya + mide <= parte));
                if va {
                    alli -= mide;
                    para.into_iter().for_each(|o| *ocupa.entry(o.clone()).or_default() += mide);
                }
                va
            });
        }
        Ok((bajas, juntos.into_iter().map(|(_, c)| c).collect(), b))
    }

    // --------------------------------------------------------
    // Un paquete
    // --------------------------------------------------------

    fn sitio(&self, clave: &str, nombre: &str) -> Option<Sitio> {
        Sitio::de(&self.raiz, &format!("{}/{}/{nombre}", self.persona, partes(clave).0))
    }

    fn subir(&self, drive: &dyn Drive, casa: &dyn Casa, carpeta: &str, claves: &[String], gasta: &dyn Fn(usize)) -> Result<Paquete, Mal> {
        let (mut piezas, mut canciones, mut nombre, yo) = (Vec::new(), BTreeMap::new(), String::new(), cerrojo(&self.estado).equipo.clone());
        for clave in claves {
            let e = cerrojo(&self.estado);
            // Lo que ahora no se deja leer, o cambió desde que se miró, irá en otra vuelta: lo demás no espera.
            let Some(m) = e.cosas.get(clave).filter(|m| m.e.esta == Esta::Tengo).cloned() else { continue };
            if let Some(id) = clave.strip_prefix("ficha/") {
                let Some(ficha) = e.fichas.get(id) else { continue };
                nombre = [&ficha["title"], &ficha["artist"]].iter().filter_map(|t| t.as_str()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" · ");
                canciones.extend(e.titulo(id).map(|t| (id.to_string(), t)));
                let texto = ficha.to_string().into_bytes();
                piezas.push(Pieza { clave: clave.clone(), v: m.e.v, nombre: String::new(), mide: texto.len() as u64, cambio: 0, antes: vec![], de: Origen::Bytes(texto) });
                continue;
            }
            drop(e);
            let Some((sitio, ruta)) = self.sitio(clave, &m.nombre).and_then(|s| s.ruta().map(|ruta| (s, ruta))) else { continue };
            if medidas_de(&ruta) != Some((m.mide, m.cambio)) || File::open(&ruta).is_err() {
                continue;
            }
            // De un enlace viaja el archivo de la persona, con su nombre.
            let suyo = ruta.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let en_disco = if sitio.es_enlace() { format!("{}/{}", partes(clave).1, con_porcentajes(&suyo)) } else { m.nombre };
            if nombre.is_empty() && matches!(partes(clave).0, "documento" | "adjunto") {
                nombre = suyo;
            }
            piezas.push(Pieza { clave: clave.clone(), v: m.e.v, nombre: en_disco, mide: m.mide, cambio: m.cambio, antes: m.antes, de: Origen::Archivo(ruta) });
        }
        if piezas.is_empty() {
            return Err(Mal::Disco);
        }
        if claves.iter().any(|c| cancion_de(c) != cancion_de(&claves[0]) || cancion_de(c).is_none() && *c != claves[0]) {
            nombre = format!("{} archivos", piezas.len());
        }
        let nombre = format!("{}.frame", if nombre.is_empty() { "Archivo" } else { nombre.trim() });
        let lleva: Vec<(String, Version)> = piezas.iter().map(|p| (p.clave.clone(), p.v.clone())).collect();
        let mut apuntes = marcas("paquete", &etiqueta(&self.persona), &[("de", &yo)]);
        apuntes.extend(lleva.iter().enumerate().map(|(i, (clave, v))| {
            let titulo = clave.strip_prefix("ficha/").and_then(|id| canciones.get(id)).map(|t| format!("|{}", t.texto())).unwrap_or_default();
            (i.to_string(), format!("{clave}|{}{titulo}", v.texto()))
        }));
        let entero = Entero::nuevo(piezas);
        let huella = huella_de(entero.leer(0)?)?;
        let a = drive.subir(&Nuevo { nombre: &nombre, padre: carpeta, marcas: &apuntes }, &entero, &mut |trozo| {
            gasta(trozo.len());
            if casa.parar() { Err(Mal::Parar) } else { Ok(()) }
        })?;
        if a.mide != entero.mide || !a.huella.is_empty() && a.huella != huella {
            drive.quitar(&a.id, false)?;
            return Err(Mal::Roto);
        }
        Ok(Paquete { id: a.id, de: yo, lleva, canciones, mide: a.mide, huella, creado: a.creado })
    }

    /// Baja un paquete (sigue donde quedó), lo comprueba y pone en su sitio lo que hace falta de él.
    fn bajar(&self, drive: &dyn Drive, casa: &dyn Casa, p: &Paquete, claves: &[String], gasta: &dyn Fn(usize)) -> Result<(), Mal> {
        if !p.id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)) {
            return Err(Mal::Roto);
        }
        let dir = self.dir.join("bajando");
        fs::create_dir_all(&dir)?;
        let ruta = dir.join(&p.id);
        let mut f = OpenOptions::new().create(true).append(true).read(true).open(&ruta)?;
        let mut van = f.metadata()?.len();
        if van < p.mide {
            if crate::disco::libre(&dir).is_some_and(|hay| hay < 2 * p.mide + LIBRE_AQUI) {
                return Err(Mal::SinSitio);
            }
            drive.bajar(&p.id, van, &mut |trozo| {
                van += trozo.len() as u64;
                gasta(trozo.len());
                match casa.parar() {
                    true => Err(Mal::Parar),
                    false if van > p.mide => Err(Mal::Roto),
                    false => Ok(f.write_all(trozo)?),
                }
            })?;
        }
        f.seek(SeekFrom::Start(0))?;
        let entero = van == p.mide && (p.huella.is_empty() || huella_de(&f)? == p.huella);
        let Some(dentro) = (if entero { paquete::abrir(&mut f)? } else { None }) else {
            drop(f);
            let _ = fs::remove_file(&ruta);
            return Err(Mal::Roto);
        };
        let pagina = claves.iter().any(|c| cancion_de(c).is_some()).then(|| self.pagina(casa)).flatten().unwrap_or_default();
        // Mientras venía, la persona trajo aquí la misma por su lado: no se pone, y la vuelta siguiente las junta.
        let recien = |otra: &str| self.hay("cancion", otra) && !cerrojo(&self.estado).cosas.contains_key(&format!("cancion/{otra}"));
        let trae = |id: &str| p.canciones.get(id).is_some_and(|t| pagina.titulos.iter().any(|(otra, k)| otra != id && *k == t.k && recien(otra)));
        if claves.iter().filter_map(|c| c.strip_prefix("cancion/")).any(trae) {
            return Ok(());
        }
        let (mut puestas, mut mal) = (Vec::new(), None);
        for (i, d) in dentro.iter().enumerate().filter(|(_, d)| claves.contains(&d.clave)) {
            match self.poner(&mut f, d, &dir.join(format!("{}.{i}", p.id)), p, casa) {
                Ok(()) => puestas.extend(cancion_de(&d.clave).filter(|_| !matches!(partes(&d.clave).0, "portada" | "letra"))),
                // Lo que no pasa no para a lo demás: se intenta otra vez, sin bajarlo.
                Err(no) => mal = mal.or(Some(no)),
            }
        }
        let mut e = cerrojo(&self.estado);
        for id in puestas {
            // También la que aquí perdió su audio y sigue en la lista: si no, parecería que la persona volvió al título de antes.
            if let Some(ficha) = e.fichas.get(id).filter(|_| e.tiene(&format!("cancion/{id}")) || pagina.fichas.contains_key(id)).cloned() {
                e.encargar("alta", id, ficha);
            }
        }
        self.guardar(&e, false)?;
        drop((e, f));
        mal.map_or(Ok(()), Err)?;
        let _ = fs::remove_file(&ruta);
        Ok(())
    }

    /// Una cosa de un paquete ya comprobado.
    fn poner(&self, f: &mut File, d: &Dentro, suelto: &Path, p: &Paquete, casa: &dyn Casa) -> Result<(), Mal> {
        f.seek(SeekFrom::Start(d.desde))?;
        let mut trozo = f.take(d.mide);
        if let Some(id) = d.clave.strip_prefix("ficha/") {
            let Ok(ficha @ Value::Object(_)) = serde_json::from_reader(&mut trozo) else { return Err(Mal::Roto) };
            let mut e = cerrojo(&self.estado);
            e.cosas.insert(d.clave.clone(), Mia::sin_archivo(d.v.clone(), Esta::Tengo));
            e.titulos.extend(p.canciones.get(id).map(|t| (id.to_string(), t.k.clone())));
            e.fichas.insert(id.into(), ficha);
            return Ok(());
        }
        let mut a = File::create(suelto)?;
        io::copy(&mut trozo, &mut a)?;
        al_plato(&a)?;
        drop(a);
        let puesto = self.colocar(d, suelto, casa);
        let _ = fs::remove_file(suelto);
        puesto
    }

    /// Algo que llegó entero, a su sitio. Lo que aquí cambió mientras venía no se pisa: la vuelta siguiente lo mira.
    fn colocar(&self, d: &Dentro, suelto: &Path, casa: &dyn Casa) -> Result<(), Mal> {
        let (clase, id) = partes(&d.clave);
        let mut nombre = d.nombre.clone();
        if let Some((carpeta, real)) = d.nombre.split_once('/') {
            let real = sin_porcentajes(real).filter(|n| !n.contains(['/', '\\'])).ok_or(Mal::Roto)?;
            nombre = format!("{carpeta}/{}", con_porcentajes(&acortar(&real, nombre_max(&self.raiz))));
        }
        let sitio = self.sitio(&d.clave, &nombre).filter(|s| !s.es_enlace() && !nombre.contains('@') && id_de(&nombre.replace('/', ".")) == id).ok_or(Mal::Roto)?;

        let mut e = cerrojo(&self.estado);
        let aqui = self.hay(clase, id);
        let antes = e.cosas.get(&d.clave).cloned();
        if let Some(m) = antes.as_ref().filter(|m| !m.nombre.is_empty()) {
            let suyo = self.sitio(&d.clave, &m.nombre).ok_or(Mal::Roto)?;
            if suyo.es_enlace() {
                // Es el archivo de la persona, donde ella lo tiene: no se toca. El suyo se queda como está aquí, y que no lo manden más.
                let m = e.cosas.get_mut(&d.clave).expect("recién leída");
                m.e = Entrada::nueva(d.v.clone(), Esta::Solte);
                return Ok(());
            }
            let ruta = suyo.ruta().ok_or(Mal::Disco)?;
            match medidas_de(&ruta) {
                Some(medidas) if medidas != (m.mide, m.cambio) => return Ok(()),
                // Cambió en dos equipos a la vez: gana la que llega, y la de aquí queda donde la persona la vea. La hiciera quien la hiciera:
                // quien la hizo puede tener ya otra.
                Some(_) if m.h != d.v.h && !d.antes.contains(&seña(&m.h)) && matches!(clase, "documento" | "adjunto") => {
                    let real = ruta.file_name().unwrap_or_default().to_string_lossy().into_owned();
                    let copia = casa.aparte().and_then(|dir| crate::visible::copiar(&ruta, &dir, &real).ok()).ok_or(Mal::Disco)?;
                    e.encargar("aparte", id, json!(copia.to_string_lossy()));
                }
                _ => {}
            }
        } else if aqui && !no_cambia(&d.clave) {
            return Ok(()); // acaba de aparecer: aún no se sabe qué es
        }
        let (mide, cambio) = sitio.entregar(suelto, if d.cambio > 0 { d.cambio } else { casa.ahora() }).map_err(|f| match f {
            crate::almacen::Falla::SinEspacio => Mal::SinSitio,
            _ => Mal::Disco,
        })?;
        e.cosas.insert(d.clave.clone(), Mia { e: Entrada::nueva(d.v.clone(), Esta::Tengo), mide, cambio, nombre: nombre.clone(), h: d.v.h.clone(), antes: d.antes.clone() });
        drop(e);
        casa.cambio(&format!("{}/{clase}/{nombre}", self.persona), Some((mide, cambio)));
        Ok(())
    }

    /// ¿Hay algo suyo aquí con ese id? Una foto de la galería cede el sitio a la que puso la persona en otro equipo.
    fn hay(&self, clase: &str, id: &str) -> bool {
        let carpeta = self.raiz.join(&self.persona).join("archivos").join(clase);
        fs::read_dir(carpeta).into_iter().flatten().flatten().any(|f| {
            let nombre = f.file_name().to_string_lossy().into_owned();
            id_de(&nombre) == id && !nombre.ends_with(".parte") && !nombre.contains('@')
        })
    }
}

/// El nombre de un documento que este equipo admite y cabe en su ruta, con su tipo.
fn acortar(nombre: &str, max: usize) -> String {
    let admite = |c: char| !c.is_control() && !r#":*?"<>|"#.contains(c);
    let nombre = nombre.chars().map(|c| if admite(c) { c } else { '_' }).collect::<String>();
    let nombre = nombre.trim_matches(['.', ' ']);
    let (base, tipo) = nombre.rfind('.').filter(|i| *i > 0 && nombre.len() - i <= 13).map_or((nombre, ""), |i| nombre.split_at(i));
    let mut base = base.to_string();
    while !base.is_empty() && (base.encode_utf16().count() + tipo.len() > max || base.len() + tipo.len() > 150) {
        base.pop();
    }
    format!("{}{tipo}", base.trim_end())
}

/// Un texto en la carpeta del reparto: la llave, lo que dejó dicho otro proceso.
pub fn apuntar(ruta: &Path, texto: &[u8]) -> io::Result<()> {
    fs::create_dir_all(ruta.parent().unwrap_or(ruta))?;
    escribir(ruta, texto)
}
