//! Cortes en cualquier byte, archivos rotos, discos llenos y miles de lotes al azar contra un modelo en memoria.

use super::*;
use diario::Foto;
use serde_json::json;

/// Una carpeta nueva por prueba, que se va al terminar.
struct Carpeta(PathBuf);
impl Carpeta {
    fn nueva() -> Self {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let d = std::env::temp_dir().join(format!("almacen-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        Self(d)
    }
    fn caja(&self, c: &str) -> PathBuf {
        self.0.join(c)
    }
}
impl Drop for Carpeta {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const ANA: &str = "11111111-2222-4333-8444-555555555555";
const LUIS: &str = "99999999-8888-4777-8666-555555555555";

fn leido(a: &Almacen) -> (Mapa, Vec<Aviso>) {
    let todo = a.leer();
    (todo.mapa, todo.avisos)
}

/// Cerrar del todo (suelta el candado) y abrir otra vez.
fn reabrir(a: Arc<Almacen>, c: &Carpeta) -> Arc<Almacen> {
    drop(a);
    Almacen::abrir(&c.0)
}

fn quitar_copias(dir: &Path) {
    for e in fs::read_dir(dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("copia-")) {
        fs::remove_file(e.path()).unwrap();
    }
}

/// Azar repetible (xorshift).
struct Azar(u64);
impl Azar {
    fn n(&mut self, max: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % max.max(1) as u64) as usize
    }
    fn texto(&mut self, max: usize) -> String {
        const LETRAS: [&str; 8] = ["a", "ñ", "é", "\"", "\\", "😀", "漢", "\n"];
        (0..self.n(max)).map(|_| LETRAS[self.n(8)]).collect()
    }
}

/// El mismo parche que hace puente.js.
fn parche(clave: &str, a: &str, b: &str) -> serde_json::Value {
    let (a, b): (Vec<u16>, Vec<u16>) = (a.encode_utf16().collect(), b.encode_utf16().collect());
    let n = a.len().min(b.len());
    let mut i = (0..n).take_while(|&i| a[i] == b[i]).count();
    let mut j = (0..n - i).take_while(|&j| a[a.len() - 1 - j] == b[b.len() - 1 - j]).count();
    if i > 0 && b[i - 1] & 0xFC00 == 0xD800 {
        i -= 1;
    }
    if j > 0 && b[b.len() - j] & 0xFC00 == 0xDC00 {
        j -= 1;
    }
    json!([clave, i, j, String::from_utf16(&b[i..b.len() - j]).expect("un corte partió un emoji"), b.len(), u64::MAX])
}

/// Un lote al azar sobre el modelo, y el modelo ya cambiado.
fn lote(azar: &mut Azar, modelo: &mut Mapa) -> String {
    let mut cajas: BTreeMap<String, Vec<serde_json::Value>> = BTreeMap::new();
    for _ in 0..1 + azar.n(4) {
        let caja = [EQUIPO, ANA, LUIS][azar.n(3)];
        let clave = format!("c{}_{caja}", azar.n(6));
        // Una clave, una vez por lote, como hace la página.
        if cajas.values().flatten().any(|c| c[0] == clave.as_str()) {
            continue;
        }
        let cambio = match (azar.n(5), modelo.get(&clave).cloned()) {
            (0, _) => {
                modelo.remove(&clave);
                json!([clave, null])
            }
            (1..=2, Some(viejo)) => {
                let mut letras: Vec<char> = viejo.chars().collect();
                let i = azar.n(letras.len() + 1);
                let quita = azar.n(letras.len() - i + 1).min(5);
                letras.splice(i..i + quita, azar.texto(6).chars().collect::<Vec<_>>());
                let nuevo: String = letras.into_iter().collect();
                let c = parche(&clave, &viejo, &nuevo);
                modelo.insert(clave, nuevo);
                c
            }
            _ => {
                let texto = azar.texto(60);
                modelo.insert(clave.clone(), texto.clone());
                json!([clave, texto])
            }
        };
        cajas.entry(caja.into()).or_default().push(cambio);
    }
    serde_json::to_string(&cajas).unwrap()
}

#[test]
fn lo_guardado_vuelve_igual() {
    let c = Carpeta::nueva();
    let (mut azar, mut modelo) = (Azar(7), Mapa::new());
    let mut a = Almacen::abrir(&c.0);
    for i in 0..1500 {
        a.guardar(&lote(&mut azar, &mut modelo)).unwrap();
        // Cerrar y abrir, a veces con una foto en medio.
        if i % 97 == 0 {
            a.copia_del_dia();
            drop(a);
            a = Almacen::abrir(&c.0);
        }
        if i % 31 == 0 {
            assert_eq!(leido(&a), (modelo.clone(), vec![]), "lote {i}");
        }
    }
}

/// Un corte brusco a mitad de una escritura: en cualquier byte, queda todo lo anterior y nada a medias.
#[test]
fn un_corte_en_cualquier_byte_no_se_lleva_nada_de_antes() {
    let c = Carpeta::nueva();
    let dir = c.caja(ANA);
    let a = Almacen::abrir(&c.0);
    let guarda = |k: &str, v: &str| a.guardar(&json!({ ANA: [[k, v]] }).to_string()).unwrap();
    guarda("uno_x", "primero");
    guarda("dos_x", "segundo 😀");
    let antes = fs::read(dir.join("diario")).unwrap();
    guarda("uno_x", "cambiado");
    guarda("tres_x", "tercero");
    let entero = fs::read(dir.join("diario")).unwrap();
    drop(a);
    for corte in antes.len()..entero.len() {
        fs::write(dir.join("diario"), &entero[..corte]).unwrap();
        let a = Almacen::abrir(&c.0);
        let (mapa, avisos) = leido(&a);
        assert!(avisos.is_empty());
        assert_eq!(mapa.get("dos_x").map(String::as_str), Some("segundo 😀"), "corte en {corte}");
        assert!(matches!(mapa["uno_x"].as_str(), "primero" | "cambiado"));
        // Y se sigue escribiendo detrás de lo bueno.
        a.guardar(&json!({ ANA: [["cuatro_x", "después"]] }).to_string()).unwrap();
        assert_eq!(a.leer().mapa.get("cuatro_x").map(String::as_str), Some("después"), "corte en {corte}");
    }
}

/// Un lote son varias cosas a la vez (culminar una tarea): o están todas o no está ninguna.
#[test]
fn un_lote_entra_entero_o_no_entra() {
    let c = Carpeta::nueva();
    let dir = c.caja(ANA);
    let a = Almacen::abrir(&c.0);
    a.guardar(&json!({ ANA: [["tareas", "[1,2]"], ["archivo", "[]"], ["cuenta", "0"]] }).to_string()).unwrap();
    let antes = fs::read(dir.join("diario")).unwrap().len();
    a.guardar(&json!({ ANA: [["tareas", "[2]"], ["archivo", "[1]"], ["cuenta", "1"]] }).to_string()).unwrap();
    let entero = fs::read(dir.join("diario")).unwrap();
    drop(a);
    for corte in antes..=entero.len() {
        fs::write(dir.join("diario"), &entero[..corte]).unwrap();
        let m = Almacen::abrir(&c.0).leer().mapa;
        let estado = (m["tareas"].as_str(), m["archivo"].as_str(), m["cuenta"].as_str());
        assert!(estado == ("[1,2]", "[]", "0") || (corte == entero.len() && estado == ("[2]", "[1]", "1")), "corte en {corte}: {estado:?}");
    }
}

/// Hacer otra foto son cuatro pasos. Se corta en cada uno: siempre se abre con todo.
#[test]
fn un_corte_al_hacer_la_foto_no_pierde_nada() {
    let archivos = ["foto", "foto.nueva", "foto.antes", "diario", "diario.antes"];
    let leer = |d: &Path| archivos.map(|f| fs::read(d.join(f)).ok());
    let c = Carpeta::nueva();
    let (mut azar, mut modelo) = (Azar(99), Mapa::new());
    let a = Almacen::abrir(&c.0);
    let solo_ana = |azar: &mut Azar, modelo: &mut Mapa| {
        let k = format!("k{}", azar.n(9));
        let v = azar.texto(40);
        modelo.insert(k.clone(), v.clone());
        json!({ ANA: [[k, v]] }).to_string()
    };
    for vuelta in 0..4 {
        for _ in 0..12 {
            a.guardar(&solo_ana(&mut azar, &mut modelo)).unwrap();
        }
        let dir = c.caja(ANA);
        let antes = leer(&dir);
        a.copia_del_dia();
        quitar_copias(&dir);
        let despues = leer(&dir);
        // Los pasos, uno a uno: nueva escrita · diario→antes · foto→antes · nueva→foto.
        let nueva = despues[0].clone();
        let pasos = [
            [antes[0].clone(), nueva.clone(), antes[2].clone(), antes[3].clone(), antes[4].clone()],
            [antes[0].clone(), nueva.clone(), antes[2].clone(), None, antes[3].clone()],
            [None, nueva.clone(), antes[0].clone().or(antes[2].clone()), None, antes[3].clone()],
            despues.clone(),
            // Y con la foto nueva a medio escribir.
            [antes[0].clone(), nueva.map(|n| n[..n.len() / 2].to_vec()), antes[2].clone(), antes[3].clone(), antes[4].clone()],
        ];
        for (p, paso) in pasos.iter().enumerate() {
            let otra = Carpeta::nueva();
            let d = otra.caja(ANA);
            fs::create_dir_all(&d).unwrap();
            for (f, bytes) in archivos.iter().zip(paso) {
                if let Some(b) = bytes {
                    fs::write(d.join(f), b).unwrap();
                }
            }
            let b = Almacen::abrir(&otra.0);
            assert_eq!(leido(&b), (modelo.clone(), vec![]), "vuelta {vuelta}, paso {p}");
            b.guardar(&json!({ ANA: [["nuevo", "x"]] }).to_string()).unwrap();
            let mut con = modelo.clone();
            con.insert("nuevo".into(), "x".into());
            assert_eq!(leido(&b), (con, vec![]), "vuelta {vuelta}, paso {p}, después de escribir");
        }
    }
}

/// El disco estropea un archivo cualquiera: con los demás se rehace.
#[test]
fn cualquier_foto_rota_se_rehace_con_las_demas() {
    let c = Carpeta::nueva();
    let dir = c.caja(ANA);
    let a = Almacen::abrir(&c.0);
    let guarda = |k: &str, v: &str| a.guardar(&json!({ ANA: [[k, v]] }).to_string()).unwrap();
    guarda("a", "1");
    a.copia_del_dia();
    quitar_copias(&dir);
    guarda("b", "2");
    a.copia_del_dia();
    guarda("c", "3");
    drop(a);
    let todo: Mapa = [("a", "1"), ("b", "2"), ("c", "3")].map(|(k, v)| (k.into(), v.into())).into();
    assert_eq!(leido(&Almacen::abrir(&c.0)), (todo.clone(), vec![]));
    let buena = fs::read(dir.join("foto")).unwrap();
    // Un byte cambiado en cualquier sitio de la foto.
    for i in (0..buena.len()).step_by(3) {
        let mut rota = buena.clone();
        rota[i] ^= 0x20;
        fs::write(dir.join("foto"), &rota).unwrap();
        assert_eq!(Almacen::abrir(&c.0).leer().mapa, todo, "byte {i}");
    }
    // Las dos fotos rotas: queda la copia del día, y se dice.
    fs::write(dir.join("foto"), b"basura").unwrap();
    fs::write(dir.join("foto.antes"), b"basura").unwrap();
    let (mapa, avisos) = leido(&Almacen::abrir(&c.0));
    assert_eq!(mapa, todo);
    assert_eq!(avisos.len(), 1);
    assert!(avisos[0].de.starts_with("copia del día"));
}

/// Todos los archivos del almacén, juntos: para buscar lo que no debe quedar en ninguno.
fn todo_el_disco(c: &Carpeta) -> String {
    fn de(d: &Path, en: &mut Vec<u8>) {
        for e in fs::read_dir(d).unwrap().flatten() {
            if e.path().is_dir() {
                de(&e.path(), en);
            } else {
                en.extend(fs::read(e.path()).unwrap_or_default());
            }
        }
    }
    let mut bytes = Vec::new();
    de(&c.0, &mut bytes);
    String::from_utf8_lossy(&bytes).into_owned()
}

#[test]
fn eliminar_a_una_persona_borra_todo_lo_suyo_y_nada_de_las_demas() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    a.guardar(&json!({ ANA: [["tareas_ana", "lo de Ana"]], LUIS: [["tareas_luis", "lo de Luis"]], EQUIPO: [["userProfile", "ana@correo"], ["tema", "oscuro"]] }).to_string()).unwrap();
    a.copia_del_dia();
    a.guardar(&json!({ ANA: [["notas_ana", "más de Ana"]], EQUIPO: [["userProfile", "ana@correo, otra vez"]] }).to_string()).unwrap();
    assert_eq!(a.cajas(), [ANA, LUIS, EQUIPO]);
    // Como lo hace la app: quita sus nombres y pide olvidar su carpeta.
    a.guardar(&json!({ ANA: [["tareas_ana", null], ["notas_ana", null]], EQUIPO: [["userProfile", null]] }).to_string()).unwrap();
    a.olvidar(ANA).unwrap();
    let disco = todo_el_disco(&c);
    assert!(!disco.contains("Ana") && !disco.contains("ana@correo"), "queda algo suyo");
    assert_eq!(a.leer().mapa.keys().collect::<Vec<_>>(), ["tareas_luis", "tema"]);
    // Se sigue escribiendo igual, y nada del equipo ni de fuera de su sitio se puede pedir.
    a.guardar(&json!({ EQUIPO: [["tema", "claro"]] }).to_string()).unwrap();
    assert_eq!(leido(&reabrir(a, &c)).0["tema"], "claro");
    let a = Almacen::abrir(&c.0);
    for mal in [EQUIPO, LLAVES, "..", "../../algo", ""] {
        assert_eq!(a.olvidar(mal), Err(Falla::Lote), "{mal}");
    }
}

#[test]
fn la_sesion_cerrada_no_queda_en_ningun_archivo() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    for vuelta in 0..5 {
        a.guardar(&json!({ LLAVES: [["aether-auth", format!("llave-{vuelta}")]], EQUIPO: [["tema", vuelta.to_string()]] }).to_string()).unwrap();
        a.copia_del_dia();
    }
    assert_eq!(a.leer().mapa["aether-auth"], "llave-4");
    let disco = todo_el_disco(&c);
    assert!((0..4).all(|v| !disco.contains(&format!("llave-{v}"))), "queda una llave gastada");
    a.guardar(&json!({ LLAVES: [["aether-auth", null]] }).to_string()).unwrap();
    assert!(!todo_el_disco(&c).contains("llave-"));
}

