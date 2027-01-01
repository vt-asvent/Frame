//! El reparto dentro de Frame: con qué llave entra, cuándo da una vuelta y cómo se lo cuenta a la página. Y, con Frame cerrada, la
//! vuelta que da sola cada rato ([`a_solas`]).
//!
//! Da una vuelta al abrirse, en cuanto se guarda o se quita algo, cuando la página avisa (volvió la red, otro equipo dijo algo) y cada
//! minuto con Frame a la vista. La página no hace nada más que atender los encargos: añadir a su lista la canción que llegó.

use super::*;
use crate::almacen::{ahora_ms, app as almacen, asomarse};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Condvar, OnceLock};
use tauri::{AppHandle, Emitter};

/// Lo que cada sistema hace a su manera.
pub struct Sistema {
    /// Cerrar y abrir la llave con lo que el sistema tiene para eso: fuera de este equipo no se abre.
    pub cerrar: fn(&AppHandle, &str) -> Result<Vec<u8>, String>,
    pub abrir: fn(&AppHandle, &[u8]) -> Result<String, String>,
    /// Dónde dejaba su llave de Drive una extensión de versiones anteriores, cerrada igual.
    pub vieja: fn(&AppHandle, &str) -> Option<PathBuf>,
    /// Cómo conoce la persona a este equipo.
    pub nombre: fn(&AppHandle) -> String,
    /// ¿Se paga la conexión de ahora por lo que se gasta?
    pub se_paga: fn(&AppHandle) -> bool,
    /// Dónde ve la persona un documento suyo.
    pub aparte: fn(&AppHandle) -> Option<PathBuf>,
    /// Que siga con Frame cerrada, o que deje de hacerlo.
    pub de_fondo: fn(&AppHandle, bool),
}

static SISTEMA: OnceLock<(AppHandle, PathBuf, Sistema)> = OnceLock::new();
/// El de la persona que está en Frame.
static MOTOR: Mutex<Option<Arc<Motor>>> = Mutex::new(None);

/// En la carpeta de datos, de quién son los archivos que se reparten con Frame cerrada. Al cerrar sesión se va.
const DE_QUIEN: &str = "reparto";
const LLAVE: &str = "llave";
const ROTO: &str = "reparto-roto";
/// Quién está repartiendo en este equipo, y la seña de que le toca dejarlo.
const CANDADO: &str = "candado";
const CEDER: &str = "ceder";

/// Lo que tarda en salir lo que se acaba de guardar: una canción llega con su portada y su letra.
const JUNTAR: Duration = Duration::from_secs(2);
const A_LA_VISTA: Duration = Duration::from_secs(60);
const DETRAS: Duration = Duration::from_secs(300);
/// Con otro equipo encendido y algo a medias entre los dos.
const ENTRE_DOS: Duration = Duration::from_secs(15);
const ENCENDIDO: u64 = 10 * 60_000;
const MUEVE: Duration = Duration::from_secs(75);

/// Una vez, antes de crear ninguna ventana. `raiz`: la carpeta de datos de Frame.
pub fn preparar(app: &AppHandle, raiz: PathBuf, sistema: Sistema) {
    con_cuidado(&raiz, &app.package_info().version.to_string());
    let _ = SISTEMA.set((app.clone(), raiz, sistema));
}

/// Si repartir tira el programa, que no lo tire otra vez al abrirse: con esta versión no se vuelve a intentar, salvo que la persona
/// lo encienda de nuevo.
fn con_cuidado(raiz: &Path, version: &str) {
    static UNA_VEZ: std::sync::Once = std::sync::Once::new();
    let (roto, version) = (raiz.join(ROTO), version.to_string());
    UNA_VEZ.call_once(|| {
        let antes = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if std::thread::current().name() == Some(HILO) {
                let _ = fs::write(&roto, &version);
            }
            antes(info);
        }));
    });
}

fn esta_roto(raiz: &Path, version: &str) -> bool {
    fs::read_to_string(raiz.join(ROTO)).is_ok_and(|v| v == version)
}

