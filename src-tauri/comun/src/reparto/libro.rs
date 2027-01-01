//! Qué tiene cada equipo, qué le falta a cada uno y quién se lo da. Solo cuentas: ni disco ni red.
//!
//! Cada equipo escribe su libro y lee los de los demás. Juntarlos da lo mismo en cualquier orden y con cualquier número de
//! equipos, así que todos llegan a la misma conclusión sin ponerse de acuerdo.

use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

/// Cuál de dos es más nueva: cuántas veces cambió; a igualdad, cuándo; y si también, la huella, para que todos digan lo mismo.
/// Una canción o una grabación no cambian nunca: la suya es siempre la primera.
#[derive(Debug, Clone, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Version {
    pub n: u32,
    /// Cuándo cambió (ms).
    pub at: u64,
    /// Dieciséis letras de la huella SHA-256 de su contenido.
    pub h: String,
}

fn en_base36(mut n: u64) -> String {
    let mut letras = Vec::new();
    while n > 0 || letras.is_empty() {
        letras.push(b"0123456789abcdefghijklmnopqrstuvwxyz"[(n % 36) as usize]);
        n /= 36;
    }
    letras.iter().rev().map(|b| *b as char).collect()
}

impl Version {
    pub fn texto(&self) -> String {
        format!("{}.{}.{}", self.n, en_base36(self.at), self.h)
    }

    pub fn leer(texto: &str) -> Option<Self> {
        let mut partes = texto.splitn(3, '.');
        let (n, at, h) = (partes.next()?.parse().ok()?, u64::from_str_radix(partes.next()?, 36).ok()?, partes.next()?);
        (h.len() <= 16 && h.bytes().all(|b| b.is_ascii_hexdigit())).then(|| Self { n, at, h: h.into() })
    }

