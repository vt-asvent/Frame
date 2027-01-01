//! Lo que hay en este equipo: los archivos de la persona, lo que dice su página de cada canción, y lo que el reparto recuerda de
//! la última vez. De comparar las tres cosas sale qué es nuevo, qué cambió, qué borró ella y qué se perdió.

use super::libro::{borra_en_todos, cancion_de, es_clave, es_id, no_cambia, partes, Entrada, Esta, Libro, Titulo, Version, SIN_ARTISTA};
use crate::almacen::archivos::{lista, medidas_de, Sitio};
use crate::almacen::{escribir, Mapa};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Las clases que viajan y son archivos. (La ficha de una canción es un texto, y va en la lista de la página.)
const CLASES: [&str; 7] = ["cancion", "portada", "letra", "imagen", "documento", "adjunto", "grabacion"];
/// Un documento en el que se está escribiendo no viaja a cada «Guardar»: espera a llevar este rato quieto (ms).
const QUIETO: u64 = 90_000;
/// Los borrados se recuerdan medio año: de sobra para el equipo que más tarde en volver.
const MEMORIA: u64 = 180 * 86_400_000;
/// Si de golpe falta tanto, antes de creerlo se vuelve a mirar durante este rato (ms): puede ser el disco, y no la verdad.
const INCREIBLE: u64 = 5 * 60_000;
/// Cuánto lleva una canción fuera de la lista, con su audio aquí, para creer que se cayó y no que la están borrando (ms).
const CAIDA: u64 = 10 * 60_000;
/// De cuántas versiones atrás se acuerda un documento.
const VERSIONES: usize = 12;

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn huella_de(mut de: impl Read) -> io::Result<String> {
    let (mut sha, mut trozo) = (Sha256::new(), vec![0u8; 1 << 17]);
    loop {
        match de.read(&mut trozo)? {
            0 => return Ok(hex(&sha.finalize())),
            n => sha.update(&trozo[..n]),
        }
    }
}

fn corta(huella: &str) -> String {
    huella[..16].to_string()
}

// ------------------------------------------------------------
// Lo que dice la página
// ------------------------------------------------------------

/// De lo que la página tiene guardado de esta persona, lo que hace falta aquí.
#[derive(Debug, Default, Clone)]
pub struct Pagina {
    /// La ficha de cada canción de su lista.
    pub fichas: BTreeMap<String, Value>,
    /// Con qué se reconoce cada canción en otro equipo: su título y su artista, en huella (lib/song-keys.ts).
    pub titulos: BTreeMap<String, String>,
    /// Las que acaba de borrar y aún puede recuperar con «Deshacer».
    purgando: BTreeSet<String>,
    /// Los ids que nombra alguna ficha: un adjunto que ya no nombra nadie no hace falta a nadie.
    nombrados: HashSet<String>,
}

/// Las listas cuyas fichas nombran archivos.
const NOMBRAN: [&str; 12] = ["tasks", "archivedTasks", "incompleteTasks", "localEvents", "notes", "archivedNotes", "looseNotes", "recordings", "courses", "spaces", "playlists", "timetables"];

impl Pagina {
    /// Nada, si aún no se puede saber: la biblioteca se está abriendo, o lo de una versión anterior todavía se muda. Decir
    /// entonces «no tengo nada» haría que los demás lo mandaran todo.
    pub fn de(mapa: &Mapa, persona: &str) -> Option<Self> {
        let texto = |lista: &str| mapa.get(&format!("{lista}_{persona}"));
        texto("filesMoved")?;
        let canciones: Vec<Value> = serde_json::from_str(texto("songs")?).ok()?;
        let claves: Map<String, Value> = texto("songKeys").and_then(|t| serde_json::from_str(t).ok()).unwrap_or_default();
        let purga: Value = texto("pendingPurge").and_then(|t| serde_json::from_str(t).ok()).unwrap_or_default();
        let mut yo = Self::default();
        for c in canciones {
            let Some(id) = c["id"].as_str().filter(|id| es_id(id)).map(str::to_string) else { continue };
            if let Some(clave) = claves.get(&id).and_then(Value::as_str) {
                // Dos copias del mismo título llevan su número detrás: aquí cuenta el título.
                let titulo: Vec<&str> = clave.split('\u{1f}').take(2).collect();
                let sin_artista = titulo.get(1).is_none_or(|a| a.is_empty()).then_some(SIN_ARTISTA);
                yo.titulos.insert(id.clone(), sin_artista.into_iter().chain(hex(&Sha256::digest(titulo.join("\u{1f}")))[..10].chars()).collect());
            }
            yo.fichas.insert(id, json!({ "title": c["title"], "artist": c["artist"], "album": c["album"], "fileName": c["fileName"], "duration": c["duration"], "seq": c["seq"] }));
        }
        yo.purgando = purga["songs"].as_array().into_iter().flatten().filter_map(|id| Some(id.as_str()?.to_string())).collect();
        for lista in NOMBRAN.iter().filter_map(|l| texto(l)) {
            yo.nombrados.extend(lista.split("\"id\":\"").skip(1).filter_map(|t| t.split('"').next()).map(str::to_string));
        }
        Some(yo)
    }