#[derive(Default)]
struct Timbre {
    /// Cuántas veces sonó. El motor apunta hasta cuál llegó la vuelta que acaba ([`Cuento::hecho`]): lo que se guarda a mitad de una
    /// necesita otra.
    suena: u64,
    /// La persona lo pidió: también con los datos del móvil.
    con_datos: bool,
    a_la_vista: bool,
}

#[derive(Default)]
struct Cuento {
    como: &'static str,
    balance: Balance,
    /// Lo último que se le dijo a la página, y cuándo.
    dicho: Option<(Value, Instant)>,
    /// Hasta qué timbrazo está todo mirado, y si se está dando una vuelta.
    hecho: u64,
    dando: bool,
}

struct Motor {
    reparto: Reparto,
    google: Google,
    correo: String,
    /// Con el candado puesto y lo último leído. Antes, lo que sabe puede ser viejo: la página no hace nada con ello.
    listo: AtomicBool,
    parar: AtomicBool,
    timbre: Mutex<Timbre>,
    suena: Condvar,
    cuento: Mutex<Cuento>,
}

fn motor() -> Option<Arc<Motor>> {
    cerrojo(&MOTOR).clone()
}

/// Se guardó o se quitó algo, o hay que mirar ya por lo que sea.
pub fn despertar() {
    if let Some(m) = motor() {
        m.tocar(|_| ());
    }
}

fn como(mal: &Mal) -> &'static str {
    match mal {
        Mal::Permiso => "permission",
        Mal::Lleno => "full",
        Mal::SinSitio => "nospace",
        Mal::Despacio => "slow",
        _ => "offline",
    }
}

/// La llave de quien lo encendió aquí, si se deja abrir.
fn llave_de(reparto: &Reparto) -> Option<Llave> {
    let (app, _, sistema) = SISTEMA.get()?;
    let sellada = fs::read(reparto.dir().join(LLAVE)).ok()?;
    Llave::leer(&(sistema.abrir)(app, &sellada).ok()?)
}

impl Motor {
    /// El de una persona, si lo encendió en este equipo y la llave se deja abrir.
    fn de(persona: &str) -> Option<Self> {
        let (app, raiz, _) = SISTEMA.get()?;
        let reparto = Reparto::abrir(raiz, persona);
        if !reparto.encendido() || esta_roto(raiz, &app.package_info().version.to_string()) {
            return None;
        }
        let llave = llave_de(&reparto)?;
        Some(Self { reparto, correo: llave.correo.clone(), google: Google::nuevo(llave), listo: AtomicBool::new(false), parar: AtomicBool::new(false), timbre: Mutex::new(Timbre { suena: 1, a_la_vista: true, ..Timbre::default() }), suena: Condvar::new(), cuento: Mutex::new(Cuento { como: "starting", ..Cuento::default() }) })
    }

    /// Dice el número de este timbrazo.
    fn tocar(&self, cambia: impl FnOnce(&mut Timbre)) -> u64 {
        let mut t = cerrojo(&self.timbre);
        cambia(&mut t);
        t.suena += 1;
        self.suena.notify_all();
        t.suena
    }

    /// Hasta que suene el timbre después de `oido`, o pase el rato. Lo que se guarda seguido va junto.
    fn esperar(&self, oido: &mut u64, rato: Duration) -> bool {
        let callado = |t: &mut Timbre| t.suena == *oido && !self.parar.load(SeqCst);
        let (timbre, fin) = self.suena.wait_timeout_while(cerrojo(&self.timbre), rato, callado).unwrap_or_else(|e| e.into_inner());
        drop(timbre);
        if !fin.timed_out() {
            self.reposar(JUNTAR);
        }
        let mut t = cerrojo(&self.timbre);
        *oido = t.suena;
        std::mem::take(&mut t.con_datos)
    }

    fn reposar(&self, rato: Duration) {
        let _ = self.suena.wait_timeout_while(cerrojo(&self.timbre), rato, |t| !t.con_datos && !self.parar.load(SeqCst));
    }

