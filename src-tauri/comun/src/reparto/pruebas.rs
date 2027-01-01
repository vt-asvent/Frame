//! Muchos equipos a la vez, cada uno con su carpeta de verdad y una página de mentira, y un Drive de mentira que se corta, se retrasa
//! y se llena.

use super::*;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::Arc;

const PERSONA: &str = "00000000-0000-4000-8000-00000000d1e6";

// ------------------------------------------------------------
// Un Drive de mentira
// ------------------------------------------------------------

#[derive(Default)]
struct Mentira {
    hay: Mutex<BTreeMap<String, (Archivo, Vec<u8>)>>,
    /// Cómo estaba hace un rato: a veces una lista aún no sabe lo último.
    antes: Mutex<Vec<Archivo>>,
    reloj: Arc<AtomicU64>,
    azar: Mutex<u64>,
    /// De cada mil peticiones, cuántas se cortan, y cuántas listas van atrasadas.
    cortes: AtomicU64,
    retrasos: AtomicU64,
    cabe: AtomicU64,
    bajados: AtomicU64,
    pedidos: AtomicU64,
}

impl Mentira {
    fn nueva(reloj: &Arc<AtomicU64>) -> Arc<Self> {
        Arc::new(Self { reloj: reloj.clone(), azar: Mutex::new(7), cabe: AtomicU64::new(u64::MAX), ..Self::default() })
    }

    fn dado(&self, de_mil: u64) -> bool {
        de_mil > 0 && siguiente(&mut cerrojo(&self.azar)) % 1000 < de_mil
    }

    fn red(&self) -> Result<(), Mal> {
        self.pedidos.fetch_add(1, SeqCst);
        if self.dado(self.cortes.load(SeqCst)) { Err(Mal::Red) } else { Ok(()) }
    }

    fn ahora(&self) -> u64 {
        self.reloj.fetch_add(1, SeqCst)
    }

    fn poner(&self, nuevo: &Nuevo, carpeta: bool, cuerpo: Vec<u8>) -> Archivo {
        assert!(nuevo.marcas.len() <= 30 && nuevo.marcas.iter().all(|(k, v)| k.len() + v.len() <= 124), "Drive no lo admite: {:?}", nuevo.marcas);
        let (id, t) = (format!("id{}", siguiente(&mut cerrojo(&self.azar))), self.ahora());
        let a = Archivo { id: id.clone(), nombre: nuevo.nombre.into(), carpeta, padre: nuevo.padre.into(), mide: cuerpo.len() as u64, huella: hex(&Sha256::digest(&cuerpo)), marcas: nuevo.marcas.clone(), creado: t, cambiado: t };
        self.recordar();
        cerrojo(&self.hay).insert(id, (a.clone(), cuerpo));
        a
    }

    fn recordar(&self) {
        *cerrojo(&self.antes) = cerrojo(&self.hay).values().map(|(a, _)| a.clone()).collect();
    }

    fn cuantos(&self, que: &str) -> usize {
        cerrojo(&self.hay).values().filter(|(a, _)| marca(a, "frame") == que).count()
    }
}

impl Drive for Mentira {
    fn lista(&self) -> Result<(Vec<Archivo>, u64), Mal> {
        self.red()?;
        let todo = if self.dado(self.retrasos.load(SeqCst)) { cerrojo(&self.antes).clone() } else { cerrojo(&self.hay).values().map(|(a, _)| a.clone()).collect() };
        Ok((todo, self.ahora()))
    }

    fn crear(&self, nuevo: &Nuevo, carpeta: bool) -> Result<Archivo, Mal> {
        self.red()?;
        let a = self.poner(nuevo, carpeta, Vec::new());
        self.red()?; // se hizo, y la respuesta se perdió
        Ok(a)
    }

    fn leer(&self, id: &str) -> Result<Vec<u8>, Mal> {
        self.red()?;
        cerrojo(&self.hay).get(id).map(|(_, b)| b.clone()).ok_or(Mal::NoEsta)
    }

    fn bajar(&self, id: &str, desde: u64, saco: &mut drive::Saco) -> Result<(), Mal> {
        self.red()?;
        let bytes = cerrojo(&self.hay).get(id).map(|(_, b)| b.clone()).ok_or(Mal::NoEsta)?;
        for trozo in bytes[desde as usize..].chunks(400) {
            self.red()?;
            self.bajados.fetch_add(trozo.len() as u64, SeqCst);
            saco(trozo)?;
        }
        Ok(())
    }

    fn subir(&self, nuevo: &Nuevo, entero: &Entero, avanza: &mut drive::Saco) -> Result<Archivo, Mal> {
        self.red()?;
        let mut cuerpo = Vec::new();
        entero.leer(0)?.read_to_end(&mut cuerpo)?;
        for trozo in cuerpo.chunks(400) {
            avanza(trozo)?;
            self.red()?;
        }
        if cuerpo.len() as u64 > self.cabe.load(SeqCst) {
            return Err(Mal::Lleno);
        }
        let a = self.poner(nuevo, false, cuerpo);
        self.red()?;
        Ok(a)
    }

    fn cambiar(&self, id: &str, cuerpo: &[u8]) -> Result<u64, Mal> {
        self.red()?;
        let t = self.ahora();
        {
            let mut hay = cerrojo(&self.hay);
            let (a, suyo) = hay.get_mut(id).ok_or(Mal::NoEsta)?;
            if cuerpo.len() as u64 > self.cabe.load(SeqCst) {
                return Err(Mal::Lleno);
            }
            (a.cambiado, a.mide, a.huella, *suyo) = (t, cuerpo.len() as u64, hex(&Sha256::digest(cuerpo)), cuerpo.to_vec());
        }
        self.red()?;
        Ok(t)
    }

    fn quitar(&self, id: &str, papelera: bool) -> Result<(), Mal> {
        self.red()?;
        let _ = papelera;
        self.recordar();
        let mut hay = cerrojo(&self.hay);
        hay.remove(id);
        hay.retain(|_, (a, _)| a.padre != id);
        Ok(())
    }

    fn cabe(&self) -> Result<Option<u64>, Mal> {
        self.red()?;
        Ok(Some(self.cabe.load(SeqCst)).filter(|n| *n < u64::MAX))
    }
}

fn siguiente(semilla: &mut u64) -> u64 {
    *semilla ^= *semilla << 13;
    *semilla ^= *semilla >> 7;
    *semilla ^= *semilla << 17;
    *semilla >> 3
}

// ------------------------------------------------------------
// Un equipo de mentira
// ------------------------------------------------------------

/// Lo que dura una canción, por su id: de un mismo título hay dos versiones, una medio minuto más larga.
fn dura(id: &str) -> u32 {
    200 + 30 * u32::from(id.bytes().last().unwrap() % 2)
}

/// Lo que viaja con la cuenta y todos ven igual: aquí, qué documentos nombra alguna tarea.
type Cuenta = Arc<Mutex<BTreeSet<String>>>;

struct Aparato {
    raiz: PathBuf,
    motor: Mutex<Arc<Reparto>>,
    reloj: Arc<AtomicU64>,
    cuenta: Cuenta,
    /// La lista de canciones de su página: id → título.
    lista: Mutex<BTreeMap<String, String>>,
    purgando: Mutex<Vec<String>>,
    lista_lista: AtomicBool,
    /// Lo que la página cree que hay, según lo que se le dice.
    sabe: Mutex<BTreeSet<String>>,
    parar: AtomicBool,
}

impl Drop for Aparato {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.raiz);
    }
}

impl Casa for Aparato {
    fn guardado(&self) -> Option<Mapa> {
        if !self.lista_lista.load(SeqCst) {
            return Some(Mapa::new());
        }
        let lista = cerrojo(&self.lista);
        let canciones: Vec<Value> = lista.iter().map(|(id, t)| json!({ "id": id, "title": t, "artist": "Grupo", "fileName": format!("{t}.mp3"), "duration": dura(id), "seq": 1 })).collect();
        let claves: serde_json::Map<String, Value> = lista.iter().map(|(id, t)| (id.clone(), format!("k:{}\u{1f}grupo", t.to_lowercase()).into())).collect();
        let tareas: Vec<Value> = cerrojo(&self.cuenta).iter().map(|id| json!({ "title": "tarea", "attachments": [{ "id": id }] })).collect();
        Some(Mapa::from([
            (format!("filesMoved_{PERSONA}"), "1".into()),
            (format!("songs_{PERSONA}"), Value::from(canciones).to_string()),
            (format!("songKeys_{PERSONA}"), Value::from(claves).to_string()),
            (format!("tasks_{PERSONA}"), Value::from(tareas).to_string()),
            (format!("pendingPurge_{PERSONA}"), json!({ "songs": *cerrojo(&self.purgando) }).to_string()),
        ]))
    }

    fn ahora(&self) -> u64 {
        self.reloj.fetch_add(1, SeqCst)
    }

    fn parar(&self) -> bool {
        self.parar.load(SeqCst)
    }

    fn aparte(&self) -> Option<PathBuf> {
        Some(self.raiz.join("Corregidos"))
    }