    /// ¿Es lo mismo que la otra, o más nueva?
    pub fn vale_por(&self, otra: &Self) -> bool {
        self.h == otra.h || self >= otra
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Esta {
    Tengo,
    /// La tuve y aquí ya no hace falta: que no me la manden. Solo cuenta hasta esta versión.
    Solte,
    /// La persona la borró: fuera de todos.
    Borre,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entrada {
    pub v: Version,
    pub esta: Esta,
    /// De una canción que ya no existe con este id, el que lleva ahora: era la misma que otra de otro equipo.
    pub ahora: Option<String>,
}

impl Entrada {
    pub fn nueva(v: Version, esta: Esta) -> Self {
        Self { v, esta, ahora: None }
    }

    pub fn texto(&self) -> String {
        let ahora = self.ahora.as_ref().map(|id| format!(">{id}")).unwrap_or_default();
        format!("{}{}{ahora}", match self.esta { Esta::Tengo => "", Esta::Solte => "-", Esta::Borre => "x" }, self.v.texto())
    }

    pub fn leer(texto: &str) -> Option<Self> {
        let (texto, ahora) = match texto.split_once('>') {
            Some((texto, id)) => (texto, Some(es_id(id).then(|| id.to_string())?)),
            None => (texto, None),
        };
        let (esta, resto) = match texto.as_bytes().first()? {
            b'-' => (Esta::Solte, &texto[1..]),
            b'x' => (Esta::Borre, &texto[1..]),
            _ => (Esta::Tengo, texto),
        };
        Some(Self { v: Version::leer(resto)?, esta, ahora })
    }
}

/// Con qué se reconoce a la gemela de una canción en otro equipo: su título y su artista, en huella, y cuántos segundos dura.
#[derive(Debug, Clone, PartialEq)]
pub struct Titulo {
    pub k: String,
    pub dura: u32,
}

/// Delante de la huella de una sin artista.
pub const SIN_ARTISTA: char = '-';

impl Titulo {
    /// ¿Pueden ser la misma? Una hora de lluvia y su minuto de muestra se llaman igual y no lo son. Y sin artista («Pista 1»), solo si
    /// duran lo mismo.
    pub fn puede_ser(&self, otra: &Self) -> bool {
        let (corta, larga) = (self.dura.min(otra.dura), self.dura.max(otra.dura));
        self.k == otra.k && if self.k.starts_with(SIN_ARTISTA) { corta > 0 && larga - corta <= 2 } else { corta == 0 || larga <= corta + corta / 2 }
    }

    pub fn texto(&self) -> String {
        format!("{}.{}", self.k, self.dura)
    }

    pub fn leer(texto: &str) -> Option<Self> {
        let (k, dura) = texto.rsplit_once('.')?;
        Some(Self { k: k.into(), dura: dura.parse().ok()? })
    }
}

/// El libro de un equipo. Cada cosa se llama `<clase>/<id>`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Libro {
    pub equipo: String,
    /// Cómo lo ve la persona: «Galaxy Tab S10 FE».
    pub nombre: String,
    pub cosas: BTreeMap<String, Entrada>,
    pub canciones: BTreeMap<String, Titulo>,
}

const FORMA: u64 = 1;

impl Libro {
    pub fn texto(&self) -> String {
        let cosas: Map<String, Value> = self.cosas.iter().map(|(clave, e)| (clave.clone(), e.texto().into())).collect();
        let canciones: Map<String, Value> = self.canciones.iter().map(|(id, t)| (id.clone(), t.texto().into())).collect();
        json!({ "v": FORMA, "equipo": self.equipo, "nombre": self.nombre, "cosas": cosas, "canciones": canciones }).to_string()
    }

    /// Lo que no se entienda de una línea no estropea las demás. Nada, si no es un libro.
    pub fn leer(texto: &[u8]) -> Option<Self> {
        let todo: Value = serde_json::from_slice(texto).ok()?;
        let equipo = todo["equipo"].as_str().filter(|e| !e.is_empty())?.to_string();
        let pares = |que: &str| todo[que].as_object().into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect::<Vec<_>>();
        Some(Self {
            equipo,
            nombre: todo["nombre"].as_str().unwrap_or_default().chars().take(60).collect(),
            cosas: pares("cosas").into_iter().filter(|(clave, _)| es_clave(clave)).filter_map(|(clave, e)| Some((clave, Entrada::leer(&e)?))).collect(),
            canciones: pares("canciones").into_iter().filter_map(|(id, t)| Some((id, Titulo::leer(&t)?))).collect(),
        })
    }

    pub fn tiene(&self, clave: &str) -> bool {
        self.cosas.get(clave).is_some_and(|e| e.esta == Esta::Tengo)
    }
}

/// Lo que dicen los libros y los paquetes acaba en rutas del disco: aquí no pasa nada que no sea un id. Y con 64 letras como mucho, lo
/// que se apunta de cada cosa cabe en las 124 que admite Drive.
pub fn es_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_%".contains(&b))
}

pub fn es_clave(clave: &str) -> bool {
    let (clase, id) = partes(clave);
    !clase.is_empty() && clase.bytes().all(|b| b.is_ascii_lowercase()) && es_id(id)
}

/// `<clase>/<id>` en sus dos partes.
pub fn partes(clave: &str) -> (&str, &str) {
    clave.split_once('/').unwrap_or((clave, ""))
}

/// La canción a la que pertenece algo, si es de alguna: su audio, su portada, su letra o su ficha.
pub fn cancion_de(clave: &str) -> Option<&str> {
    let (clase, id) = partes(clave);
    matches!(clase, "cancion" | "portada" | "letra" | "ficha").then_some(id)
}

/// Con un id, su contenido es siempre el mismo.
pub fn no_cambia(clave: &str) -> bool {
    matches!(partes(clave).0, "cancion" | "grabacion")
}

/// Lo que se borra aquí y no lo dice ninguna ficha de la cuenta: hay que decírselo a los demás. (De un adjunto, una grabación o la
/// foto de una asignatura ya lo dice la suya, que viaja con la cuenta.)
pub fn borra_en_todos(clave: &str) -> bool {
    let (clase, id) = partes(clave);
    matches!(clase, "cancion" | "portada" | "letra") || clase == "imagen" && (id.starts_with("profileAvatar_") || id.starts_with("scheduleImage_"))
}

/// El libro de otro equipo.
#[derive(Debug, Clone)]
pub struct Otro {
    pub libro: Libro,
    /// Se le espera: dio señales hace poco.
    pub activo: bool,
    /// Hace cuánto lo escribió (ms).
    pub hace: u64,
}

/// Algo que está de paso en Drive.
#[derive(Debug, Clone)]
pub struct Paquete {
    pub id: String,
    /// El equipo que lo subió.
    pub de: String,
    pub lleva: Vec<(String, Version)>,
    /// De las canciones que lleva: antes de bajar una ya se sabe si es la gemela de otra.
    pub canciones: BTreeMap<String, Titulo>,
    pub mide: u64,
    /// La huella de todo él, según Drive.
    pub huella: String,
    pub creado: u64,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Plan {
    /// Lo que aquí hay y la persona borró en otro equipo, con la versión del borrado.
    pub borrar: Vec<(String, Version)>,
    /// Canciones de aquí que en otro equipo llevan otro id: el de aquí y el que queda.
    pub gemelas: Vec<(String, String)>,
    /// Canciones que otro equipo juntó con una que aquí también está: son dos de verdad. Con esta versión vuelven a todos.
    pub vuelven: Vec<(String, Version)>,
    /// De qué paquetes (por su id) hay que sacar qué.
    pub bajar: Vec<(String, Vec<String>)>,
    /// Lo que hay que subir, y los equipos que lo esperan. Lo de una canción va junto.
    pub subir: Vec<(Vec<String>, BTreeSet<String>)>,
    /// Los paquetes que ya no espera nadie.
    pub quitar: Vec<String>,
    /// Lo que aquí falta y aún no está en Drive, en canciones y archivos.
    pub esperando: usize,
    /// Lo que le falta a cada uno de los demás, y lo que ocupa en Drive lo que ya está ahí para él.
    pub les_falta: BTreeMap<String, usize>,
    pub ocupa: BTreeMap<String, u64>,
}

/// Si a otro le toca subir algo y no aparece en este rato, lo sube quien lo tenga.
const SE_RETRASA: u64 = 10 * 60_000;

struct Cuenta<'a> {
    /// De cada cosa, la versión más nueva que alguien puede dar.
    mejor: BTreeMap<&'a str, &'a Version>,
    borradas: BTreeMap<&'a str, &'a Entrada>,
    /// De cada canción repetida, la que queda.
    queda: BTreeMap<&'a str, &'a str>,
    /// Y al revés: las que son la misma que esta.
    sobran: BTreeMap<&'a str, Vec<&'a str>>,
}

impl<'a> Cuenta<'a> {
    fn borrada(&self, clave: &str) -> bool {
        let suya = cancion_de(clave).and_then(|id| self.borradas.get(format!("cancion/{id}").as_str()));
        suya.is_some() || self.borradas.contains_key(clave)
    }