    fn trabajar(&self) {
        let Some((app, _, sistema)) = SISTEMA.get() else { return };
        // Si lo está haciendo la tarea de fondo, se le pide el sitio. Lo que ella trajo, la página aún no lo sabe.
        let Some((_candado, otro)) = tomar(self.reparto.dir(), &self.parar) else { return };
        if otro {
            almacen::releer(app, self.reparto.persona());
        }
        self.reparto.releer();
        self.listo.store(true, SeqCst);
        self.reparto.llamar(&(sistema.nombre)(app));
        self.reparto.barrer(ahora_ms());
        let (mut con_datos, mut malas, mut oido) = (false, 0u32, cerrojo(&self.timbre).suena);
        while !self.parar.load(SeqCst) {
            cerrojo(&self.cuento).dando = true;
            let hecho = self.reparto.vuelta(&self.google, self, &Modo { tope: (!con_datos && (sistema.se_paga)(app)).then_some(AL_DIA), dura: MUEVE });
            let rato = match &hecho {
                Ok(b) if b.sigue => Duration::ZERO,
                Ok(b) => {
                    let a_medias = b.bajar + b.esperar > b.wifi || b.equipos.iter().any(|e| e.le_falta > 0);
                    let cerca = b.equipos.iter().any(|e| e.hace < ENCENDIDO);
                    let vista = cerrojo(&self.timbre).a_la_vista;
                    if a_medias && cerca { ENTRE_DOS } else if vista { A_LA_VISTA } else { DETRAS }
                }
                // Sin permiso no hay nada que hacer hasta que la persona lo dé otra vez.
                Err(Mal::Permiso) => Duration::from_secs(3600),
                Err(_) => Duration::from_secs(20 << malas.min(4)),
            };
            malas = if hecho.is_ok() { 0 } else { malas + 1 };
            self.contar(hecho.as_ref());
            {
                let mut c = cerrojo(&self.cuento);
                (c.hecho, c.dando) = (oido, hecho.as_ref().is_ok_and(|b| b.sigue));
            }
            if hecho.is_ok_and(|b| b.dijo) {
                let _ = app.emit("sync-files-told", ());
            }
            con_datos = self.esperar(&mut oido, rato) || rato.is_zero() && con_datos;
        }
    }

    /// ¿Se está con lo que sonó hasta `cual`? Lo que no pasa y se intentará luego no cuenta.
    fn ocupado(&self, cual: u64) -> bool {
        let c = cerrojo(&self.cuento);
        c.hecho < cual || c.dando
    }

    /// Lo que se le dice a la página: cómo va y cuántos encargos tiene.
    fn contar(&self, hecho: Result<&Balance, &Mal>) {
        // Ya apagado, la página no tiene que volver a verlo encendido.
        if self.parar.load(SeqCst) {
            return;
        }
        let mut c = cerrojo(&self.cuento);
        match hecho {
            Ok(b) if !b.listo => c.como = "starting",
            Ok(b) => {
                let falta = b.bajar + b.subir > b.wifi || b.sigue;
                c.como = b.queja.as_ref().filter(|q| matches!(q, Mal::Lleno | Mal::SinSitio)).map_or(if falta { "working" } else { "ok" }, como);
                c.balance = b.clone();
            }
            Err(Mal::Parar) => return,
            Err(no) => c.como = como(no),
        }
        let dice = self.dice(&c);
        // A cada canción que pasa no hace falta decirlo todo: tres veces por segundo bastan. Lo último de la vuelta, siempre.
        let hace_nada = c.dicho.as_ref().is_some_and(|(_, cuando)| cuando.elapsed() < Duration::from_millis(300)) && c.como == "working";
        if c.dicho.as_ref().is_some_and(|(antes, _)| *antes == dice) || hace_nada {
            return;
        }
        if let Some((app, _, _)) = SISTEMA.get() {
            let _ = app.emit("sync-files", &dice);
        }
        c.dicho = Some((dice, Instant::now()));
    }

    fn dice(&self, c: &Cuento) -> Value {
        let b = &c.balance;
        // En minutos: así no cambia, y no se cuenta, a cada vuelta.
        let equipos: Vec<Value> = b.equipos.iter().map(|e| json!({ "name": e.nombre, "missing": e.le_falta, "ago": e.hace / 60_000 })).collect();
        json!({ "on": true, "email": self.correo, "state": c.como, "down": b.bajar, "wait": b.esperar, "up": b.subir, "wifi": b.wifi, "devices": equipos, "jobs": self.reparto.encargos().len() })
    }
}