    fn cambio(&self, camino: &str, medidas: Option<(u64, u64)>) {
        self.saber(camino.split_once('/').unwrap().1, medidas.is_some());
    }
}

fn modo() -> Modo {
    Modo { tope: None, dura: Duration::from_secs(60) }
}

impl Aparato {
    fn nuevo(quien: &str, reloj: &Arc<AtomicU64>, cuenta: &Cuenta) -> Self {
        let raiz = std::env::temp_dir().join(format!("frame-reparto-{}-{quien}-{}", std::process::id(), al_azar()));
        let yo = Self {
            motor: Mutex::new(Arc::new(Reparto::abrir(&raiz, PERSONA))),
            raiz,
            reloj: reloj.clone(),
            cuenta: cuenta.clone(),
            lista: Mutex::default(),
            purgando: Mutex::default(),
            lista_lista: AtomicBool::new(true),
            sabe: Mutex::default(),
            parar: AtomicBool::new(false),
        };
        yo.reparto().encender(quien).unwrap();
        yo
    }

    /// Como la página (puente.js): de cada cosa, uno.
    fn saber(&self, camino: &str, esta: bool) {
        let clave = |n: &str| (partes(n).0.to_string(), id_de(&partes(n).1.replace('/', ".")).to_string());
        let mut sabe = cerrojo(&self.sabe);
        sabe.retain(|n| clave(n) != clave(camino));
        if esta {
            sabe.insert(camino.into());
        }
    }

    fn reparto(&self) -> Arc<Reparto> {
        cerrojo(&self.motor).clone()
    }

    /// Frame se cierra y se abre: lo que el reparto sabe es lo que dejó en el disco.
    fn reabrir(&self) {
        *cerrojo(&self.motor) = Arc::new(Reparto::abrir(&self.raiz, PERSONA));
    }

    fn ruta(&self, camino: &str) -> PathBuf {
        self.raiz.join(PERSONA).join("archivos").join(camino)
    }

    /// Un archivo que la página guarda aquí, con la fecha del reloj de mentira.
    fn escribir(&self, camino: &str, texto: &str) {
        let sitio = Sitio::de(&self.raiz, &format!("{PERSONA}/{camino}")).unwrap();
        sitio.escribir(0, texto.as_bytes(), Some(self.ahora())).unwrap();
        self.saber(camino, true);
    }

    fn quitar(&self, clave: &str) {
        quitar_y_decirlo(&self.raiz.join(PERSONA), clave, || self.perder(clave));
    }

    /// Un archivo que desaparece sin que nadie lo quite.
    fn perder(&self, clave: &str) {
        let (clase, id) = partes(clave);
        for (nombre, _) in self.archivos().into_iter().filter(|(n, _)| partes(n).0 == clase && id_de(&partes(n).1.replace('/', ".")) == id) {
            fs::remove_file(self.ruta(&nombre.replace("%20", " "))).unwrap();
            self.saber(&nombre, false);
        }
    }

    fn importar(&self, id: &str, titulo: &str) {
        self.escribir(&format!("cancion/{id}.mp3"), &format!("audio de {id} {}", "la ".repeat(300)));
        self.escribir(&format!("portada/{id}.webp"), &format!("portada de {id}"));
        self.escribir(&format!("letra/{id}.json"), &format!("letra de {id}"));
        cerrojo(&self.lista).insert(id.into(), titulo.into());
    }

    fn borrar(&self, id: &str) {
        cerrojo(&self.lista).remove(id);
        for clase in ["cancion", "portada", "letra"] {
            self.quitar(&format!("{clase}/{id}"));
        }
    }

    /// La página hace lo que el motor le dejó encargado, y lo dice.
    fn atender(&self) {
        let encargos = self.reparto().encargos();
        {
            let mut lista = cerrojo(&self.lista);
            for e in &encargos {
                match e.que.as_str() {
                    "alta" => drop(lista.insert(e.id.clone(), e.dato["title"].as_str().unwrap().into())),
                    "baja" => drop(lista.remove(&e.id)),
                    "gemela" => if let Some(t) = lista.remove(&e.id) { lista.insert(e.dato.as_str().unwrap().into(), t); },
                    _ => {}
                }
            }
        }
        self.reparto().hechos(&encargos.iter().map(|e| e.n).collect::<Vec<_>>(), self).unwrap();
    }

    fn vuelta(&self, drive: &Mentira) -> Result<Balance, Mal> {
        let r = self.reparto().vuelta(drive, self, &modo());
        self.atender();
        r
    }

    /// Lo que hay en el disco: nombre y contenido.
    fn archivos(&self) -> BTreeMap<String, String> {
        let todo = crate::almacen::archivos::lista(&self.raiz.join(PERSONA));
        todo.iter().flat_map(|(clase, l)| l.keys().map(move |n| format!("{clase}/{n}"))).map(|n| (n.clone(), fs::read_to_string(self.ruta(&n.replace("%20", " "))).unwrap_or_default())).collect()
    }

    fn titulos(&self) -> BTreeMap<String, String> {
        cerrojo(&self.lista).clone()
    }
}

struct Mundo {
    reloj: Arc<AtomicU64>,
    drive: Arc<Mentira>,
    cuenta: Cuenta,
}

fn mundo(nombres: &[&str]) -> (Mundo, Vec<Aparato>) {
    let reloj = Arc::new(AtomicU64::new(1_798_716_323_000));
    let m = Mundo { drive: Mentira::nueva(&reloj), reloj, cuenta: Cuenta::default() };
    let aparatos = nombres.iter().map(|n| Aparato::nuevo(n, &m.reloj, &m.cuenta)).collect();
    (m, aparatos)
}

impl Mundo {
    fn pasan(&self, ms: u64) {
        self.reloj.fetch_add(ms, SeqCst);
    }
}

/// Vueltas de todos hasta que dos rondas seguidas no cambien nada.
fn hasta_que_cuadre(m: &Mundo, aparatos: &[Aparato]) {
    let (mut antes, mut quietas) = (String::new(), 0);
    for _ in 0..40 {
        m.pasan(11 * 60_000);
        let hechas: Vec<_> = aparatos.iter().map(|a| a.vuelta(&m.drive)).collect();
        let hay = format!("{:?}", cerrojo(&m.drive.hay).iter().map(|(id, (a, _))| (id, a.cambiado)).collect::<Vec<_>>());
        quietas = if hay == antes { quietas + 1 } else { 0 };
        antes = hay;
        if quietas == 2 {
            for (a, r) in aparatos.iter().zip(hechas) {
                let b = r.unwrap();
                assert!(b.bajar + b.subir + b.esperar == 0 && b.equipos.iter().all(|e| e.le_falta == 0) && b.queja.is_none(), "se quedó a medias: {b:?}");
                assert!(a.reparto().encargos().is_empty());
            }
            assert_eq!(m.drive.cuantos("paquete"), 0);
            return;
        }
    }
    for a in aparatos {
        eprintln!("{:?} {:?}\n{:#?}", a.reparto().dir(), a.vuelta(&m.drive), a.archivos().keys());
    }
    panic!("no acaban de cuadrar; en Drive: {:#?}", cerrojo(&m.drive.hay).values().map(|(a, _)| a).collect::<Vec<_>>());
}

fn iguales(aparatos: &[Aparato]) {
    for a in &aparatos[1..] {
        assert_eq!(a.titulos(), aparatos[0].titulos(), "la lista de canciones");
        assert_eq!(a.archivos(), aparatos[0].archivos(), "los archivos");
    }
    for a in aparatos {
        assert_eq!(*cerrojo(&a.sabe), a.archivos().into_keys().collect::<BTreeSet<_>>(), "lo que cree la página");
    }
}

// ------------------------------------------------------------
// Lo que tiene que pasar
// ------------------------------------------------------------

/// Lo que pidió Diego: se descarga una canción en el celular, sube sola, los demás la bajan, lo confirman y se va de Drive.
#[test]
fn una_cancion_nueva_llega_a_todos_y_se_va_de_drive() {
    let (m, a) = mundo(&["celular", "tableta", "laptop"]);
    a.iter().for_each(|a| drop(a.vuelta(&m.drive).unwrap()));
    a[0].importar("a1", "Roi");
    let b = a[0].vuelta(&m.drive).unwrap();
    assert_eq!((b.equipos.iter().map(|e| e.le_falta).sum::<usize>(), m.drive.cuantos("paquete")), (2, 1), "subió, y sabe a quién le falta");

    let b = a[1].vuelta(&m.drive).unwrap();
    assert_eq!((b.bajar, a[1].titulos()["a1"].as_str()), (0, "Roi"));
    assert_eq!(a[1].archivos(), a[0].archivos(), "el audio, la portada y la letra");
    assert_eq!(m.drive.cuantos("paquete"), 1, "a la laptop aún le falta");
    let b = a[2].vuelta(&m.drive).unwrap();
    assert_eq!((b.bajar, m.drive.cuantos("paquete")), (0, 0), "el último que confirma lo quita");

    let b = a[0].vuelta(&m.drive).unwrap();
    assert!(b.listo && b.equipos.iter().all(|e| e.le_falta == 0) && b.equipos.len() == 2 && !b.dijo, "el celular sabe que los dos la tienen: {b:?}");
    iguales(&a);
    // Con todo igual, una vuelta es una sola consulta.
    a[1].vuelta(&m.drive).unwrap();
    let antes = m.drive.pedidos.load(SeqCst);
    a.iter().for_each(|a| drop(a.vuelta(&m.drive).unwrap()));
    assert_eq!(m.drive.pedidos.load(SeqCst) - antes, 3);
}