    /// Cómo se llama ahora una canción que se juntó con otra. Nada: la persona la borró.
    fn sigue(&self, mut id: &'a str) -> Option<&'a str> {
        for _ in 0..16 {
            let Some(e) = self.borradas.get(format!("cancion/{id}").as_str()) else { return Some(id) };
            id = e.ahora.as_deref()?;
        }
        None
    }

    fn le_falta(&self, libro: &Libro, clave: &str) -> bool {
        let Some(mejor) = self.mejor.get(clave) else { return false };
        if self.borrada(clave) {
            return false;
        }
        if let Some(id) = cancion_de(clave) {
            // De una canción sin audio no sirve lo demás. De dos gemelas solo viaja una, y quien tiene la otra ya la tiene.
            let gemela = self.sobran.get(id).is_some_and(|otras| otras.iter().any(|otra| libro.tiene(&format!("cancion/{otra}"))));
            if gemela || self.queda.contains_key(id) || !self.mejor.contains_key(format!("cancion/{id}").as_str()) {
                return false;
            }
        }
        match libro.cosas.get(clave) {
            None => true,
            // Tras un borrado, solo lo que se puso después.
            Some(e) if e.esta == Esta::Borre => e.v < **mejor,
            Some(e) => !(no_cambia(clave) || e.v.vale_por(mejor)),
        }
    }
}

/// Con más del mismo título que estas no son repetidas: es que no se sabe cómo se llaman.
const MUCHAS: usize = 40;

/// Las canciones de `libros` que son la misma con distinto id: la que queda y cada una de las otras. Mismo título y artista, y ninguno
/// de `todos` tiene dos de ellas (si alguno las tiene, son dos de verdad: la de estudio y la del directo). Queda el id menor. De cada
/// título, las que menos se llevan en duración, primero.
fn gemelas<'a>(libros: &[&'a Libro], todos: &[&'a Libro], viva: impl Fn(&str) -> bool) -> Vec<(&'a str, &'a str)> {
    let mut por_titulo: BTreeMap<&str, BTreeMap<&str, &Titulo>> = BTreeMap::new();
    for libro in libros {
        for (id, titulo) in &libro.canciones {
            if libro.tiene(&format!("cancion/{id}")) && viva(id) {
                por_titulo.entry(&titulo.k).or_default().entry(id).or_insert(titulo);
            }
        }
    }
    let juntas = |a: &str, b: &str| todos.iter().any(|l| l.tiene(&format!("cancion/{a}")) && l.tiene(&format!("cancion/{b}")));
    let mut todas = Vec::new();
    for ids in por_titulo.values().filter(|ids| (2..=MUCHAS).contains(&ids.len())) {
        let ids: Vec<(&str, &Titulo)> = ids.iter().map(|(id, titulo)| (*id, *titulo)).collect();
        let mut pares: Vec<(u32, usize, usize)> = (0..ids.len()).flat_map(|i| (i + 1..ids.len()).map(move |j| (i, j))).map(|(i, j)| (ids[i].1.dura.abs_diff(ids[j].1.dura), i, j)).collect();
        pares.sort_unstable();
        // Si se bajó en tres equipos a la vez, las tres son una: de dos en dos, la tercera viajaría entre medias.
        let mut grupo: Vec<usize> = (0..ids.len()).collect();
        for (_, i, j) in pares {
            let (uno, otro) = (grupo[i].min(grupo[j]), grupo[i].max(grupo[j]));
            let de = |cual: usize| ids.iter().zip(&grupo).filter(move |(_, g)| **g == cual).map(|(x, _)| x);
            if uno != otro && de(uno).all(|a| de(otro).all(|b| a.1.puede_ser(b.1) && !juntas(a.0, b.0))) {
                grupo.iter_mut().filter(|g| **g == otro).for_each(|g| *g = uno);
            }
        }
        todas.extend((0..ids.len()).filter(|x| grupo[*x] != *x).map(|x| (ids[grupo[x]].0, ids[x].0)));
    }
    todas
}

/// A quién le toca subir algo que tienen varios: a uno cualquiera, pero el mismo para todos.
fn turno(clave: &str, equipo: &str) -> u64 {
    clave.bytes().chain(equipo.bytes()).fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3))
}