#[test]
fn vaciar_no_deja_nada_ni_vuelve_a_mudarse() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    a.guardar(&json!({ ANA: [["t", "de Ana"]], EQUIPO: [["p", "de Ana"]], LLAVES: [["aether-auth", "de Ana"]] }).to_string()).unwrap();
    a.copia_del_dia();
    a.vaciar().unwrap();
    assert!(!todo_el_disco(&c).contains("Ana"));
    assert!(a.estrenado() && a.leer().mapa.is_empty());
    a.guardar(&json!({ EQUIPO: [["idioma", "es"]] }).to_string()).unwrap();
    assert_eq!(reabrir(a, &c).leer().mapa.len(), 1);
}

/// Dos ventanas: la que se quedó atrás no puede parchear un texto que ya es otro.
#[test]
fn un_parche_sobre_algo_que_otra_ventana_cambio_no_entra() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    let base = a.guardar(&json!({ ANA: [["lista", "0123456789"]] }).to_string()).unwrap();
    let parche = |base: u64| json!({ ANA: [["lista", 5, 5, "-", 11, base]] }).to_string();
    let otra = a.guardar(&json!({ ANA: [["lista", "de la otra ventana"]] }).to_string()).unwrap();
    assert_eq!(a.guardar(&parche(base)), Err(Falla::Viejo));
    assert_eq!(a.leer().mapa["lista"], "de la otra ventana");
    a.guardar(&json!({ ANA: [["lista", 3, 8, "ESTA", 15, otra]] }).to_string()).unwrap();
    assert_eq!(a.leer().mapa["lista"], "de ESTA ventana");
}