/// Uno que llega nuevo a una biblioteca ya hecha la recibe entera, aunque sean diez equipos.
#[test]
fn un_equipo_nuevo_recibe_toda_la_biblioteca() {
    let (m, mut a) = mundo(&["uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve"]);
    for i in 0..9 {
        a[i].importar(&format!("c{i}"), &format!("Canción {i}"));
    }
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[3].titulos().len(), 9);
    a.push(Aparato::nuevo("diez", &m.reloj, &m.cuenta));
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[9].titulos().len(), 9);
    iguales(&a);
}

#[test]
fn borrar_en_uno_borra_en_todos_y_no_vuelve() {
    let (m, a) = mundo(&["celular", "tableta", "laptop"]);
    a[0].importar("a1", "Roi");
    a[1].importar("b1", "Amorfoda");
    hasta_que_cuadre(&m, &a);
    a[2].borrar("a1");
    hasta_que_cuadre(&m, &a);
    assert!(a.iter().all(|a| a.titulos().keys().eq(["b1"]) && a.archivos().len() == 3));
    iguales(&a);
    // En los demás queda un tiempo en la papelera del equipo.
    let papelera = || fs::read_dir(a[0].reparto().dir().join("papelera")).map_or(0, |d| d.count());
    assert_eq!(papelera(), 3);
    m.pasan(PAPELERA + 1000);
    a[0].reparto().barrer(a[0].ahora());
    assert_eq!(papelera(), 0);
    // Mientras se puede deshacer no se dice nada.
    cerrojo(&a[2].lista).remove("b1");
    cerrojo(&a[2].purgando).push("b1".into());
    a[2].vuelta(&m.drive).unwrap();
    a[0].vuelta(&m.drive).unwrap();
    assert_eq!(a[0].titulos().len(), 1);
}

/// Que un archivo falte no es que la persona lo borrara.
#[test]
fn lo_que_se_pierde_vuelve() {
    let (m, a) = mundo(&["celular", "laptop"]);
    for i in 0..12 {
        a[0].importar(&format!("c{i}"), &format!("Canción {i}"));
    }
    hasta_que_cuadre(&m, &a);
    let bien = a[1].archivos();
    a[1].perder("cancion/c4");
    a[1].perder("letra/c7");
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[1].archivos(), bien);
    // La lista de la página se daña y pierde una: su ficha vuelve de lo que el reparto recuerda.
    cerrojo(&a[1].lista).remove("c9");
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[1].titulos(), a[0].titulos());
    // Si de golpe no se ve casi nada, puede ser el disco: no se le cuenta a nadie hasta estar seguro.
    fs::rename(a[1].ruta(""), a[1].raiz.join("aparte")).unwrap();
    assert_eq!(a[1].vuelta(&m.drive), Ok(Balance::default()));
    fs::rename(a[1].raiz.join("aparte"), a[1].ruta("")).unwrap();
    let bajados = m.drive.bajados.load(SeqCst);
    assert!(a[1].vuelta(&m.drive).unwrap().listo);
    assert_eq!(m.drive.bajados.load(SeqCst), bajados, "no hizo falta bajar nada");
    fs::remove_dir_all(a[1].ruta("")).unwrap();
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[1].archivos(), bien);
}

/// La misma canción descargada en dos equipos por separado es una sola; dos versiones que alguien tiene a propósito son dos.
#[test]
fn la_misma_cancion_en_dos_equipos_es_una() {
    let (m, a) = mundo(&["celular", "tableta", "laptop"]);
    a[0].importar("zz", "Roi");
    a[1].importar("aa", "ROI");
    a[2].importar("m1", "Intro");
    a[2].importar("m2", "Intro");
    hasta_que_cuadre(&m, &a);
    for a in &a {
        assert!(a.titulos().keys().eq(["aa", "m1", "m2"]), "{:?}", a.titulos());
        assert_eq!(a.archivos().len(), 9);
    }
    assert_eq!(a[0].archivos()["cancion/aa.mp3"], format!("audio de zz {}", "la ".repeat(300)), "cada uno conserva la suya");
}

/// Tres equipos la bajaron cada uno por su cuenta, y otros dos ya tenían una u otra: es una, también entre medias.
#[test]
fn la_misma_cancion_en_tres_equipos_es_una() {
    let (m, a) = mundo(&["celular", "tableta", "laptop", "escritorio", "viejo"]);
    a[0].importar("s9", "Roi");
    drop(a[0].vuelta(&m.drive).unwrap());
    drop(a[3].vuelta(&m.drive).unwrap());
    a[1].importar("s11", "Roi");
    a[2].importar("s13", "Roi");
    // Con Frame cerrada en uno de ellos: su página tarda en cambiarle el nombre.
    a[2].reparto().vuelta(&*m.drive, &a[2], &modo()).unwrap();
    for _ in 0..2 {
        for i in [1, 0, 4, 3] {
            a[i].vuelta(&m.drive).unwrap();
        }
    }
    hasta_que_cuadre(&m, &a);
    assert!(a.iter().all(|a| a.titulos().keys().eq(["s11"]) && a.archivos().len() == 3), "{:?}", a.iter().map(Aparato::titulos).collect::<Vec<_>>());
}

/// Dos la juntan con su gemela mientras otros están apagados: al volver, a uno le cambia el nombre sin bajarla; y al que había perdido
/// su audio no le queda una ficha repetida y muda.
#[test]
fn una_gemela_ya_juntada_no_deja_restos() {
    let (m, a) = mundo(&["celular", "nuevo", "laptop", "escritorio"]);
    a[0].importar("zz", "Roi");
    for _ in 0..3 {
        [0, 2, 3].iter().for_each(|i| drop(a[*i].vuelta(&m.drive).unwrap()));
    }
    assert_eq!((a[2].titulos().len(), a[3].titulos().len()), (1, 1));
    a[1].importar("aa", "ROI");
    for _ in 0..2 {
        a[1].vuelta(&m.drive).unwrap();
        a[0].vuelta(&m.drive).unwrap();
    }
    assert!(a[0].titulos().keys().eq(["aa"]));
    a[3].perder("cancion/zz");
    let bajados = m.drive.bajados.load(SeqCst);
    a[2].vuelta(&m.drive).unwrap();
    assert!(a[2].titulos().keys().eq(["aa"]) && a[2].archivos()["cancion/aa.mp3"].starts_with("audio de zz"), "{:?}", a[2].titulos());
    assert!(m.drive.bajados.load(SeqCst) - bajados < 1000, "su audio no hizo falta bajarlo");
    hasta_que_cuadre(&m, &a);
    assert!(a.iter().all(|a| a.titulos().keys().eq(["aa"]) && a.archivos().len() == 3));
}

/// Drive admite 124 letras en cada apunte, contando su nombre: con el id más largo y una versión con mil cambios, caben.
#[test]
fn los_apuntes_caben_en_drive() {
    let v = Version { n: 9_999, at: 4_102_444_800_000, h: "0123456789abcdef".into() };
    let id = "x".repeat(64);
    let ficha = format!("ficha/{id}|{}|{}", v.texto(), libro::Titulo { k: "0123456789".into(), dura: 36_000 }.texto());
    assert!(libro::es_id(&id) && !libro::es_id(&format!("{id}x")) && ficha.len() + 2 <= 124, "{}", ficha.len());
    assert!(format!("grabacion/{id}|{}", v.texto()).len() + 2 <= 124);
}