impl Casa for Motor {
    fn guardado(&self) -> Option<Mapa> {
        asomarse(&SISTEMA.get()?.1, self.reparto.persona())
    }

    fn ahora(&self) -> u64 {
        ahora_ms()
    }

    fn parar(&self) -> bool {
        self.parar.load(SeqCst)
    }

    fn aparte(&self) -> Option<PathBuf> {
        SISTEMA.get().and_then(|(app, _, s)| (s.aparte)(app))
    }

    fn cambio(&self, camino: &str, medidas: Option<(u64, u64)>) {
        if let Some((app, _, _)) = SISTEMA.get() {
            almacen::cambio(app, camino, medidas);
        }
    }

    fn va(&self, b: &Balance) {
        self.contar(Ok(b));
    }
}

/// El sitio de quien reparte en este equipo, y si hubo que pedírselo a otro. Nada, si se pidió parar mientras se esperaba.
fn tomar(dir: &Path, parar: &AtomicBool) -> Option<(File, bool)> {
    let candado = OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(CANDADO)).ok()?;
    let mut otro = false;
    while candado.try_lock().is_err() {
        if parar.load(SeqCst) {
            return None;
        }
        otro = true;
        let _ = fs::write(dir.join(CEDER), b"");
        std::thread::sleep(Duration::from_millis(200));
    }
    let _ = fs::remove_file(dir.join(CEDER));
    Some((candado, otro))
}

// ------------------------------------------------------------
// Con Frame cerrada
// ------------------------------------------------------------

/// Lo que da una vuelta sin Frame: lee lo guardado del disco, y lo que llega lo verá la página al abrirse.
struct Solo<'a> {
    reparto: &'a Reparto,
    raiz: &'a Path,
    aparte: Option<PathBuf>,
    parar: &'a (dyn Fn() -> bool + Sync),
}

impl Casa for Solo<'_> {
    fn guardado(&self) -> Option<Mapa> {
        asomarse(self.raiz, self.reparto.persona())
    }

    fn ahora(&self) -> u64 {
        ahora_ms()
    }

    fn parar(&self) -> bool {
        (self.parar)() || self.reparto.dir().join(CEDER).exists()
    }

    fn aparte(&self) -> Option<PathBuf> {
        self.aparte.clone()
    }
}

/// De quién son los archivos que se reparten aunque Frame esté cerrada, y su llave, todavía cerrada.
pub fn de_quien(raiz: &Path) -> Option<(String, Vec<u8>)> {
    let persona = fs::read_to_string(raiz.join(DE_QUIEN)).ok().filter(|p| crate::almacen::es_persona(p))?;
    let llave = fs::read(raiz.join(&persona).join(aqui::CARPETA).join(LLAVE)).ok()?;
    Some((persona, llave))
}

/// Una pasada con Frame cerrada, mientras haya algo que mover. Con Frame abierta en este mismo proceso, lo hace ella. `true`: quedó algo.
pub fn a_solas(raiz: &Path, persona: &str, llave: &str, version: &str, se_paga: bool, aparte: Option<PathBuf>, parar: &(dyn Fn() -> bool + Sync)) -> bool {
    if let Some(m) = motor() {
        let mio = m.tocar(|_| ());
        // Android solo deja trabajar a Frame, estando detrás, mientras dura esta tarea.
        let hasta = Instant::now() + 4 * MUEVE;
        while !parar() && Instant::now() < hasta && m.ocupado(mio) {
            std::thread::sleep(Duration::from_millis(500));
        }
        return m.ocupado(mio);
    }
    let (reparto, Some(llave)) = (Reparto::abrir(raiz, persona), Llave::leer(llave)) else { return false };
    let Ok(candado) = OpenOptions::new().create(true).truncate(false).write(true).open(reparto.dir().join(CANDADO)) else { return false };
    // La Frame que se está cerrando tarda un momento en soltarlo; la que está abierta, no lo suelta.
    let libre = (0..25).any(|i| {
        std::thread::sleep(Duration::from_millis(if i == 0 { 0 } else { 200 }));
        candado.try_lock().is_ok()
    });
    reparto.releer();
    if !libre || !reparto.encendido() || esta_roto(raiz, version) {
        return false;
    }
    con_cuidado(raiz, version);
    let (google, casa) = (Google::nuevo(llave), Solo { reparto: &reparto, raiz, aparte, parar });
    let hasta = Instant::now() + Duration::from_secs(8 * 60);
    let dar = || loop {
        match reparto.vuelta(&google, &casa, &Modo { tope: se_paga.then_some(AL_DIA), dura: MUEVE }) {
            Ok(b) if b.sigue && !casa.parar() && Instant::now() < hasta => {}
            Ok(b) => return b.sigue,
            Err(_) => return false, // la próxima vez
        }
    };
    std::thread::scope(|hilos| std::thread::Builder::new().name(HILO.into()).spawn_scoped(hilos, dar).is_ok_and(|h| h.join().unwrap_or(false)))
}