/// Dos Frame sobre la misma carpeta: la segunda no escribe (se pisarían los diarios) y lo dice.
#[test]
fn una_segunda_frame_no_escribe_encima() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    a.guardar(&json!({ EQUIPO: [["a", "1"]] }).to_string()).unwrap();
    let b = Almacen::abrir(&c.0);
    assert_eq!(b.guardar(&json!({ EQUIPO: [["a", "2"]] }).to_string()), Err(Falla::Disco));
    drop(b);
    assert_eq!(reabrir(a, &c).leer().mapa["a"], "1");
}

#[test]
fn un_lote_mal_hecho_no_escribe_nada() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    for mal in ["", "[]", "{", r#"{"equipo":[["a"]]}"#, r#"{"equipo":[[1,"x"]]}"#, r#"{"../fuera":[["a","b"]]}"#, r#"{"equipo":[["a","b"]],"otra":[["a","b"]]}"#, r#"{"equipo":[["a",1,2,"x"]]}"#, r#"{"equipo":[["a",1,2,"x",4]]}"#] {
        assert_eq!(a.guardar(mal), Err(Falla::Lote), "{mal}");
    }
    assert_eq!(a.leer().mapa, Mapa::new());
    assert!(a.cajas().is_empty());
}

/// Siete, las últimas que se hicieron, aunque el reloj diga otra cosa.
#[test]
fn las_copias_diarias_son_siete() {
    let c = Carpeta::nueva();
    let dir = c.caja(EQUIPO);
    fs::create_dir_all(&dir).unwrap();
    // Diez días con el reloj adelantado dos años y, después, ya en hora.
    let dias: Vec<u64> = (900..910).chain(100..105).collect();
    for (n, dia) in dias.iter().enumerate() {
        diario::fotografiar(&dir, &Foto { n: n as u64 + 1, mapa: Mapa::new() }).unwrap();
        diario::copia_del_dia(&dir, *dia, COPIAS).unwrap();
    }
    let hay = |dia: u64| diario::hay_copia(&dir, dia);
    assert!((100..105).all(hay) && hay(909) && hay(908) && !hay(907));
}