/// Las cuentas de una canción que pasó a llamarse como su gemela.
#[test]
fn lo_que_se_hace_con_una_que_se_junto() {
    let libro = |equipo: &str, cosas: &[(&str, &str)]| Libro { equipo: equipo.into(), cosas: cosas.iter().map(|(c, e)| (c.to_string(), Entrada::leer(e).unwrap())).collect(), ..Libro::default() };
    let plan = |mias: &[(&str, &str)], suyas: &[(&str, &str)]| {
        let p = planear(&libro("yo", mias), &[Otro { libro: libro("otro", suyas), activo: true, hace: 0 }], &[]);
        assert!(p.vuelven.is_empty() || p.vuelven == [("cancion/zz".into(), Version::leer("2.5.").unwrap())] && mias.len() == 2, "{:?}", p.vuelven);
        (p.gemelas.iter().map(|(a, b)| format!("{a}>{b}")).collect::<Vec<_>>().join(","), p.borrar.iter().map(|(c, _)| c.clone()).collect::<Vec<_>>().join(","), p.esperando + 10 * p.vuelven.len())
    };
    let esta = ("cancion/zz", "0.0.");
    let (ya, aa) = (("cancion/zz", "x1.5.>aa"), ("cancion/aa", "0.0."));
    assert_eq!(Entrada::leer(ya.1).unwrap().texto(), ya.1);
    assert_eq!(plan(&[esta], &[ya, aa]), ("zz>aa".into(), "".into(), 0), "cambia de nombre, y no hay nada que traer");
    assert_eq!(plan(&[("ficha/zz", "0.0.a")], &[ya, aa]), ("".into(), "cancion/zz".into(), 1), "sin audio era una ficha repetida");
    assert_eq!(plan(&[esta, aa], &[ya, aa]), ("".into(), "".into(), 10), "si aquí están las dos, son dos: vuelve a los demás");
    assert_eq!(plan(&[ya, aa], &[("cancion/zz", "2.5."), aa]), ("".into(), "".into(), 1), "y quien las juntó la recibe");
    assert_eq!(plan(&[("cancion/zz", "2.5."), aa], &[("cancion/zz", "x1.3."), aa]), ("".into(), "cancion/zz".into(), 0), "salvo que la persona la borrara");
    assert_eq!(plan(&[esta], &[ya, ("cancion/aa", "x1.9.")]), ("".into(), "cancion/zz".into(), 0), "y si luego la borraron, también se va");
    assert_eq!(plan(&[esta], &[("cancion/zz", "x1.5.>mm"), ("cancion/mm", "x1.6.>aa"), aa]), ("zz>aa".into(), "".into(), 0));
}

#[test]
fn lo_que_cambia_en_uno_cambia_en_todos() {
    let (m, a) = mundo(&["celular", "tableta", "laptop"]);
    a[0].importar("a1", "Roi");
    a[1].escribir(&format!("imagen/profileAvatar_{PERSONA}.webp"), "mi cara");
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    cerrojo(&a[2].lista).insert("a1".into(), "Roi (en vivo)".into());
    a[1].escribir("letra/a1.json", "letra corregida");
    a[0].escribir(&format!("imagen/profileAvatar_{PERSONA}.webp"), "otra cara");
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!((a[0].titulos()["a1"].as_str(), a[2].archivos()["letra/a1.json"].as_str()), ("Roi (en vivo)", "letra corregida"));
    assert_eq!(a[2].archivos()[&format!("imagen/profileAvatar_{PERSONA}.webp")], "otra cara");
    // Quitar la portada o la foto también cuenta, y poner otra después, más.
    a[0].quitar("portada/a1");
    a[1].quitar(&format!("imagen/profileAvatar_{PERSONA}"));
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!(a[2].archivos().len(), 2);
    a[2].escribir("portada/a1.webp", "portada de a1");
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!(a[0].archivos().len(), 3);
}

/// Una foto de la galería viaja como su código, y cada equipo la recorta de la suya; la que pone la persona, entera.
#[test]
fn las_fotos_de_la_galeria_no_viajan() {
    let (m, a) = mundo(&["laptop", "tableta"]);
    let de_galeria = |codigo: &str| format!("imagen/courseImage_c1@{codigo}.webp");
    cerrojo(&m.cuenta).insert("c1".into());
    a[0].escribir(&de_galeria("0011aabb"), "de la galería");
    hasta_que_cuadre(&m, &a);
    assert!(a[1].archivos().is_empty());
    a[1].escribir(&de_galeria("0011aabb"), "de la galería");
    a[0].escribir("imagen/courseImage_c1.webp", "una mía");
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!(a[1].archivos()["imagen/courseImage_c1.webp"], "una mía");
    a[1].escribir(&de_galeria("0022ccdd"), "otra de la galería");
    hasta_que_cuadre(&m, &a);
    assert!(a[1].archivos().contains_key(&de_galeria("0022ccdd")), "la mía no vuelve encima");
}

/// Hasta la 2.0.8 las fotos grandes llegaban a los demás equipos reducidas, con la misma fecha: la buena es la original.
#[test]
fn entre_la_foto_original_y_su_reduccion_queda_la_original() {
    let (m, a) = mundo(&["laptop", "tableta"]);
    for (quien, foto) in [(0, "la original ".repeat(900)), (1, "la reducida".into())] {
        Sitio::de(&a[quien].raiz, &format!("{PERSONA}/imagen/profileAvatar_{PERSONA}.webp")).unwrap().escribir(0, foto.as_bytes(), Some(1_790_000_000_000)).unwrap();
        a[quien].saber(&format!("imagen/profileAvatar_{PERSONA}.webp"), true);
    }
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert!(a[1].archivos().values().all(|f| f.starts_with("la original")));
}

/// La tercera igual llega cuando las otras dos ya se juntaron, y un equipo sigue con el id de antes: no se queda con dos.
#[test]
fn la_que_llega_cuando_otras_dos_ya_se_juntaron() {
    let (m, a) = mundo(&["escritorio", "celular", "tableta", "laptop"]);
    a[1].importar("c2", "Roi");
    hasta_que_cuadre(&m, &a[1..3]);
    a[0].importar("b2", "Roi");
    hasta_que_cuadre(&m, &a[..2]);
    assert!(a[1].titulos().contains_key("b2") && a[2].titulos().contains_key("c2"));
    a[3].importar("a2", "Roi");
    a[3].vuelta(&m.drive).unwrap();
    a[2].vuelta(&m.drive).unwrap();
    hasta_que_cuadre(&m, &a);
    assert!(a.iter().all(|a| a.titulos().into_keys().eq(["a2".to_string()])), "{:?}", a.iter().map(|a| a.titulos()).collect::<Vec<_>>());
}

#[test]
fn un_documento_que_cambia_en_dos_equipos_no_se_pierde() {
    let (m, a) = mundo(&["laptop", "escritorio"]);
    cerrojo(&m.cuenta).insert("doc1".into());
    a[0].escribir("adjunto/doc1/Mi%20ensayo.docx", "uno");
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    // Recién guardado no viaja: se sigue escribiendo.
    a[0].escribir("adjunto/doc1/Mi%20ensayo.docx", "uno y dos");
    a[0].vuelta(&m.drive).unwrap();
    assert_eq!(m.drive.cuantos("paquete"), 0);
    // Corregido aquí y luego allí, sin que este se entere entre medias: viene de lo de aquí, y no hay nada que apartar.
    m.pasan(200_000);
    a[0].vuelta(&m.drive).unwrap();
    a[1].vuelta(&m.drive).unwrap();
    a[1].escribir("adjunto/doc1/Mi%20ensayo.docx", "uno, dos y tres");
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert!(a.iter().all(|a| !a.raiz.join("Corregidos").exists()));
    // Los dos a la vez.
    a[0].escribir("adjunto/doc1/Mi%20ensayo.docx", "de la laptop");
    a[1].escribir("adjunto/doc1/Mi%20ensayo.docx", "del escritorio");
    m.pasan(200_000);
    let encargos = || {
        for a in &a {
            a.reparto().vuelta(&*m.drive, a, &modo()).unwrap();
        }
        a[0].reparto().encargos()
    };
    let avisos = (0..3).flat_map(|_| encargos()).next().expect("se le dice a la persona");
    assert_eq!((avisos.que.as_str(), avisos.id.as_str()), ("aparte", "doc1"));
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!(a[0].archivos()["adjunto/doc1/Mi%20ensayo.docx"], "del escritorio");
    assert_eq!(fs::read_to_string(a[0].raiz.join("Corregidos/Mi ensayo.docx")).unwrap(), "de la laptop");
    // Lo que ya no nombra nadie se queda donde está, pero no va a ningún otro equipo.
    cerrojo(&m.cuenta).clear();
    a[0].escribir("adjunto/suelto/Otro.docx", "nadie lo nombra");
    hasta_que_cuadre(&m, &a);
    assert_eq!((a[0].archivos().len(), a[1].archivos().len()), (2, 1));
}

/// El documento que la persona dejó enlazado al suyo viaja, y lo que le llegue no toca el suyo.
#[test]
fn el_archivo_de_la_persona_no_se_pisa() {
    let (m, a) = mundo(&["laptop", "tableta"]);
    cerrojo(&m.cuenta).insert("doc1".into());
    let suyo = a[0].raiz.join("Mi ensayo final.docx");
    fs::write(&suyo, "el mío").unwrap();
    Sitio::de(&a[0].raiz, &format!("{PERSONA}/adjunto/doc1.enlace")).unwrap().enlazar(&suyo).unwrap();
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[1].archivos()["adjunto/doc1/Mi%20ensayo%20final.docx"], "el mío");
    a[1].escribir("adjunto/doc1/Mi%20ensayo%20final.docx", "corregido en la tableta");
    hasta_que_cuadre(&m, &a);
    assert_eq!(fs::read_to_string(&suyo).unwrap(), "el mío");
    // Y si luego lo cambia ella, vale el suyo; lo de la tableta queda aparte.
    fs::write(&suyo, "el mío, otra vez").unwrap();
    File::options().write(true).open(&suyo).unwrap().set_modified(std::time::UNIX_EPOCH + Duration::from_millis(a[0].ahora())).unwrap();
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[1].archivos()["adjunto/doc1/Mi%20ensayo%20final.docx"], "el mío, otra vez");
    assert_eq!(fs::read_to_string(a[1].raiz.join("Corregidos/Mi ensayo final.docx")).unwrap(), "corregido en la tableta");
}