// ------------------------------------------------------------
// Lo que pide la página
// ------------------------------------------------------------

const APAGADO: fn() -> Value = || json!({ "on": false });

fn cambiar(nuevo: Option<Motor>) -> Value {
    let Some((app, raiz, sistema)) = SISTEMA.get() else { return APAGADO() };
    let mut motor = cerrojo(&MOTOR);
    if let Some(m) = motor.take() {
        m.parar.store(true, SeqCst);
        m.suena.notify_all();
    }
    let Some(m) = nuevo.map(Arc::new) else {
        let _ = fs::remove_file(raiz.join(DE_QUIEN));
        (sistema.de_fondo)(app, false);
        return APAGADO();
    };
    let _ = apuntar(&raiz.join(DE_QUIEN), m.reparto.persona().as_bytes());
    (sistema.de_fondo)(app, true);
    *motor = Some(m.clone());
    let dice = m.dice(&cerrojo(&m.cuento));
    let _ = std::thread::Builder::new().name(HILO.into()).spawn(move || m.trabajar());
    dice
}

/// Quién está en Frame (nadie, al cerrar sesión). Si lo tenía encendido, sigue. Dice cómo está.
#[tauri::command(async)]
pub fn sync_files_user(user: Option<String>) -> Value {
    let user = user.filter(|u| crate::almacen::es_persona(u));
    if let Some(m) = motor().filter(|m| Some(m.reparto.persona()) == user.as_deref()) {
        return m.dice(&cerrojo(&m.cuento)); // la página se volvió a cargar
    }
    let suyo = user.as_ref().and_then(|u| Motor::de(u));
    let sin_llave = suyo.is_none() && user.is_some_and(|u| SISTEMA.get().is_some_and(|(_, raiz, _)| {
        let reparto = Reparto::abrir(raiz, &u);
        reparto.encendido() && llave_de(&reparto).is_none()
    }));
    let dice = cambiar(suyo);
    // Lo encendió, y su llave ya no se abre (cambió la cuenta de Windows, o la carpeta vino de otro equipo): que lo sepa.
    if sin_llave { json!({ "on": true, "email": "", "state": "permission", "down": 0, "wait": 0, "up": 0, "wifi": 0, "devices": [], "jobs": 0 }) } else { dice }
}

/// La persona lo enciende y Google dio permiso. `key`: `{ correo, renueva, cliente, secreto }`.
#[tauri::command(async)]
pub fn sync_files_on(user: String, key: Value) -> Result<Value, String> {
    let (app, raiz, sistema) = SISTEMA.get().ok_or("sin preparar")?;
    let llave = Llave::leer(&key.to_string()).filter(|_| crate::almacen::es_persona(&user)).ok_or("Esa llave no es válida.")?;
    let sellada = (sistema.cerrar)(app, &llave.texto())?;
    let _ = fs::remove_file(raiz.join(ROTO));
    let reparto = Reparto::abrir(raiz, &user);
    // Con permiso nuevo sobre uno que ya estaba, sigue siendo el mismo equipo. Si su llave no se abre aquí, la carpeta vino copiada de
    // otro: es uno nuevo, o los dos escribirían el mismo libro.
    if !reparto.encendido() || llave_de(&reparto).is_none() {
        reparto.encender(&(sistema.nombre)(app)).map_err(|_| "No se pudo escribir en el disco.")?;
    }
    apuntar(&reparto.dir().join(LLAVE), &sellada).map_err(|e| e.to_string())?;
    let motor = Motor::de(&user).ok_or("No se pudo escribir en el disco.")?;
    Ok(cambiar(Some(motor)))
}