    /// ¿Hace falta en algún sitio? La foto de una asignatura lleva el id de la asignatura detrás (`courseImage_<id>`).
    fn nombra(&self, clave: &str) -> bool {
        let (clase, id) = partes(clave);
        match clase {
            "documento" | "adjunto" | "grabacion" => self.nombrados.contains(id),
            "imagen" => id.starts_with("profileAvatar_") || id.starts_with("scheduleImage_") || id.split_once('_').is_none_or(|(_, de)| self.nombrados.contains(de)),
            _ => true,
        }
    }
}

// ------------------------------------------------------------
// Lo que el reparto recuerda
// ------------------------------------------------------------

/// Algo de aquí: lo que dice mi libro, y cómo estaba el archivo la última vez que se miró.
#[derive(Debug, Clone, PartialEq)]
pub struct Mia {
    pub e: Entrada,
    pub mide: u64,
    pub cambio: u64,
    /// Su nombre en el disco, sin la clase.
    pub nombre: String,
    /// La huella de lo que hay aquí: no es la de mi libro si es el archivo de la persona y otro equipo guardó una copia más nueva.
    pub h: String,
    /// De un documento, las versiones de las que viene, la última primero (ocho letras de cada huella). Si llega otra que no viene
    /// de la de aquí, cambió en dos equipos a la vez.
    pub antes: Vec<String>,
}

impl Mia {
    /// Algo de lo que aquí no hay archivo: se borró, no hace falta, o es una ficha.
    pub fn sin_archivo(v: Version, esta: Esta) -> Self {
        Self { h: v.h.clone(), e: Entrada::nueva(v, esta), mide: 0, cambio: 0, nombre: String::new(), antes: Vec::new() }
    }
}

/// Una huella, como la apunta [`Mia::antes`].
pub fn seña(h: &str) -> String {
    h.chars().take(8).collect()
}

/// Lo que la página tiene que hacer, porque la lista de canciones es suya. `n`: para decir que ya está.
#[derive(Debug, Clone, PartialEq)]
pub struct Encargo {
    pub n: u64,
    /// `alta` (una canción que llegó, o a la que le cambiaron el título) · `baja` (la borró en otro equipo) · `gemela` (pasa a
    /// llamarse como en los demás) · `aparte` (un documento que cambió en dos equipos: dónde quedó el de aquí).
    pub que: String,
    pub id: String,
    /// La ficha, el id nuevo de la gemela o el sitio de la copia.
    pub dato: Value,
}

#[derive(Debug, Default)]
pub struct Estado {
    /// Cómo me llamo entre los equipos de la persona.
    pub equipo: String,
    pub nombre: String,
    pub cosas: BTreeMap<String, Mia>,
    /// La última ficha que se supo de cada canción: si la lista de la página se daña, vuelve de aquí.
    pub fichas: BTreeMap<String, Value>,
    /// Con qué se reconoce cada una en otro equipo.
    pub titulos: BTreeMap<String, String>,
    pub encargos: Vec<Encargo>,
    siguiente: u64,
    /// El libro que puse en Drive por última vez, en huella.
    pub puesto: String,
    /// Lo que pesaba y fue hoy por una conexión que se paga: qué día (desde 1970) y cuántos bytes.
    gastado: (u64, u64),
    /// Desde cuándo falta demasiado para creerlo (ms; 0: no falta).
    faltaba: u64,
    /// Desde cuándo está cada canción fuera de la lista con su audio aquí. No se guarda: al abrir, se cuenta otra vez.
    caidas: BTreeMap<String, u64>,
    /// Los libros de los demás, y la huella de cada uno: por el id de su archivo en Drive.
    pub otros: BTreeMap<String, (String, Libro)>,
}