/// Un equipo apagado meses no llena el Drive de los demás, y cuando vuelve se pone al día: con lo nuevo y con lo borrado.
#[test]
fn el_que_vuelve_despues_de_mucho_se_pone_al_dia() {
    let (m, a) = mundo(&["celular", "tableta", "laptop"]);
    a[0].importar("a1", "Roi");
    a[0].importar("a2", "Otra");
    hasta_que_cuadre(&m, &a);
    m.pasan(20 * DIA);
    a[0].vuelta(&m.drive).unwrap();
    a[1].vuelta(&m.drive).unwrap();
    a[0].importar("a3", "Nueva");
    a[0].borrar("a1");
    hasta_que_cuadre(&m, &a[..2]);
    assert_eq!(m.drive.cuantos("paquete"), 0, "a la laptop no se la espera");
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert!(a[2].titulos().keys().eq(["a2", "a3"]));
}

/// La red que se corta a cada rato: cada intento sigue donde quedó.
#[test]
fn una_bajada_cortada_sigue_donde_quedo() {
    let (m, a) = mundo(&["celular", "laptop"]);
    a.iter().for_each(|a| drop(a.vuelta(&m.drive)));
    a[0].importar("a1", "Roi");
    a[0].vuelta(&m.drive).unwrap();
    let mide = cerrojo(&m.drive.hay).values().map(|(a, _)| a.mide).max().unwrap();
    m.drive.cortes.store(300, SeqCst);
    while !a[1].titulos().contains_key("a1") {
        let _ = a[1].vuelta(&m.drive);
    }
    m.drive.cortes.store(0, SeqCst);
    assert_eq!(m.drive.bajados.load(SeqCst), mide, "ni un byte dos veces");
    assert_eq!(a[1].archivos(), a[0].archivos());
    // Algo que llegó cambiado no se pone en su sitio.
    a[0].importar("a2", "Otra");
    a[0].vuelta(&m.drive).unwrap();
    cerrojo(&m.drive.hay).values_mut().filter(|(a, _)| marca(a, "frame") == "paquete").for_each(|(_, b)| b[500] ^= 1);
    assert_eq!(a[1].vuelta(&m.drive).unwrap().queja, Some(Mal::Roto));
    assert!(!a[1].titulos().contains_key("a2") && a[1].archivos().len() == 3);
}

#[test]
fn con_los_datos_del_movil_va_lo_de_cada_dia() {
    let (m, a) = mundo(&["celular", "laptop"]);
    a.iter().for_each(|a| drop(a.vuelta(&m.drive)));
    a[0].escribir("cancion/a1.mp3", &"la ".repeat(500_000));
    cerrojo(&a[0].lista).insert("a1".into(), "Larga".into());
    // No cabe en lo de hoy: espera al wifi.
    let con = |a: &Aparato, tope: u64| a.reparto().vuelta(&*m.drive, a, &Modo { tope: Some(tope), ..modo() }).unwrap();
    let b = con(&a[0], 1 << 20);
    assert_eq!((b.wifi, b.subir, m.drive.cuantos("paquete")), (1, 1, 0));
    // Cabe: no espera a nada. Y cuenta, también si Frame se cierra y se abre.
    assert_eq!((con(&a[0], 2 << 20).wifi, m.drive.cuantos("paquete")), (0, 1));
    a[0].reabrir();
    a[0].escribir("cancion/a2.mp3", &"lo ".repeat(500_000));
    cerrojo(&a[0].lista).insert("a2".into(), "Otra".into());
    assert_eq!((con(&a[0], 2 << 20).wifi, m.drive.cuantos("paquete")), (1, 1));
    // Mañana hay otra vez, y de dos baja antes la más nueva.
    m.pasan(DIA);
    assert_eq!((con(&a[0], 2 << 20).wifi, m.drive.cuantos("paquete")), (0, 2));
    let b = con(&a[1], 2 << 20);
    a[1].atender();
    assert_eq!((b.wifi, b.bajar, a[1].titulos().into_keys().collect::<Vec<_>>()), (1, 1, vec!["a2".to_string()]));
    // O si la persona lo pide.
    a[1].vuelta(&m.drive).unwrap();
    assert_eq!(a[1].titulos().len(), 2);
}

#[test]
fn con_el_drive_lleno_se_dice_y_no_se_pierde_nada() {
    let (m, a) = mundo(&["celular", "laptop"]);
    a.iter().for_each(|a| drop(a.vuelta(&m.drive)));
    a[0].importar("a1", "Roi");
    m.drive.cabe.store(LIBRE_ALLI + 100, SeqCst);
    assert_eq!(a[0].vuelta(&m.drive).unwrap().queja, Some(Mal::Lleno));
    assert_eq!(m.drive.cuantos("paquete"), 0);
    m.drive.cabe.store(LIBRE_ALLI + 100_000, SeqCst);
    hasta_que_cuadre(&m, &a);
    iguales(&a);
}

/// Mientras la biblioteca se abre o se muda de sitio no se sabe qué hay: no se dice «no tengo nada».
/// Mirar por primera vez una biblioteca grande puede ser un minuto: la página no espera para saber cómo va.
#[test]
fn mientras_mira_contesta() {
    let (_m, a) = mundo(&["laptop"]);
    let (motor, (dice, oye)) = (a[0].reparto(), std::sync::mpsc::channel());
    let _mirando = cerrojo(&motor.estado);
    let otro = motor.clone();
    std::thread::spawn(move || dice.send(otro.encargos().len()));
    assert_eq!(oye.recv_timeout(Duration::from_secs(5)), Ok(0));
}

#[test]
fn sin_la_biblioteca_lista_no_hay_vuelta() {
    let (m, a) = mundo(&["celular", "laptop"]);
    a[0].importar("a1", "Roi");
    a[0].lista_lista.store(false, SeqCst);
    assert_eq!(a[0].vuelta(&m.drive), Ok(Balance::default()));
    assert_eq!(m.drive.pedidos.load(SeqCst), 0);
}

#[test]
fn apagarlo_no_deja_a_los_demas_esperando_ni_nada_en_drive() {
    let (m, a) = mundo(&["celular", "laptop"]);
    a[0].importar("a1", "Roi");
    hasta_que_cuadre(&m, &a);
    assert!(!a[1].reparto().apagar(&*m.drive, false).unwrap());
    a[1].reparto().olvidar();
    assert!(!a[1].reparto().encendido() && !a[1].reparto().dir().exists() && a[1].archivos().len() == 3);
    a[0].importar("a2", "Otra");
    assert!(a[0].vuelta(&m.drive).unwrap().equipos.is_empty());
    assert_eq!((m.drive.cuantos("paquete"), m.drive.cuantos("libro")), (0, 1));
    // El permiso de Google es el mismo para todo lo de Frame: mientras otra cuenta use ese Drive, no se retira.
    let de_otra = m.drive.poner(&Nuevo { nombre: "Frame", padre: "", marcas: &marcas("raiz", "otra", &[]) }, true, vec![]).id;
    assert!(!a[0].reparto().apagar(&*m.drive, false).unwrap());
    assert!(cerrojo(&m.drive.hay).keys().eq([&de_otra]));
    cerrojo(&m.drive.hay).clear();
    assert!(a[0].reparto().apagar(&*m.drive, false).unwrap());
    // Y si lo vuelve a encender, es un equipo nuevo con lo que ya tenía.
    a[1].reparto().encender("laptop").unwrap();
    a[0].reparto().encender("celular").unwrap();
    hasta_que_cuadre(&m, &a);
    iguales(&a);
}

/// La carpeta de paso de versiones anteriores se va sola cuando no la usa nadie, salvo que guarde algo para siempre.
#[test]
fn la_carpeta_de_antes_se_va_cuando_no_la_usa_nadie() {
    let (m, a) = mundo(&["celular"]);
    let de_antes = |que: &str, padre: &str, mas: &[(&str, &str)]| {
        let marcas = [("viejo", que), ("user", "x")].iter().chain(mas).map(|(k, v)| (k.to_string(), v.to_string())).collect();
        m.drive.poner(&Nuevo { nombre: que, padre, marcas: &marcas }, que == "root", vec![1]).id
    };
    let vieja = de_antes("root", "", &[]);
    de_antes("item", &vieja, &[("permanent", "0")]);
    let guardada = de_antes("root", "", &[]);
    de_antes("item", &guardada, &[("permanent", "1")]);
    m.drive.poner(&Nuevo { nombre: "Mi carpeta", padre: "", marcas: &BTreeMap::new() }, true, vec![]);
    a[0].vuelta(&m.drive).unwrap();
    assert!(cerrojo(&m.drive.hay).contains_key(&vieja));
    m.pasan(SIN_USO + 1000);
    a[0].vuelta(&m.drive).unwrap();
    let hay = cerrojo(&m.drive.hay);
    assert!(!hay.contains_key(&vieja) && hay.contains_key(&guardada) && hay.values().any(|(a, _)| a.nombre == "Mi carpeta"));
}