/// Una versión anterior tenía permiso para un Drive, con una extensión (`from`). Si era el de esta persona, se sigue con ese sin
/// volver a pedírselo: `key`, lo mismo que en `sync_files_on` menos la llave. Lo que aquella guardaba aquí, sobra en todo caso.
#[tauri::command(async)]
pub fn sync_files_inherit(user: String, from: String, key: Option<Value>) -> Option<Value> {
    let (app, _, sistema) = SISTEMA.get()?;
    if !from.bytes().all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b)) || from.contains("..") || from.is_empty() {
        return None;
    }
    let vieja = (sistema.vieja)(app, &from)?;
    let hecho = key.and_then(|mut key| {
        key["renueva"] = (sistema.abrir)(app, &fs::read(&vieja).ok()?).ok()?.into();
        sync_files_on(user, key).ok()
    });
    if let Some(carpeta) = vieja.parent().filter(|c| c.ends_with(&from)) {
        let _ = fs::remove_dir_all(carpeta);
    }
    hecho
}

/// Lo apaga en este equipo. Sus archivos se quedan. Si no hay red para decírselo a los demás, lo sabrán al cabo de unos días.
/// `all`: la persona elimina su cuenta, y con ella todo lo que Frame tenga en su Drive.
#[tauri::command(async)]
pub fn sync_files_off(user: String, all: bool) -> Value {
    let dice = cambiar(None);
    let Some((_, raiz, _)) = SISTEMA.get().filter(|_| crate::almacen::es_persona(&user)) else { return dice };
    let reparto = Reparto::abrir(raiz, &user);
    if reparto.encendido() {
        // La vuelta que estuviera a medias termina antes: si no, volvería a poner su libro.
        let _candado = tomar(reparto.dir(), &AtomicBool::new(false));
        if let Some(google) = llave_de(&reparto).map(Google::nuevo) {
            // El permiso es el mismo para todos sus equipos: solo se retira si no lo usa ninguno.
            if reparto.apagar(&google, all) == Ok(true) {
                google.retirar();
            }
        }
    }
    // Sin su llave ni nada suyo, pase lo que pase con Drive.
    reparto.olvidar();
    dice
}

/// Volvió la red, otro equipo dijo algo, o Frame pasó a estar delante o detrás. `data`: la persona lo pide ahora, aunque se pague.
#[tauri::command(async)]
pub fn sync_files_now(seen: bool, data: bool) {
    if let Some(m) = motor() {
        m.tocar(|t| {
            t.con_datos |= data;
            t.a_la_vista = seen;
        });
    }
}

/// Lo que la página tiene que hacer, y que ya lo hizo.
#[tauri::command(async)]
pub fn sync_files_jobs() -> Vec<Value> {
    let encargos = motor().filter(|m| m.listo.load(SeqCst)).map(|m| m.reparto.encargos()).unwrap_or_default();
    encargos.into_iter().map(|e| json!({ "n": e.n, "what": match e.que.as_str() { "alta" => "add", "baja" => "remove", "gemela" => "rename", _ => "copy" }, "id": e.id, "data": e.dato })).collect()
}

#[tauri::command(async)]
pub fn sync_files_done(jobs: Vec<u64>) -> bool {
    motor().filter(|m| m.listo.load(SeqCst)).is_some_and(|m| {
        let hecho = m.reparto.hechos(&jobs, &*m).is_ok();
        m.tocar(|_| ());
        hecho
    })
}

/// Al salir de Frame: ¿queda algo que mover? Entonces lo sigue la tarea de fondo.
pub fn queda_algo() -> bool {
    motor().is_some_and(|m| {
        let ultimo = cerrojo(&m.timbre).suena;
        m.ocupado(ultimo) || cerrojo(&m.cuento).como == "working"
    })
}