/// Lo que este equipo tiene que hacer, visto lo que hay. `yo`: el libro de aquí, como está ahora.
pub fn planear(yo: &Libro, otros: &[Otro], paquetes: &[Paquete]) -> Plan {
    // Un paquete dice lo que tiene quien lo subió, aunque aún no haya puesto su libro al día.
    let mut otros = otros.to_vec();
    for p in paquetes.iter().filter(|p| p.de != yo.equipo) {
        let suyo = match otros.iter().position(|o| o.libro.equipo == p.de) {
            Some(i) => i,
            None => {
                otros.push(Otro { libro: Libro { equipo: p.de.clone(), ..Libro::default() }, activo: false, hace: u64::MAX });
                otros.len() - 1
            }
        };
        for (clave, v) in &p.lleva {
            let cosas = &mut otros[suyo].libro.cosas;
            if cosas.get(clave).is_none_or(|e| e.v < *v) {
                cosas.insert(clave.clone(), Entrada::nueva(v.clone(), Esta::Tengo));
            }
        }
        otros[suyo].libro.canciones.extend(p.canciones.clone());
    }
    let todos: Vec<&Libro> = std::iter::once(yo).chain(otros.iter().map(|o| &o.libro)).collect();

    let mut cuenta = Cuenta { mejor: BTreeMap::new(), borradas: BTreeMap::new(), queda: BTreeMap::new(), sobran: BTreeMap::new() };
    // Lo borrado manda sobre lo que haya en cualquiera, se le espere o no, salvo que después alguien pusiera otra (una foto nueva).
    // Una canción que borró la persona no vuelve nunca.
    let mut vivas: BTreeMap<&str, &Version> = BTreeMap::new();
    for (clave, e) in todos.iter().flat_map(|l| &l.cosas) {
        match e.esta {
            Esta::Tengo => {
                let mayor = vivas.entry(clave).or_insert(&e.v);
                *mayor = (*mayor).max(&e.v);
            }
            Esta::Borre => {
                let ultima = cuenta.borradas.entry(clave).or_insert(e);
                // Borrarla es más que juntarla con otra; y a igualdad, para que todos digan lo mismo.
                if (e.ahora.is_none(), &e.v, &e.ahora) > (ultima.ahora.is_none(), &ultima.v, &ultima.ahora) {
                    *ultima = e;
                }
            }
            Esta::Solte => {}
        }
    }
    cuenta.borradas.retain(|clave, e| clave.starts_with("cancion/") && e.ahora.is_none() || vivas.get(clave).is_none_or(|viva| **viva <= e.v));
    // Quien puede darlo: los que están, y lo que ya está en Drive.
    let mut de_paso: BTreeMap<&str, Vec<&Version>> = BTreeMap::new();
    for (clave, v) in paquetes.iter().flat_map(|p| &p.lleva) {
        de_paso.entry(clave).or_default().push(v);
    }
    let en_drive = |clave: &str, v: &Version| de_paso.get(clave).is_some_and(|hay| hay.iter().any(|suya| suya.vale_por(v)));
    for (i, libro) in todos.iter().enumerate() {
        for (clave, e) in libro.cosas.iter().filter(|(_, e)| e.esta == Esta::Tengo) {
            if i == 0 || otros[i - 1].activo || en_drive(clave, &e.v) {
                let mayor = cuenta.mejor.entry(clave).or_insert(&e.v);
                *mayor = (*mayor).max(&e.v);
            }
        }
    }
    let con = |cuales: &dyn Fn(&&Otro) -> bool| std::iter::once(yo).chain(otros.iter().filter(cuales).map(|o| &o.libro)).collect::<Vec<&Libro>>();
    let presentes = con(&|o| o.activo);
    // Con los que acaban de subir algo, aunque de su libro todavía no se sepa.
    for (queda, sobra) in gemelas(&con(&|o| o.activo || paquetes.iter().any(|p| p.de == o.libro.equipo)), &todos, |id| !cuenta.borradas.contains_key(format!("cancion/{id}").as_str())) {
        cuenta.queda.insert(sobra, queda);
        cuenta.sobran.entry(queda).or_default().push(sobra);
    }
    // Las que ya se juntaron en otro equipo, y en alguno siguen con el id de antes. Si la que quedó se junta ahora con otra, con esa.
    let juntadas: Vec<(&str, &str)> = cuenta
        .borradas
        .iter()
        .filter(|(_, e)| e.ahora.is_some())
        .filter_map(|(clave, _)| Some((partes(clave).1, cuenta.sigue(partes(clave).1)?)))
        .map(|(sobra, queda)| (sobra, cuenta.queda.get(queda).copied().unwrap_or(queda)))
        .collect();
    for (sobra, queda) in &juntadas {
        cuenta.sobran.entry(queda).or_default().push(sobra);
    }

    let mut plan = Plan::default();
    let mut borrar: BTreeMap<String, Version> = BTreeMap::new();
    for clave in yo.cosas.iter().filter(|(_, e)| e.esta == Esta::Tengo).map(|(clave, _)| clave) {
        // Con una canción se va todo lo suyo, aunque aquí solo quedara su ficha.
        let suya = cancion_de(clave).map(|id| format!("cancion/{id}")).filter(|suya| cuenta.borradas.contains_key(suya.as_str()));
        let cual = suya.as_ref().unwrap_or(clave);
        let Some(e) = cuenta.borradas.get(cual.as_str()) else { continue };
        match juntadas.iter().find(|(sobra, _)| cancion_de(cual) == Some(sobra)) {
            // La que se juntó con otra no se borra: aquí también pasa a llamarse como ella. Y si la otra ya está, no eran la misma.
            Some((_, queda)) if yo.tiene(cual) => {
                if clave == cual && yo.tiene(&format!("cancion/{queda}")) {
                    plan.vuelven.push((clave.clone(), Version { n: e.v.n + 1, ..e.v.clone() }));
                }
            }
            // Sin su audio solo era una ficha repetida.
            _ => drop(borrar.insert(cual.clone(), e.v.clone())),
        }
    }
    plan.borrar = borrar.into_iter().collect();
    plan.gemelas = cuenta
        .queda
        .iter()
        .map(|(sobra, queda)| (*sobra, *queda))
        .chain(juntadas.iter().copied().filter(|(_, queda)| !yo.tiene(&format!("cancion/{queda}"))))
        .filter(|(sobra, _)| yo.tiene(&format!("cancion/{sobra}")))
        .map(|(sobra, queda)| (sobra.to_string(), queda.to_string()))
        .collect();

    // --- Lo que me falta ---
    let trozo = |clave: &str| cancion_de(clave).map_or_else(|| clave.to_string(), |id| format!("cancion/{id}"));
    // Qué paquete da cada cosa en su versión más nueva: el primero que subió.
    let mut dan: BTreeMap<&str, &str> = BTreeMap::new();
    let mut en_orden: Vec<&Paquete> = paquetes.iter().collect();
    en_orden.sort_unstable_by_key(|p| (p.creado, &p.id));
    for p in en_orden {
        for (clave, _) in p.lleva.iter().filter(|(clave, v)| cuenta.mejor.get(clave.as_str()).is_some_and(|m| v.vale_por(m))) {
            dan.entry(clave).or_insert(&p.id);
        }
    }
    let mut sin_llegar = BTreeSet::new();
    let mut por_paquete: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for clave in cuenta.mejor.keys().filter(|clave| cuenta.le_falta(yo, clave)) {
        match dan.get(clave) {
            Some(id) => por_paquete.entry(id).or_default().push(clave.to_string()),
            None => drop(sin_llegar.insert(trozo(clave))),
        }
    }
    plan.bajar = por_paquete.into_iter().map(|(id, claves)| (id.to_string(), claves)).collect();
    plan.esperando = sin_llegar.len();

    // --- Lo que les falta a los demás ---
    let mut subir: BTreeMap<String, (Vec<String>, BTreeSet<String>)> = BTreeMap::new();
    for clave in cuenta.mejor.keys() {
        let quien: Vec<&Otro> = otros.iter().filter(|o| o.activo && cuenta.le_falta(&o.libro, clave)).collect();
        if quien.is_empty() || dan.contains_key(clave) {
            continue;
        }
        let puede = |l: &Libro| l.cosas.get(*clave).is_some_and(|e| e.esta == Esta::Tengo && (no_cambia(clave) || e.v.vale_por(cuenta.mejor[clave])));
        if !puede(yo) {
            continue;
        }
        let grupo = trozo(clave);
        let me_toca = otros.iter().filter(|o| o.activo && puede(&o.libro)).all(|o| turno(&grupo, &o.libro.equipo) < turno(&grupo, &yo.equipo));
        if me_toca || quien.iter().all(|o| o.hace > SE_RETRASA) {
            let (claves, para) = subir.entry(grupo).or_default();
            claves.push(clave.to_string());
            para.extend(quien.iter().map(|o| o.libro.equipo.clone()));
        }
    }
    plan.subir = subir.into_values().collect();
    let espera = |p: &Paquete, l: &Libro| p.lleva.iter().any(|(clave, _)| dan.get(clave.as_str()) == Some(&p.id.as_str()) && cuenta.le_falta(l, clave));
    for o in otros.iter().filter(|o| o.activo) {
        let faltan: BTreeSet<String> = cuenta.mejor.keys().filter(|clave| cuenta.le_falta(&o.libro, clave)).map(|clave| trozo(clave)).collect();
        plan.les_falta.insert(o.libro.equipo.clone(), faltan.len());
        plan.ocupa.insert(o.libro.equipo.clone(), paquetes.iter().filter(|p| espera(p, &o.libro)).map(|p| p.mide).sum());
    }

    // --- Lo que ya no espera nadie, o está dos veces ---
    plan.quitar = paquetes.iter().filter(|p| !presentes.iter().any(|l| espera(p, l))).map(|p| p.id.clone()).collect();
    plan
}