/// Lo que llega de Drive acaba en rutas del disco: un libro y un paquete torcidos no sacan ni meten nada fuera de su carpeta.
#[test]
fn lo_torcido_no_sale_de_su_carpeta() {
    let (m, a) = mundo(&["celular"]);
    a[0].importar("zz", "Roi");
    a[0].vuelta(&m.drive).unwrap();
    let mia = etiqueta(PERSONA);
    let carpeta = cerrojo(&m.drive.hay).iter().find(|(_, (a, _))| a.carpeta).unwrap().0.clone();
    let libro = json!({ "v": 1, "equipo": "malo", "nombre": "x", "canciones": { "../../aa": "k.200" },
        "cosas": { "cancion/zz": "x1.5.>../../../fuera", "cancion/../../fuera": "0.0.", "../cancion/aa": "0.0.", "ficha/..": "0.0.a", "portada/a b": "0.0.b" } });
    m.drive.poner(&Nuevo { nombre: "x", padre: &carpeta, marcas: &marcas("libro", &mia, &[("equipo", "malo")]) }, false, libro.to_string().into_bytes());
    for (clave, nombre) in [("cancion/aa", "../../../fuera.mp3"), ("adjunto/d1", "d1/..%2F..%2F..%2Ffuera.docx"), ("cancion/../fuera", "aa.mp3")] {
        let pieza = Pieza { clave: clave.into(), v: Version::default(), nombre: nombre.into(), mide: 5, cambio: 1, antes: vec![], de: Origen::Bytes(b"trampa"[..5].into()) };
        let mut bytes = Vec::new();
        Entero::nuevo(vec![pieza]).leer(0).unwrap().read_to_end(&mut bytes).unwrap();
        m.drive.poner(&Nuevo { nombre: "p", padre: &carpeta, marcas: &marcas("paquete", &mia, &[("de", "malo"), ("0", &format!("{clave}|0.0."))]) }, false, bytes);
    }
    // Todo lo que hay, menos las notas del propio reparto.
    let todo = || {
        let (mut hay, mut quedan, suya) = (BTreeSet::new(), vec![a[0].raiz.clone()], a[0].reparto().dir().to_path_buf());
        while let Some(dir) = quedan.pop() {
            for f in fs::read_dir(dir).unwrap().flatten().map(|f| f.path()) {
                if f.is_dir() {
                    quedan.push(f);
                } else if !f.starts_with(&suya) || f.starts_with(suya.join("papelera")) {
                    hay.insert(f);
                }
            }
        }
        hay
    };
    let antes = todo();
    assert_eq!(antes.len(), 3);
    for _ in 0..3 {
        let _ = a[0].vuelta(&m.drive);
    }
    assert_eq!(todo(), antes);
    assert!(a[0].titulos().contains_key("zz") && a[0].archivos().len() == 3);
    assert!(!a[0].raiz.parent().unwrap().join("fuera.mp3").exists());
}

// ------------------------------------------------------------
// Lo que encontró quien intentó romperlo (1-ene-2027)
// ------------------------------------------------------------

/// Vueltas de estos, sin exigir nada.
fn rondas(m: &Mundo, a: &[&Aparato], n: usize) {
    for _ in 0..n {
        m.pasan(11 * 60_000);
        a.iter().for_each(|a| drop(a.vuelta(&m.drive)));
    }
}

/// Un Drive que hace algo justo cuando alguien va a bajar o a subir.
struct Entretanto<'a>(&'a Mentira, Mutex<Option<Box<dyn FnOnce() + Send + 'a>>>);

impl Entretanto<'_> {
    fn ya(&self) {
        cerrojo(&self.1).take().into_iter().for_each(|hace| hace());
    }
}

impl Drive for Entretanto<'_> {
    fn lista(&self) -> Result<(Vec<Archivo>, u64), Mal> {
        self.0.lista()
    }
    fn crear(&self, nuevo: &Nuevo, carpeta: bool) -> Result<Archivo, Mal> {
        self.0.crear(nuevo, carpeta)
    }
    fn leer(&self, id: &str) -> Result<Vec<u8>, Mal> {
        self.0.leer(id)
    }
    fn bajar(&self, id: &str, desde: u64, saco: &mut drive::Saco) -> Result<(), Mal> {
        self.ya();
        self.0.bajar(id, desde, saco)
    }
    fn subir(&self, nuevo: &Nuevo, entero: &Entero, avanza: &mut drive::Saco) -> Result<Archivo, Mal> {
        self.0.subir(nuevo, entero, avanza)
    }
    fn cambiar(&self, id: &str, cuerpo: &[u8]) -> Result<u64, Mal> {
        self.0.cambiar(id, cuerpo)
    }
    fn quitar(&self, id: &str, papelera: bool) -> Result<(), Mal> {
        self.0.quitar(id, papelera)
    }
    fn cabe(&self) -> Result<Option<u64>, Mal> {
        self.ya();
        self.0.cabe()
    }
}

/// Borrar muchas es un archivo tras otro durante segundos, y el motor mira entre medias: lo que pillaba a medio borrar volvía.
#[test]
fn borrar_muchas_mientras_mira_las_borra_todas() {
    let (m, a) = mundo(&["laptop", "celular"]);
    for i in 0..30 {
        a[0].importar(&format!("c{i}"), &format!("Canción {i}"));
    }
    hasta_que_cuadre(&m, &a);
    let fuera: Vec<String> = a[0].titulos().into_keys().take(20).collect();
    cerrojo(&a[0].lista).retain(|id, _| !fuera.contains(id));
    cerrojo(&a[0].purgando).extend(fuera.iter().cloned());
    let acabo = AtomicBool::new(false);
    std::thread::scope(|hilos| {
        hilos.spawn(|| {
            fuera.iter().for_each(|id| ["cancion", "portada", "letra"].iter().for_each(|clase| a[0].quitar(&format!("{clase}/{id}"))));
            cerrojo(&a[0].purgando).clear();
            acabo.store(true, SeqCst);
        });
        while !acabo.load(SeqCst) {
            a[0].vuelta(&m.drive).unwrap();
        }
    });
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!(a[0].titulos().len(), 10);
}

/// Una importación que no entra limpia su copia. Si la canción ya la tenían otros con ese id, eso no es que la persona la borrara.
#[test]
fn lo_que_no_llega_a_entrar_no_se_borra_de_los_demas() {
    let (m, a) = mundo(&["laptop", "celular"]);
    a[0].importar("c1", "Roi");
    a[0].vuelta(&m.drive).unwrap();
    a[1].escribir("cancion/c1.mp3", "aquí no suena");
    ["cancion", "portada", "letra"].iter().for_each(|clase| a[1].quitar(&format!("{clase}/c1")));
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!(a[0].titulos().len(), 1);
}

/// La laptop corrige y el escritorio lo recibe; la tableta, sin conexión, cambia otra cosa. Gana la última, y lo de la laptop queda aparte.
#[test]
fn lo_corregido_no_se_pierde_aunque_ya_lo_tuviera_otro() {
    let (m, a) = mundo(&["laptop", "escritorio", "tableta"]);
    cerrojo(&m.cuenta).insert("doc1".into());
    a[0].escribir("adjunto/doc1/Ensayo.docx", "base");
    hasta_que_cuadre(&m, &a);
    a[0].escribir("adjunto/doc1/Ensayo.docx", "dos horas de trabajo");
    m.pasan(200_000);
    rondas(&m, &[&a[0], &a[1]], 3);
    a[2].escribir("adjunto/doc1/Ensayo.docx", "base,");
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!(a[0].archivos()["adjunto/doc1/Ensayo.docx"], "base,");
    assert_eq!(fs::read_to_string(a[0].raiz.join("Corregidos/Ensayo.docx")).unwrap(), "dos horas de trabajo");
}

/// Un equipo que no puede recibir ocupa su parte de lo que está de paso, y no la de los demás.
#[test]
fn el_que_no_recibe_no_deja_sin_lo_nuevo_a_los_demas() {
    let (m, a) = mundo(&["laptop", "tableta", "celular"]);
    let larga = |id: String| {
        a[0].escribir(&format!("cancion/{id}.mp3"), &"la ".repeat(500_000));
        cerrojo(&a[0].lista).insert(id.clone(), format!("Tema {id}"));
    };
    (0..12).for_each(|i| larga(format!("c{i}")));
    rondas(&m, &[&a[0], &a[1]], 3);
    let sin_datos = || drop(a[2].reparto().vuelta(&*m.drive, &a[2], &Modo { tope: Some(0), ..modo() }));
    for _ in 0..3 {
        sin_datos();
        rondas(&m, &[&a[0]], 1);
    }
    assert!(m.drive.cuantos("paquete") < 12, "no le deja todo Drive al celular");
    larga("nueva".into());
    sin_datos();
    rondas(&m, &[&a[0], &a[1]], 2);
    assert!(a[1].titulos().contains_key("nueva"));
}