#[test]
fn cada_arranque_tiene_su_llave() {
    let c = Carpeta::nueva();
    let llave = || {
        let pagina = Puente::nuevo(Almacen::abrir(&c.0)).pagina("<head></head>", true);
        pagina.split("\"llave\":\"").nth(1).unwrap()[..32].to_string()
    };
    let (una, otra) = (llave(), llave());
    assert!(una != otra && [una, otra].iter().all(|l| l.bytes().all(|b| b.is_ascii_hexdigit())));
}

#[test]
fn la_mudanza_es_entera_y_una_sola_vez() {
    let c = Carpeta::nueva();
    let p = Puente::con_llave(Almacen::abrir(&c.0), "k".repeat(32));
    let html = "<!doctype html><html><head><title>Frame</title></head></html>";
    assert!(p.pagina(html, true).contains("\"mudar\":true"));
    assert_eq!(p.pagina(html, false), html);
    let todo = json!({ EQUIPO: { "tema": "oscuro" }, ANA: { format!("tareas_{ANA}"): "[</script>]" } }).to_string();
    let k = "k".repeat(32);
    assert_eq!(p.pedir("otra", "mudar", &todo), "llave");
    assert_eq!(p.pedir(&k, "mudar", &json!({ ANA: {} }).to_string()), "lote");
    assert!(!p.almacen().estrenado());
    assert_eq!(p.pedir(&k, "mudar", &todo), "0");
    assert_eq!(p.pedir(&k, "mudar", &todo), "lote");
    let pagina = p.pagina(html, true);
    assert!(pagina.contains("\"mudar\":false") && pagina.contains("\"viejo\":true"));
    assert!(pagina.contains("[\\u003c/script>]") && !pagina.contains("[</script>]"));
    assert!(pagina.find("frame-almacen").unwrap() < pagina.find("<title>").unwrap());
    assert_eq!(p.pedir(&k, "guardar", &json!({ EQUIPO: [["tema", "claro"]] }).to_string()), "1");
    // Pasado un mes, lo del motor web ya no hace falta.
    fs::write(c.0.join("mudado"), (ahora_ms() - VIEJO_MS - 1).to_string()).unwrap();
    assert!(p.pagina(html, false).contains("\"viejo\":false"));
}