/// En la de la persona, la del reparto.
pub const CARPETA: &str = "reparto";
const ESTADO: &str = "estado";
const OTROS: &str = "otros";
const QUITADO: &str = "quitado";
const LEYENDO: &str = "quitado.leyendo";

impl Estado {
    pub fn nuevo(equipo: &str, nombre: &str) -> Self {
        Self { equipo: equipo.into(), nombre: nombre.into(), ..Self::default() }
    }

    /// Uno ilegible es como ninguno: se rehace mirando lo que hay, y lo que ya es igual en los demás no viaja.
    pub fn leer(dir: &Path) -> Self {
        let json = |f: &str| fs::read(dir.join(f)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or_default();
        let (v, otros) = (json(ESTADO), json(OTROS));
        let objeto = |v: &Value| v.as_object().cloned().unwrap_or_default();
        let texto = |v: &Value| v.as_str().unwrap_or_default().to_string();
        Self {
            equipo: texto(&v["equipo"]),
            nombre: texto(&v["nombre"]),
            cosas: objeto(&v["cosas"])
                .into_iter()
                .filter_map(|(clave, m)| {
                    let e = Entrada::leer(m[0].as_str()?)?;
                    let h = m[4].as_str().unwrap_or(&e.v.h).to_string();
                    let antes = m[5].as_array().into_iter().flatten().map(texto).collect();
                    Some((clave, Mia { e, mide: m[1].as_u64()?, cambio: m[2].as_u64()?, nombre: texto(&m[3]), h, antes }))
                })
                .collect(),
            fichas: objeto(&v["fichas"]).into_iter().collect(),
            titulos: objeto(&v["titulos"]).into_iter().map(|(k, v)| (k, texto(&v))).collect(),
            encargos: v["encargos"].as_array().into_iter().flatten().filter_map(|e| Some(Encargo { n: e[0].as_u64()?, que: texto(&e[1]), id: texto(&e[2]), dato: e[3].clone() })).collect(),
            siguiente: v["siguiente"].as_u64().unwrap_or(1),
            puesto: texto(&v["puesto"]),
            gastado: (v["gastado"][0].as_u64().unwrap_or(0), v["gastado"][1].as_u64().unwrap_or(0)),
            faltaba: v["faltaba"].as_u64().unwrap_or(0),
            caidas: BTreeMap::new(),
            otros: objeto(&otros).into_iter().filter_map(|(id, o)| Some((id, (texto(&o[0]), Libro::leer(o[1].as_str()?.as_bytes())?)))).collect(),
        }
    }

    /// Lo que se guarda, en texto. (Los libros de los demás van aparte: [`Estado::guardar_otros`].)
    pub fn texto(&self) -> String {
        let cosas: Map<String, Value> = self
            .cosas
            .iter()
            .map(|(clave, m)| (clave.clone(), json!([m.e.texto(), m.mide, m.cambio, m.nombre, if m.h == m.e.v.h { Value::Null } else { m.h.clone().into() }, m.antes])))
            .collect();
        let encargos: Vec<Value> = self.encargos.iter().map(|e| json!([e.n, e.que, e.id, e.dato])).collect();
        json!({ "equipo": self.equipo, "nombre": self.nombre, "cosas": cosas, "fichas": self.fichas, "titulos": self.titulos, "encargos": encargos, "siguiente": self.siguiente, "puesto": self.puesto, "gastado": self.gastado, "faltaba": self.faltaba }).to_string()
    }

    pub fn guardar(&self, dir: &Path) -> io::Result<()> {
        escribir(&dir.join(ESTADO), self.texto().as_bytes())
    }

    /// Lo que se guarda, para saber luego si cambió: comparar cuesta mucho menos que escribirlo en cada vuelta.
    pub fn copia(&self) -> Self {
        let Self { equipo, nombre, cosas, fichas, titulos, encargos, siguiente, puesto, gastado, faltaba, caidas: _, otros: _ } = self;
        Self {
            equipo: equipo.clone(),
            nombre: nombre.clone(),
            cosas: cosas.clone(),
            fichas: fichas.clone(),
            titulos: titulos.clone(),
            encargos: encargos.clone(),
            siguiente: *siguiente,
            puesto: puesto.clone(),
            gastado: *gastado,
            faltaba: *faltaba,
            ..Self::default()
        }
    }

    pub fn igual(&self, otro: &Self) -> bool {
        let Self { equipo, nombre, cosas, fichas, titulos, encargos, siguiente, puesto, gastado, faltaba, caidas: _, otros: _ } = self;
        (equipo, nombre, encargos, siguiente, puesto, gastado, faltaba) == (&otro.equipo, &otro.nombre, &otro.encargos, &otro.siguiente, &otro.puesto, &otro.gastado, &otro.faltaba)
            && (cosas, fichas, titulos) == (&otro.cosas, &otro.fichas, &otro.titulos)
    }

    pub fn guardar_otros(&self, dir: &Path) -> io::Result<()> {
        let otros: Map<String, Value> = self.otros.iter().map(|(id, (huella, l))| (id.clone(), json!([huella, l.texto()]))).collect();
        escribir(&dir.join(OTROS), Value::from(otros).to_string().as_bytes())
    }

    pub fn libro(&self) -> Libro {
        Libro {
            equipo: self.equipo.clone(),
            nombre: self.nombre.clone(),
            cosas: self.cosas.iter().map(|(clave, m)| (clave.clone(), m.e.clone())).collect(),
            canciones: self.titulos.keys().filter(|id| self.tiene(&format!("cancion/{id}"))).filter_map(|id| Some((id.clone(), self.titulo(id)?))).collect(),
        }
    }

    pub fn titulo(&self, id: &str) -> Option<Titulo> {
        Some(Titulo { k: self.titulos.get(id)?.clone(), dura: self.fichas.get(id).and_then(|f| f["duration"].as_f64()).unwrap_or(0.0).round() as u32 })
    }

    pub fn gastado_hoy(&self, ahora: u64) -> u64 {
        if self.gastado.0 == ahora / 86_400_000 { self.gastado.1 } else { 0 }
    }

    pub fn gastar(&mut self, ahora: u64, bytes: u64) {
        self.gastado = (ahora / 86_400_000, self.gastado_hoy(ahora) + bytes);
    }

    pub fn tiene(&self, clave: &str) -> bool {
        self.cosas.get(clave).is_some_and(|m| m.e.esta == Esta::Tengo)
    }

    /// La versión más nueva que se conoce de algo, la tenga quien la tenga.
    pub fn conocida(&self, clave: &str) -> Version {
        let suyas = self.otros.values().filter_map(|(_, l)| l.cosas.get(clave)).map(|e| &e.v);
        suyas.chain(self.cosas.get(clave).map(|m| &m.e.v)).max().cloned().unwrap_or_default()
    }

    pub fn encargar(&mut self, que: &str, id: &str, dato: Value) {
        // De una canción vale lo último que se dijo.
        self.encargos.retain(|e| e.id != id || e.que != que);
        self.encargos.push(Encargo { n: self.siguiente, que: que.into(), id: id.into(), dato });
        self.siguiente += 1;
    }

    pub fn encargado(&self, id: &str, cuales: &[&str]) -> bool {
        self.encargos.iter().any(|e| e.id == id && cuales.contains(&e.que.as_str()))
    }

    /// Las que en otro equipo son esta con otro id, y allí aún no se lo cambiaron: para la persona son la misma canción.
    fn gemelas_de(&self, id: &str) -> BTreeSet<String> {
        let (Some(titulo), suya) = (self.titulo(id), format!("cancion/{id}")) else { return BTreeSet::new() };
        let libros = || self.otros.values().map(|(_, l)| l);
        let sola = |otra: &&String| {
            let clave = format!("cancion/{otra}");
            *otra != id && !self.tiene(&clave) && !libros().any(|l| l.tiene(&suya) && l.tiene(&clave))
        };
        libros().flat_map(|l| &l.canciones).filter(|(_, suyo)| titulo.puede_ser(suyo)).map(|(otra, _)| otra).filter(sola).cloned().collect()
    }

    /// La persona borró una canción: fuera su ficha, y que lo sepan todos.
    fn borrada(&mut self, id: &str, v: Version) {
        for clase in ["portada", "letra", "ficha"] {
            self.cosas.remove(&format!("{clase}/{id}"));
        }
        self.fichas.remove(id);
        self.titulos.remove(id);
        self.encargos.retain(|e| e.id != id);
        self.cosas.insert(format!("cancion/{id}"), Mia::sin_archivo(v, Esta::Borre));
    }

    /// La persona borró algo en otro equipo. Una canción la quita aquí la página, que es quien lleva la lista.
    pub fn borrar_aqui(&mut self, clave: &str, v: Version) {
        match partes(clave) {
            ("cancion", id) => {
                self.borrada(id, v);
                self.encargar("baja", id, Value::Null);
            }
            _ => drop(self.cosas.insert(clave.into(), Mia::sin_archivo(v, Esta::Borre))),
        }
    }

    /// Una canción de aquí ya lleva el id de los demás. De su título, su portada y su letra queda en todos la versión más nueva.
    pub fn renombrada(&mut self, de: &str, a: &str, cuando: u64) {
        let ultima = self.conocida(&format!("cancion/{de}"));
        self.encargos.retain(|e| e.id != de);
        for clase in ["cancion", "portada", "letra", "ficha"] {
            let (vieja, nueva) = (format!("{clase}/{de}"), format!("{clase}/{a}"));
            if let Some(mut m) = self.cosas.remove(&vieja) {
                m.nombre = m.nombre.replacen(de, a, 1);
                self.cosas.insert(nueva, m);
            }
        }
        if let Some(f) = self.fichas.remove(de) {
            self.fichas.insert(a.into(), f);
        }
        if let Some(t) = self.titulos.remove(de) {
            self.titulos.insert(a.into(), t);
        }
        let mut ya_no = Mia::sin_archivo(Version { n: ultima.n + 1, at: cuando, h: String::new() }, Esta::Borre);
        ya_no.e.ahora = Some(a.into());
        self.cosas.insert(format!("cancion/{de}"), ya_no);
    }
}

/// Mientras se quita algo no se mira, ni al revés: entre la nota y el archivo, lo borrado parecería perdido y volvería de otro equipo.
static QUITANDO: Mutex<()> = Mutex::new(());

/// La persona quita algo desde Frame. Antes de quitarlo se apunta: que un archivo falte no dice si lo borró ella o se perdió.
/// `caja`: su carpeta.
pub fn quitar_y_decirlo<T>(caja: &Path, clave: &str, quitar: impl FnOnce() -> T) -> T {
    use std::io::Write;
    let _uno = QUITANDO.lock().unwrap_or_else(|e| e.into_inner());
    let dir = caja.join(CARPETA);
    if dir.join(ESTADO).exists() {
        let _ = File::options().create(true).append(true).open(dir.join(QUITADO)).and_then(|mut f| f.write_all(format!("{clave}\n").as_bytes()));
    }
    quitar()
}

/// Lo apuntado, sin perder lo que se apunte mientras se lee. [`leido`] lo da por recogido.
fn quitados(dir: &Path) -> BTreeSet<String> {
    let (nuevo, leyendo) = (dir.join(QUITADO), dir.join(LEYENDO));
    let mut texto = fs::read_to_string(&leyendo).unwrap_or_default();
    if nuevo.exists() {
        // Si la vuelta anterior se cortó, lo suyo sigue aquí: se juntan.
        texto += &fs::read_to_string(&nuevo).unwrap_or_default();
        if escribir(&leyendo, texto.as_bytes()).is_ok() {
            let _ = fs::remove_file(&nuevo);
        }
    }
    texto.lines().map(str::to_string).collect()
}

pub fn leido(dir: &Path) {
    let _ = fs::remove_file(dir.join(LEYENDO));
}

// ------------------------------------------------------------
// Mirar
// ------------------------------------------------------------

struct Visto {
    nombre: String,
    mide: u64,
    cambio: u64,
    /// De un enlace, el archivo de la persona, donde ella lo tenga.
    enlace: Option<PathBuf>,
}

/// Lo que hay en el disco de cada clave. De un documento con varias versiones en su carpeta, el de siempre o el más nuevo.
fn vistos(raiz: &Path, persona: &str, antes: &BTreeMap<String, Mia>) -> (BTreeMap<String, Visto>, BTreeSet<String>) {
    let (mut hay, mut de_galeria) = (BTreeMap::<String, Visto>::new(), BTreeSet::new());
    for (clase, archivos) in lista(&raiz.join(persona)) {
        if !CLASES.contains(&clase.as_str()) {
            continue;
        }
        for (nombre, (mide, cambio)) in archivos {
            let clave = format!("{clase}/{}", nombre.split(['/', '@', '.']).next().unwrap_or_default());
            if nombre.ends_with(".parte") || mide == 0 || !es_clave(&clave) {
                continue;
            }
            if nombre.contains('@') {
                // Una foto de la galería: viaja como su código, y cada equipo la recorta de la suya (lib/image-refs.ts).
                de_galeria.insert(clave);
                continue;
            }
            let mut nuevo = Visto { nombre, mide, cambio, enlace: None };
            if nuevo.nombre.ends_with(".enlace") {
                let Some(sitio) = Sitio::de(raiz, &format!("{persona}/{clase}/{}", nuevo.nombre)) else { continue };
                if sitio.es_enlace() {
                    let Some(ruta) = sitio.ruta() else { continue };
                    (nuevo.mide, nuevo.cambio) = medidas_de(&ruta).filter(|m| m.0 > 0).unwrap_or((0, 0));
                    nuevo.enlace = Some(ruta);
                }
            }
            let suyo = antes.get(&clave).map(|m| m.nombre.as_str());
            match hay.get(&clave) {
                Some(otro) if Some(otro.nombre.as_str()) == suyo || Some(nuevo.nombre.as_str()) != suyo && otro.cambio >= nuevo.cambio => {}
                _ => drop(hay.insert(clave, nuevo)),
            }
        }
    }
    (hay, de_galeria)
}

/// Pone el estado al día con lo que hay. `false`: todavía no se puede creer lo que se ve, y no hay que contárselo a nadie.
/// `ahora`: la hora de este equipo.
pub fn mirar(e: &mut Estado, raiz: &Path, persona: &str, dir: &Path, pagina: &Pagina, ahora: u64) -> bool {
    let ((hay, de_galeria), quitadas) = {
        let _uno = QUITANDO.lock().unwrap_or_else(|e| e.into_inner());
        (vistos(raiz, persona, &e.cosas), quitados(dir))
    };

    let en_lista = |e: &Estado, id: &str| pagina.fichas.contains_key(id) || e.encargado(id, &["alta"]);
    let mut aparecen: BTreeSet<String> = BTreeSet::new();
    for (clave, v) in &hay {
        if let Some(id) = cancion_de(clave) {
            // De una que no está en la lista ni se espera, no se sabe nada: una importación que no acabó. Y de una recién
            // borrada no se dice nada hasta que pase el «Deshacer».
            if !en_lista(e, id) && !e.cosas.contains_key(clave) || pagina.fichas.contains_key(id) && !pagina.titulos.contains_key(id) && !e.cosas.contains_key(clave) {
                continue;
            }
            aparecen.insert(clave.clone());
            if pagina.purgando.contains(id) {
                continue;
            }
        }
        aparecen.insert(clave.clone());
        let antes = e.cosas.get(clave);
        if clave.starts_with("cancion/") && antes.is_some_and(|m| m.e.esta == Esta::Borre) {
            continue; // ya está borrada en todos: su archivo se va en cuanto la página la quite de la lista
        }
        if v.mide == 0 {
            // Un enlace que ahora no se deja leer: mientras siga así, no lo puedo dar.
            e.cosas.get_mut(clave).filter(|m| m.e.esta == Esta::Tengo).into_iter().for_each(|m| m.e.esta = Esta::Solte);
            continue;
        }
        let igual = antes.is_some_and(|m| (m.mide, m.cambio, &m.nombre) == (v.mide, v.cambio, &v.nombre) && m.e.esta != Esta::Borre);
        let hace_falta = pagina.nombra(clave);
        if igual {
            let m = e.cosas.get_mut(clave).expect("recién visto");
            // La copia de otro equipo es más nueva que el archivo de la persona: sigue valiendo «no me la mandes».
            let atras = v.enlace.is_some() && m.h != m.e.v.h;
            m.e.esta = if hace_falta && !atras { Esta::Tengo } else { Esta::Solte };
            continue;
        }
        let esta = if hace_falta { Esta::Tengo } else { Esta::Solte };
        let (version, h, pasado) = if no_cambia(clave) {
            (antes.map(|m| m.e.v.clone()).unwrap_or_default(), String::new(), Vec::new())
        } else {
            if antes.is_some() && con_versiones(clave) && ahora.saturating_sub(v.cambio) < QUIETO {
                continue;
            }
            let Some(ruta) = v.enlace.clone().or_else(|| Sitio::de(raiz, &format!("{persona}/{}/{}", partes(clave).0, v.nombre))?.ruta()) else { continue };
            let Ok(h) = File::open(ruta).and_then(huella_de).map(|h| corta(&h)) else { continue };
            match antes {
                // Lo tocaron sin cambiarlo.
                Some(m) if m.h == h && m.e.esta != Esta::Borre => (m.e.v.clone(), h, m.antes.clone()),
                Some(m) => {
                    let pasado = if con_versiones(clave) { std::iter::once(seña(&m.h)).chain(m.antes.iter().cloned()).take(VERSIONES).collect() } else { Vec::new() };
                    (Version { n: e.conocida(clave).n + 1, at: v.cambio, h: h.clone() }, h, pasado)
                }
                // La primera vez que se ve: si otro equipo tiene la misma, no hay nada que contar; y si tiene otra, decide la fecha. Las
                // fotos que mandaba una versión anterior llegaban reducidas y con la fecha de la original: a igualdad, la que pesa más.
                None => {
                    let pesa = if clave.starts_with("imagen/") { (v.mide / 1024).min(999) } else { 0 };
                    let suya = e.conocida(clave);
                    (if suya.h == h { suya } else { Version { n: suya.n, at: v.cambio + pesa, h: h.clone() } }, h, Vec::new())
                }
            }
        };
        e.cosas.insert(clave.clone(), Mia { e: Entrada::nueva(version, esta), mide: v.mide, cambio: v.cambio, nombre: v.nombre.clone(), h, antes: pasado });
    }

    // --- Las fichas ---
    for (id, ficha) in &pagina.fichas {
        let (Some(titulo), clave) = (pagina.titulos.get(id), format!("ficha/{id}")) else { continue };
        if pagina.purgando.contains(id) || e.encargado(id, &["baja", "gemela"]) {
            continue;
        }
        aparecen.insert(clave.clone());
        // Con un cambio de otro equipo por aplicar, la de la página es la de antes: no es que la persona la cambiara aquí.
        if !(e.fichas.get(id) == Some(ficha) && e.cosas.contains_key(&clave) || e.encargado(id, &["alta"])) {
            let h = corta(&hex(&Sha256::digest(json!([ficha["title"], ficha["artist"], ficha["album"]]).to_string())));
            let v = match e.cosas.get(&clave) {
                Some(m) if m.h == h => None,
                Some(_) => Some(Version { n: e.conocida(&clave).n + 1, at: ahora, h: h.clone() }),
                None => Some(Version { n: 0, at: 0, h: h.clone() }),
            };
            if let Some(v) = v {
                e.cosas.insert(clave, Mia::sin_archivo(v, Esta::Tengo));
            }
            e.fichas.insert(id.clone(), ficha.clone());
        }
        if e.titulos.get(id) != Some(titulo) {
            e.titulos.insert(id.clone(), titulo.clone());
        }
    }

    // --- Lo que falta ---
    let mut perdidas = Vec::new();
    for clave in e.cosas.iter().filter(|(clave, m)| m.e.esta != Esta::Borre && !aparecen.contains(*clave)).map(|(clave, _)| clave.clone()).collect::<Vec<_>>() {
        if quitadas.contains(&clave) {
            continue;
        }
        match cancion_de(&clave) {
            // Se está yendo, o aún no llegó a la lista.
            Some(id) if pagina.purgando.contains(id) || quitadas.contains(&format!("cancion/{id}")) => {}
            Some(id) if clave.starts_with("ficha/") && (e.encargado(id, &["alta", "baja", "gemela"]) || hay.contains_key(&format!("cancion/{id}"))) => {}
            // La persona la cambió por una de la galería: la suya ya no hace falta.
            _ if de_galeria.contains(&clave) => {
                let v = e.conocida(&clave);
                e.cosas.get_mut(&clave).expect("está").e = Entrada::nueva(v, Esta::Solte);
            }
            // Lo que ya no hacía falta y ya no está.
            _ if e.cosas[&clave].e.esta == Esta::Solte => {}
            _ => perdidas.push(clave),
        }
    }
    if perdidas.len() > 20 && perdidas.len() > hay.len() / 2 {
        if e.faltaba == 0 || ahora < e.faltaba {
            e.faltaba = ahora;
        }
        if ahora - e.faltaba < INCREIBLE {
            return false;
        }
    } else {
        e.faltaba = 0;
    }
    for clave in perdidas {
        e.cosas.remove(&clave); // ya no la tengo: alguien me la mandará
    }

    // --- Lo que la persona quitó ---
    for clave in quitadas.iter().filter(|clave| !hay.contains_key(*clave)) {
        let (clase, id) = partes(clave);
        // Con su canción se van su portada y su letra, y eso ya lo dice ella.
        let con_su_cancion = clase != "cancion" && cancion_de(clave).is_some_and(|id| {
            let suya = format!("cancion/{id}");
            quitadas.contains(&suya) || e.cosas.get(&suya).is_some_and(|m| m.e.esta == Esta::Borre)
        });
        // De una que no estaba en mi libro la persona no borró nada: es una importación que no entró, y limpia su copia.
        let sin_entrar = cancion_de(clave).is_some_and(|id| !["cancion", "ficha"].iter().any(|clase| e.cosas.contains_key(&format!("{clase}/{id}"))));
        if !CLASES.contains(&clase) || con_su_cancion || sin_entrar || e.cosas.get(clave).is_some_and(|m| m.e.esta == Esta::Borre) {
            continue;
        }
        let v = e.conocida(clave);
        let borrada = Version { n: v.n + 1, at: ahora, h: String::new() };
        match clase {
            "cancion" => {
                for otra in e.gemelas_de(id) {
                    let n = e.conocida(&format!("cancion/{otra}")).n + 1;
                    e.borrada(&otra, Version { n, ..borrada.clone() });
                }
                e.borrada(id, borrada);
            }
            _ if borra_en_todos(clave) => drop(e.cosas.insert(clave.clone(), Mia::sin_archivo(borrada, Esta::Borre))),
            _ => drop(e.cosas.insert(clave.clone(), Mia::sin_archivo(v, Esta::Solte))),
        }
    }

    // Una borrada en otro equipo que sigue en la lista: la página aún no lo hizo, o el encargo se perdió.
    let siguen: Vec<String> = pagina.fichas.keys().filter(|id| e.cosas.get(&format!("cancion/{id}")).is_some_and(|m| m.e.esta == Esta::Borre) && !pagina.purgando.contains(*id) && !e.encargado(id, &["baja"])).cloned().collect();
    for id in siguen {
        e.encargar("baja", &id, Value::Null);
    }

    // --- Una canción cuyo audio está aquí y que se cayó de la lista sin que nadie la borrara: vuelve ---
    let fuera: BTreeMap<String, u64> = e
        .fichas
        .keys()
        .filter(|id| !pagina.fichas.contains_key(*id) && !pagina.purgando.contains(*id) && e.tiene(&format!("cancion/{id}")) && hay.contains_key(&format!("cancion/{id}")))
        .filter(|id| !e.encargado(id, &["alta", "baja", "gemela"]) && !quitadas.contains(&format!("cancion/{id}")))
        .map(|id| (id.clone(), *e.caidas.get(id).unwrap_or(&ahora)))
        .collect();
    for (id, _) in fuera.iter().filter(|(_, desde)| ahora.saturating_sub(**desde) > CAIDA) {
        let ficha = e.fichas[id].clone();
        e.encargar("alta", id, ficha);
    }
    e.caidas = fuera;

    // --- Lo que ya no hace falta recordar ---
    let Estado { cosas, otros, .. } = e;
    cosas.retain(|clave, m| match m.e.esta {
        Esta::Borre => ahora.saturating_sub(m.e.v.at) < MEMORIA,
        // Lo que nombra otra vez alguna ficha (llegó después) vuelve a hacer falta. Una foto cambiada por otra de la galería, no.
        Esta::Solte => hay.contains_key(clave) || otros.values().any(|(_, l)| l.cosas.contains_key(clave)) && (clave.starts_with("imagen/") || !pagina.nombra(clave)),
        Esta::Tengo => true,
    });
    true
}

/// Lo que se puede corregir en dos equipos a la vez y conviene no pisar.
fn con_versiones(clave: &str) -> bool {
    matches!(partes(clave).0, "documento" | "adjunto")
}