/// Un enlace roto, un documento abierto en Word, uno sin sitio donde apartarlo: lo que no pasa no para a lo que va con él.
#[test]
fn lo_que_no_pasa_no_para_a_lo_demas() {
    let (m, a) = mundo(&["laptop", "celular"]);
    cerrojo(&m.cuenta).extend((0..6).map(|i| format!("doc{i}")));
    a.iter().for_each(|a| drop(a.vuelta(&m.drive).unwrap()));
    (1..6).for_each(|i| a[0].escribir(&format!("adjunto/doc{i}/Hoja.docx"), &format!("hoja {i}")));
    let suyo = a[0].raiz.join("Mi ensayo.docx");
    fs::write(&suyo, "el mío").unwrap();
    Sitio::de(&a[0].raiz, &format!("{PERSONA}/adjunto/doc0.enlace")).unwrap().enlazar(&suyo).unwrap();
    // Sube todo menos el que la persona movió de sitio entre que se miró y se subió.
    let drive = Entretanto(&m.drive, Mutex::new(Some(Box::new(|| fs::rename(&suyo, a[0].raiz.join("Otro sitio.docx")).unwrap()))));
    a[0].reparto().vuelta(&drive, &a[0], &modo()).unwrap();
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[1].archivos().len(), 5);
    // Vuelve a su sitio, y va también. Y baja todo menos el que aquí no se deja cambiar.
    fs::rename(a[0].raiz.join("Otro sitio.docx"), &suyo).unwrap();
    a[0].reabrir();
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[1].archivos().len(), 6);
    struct SinAparte<'a>(&'a Aparato);
    impl Casa for SinAparte<'_> {
        fn guardado(&self) -> Option<Mapa> {
            self.0.guardado()
        }
        fn ahora(&self) -> u64 {
            self.0.ahora()
        }
        fn parar(&self) -> bool {
            false
        }
        fn aparte(&self) -> Option<PathBuf> {
            None
        }
        fn cambio(&self, camino: &str, medidas: Option<(u64, u64)>) {
            self.0.cambio(camino, medidas);
        }
    }
    a[1].escribir("adjunto/doc1/Hoja.docx", "del celular");
    (1..6).for_each(|i| a[0].escribir(&format!("adjunto/doc{i}/Hoja.docx"), &format!("hoja corregida {i}")));
    m.pasan(200_000);
    a[0].vuelta(&m.drive).unwrap();
    assert_eq!(a[1].reparto().vuelta(&*m.drive, &SinAparte(&a[1]), &modo()).unwrap().queja, Some(Mal::Disco));
    let hay = a[1].archivos();
    assert_eq!((hay["adjunto/doc1/Hoja.docx"].as_str(), (2..6).filter(|i| hay[&format!("adjunto/doc{i}/Hoja.docx")].contains("corregida")).count()), ("del celular", 4));
    a[1].reabrir();
    hasta_que_cuadre(&m, &a);
    assert_eq!(a[1].archivos()["adjunto/doc1/Hoja.docx"], "hoja corregida 1");
}

/// Frame se abre mientras la tarea de fondo termina: sigue con lo que ella dejó escrito, y no con lo que había antes.
#[test]
fn al_tomar_el_sitio_se_lee_lo_que_dejo_el_otro() {
    let (m, a) = mundo(&["celular", "laptop"]);
    a.iter().for_each(|a| drop(a.vuelta(&m.drive).unwrap()));
    a[0].importar("x1", "Roi");
    a[0].vuelta(&m.drive).unwrap();
    let frame = Arc::new(Reparto::abrir(&a[1].raiz, PERSONA));
    a[1].reparto().vuelta(&*m.drive, &a[1], &modo()).unwrap();
    frame.releer();
    *cerrojo(&a[1].motor) = frame;
    a[1].atender();
    iguales(&a);
}

/// La persona la trae aquí por su lado justo mientras baja la de otro equipo.
#[test]
fn la_que_entra_mientras_baja_la_misma_no_se_repite() {
    let (m, a) = mundo(&["celular", "tableta", "laptop"]);
    a.iter().for_each(|a| drop(a.vuelta(&m.drive).unwrap()));
    a[0].importar("x1", "Roi");
    a[0].vuelta(&m.drive).unwrap();
    let drive = Entretanto(&m.drive, Mutex::new(Some(Box::new(|| a[1].importar("y1", "ROI")))));
    a[1].reparto().vuelta(&drive, &a[1], &modo()).unwrap();
    a[1].atender();
    hasta_que_cuadre(&m, &a);
    assert!(a.iter().all(|a| a.titulos().len() == 1));
}

/// Una subida que se corta siempre al final también gasta los datos de la persona.
#[test]
fn lo_que_se_corta_cuenta_en_lo_de_cada_dia() {
    let (m, a) = mundo(&["celular", "laptop"]);
    a.iter().for_each(|a| drop(a.vuelta(&m.drive).unwrap()));
    a[0].escribir("cancion/a1.mp3", &"la ".repeat(500_000));
    cerrojo(&a[0].lista).insert("a1".into(), "Larga".into());
    m.drive.cabe.store(LIBRE_ALLI + 1_600_000, SeqCst);
    m.drive.cortes.store(1, SeqCst);
    for _ in 0..30 {
        let _ = a[0].reparto().vuelta(&*m.drive, &a[0], &Modo { tope: Some(2 << 20), ..modo() });
    }
    let gastado = cerrojo(&a[0].reparto().estado).gastado_hoy(a[0].ahora());
    assert!(gastado > 0 && gastado < 4 << 20, "{gastado}");
}

/// Apagarlo, corregir, y volver a encenderlo: lo de ahora es más nuevo que lo que tienen los demás.
#[test]
fn lo_corregido_con_esto_apagado_vale() {
    let (m, a) = mundo(&["laptop", "celular"]);
    a[0].importar("c1", "Roi");
    hasta_que_cuadre(&m, &a);
    a[0].escribir("letra/c1.json", "letra dos");
    hasta_que_cuadre(&m, &a);
    a[0].reparto().apagar(&*m.drive, false).unwrap();
    a[0].reparto().olvidar();
    m.pasan(DIA);
    a[0].escribir("letra/c1.json", "letra tres, la de hoy");
    a[0].reparto().encender("laptop").unwrap();
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!(a[1].archivos()["letra/c1.json"], "letra tres, la de hoy");
}

/// «Pista 1» de dos discos, sin artista: solo es la misma si dura lo mismo.
#[test]
fn dos_sin_artista_solo_son_la_misma_si_duran_lo_mismo() {
    let t = |k: &str, dura| Titulo { k: k.into(), dura };
    assert!(t("-a", 200).puede_ser(&t("-a", 201)) && !t("-a", 200).puede_ser(&t("-a", 215)) && !t("-a", 0).puede_ser(&t("-a", 0)));
    assert!(t("a", 200).puede_ser(&t("a", 215)) && !t("a", 60).puede_ser(&t("a", 3600)) && t("a", 0).puede_ser(&t("a", 200)) && !t("a", 200).puede_ser(&t("b", 200)));
}

/// Quien perdió el audio y conserva la canción en su lista se entera del título nuevo, y no lo devuelve al de antes.
#[test]
fn el_titulo_nuevo_no_lo_deshace_quien_perdio_el_audio() {
    let (m, a) = mundo(&["laptop", "celular"]);
    a[0].importar("c1", "Roi");
    hasta_que_cuadre(&m, &a);
    a[1].perder("cancion/c1");
    cerrojo(&a[0].lista).insert("c1".into(), "Roi (en vivo)".into());
    a[0].vuelta(&m.drive).unwrap();
    hasta_que_cuadre(&m, &a);
    iguales(&a);
    assert_eq!(a[1].titulos()["c1"], "Roi (en vivo)");
}

/// La borra aquí, y otro equipo, con Frame cerrada, aún la tiene con el id de antes: es la misma.
#[test]
fn borrar_una_borra_tambien_a_su_gemela_pendiente() {
    let (m, a) = mundo(&["laptop", "celular"]);
    a[0].importar("aa", "Roi");
    a[1].importar("zz", "Roi");
    let cerrada = || drop(a[1].reparto().vuelta(&*m.drive, &a[1], &modo()).unwrap());
    for _ in 0..3 {
        rondas(&m, &[&a[0]], 1);
        cerrada();
    }
    a[0].borrar("aa");
    for _ in 0..3 {
        rondas(&m, &[&a[0]], 1);
        cerrada();
        assert!(a[0].titulos().is_empty());
    }
    hasta_que_cuadre(&m, &a);
    assert!(a[1].titulos().is_empty());
}

/// Con el Drive lleno del todo no se puede escribir ni el libro; lo de paso se baja y se quita, y eso hace sitio.
#[test]
fn con_el_drive_lleno_del_todo_lo_de_paso_se_va() {
    let (m, a) = mundo(&["laptop", "celular"]);
    a.iter().for_each(|a| drop(a.vuelta(&m.drive).unwrap()));
    a[0].importar("c1", "Roi");
    a[0].vuelta(&m.drive).unwrap();
    m.drive.cabe.store(0, SeqCst);
    assert_eq!(a[1].vuelta(&m.drive).unwrap().queja, Some(Mal::Lleno));
    assert_eq!((a[1].titulos().len(), m.drive.cuantos("paquete")), (1, 0));
    m.drive.cabe.store(u64::MAX, SeqCst);
    hasta_que_cuadre(&m, &a);
    iguales(&a);
}

/// Dar señales no hace que los demás bajen otra vez un libro que dice lo mismo.
#[test]
fn un_libro_que_dice_lo_mismo_no_se_baja() {
    let (m, a) = mundo(&["laptop", "celular"]);
    a[0].importar("c1", "Roi");
    hasta_que_cuadre(&m, &a);
    m.pasan(SEÑAL);
    a[0].vuelta(&m.drive).unwrap();
    a[1].vuelta(&m.drive).unwrap();
    let antes = m.drive.pedidos.load(SeqCst);
    m.pasan(SEÑAL - 1000);
    a[0].vuelta(&m.drive).unwrap();
    assert_eq!(m.drive.pedidos.load(SeqCst) - antes, 1);
}

#[test]
fn los_nombres_caben_en_la_ruta() {
    assert_eq!(acortar("Ensayo.docx", 60), "Ensayo.docx");
    // Lo que un teléfono admite en un nombre y Windows no.
    assert_eq!(acortar(" .¿Qué es?: «a/b».docx ", 60).replace('/', "_"), "¿Qué es__ «a_b».docx");
    assert_eq!(acortar(&format!("{} final.docx", "ñ".repeat(100)), 30), format!("{}.docx", "ñ".repeat(25)));
    assert_eq!(acortar(&"a".repeat(300), 400).len(), 150);
}

// ------------------------------------------------------------
// Historias al azar
// ------------------------------------------------------------

/// Una historia cualquiera: entre dos y diez equipos que importan, borran, corrigen, pierden archivos y se sincronizan en cualquier
/// orden, con una red que se corta y un Drive que va atrasado. Al final todos tienen lo mismo, y nada que nadie borrara falta.
fn historia(semilla: u64) {
    let mut azar = semilla.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut dado = |n: usize| siguiente(&mut azar) as usize % n;
    let cuantos = 2 + dado(4) + if dado(6) == 0 { 5 } else { 0 };
    let nombres: Vec<String> = (0..cuantos).map(|i| format!("e{i}")).collect();
    let (m, a) = mundo(&nombres.iter().map(String::as_str).collect::<Vec<_>>());
    *cerrojo(&m.drive.azar) = semilla + 1;
    m.drive.cortes.store([0, 10, 60][dado(3)], SeqCst);
    m.drive.retrasos.store([0, 150][dado(2)], SeqCst);
    let (mut n, mut borradas, mut titulos) = (0, BTreeSet::new(), BTreeMap::new());
    // De cada título, cuántas quiso tener la persona en un mismo equipo: si al final hay más, son repetidas.
    let mut quiso: BTreeMap<String, usize> = BTreeMap::new();
    for _ in 0..70 {
        m.pasan(dado(120_000) as u64);
        let e = &a[dado(cuantos)];
        let suyas: Vec<String> = e.titulos().into_keys().collect();
        let una = (!suyas.is_empty()).then(|| suyas[dado(suyas.len().max(1))].clone());
        match (dado(26), una) {
            (0..=3, _) => {
                n += 1;
                let (id, titulo) = (format!("s{semilla}x{n}"), format!("Tema {}", dado(25)));
                // La página, lo primero que hace al abrirse es atender; y no importa una que ya tiene (lib/library-rules.ts).
                e.atender();
                let suyas: Vec<String> = e.titulos().into_iter().filter(|(_, t)| *t == titulo).map(|(id, _)| id).collect();
                if suyas.iter().any(|otra| dura(otra) == dura(&id)) {
                    continue;
                }
                e.importar(&id, &titulo);
                // Con las que tenía con el título corregido: si otro equipo lo corrige a la vez, vuelve el de antes.
                let hay = e.titulos().values().filter(|t| t.trim_end_matches('!') == titulo).count();
                quiso.entry(titulo.clone()).and_modify(|q| *q = (*q).max(hay)).or_insert(hay);
                titulos.insert(id, titulo.to_lowercase());
            }
            (5, Some(id)) => {
                e.borrar(&id);
                borradas.insert(id);
            }
            (6, Some(id)) => e.escribir(&format!("letra/{id}.json"), &format!("letra nueva {n} {}", dado(1000))),
            (7, Some(id)) => e.perder(&format!("portada/{id}")),
            (8, Some(id)) => e.perder(&format!("cancion/{id}")),
            (9, _) => {
                let doc = format!("doc{}", dado(3));
                cerrojo(&m.cuenta).insert(doc.clone());
                e.escribir(&format!("adjunto/{doc}/Hoja.docx"), &format!("texto {n} {}", dado(1000)));
            }
            (10, _) => e.escribir(&format!("imagen/profileAvatar_{PERSONA}.webp"), &format!("cara {}", dado(1000))),
            (11, Some(id)) => drop(cerrojo(&e.lista).entry(id).and_modify(|t| t.push('!'))),
            (12, Some(id)) => e.quitar(&format!("portada/{id}")),
            // Con Frame cerrada: llega lo que sea, y la página lo verá al abrirse.
            (13, _) => drop(e.reparto().vuelta(&*m.drive, e, &modo())),
            (14, _) => e.reabrir(),
            (15, _) if dado(8) == 0 => m.pasan(20 * DIA),
            _ => drop(e.vuelta(&m.drive)),
        }
    }
    m.drive.cortes.store(0, SeqCst);
    m.drive.retrasos.store(0, SeqCst);
    // Lo que alguien perdió y era el único que lo tenía no puede volver de ningún sitio: sale de la lista de la prueba.
    let mut sin_nadie = BTreeSet::new();
    for e in &a {
        for id in e.titulos().into_keys().filter(|id| !a.iter().any(|e| e.archivos().contains_key(&format!("cancion/{id}.mp3")))) {
            sin_nadie.insert(e.titulos()[&id].to_lowercase().trim_end_matches('!').to_string());
            e.borrar(&id);
        }
    }
    hasta_que_cuadre(&m, &a);
    let quedan = a[0].titulos();
    for e in &a {
        assert_eq!(e.titulos(), quedan, "semilla {semilla}: la lista");
        assert_eq!(e.archivos().keys().collect::<Vec<_>>(), a[0].archivos().keys().collect::<Vec<_>>(), "semilla {semilla}: los archivos");
        assert_eq!(*cerrojo(&e.sabe), e.archivos().into_keys().collect::<BTreeSet<_>>(), "semilla {semilla}: lo que cree la página");
        // Una gemela conserva su audio; todo lo demás es idéntico.
        for (nombre, dentro) in e.archivos().iter().filter(|(n, _)| !n.starts_with("cancion/")) {
            assert_eq!(dentro, &a[0].archivos()[nombre], "semilla {semilla}: {nombre}");
        }
    }
    assert!(quedan.keys().all(|id| !borradas.contains(id)), "semilla {semilla}: volvió una borrada");
    for (titulo, q) in &quiso {
        let hay: Vec<&String> = quedan.iter().filter(|(_, t)| *t == titulo).map(|(id, _)| id).collect();
        assert!(hay.len() <= *q, "semilla {semilla}: {titulo} está repetida: {hay:?}");
    }
    // De cada canción importada que nadie borró queda ella, o su gemela.
    for (id, titulo) in titulos.iter().filter(|(id, _)| !borradas.contains(*id)) {
        let suyo = |t: &str| t.to_lowercase().trim_end_matches('!') == titulo;
        let sigue = quedan.contains_key(id) || quedan.values().any(|t| suyo(t)) || borradas.iter().any(|b| titulos.get(b) == Some(titulo)) || sin_nadie.contains(titulo);
        assert!(sigue, "semilla {semilla}: se perdió {id} ({titulo})");
    }
    assert_eq!((m.drive.cuantos("libro"), m.drive.cuantos("paquete")), (cuantos, 0), "semilla {semilla}: lo que queda en Drive");
}

fn historias(de: u64, a: u64) {
    std::thread::scope(|hilos| {
        for hilo in 0..6 {
            hilos.spawn(move || (de..a).filter(|s| s % 6 == hilo).for_each(historia));
        }
    });
}

#[test]
fn cualquier_historia_acaba_igual_en_todos() {
    let cuantas = std::env::var("HISTORIAS").ok().and_then(|n| n.parse().ok()).unwrap_or(12);
    let desde = std::env::var("DESDE").ok().and_then(|n| n.parse().ok()).unwrap_or(1);
    historias(desde, desde + cuantas);
}
