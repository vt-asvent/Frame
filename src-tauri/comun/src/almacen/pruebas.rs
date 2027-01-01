//! Cortes en cualquier byte, archivos rotos, discos llenos y miles de lotes al azar contra un modelo en memoria.

use super::*;
use diario::{huella, Foto};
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

/// Como la página: lo de cada caja, en su lote. Devuelve el número del último.
fn guarda(a: &Almacen, cajas: Value) -> Result<u64, Falla> {
    cajas.as_object().unwrap().iter().fold(Ok(0), |antes, (caja, cambios)| antes.and(a.guardar(&json!({ caja: cambios }).to_string())))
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
    json!([clave, i, j, String::from_utf16(&b[i..b.len() - j]).expect("un corte partió un emoji"), huella(b), huella(a)])
}

/// Quita, pone o cambia unas letras en cualquier sitio.
fn retocar(azar: &mut Azar, viejo: &str) -> String {
    let mut letras: Vec<char> = viejo.chars().collect();
    let i = azar.n(letras.len() + 1);
    let quita = azar.n(letras.len() - i + 1).min(5);
    letras.splice(i..i + quita, azar.texto(6).chars().collect::<Vec<_>>());
    letras.into_iter().collect()
}

/// Un lote al azar sobre el modelo, y el modelo ya cambiado.
fn lote(azar: &mut Azar, modelo: &mut Mapa) -> Value {
    let mut cajas: BTreeMap<String, Vec<Value>> = BTreeMap::new();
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
                let nuevo = retocar(azar, &viejo);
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
    json!(cajas)
}

/// Las de siete días y una de cada una de las cinco semanas de antes: lo de hace un mes aún se puede recuperar.
#[test]
fn copias_de_la_semana_y_del_mes() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    guarda(&a, json!({ "equipo": [["tema", "oscuro"]] })).unwrap();
    a.copia_del_dia();
    drop(a);
    let dir = c.0.join("equipo");
    quitar_copias(&dir);
    for dia in 20_000..20_060 {
        diario::copia_del_dia(&dir, dia, COPIAS).unwrap();
    }
    let mut dias: Vec<u64> = fs::read_dir(&dir).unwrap().flatten().filter_map(|e| e.file_name().to_str()?.strip_prefix("copia-")?.split_once('-')?.1.parse().ok()).collect();
    dias.sort_unstable();
    assert_eq!(dias[5..], (20_053..20_060).collect::<Vec<_>>());
    assert_eq!(dias[..5].iter().map(|d| d / 7).collect::<Vec<_>>(), [2_860, 2_861, 2_862, 2_863, 2_864]);
    assert!(20_059 - dias[0] >= 30, "{dias:?}");
}

#[test]
fn lo_guardado_vuelve_igual() {
    let c = Carpeta::nueva();
    let (mut azar, mut modelo) = (Azar(7), Mapa::new());
    let mut a = Almacen::abrir(&c.0);
    for i in 0..1500 {
        guarda(&a, lote(&mut azar, &mut modelo)).unwrap();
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
    guarda(&a, json!({ ANA: [["tareas_ana", "lo de Ana"]], LUIS: [["tareas_luis", "lo de Luis"]], EQUIPO: [["userProfile", "ana@correo"], ["tema", "oscuro"]] })).unwrap();
    a.copia_del_dia();
    guarda(&a, json!({ ANA: [["notas_ana", "más de Ana"]], EQUIPO: [["userProfile", "ana@correo, otra vez"]] })).unwrap();
    assert_eq!(a.cajas(), [ANA, LUIS, EQUIPO]);
    // Como lo hace la app: quita sus nombres y pide olvidar su carpeta.
    guarda(&a, json!({ ANA: [["tareas_ana", null], ["notas_ana", null]], EQUIPO: [["userProfile", null]] })).unwrap();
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
        guarda(&a, json!({ LLAVES: [["aether-auth", format!("llave-{vuelta}")]], EQUIPO: [["tema", vuelta.to_string()]] })).unwrap();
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
    guarda(&a, json!({ ANA: [["t", "de Ana"]], EQUIPO: [["p", "de Ana"]], LLAVES: [["aether-auth", "de Ana"]] })).unwrap();
    a.copia_del_dia();
    a.vaciar().unwrap();
    assert!(!todo_el_disco(&c).contains("Ana"));
    assert!(a.estrenado() && a.leer().mapa.is_empty());
    a.guardar(&json!({ EQUIPO: [["idioma", "es"]] }).to_string()).unwrap();
    assert_eq!(reabrir(a, &c).leer().mapa.len(), 1);
}

/// Dos ventanas: la que se quedó atrás no puede parchear un texto que ya es otro, también recién abierto el almacén.
#[test]
fn un_parche_solo_entra_sobre_el_texto_para_el_que_se_hizo() {
    let c = Carpeta::nueva();
    for (caja, vueltas) in [(ANA, 3), (LLAVES, 1)] {
        for _ in 0..vueltas {
            let a = Almacen::abrir(&c.0);
            guarda(&a, json!({ caja: [["lista", "0123456789"]] })).unwrap();
            let suyo = parche("lista", "0123456789", "01234-56789");
            guarda(&a, json!({ caja: [["lista", "de la otra ventana"]] })).unwrap();
            let a = reabrir(a, &c);
            assert_eq!(guarda(&a, json!({ caja: [suyo, ["y", "nada a medias"]] })), Err(Falla::Viejo));
            assert_eq!(guarda(&a, json!({ caja: [parche("no está", "a", "b")] })), Err(Falla::Viejo));
            assert_eq!((a.leer().mapa["lista"].as_str(), a.leer().mapa.get("y")), ("de la otra ventana", None));
            guarda(&a, json!({ caja: [parche("lista", "de la otra ventana", "de ESTA ventana")] })).unwrap();
            assert_eq!(a.leer().mapa["lista"], "de ESTA ventana");
        }
    }
}

/// Una Frame que se quedó a medio morir no suelta el candado: pasado un rato manda la que llega, y la otra ya no escribe.
#[test]
fn manda_la_ultima_que_llega() {
    let c = Carpeta::nueva();
    let muerta = Almacen::abrir(&c.0);
    guarda(&muerta, json!({ EQUIPO: [["a", "1"]] })).unwrap();
    let viva = Almacen::abrir(&c.0);
    assert_eq!(viva.leer().mapa["a"], "1");
    guarda(&viva, json!({ EQUIPO: [["a", "2"]], ANA: [["b", "3"]] })).unwrap();
    assert_eq!(guarda(&muerta, json!({ EQUIPO: [["a", "de la muerta"]] })), Err(Falla::Relevada));
    assert_eq!((muerta.olvidar(ANA), muerta.vaciar(), muerta.mudar("{\"equipo\":{}}")), (Err(Falla::Relevada), Err(Falla::Relevada), Err(Falla::Relevada)));
    drop(muerta);
    assert_eq!(leido(&reabrir(viva, &c)), ([("a", "2"), ("b", "3")].map(|(k, v)| (k.into(), v.into())).into(), vec![]));
}

/// Sin sitio, una escritura puede quedarse a medias: lo siguiente va encima, y no detrás de algo que no se lee.
#[test]
fn un_lote_a_medias_se_pisa_con_el_siguiente() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    guarda(&a, json!({ ANA: [["a", "1"]] })).unwrap();
    let diario = c.caja(ANA).join("diario");
    for resto in [vec![0u8; 5000], fs::read(&diario).unwrap()[..20].to_vec(), b"[1,2,[]]".to_vec()] {
        std::io::Write::write_all(&mut OpenOptions::new().append(true).open(&diario).unwrap(), &resto).unwrap();
        guarda(&a, json!({ ANA: [["b", resto.len().to_string()]] })).unwrap();
        assert_eq!(leido(&a), ([("a".into(), "1".into()), ("b".into(), resto.len().to_string())].into(), vec![]));
    }
    assert_eq!(reabrir(a, &c).leer().mapa["b"], "8");
}

/// Si la foto no se puede hacer (no cabe), se sigue guardando igual, por mucho que crezca el diario.
#[test]
fn sin_sitio_para_la_foto_se_sigue_guardando() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    fs::create_dir_all(c.caja(ANA).join("foto.tinta")).unwrap(); // donde se escribe hay una carpeta: no se puede
    let largo = "ñ".repeat(200_000);
    for i in 0..9 {
        guarda(&a, json!({ ANA: [[format!("k{i}"), largo], ["ultimo", i.to_string()]] })).unwrap();
        a.copia_del_dia();
        assert_eq!((a.leer().mapa.len(), a.leer().mapa["ultimo"].clone()), (i + 2, i.to_string()));
    }
    assert!(!c.caja(ANA).join("foto").exists());
    // En cuanto cabe, se hace.
    fs::remove_dir(c.caja(ANA).join("foto.tinta")).unwrap();
    a.copia_del_dia();
    assert!(c.caja(ANA).join("foto").exists() && diario::hay_copia(&c.caja(ANA), ahora_ms() / DIA_MS));
    let (mapa, avisos) = leido(&reabrir(a, &c));
    assert_eq!((mapa.len(), avisos), (10, vec![]));
}

/// Los lotes de un diario, cada uno con sus bytes.
fn en_lotes(bytes: &[u8]) -> Vec<Vec<u8>> {
    let (mut lotes, mut i) = (Vec::new(), 0);
    while i < bytes.len() {
        let fin = i + 8 + u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap()) as usize;
        lotes.push(bytes[i..fin].to_vec());
        i = fin;
    }
    lotes
}

/// Con un lote roto en medio, a la lista le falta lo de después; las cuentas de la sincronización tienen que quedarse en el
/// mismo momento. Si dijeran que aquello estaba, parecería que la persona lo borró, y se borraría de la nube.
#[test]
fn las_cuentas_no_van_por_delante_de_las_listas() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    let (lista, base, notas) = (format!("tasks_{ANA}"), format!("lastSyncedSnapshot_{ANA}"), format!("notes_{ANA}"));
    let larga = |n: usize| (0..n).map(|i| format!("tarea número {i};")).collect::<String>();
    guarda(&a, json!({ ANA: [[lista, larga(60)], [notas, "una nota"]] })).unwrap();
    guarda(&a, json!({ ANA: [[base, "había 60"]] })).unwrap();
    for n in 61..=70 {
        guarda(&a, json!({ ANA: [parche(&lista, &larga(n - 1), &larga(n))] })).unwrap();
    }
    guarda(&a, json!({ ANA: [[base, "había 70"]] })).unwrap();
    guarda(&a, json!({ ANA: [[notas, "otra nota"]] })).unwrap();
    drop(a);
    let diario = c.caja(ANA).join("diario");
    let entero = fs::read(&diario).unwrap();
    let lotes = en_lotes(&entero);
    // Se estropea cada uno de los lotes de la lista, de uno en uno.
    for roto in 2..12 {
        let mut bytes = entero.clone();
        let desde: usize = lotes[..roto].iter().map(Vec::len).sum();
        bytes[desde + 20] ^= 0x40;
        fs::write(&diario, &bytes).unwrap();
        let todo = Almacen::abrir(&c.0).leer();
        assert_eq!(todo.mapa[&lista], larga(60 + roto - 2), "lote {roto}");
        assert_eq!(todo.mapa[&base], "había 60", "lote {roto}");
        assert_eq!(todo.mapa[&notas], "otra nota", "lo que no depende del daño llega hasta el final");
        assert_eq!(todo.avisos.len(), 1);
    }
}

/// Otro programa tiene cogido un archivo: no se empieza como si estuviera vacío, ni se escribe nada encima.
#[cfg(windows)]
#[test]
fn lo_que_no_se_deja_leer_no_esta_vacio() {
    use std::os::windows::fs::OpenOptionsExt;
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    guarda(&a, json!({ ANA: [["songs", "trescientas canciones"]], LUIS: [["t", "de Luis"]] })).unwrap();
    a.copia_del_dia();
    guarda(&a, json!({ ANA: [["tareas", "cuarenta"]] })).unwrap();
    drop(a);
    for archivo in ["foto", "diario"] {
        // El antivirus (en los equipos de GitHub, siempre) puede estar mirándolo: se espera a que lo suelte.
        let ruta = c.caja(ANA).join(archivo);
        let cogido = (0..100).find_map(|_| OpenOptions::new().read(true).share_mode(0).open(&ruta).map_err(|_| std::thread::sleep(Duration::from_millis(50))).ok()).expect("nadie lo suelta");
        let p = Puente::con_llave(Almacen::abrir(&c.0), "k".into());
        let todo = p.almacen().leer();
        assert_eq!((todo.sin_leer.as_slice(), todo.mapa.len()), ([ANA.to_string()].as_slice(), 1), "{archivo}");
        assert_eq!(guarda(p.almacen(), json!({ ANA: [["songs", "[]"]] })), Err(Falla::Disco));
        assert!(guarda(p.almacen(), json!({ LUIS: [["t", "de Luis, hoy"]] })).is_ok());
        assert_eq!(p.pedir("k", "releer", ""), "0");
        drop(cogido);
        assert_eq!(p.pedir("k", "releer", ""), "1");
        let todo = p.almacen().leer();
        assert_eq!((todo.sin_leer.len(), todo.mapa["songs"].as_str(), todo.mapa["tareas"].as_str()), (0, "trescientas canciones", "cuarenta"));
        assert!(guarda(p.almacen(), json!({ ANA: [["songs", "trescientas canciones"]] })).is_ok());
    }
}

/// Lo más importante de todo: pase lo que pase con los archivos, cada texto que se lee es uno que la persona tuvo. Se quitan
/// lotes de en medio, se estropean y se borran fotos, al azar; una lista nunca sale mezclada, y si falta algo se dice.
#[test]
fn por_roto_que_este_nunca_sale_un_texto_que_nadie_escribio() {
    let mut azar = Azar(2026);
    let (mut danados, mut callados) = (0, 0);
    for _ in 0..50 {
        let c = Carpeta::nueva();
        let dir = c.caja(ANA);
        let a = Almacen::abrir(&c.0);
        let (mut modelo, mut historia) = (Mapa::new(), BTreeMap::<String, Vec<Option<String>>>::new());
        for vuelta in 0..60 {
            let k = format!("k{}", azar.n(5));
            let viejo = modelo.get(&k).cloned();
            let nuevo = match &viejo {
                Some(v) => retocar(&mut azar, v),
                None => "x".repeat(20) + &azar.texto(20),
            };
            let cambio = viejo.map_or_else(|| json!([k, nuevo]), |v| parche(&k, &v, &nuevo));
            guarda(&a, json!({ ANA: [cambio] })).unwrap();
            historia.entry(k.clone()).or_insert_with(|| vec![None]).push(Some(nuevo.clone()));
            modelo.insert(k, nuevo);
            if vuelta == 15 || vuelta == 40 {
                a.copia_del_dia();
                let dia = c.caja(ANA).join(format!("copia-{vuelta}-{}", ahora_ms() / DIA_MS));
                let _ = fs::rename(&dia, dir.join(format!("copia-{vuelta}-{}", 100 + vuelta))); // «de otro día», para que haya más
            }
        }
        drop(a);
        // El daño.
        for f in ["diario", "diario.antes"] {
            let mut lotes = en_lotes(&fs::read(dir.join(f)).unwrap());
            match azar.n(4) {
                0 => drop(lotes.remove(azar.n(lotes.len()))),
                1 => {
                    let i = azar.n(lotes.len());
                    let j = azar.n(lotes[i].len());
                    lotes[i][j] ^= 0x11;
                }
                _ => {}
            }
            fs::write(dir.join(f), lotes.concat()).unwrap();
        }
        for f in ["foto", "foto.antes"] {
            if azar.n(3) == 0 {
                fs::write(dir.join(f), b"basura").unwrap();
            }
        }
        let (mapa, avisos) = leido(&Almacen::abrir(&c.0));
        for (k, textos) in &historia {
            assert!(textos.contains(&mapa.get(k).cloned()), "{k}: {:?}", mapa.get(k));
        }
        danados += usize::from(mapa != modelo);
        // El último lote roto no se distingue de un corte, y un corte no se anuncia.
        callados += usize::from(mapa != modelo && avisos.is_empty());
        // Y se sigue escribiendo encima, sin perderlo al abrir otra vez.
        let a = Almacen::abrir(&c.0);
        guarda(&a, json!({ ANA: [["después", "sigue"]] })).unwrap();
        let mut con = mapa;
        con.insert("después".into(), "sigue".into());
        assert_eq!(reabrir(a, &c).leer().mapa, con);
    }
    assert!(danados > 8 && callados * 5 < danados, "{danados} con algo de menos, {callados} sin decirlo");
}

/// La mudanza se corta en cualquier punto: hasta que acaba no vale nada, y la siguiente empieza de cero.
#[test]
fn una_mudanza_a_medias_no_cuenta() {
    let c = Carpeta::nueva();
    let primera = json!({ EQUIPO: { "perfil": "Ana" }, ANA: { "tareas": "[ensayo]" }, LUIS: { "tareas": "de Luis" } }).to_string();
    let a = Almacen::abrir(&c.0);
    // Falla en la del equipo, la última: donde se escribe hay una carpeta.
    fs::create_dir_all(c.caja(EQUIPO).join("foto.tinta")).unwrap();
    assert!(a.mudar(&primera).is_err() && !a.estrenado());
    let a = reabrir(a, &c);
    assert!(!a.estrenado());
    fs::remove_dir(c.caja(EQUIPO).join("foto.tinta")).unwrap();
    // Mientras tanto se siguió trabajando en lo de siempre, y Luis se fue.
    a.mudar(&json!({ EQUIPO: { "perfil": "Ana" }, ANA: { "tareas": "[ensayo, lo de hoy]" } }).to_string()).unwrap();
    let esperado: Mapa = [("perfil", "Ana"), ("tareas", "[ensayo, lo de hoy]")].map(|(k, v)| (k.into(), v.into())).into();
    assert_eq!(leido(&a), (esperado.clone(), vec![]));
    let a = reabrir(a, &c);
    assert!(a.estrenado() && !todo_el_disco(&c).contains("Luis"));
    assert_eq!(leido(&a), (esperado, vec![]));
}

/// Con la política de seguridad de la página, solo entra el guion del almacén; lo demás de la política queda como estaba.
#[test]
fn la_politica_de_seguridad_deja_pasar_el_almacen_y_nada_mas() {
    let c = Carpeta::nueva();
    let p = Puente::con_llave(Almacen::abrir(&c.0), "k".into());
    let pagina = p.pagina("<html><head></head></html>", true);
    let sello = pagina.split("<script nonce=\"").nth(1).unwrap().split('"').next().unwrap();
    assert!(sello.len() == 32 && !pagina.contains("<script>"));
    let politica = p.permiso("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; script-src-attr 'none'; img-src https:");
    assert_eq!(politica, format!("default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'nonce-{sello}'; script-src-attr 'none'; img-src https:"));
}

/// Con un documento abierto en Word no se puede borrar su carpeta: se borra lo demás, no se vuelve a ver, y se termina luego.
#[cfg(windows)]
#[test]
fn eliminar_con_un_documento_abierto_se_termina_al_volver() {
    use std::os::windows::fs::OpenOptionsExt;
    let c = Carpeta::nueva();
    let p = Puente::con_llave(Almacen::abrir(&c.0), "k".into());
    let a = p.almacen();
    guarda(a, json!({ ANA: [["tareas", "secreto de Ana"]], LUIS: [["t", "de Luis"]], EQUIPO: [["perfil", "secreto de Ana"]], LLAVES: [["aether-auth", "secreto de Ana"]] })).unwrap();
    a.copia_del_dia();
    for camino in ["documento/n1/Ensayo.docx", "cancion/c1.mp3", "adjunto/a1/x.pdf"] {
        assert_eq!(p.pedir("k", "archivo", &format!("{ANA}/{camino}\n0 3 1\nYWJj")), "1");
    }
    let en_word = || OpenOptions::new().read(true).write(true).share_mode(1).open(c.caja(ANA).join("archivos/documento/n1/Ensayo.docx")).unwrap();
    let suelto = en_word();
    guarda(a, json!({ EQUIPO: [["perfil", null]] })).unwrap();
    assert_eq!(p.pedir("k", "olvidar", ANA), "en-uso");
    assert!(!a.cajas().contains(&ANA.to_string()) && !a.archivos().contains_key(ANA));
    guarda(a, json!({ LLAVES: [["aether-auth", null]] })).unwrap();
    assert!(!todo_el_disco(&c).contains("Ana"), "queda algo escrito");
    assert!(!c.caja(ANA).join("archivos/cancion").exists());
    drop(suelto);
    // Cerrado Word, al abrir Frame no queda nada.
    drop(p);
    let a = Almacen::abrir(&c.0);
    assert!(!c.caja(ANA).exists() && c.caja(LUIS).exists());
    // Y la de la única persona, igual.
    drop(a);
    let p = Puente::con_llave(Almacen::abrir(&c.0), "k".into());
    assert_eq!(p.pedir("k", "archivo", &format!("{ANA}/documento/n1/Ensayo.docx\n0 3 1\nYWJj")), "1");
    let suelto = en_word();
    guarda(p.almacen(), json!({ EQUIPO: [["perfil", "Ana"]], LLAVES: [["aether-auth", "Ana"]] })).unwrap();
    assert_eq!(p.pedir("k", "vaciar", ""), "en-uso");
    assert!(p.almacen().leer().mapa.is_empty() && !todo_el_disco(&c).contains("Ana") && !c.caja(LUIS).exists());
    drop(suelto);
    drop(p);
    let a = Almacen::abrir(&c.0);
    assert_eq!((a.cajas(), a.estrenado(), c.caja(ANA).exists()), (vec![EQUIPO.to_string()], true, false));
}

/// Una canción que la persona tenía de solo lectura y de hace años entra como una cualquiera: ni lo uno ni lo otro se le pega.
#[test]
fn una_cancion_de_solo_lectura_entra_igual() {
    let c = Carpeta::nueva();
    let suya = c.0.join("suya.mp3");
    fs::write(&suya, b"audio").unwrap();
    File::options().write(true).open(&suya).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(1_000_000_000)).unwrap();
    let mut permisos = fs::metadata(&suya).unwrap().permissions();
    permisos.set_readonly(true);
    fs::set_permissions(&suya, permisos).unwrap();
    let cancion = sitio(&c, &format!("{ANA}/cancion/c1.mp3"));
    assert_eq!(cancion.traer(&suya, false), Ok(5));
    let aqui = fs::metadata(cancion.ruta().unwrap()).unwrap();
    assert!(!aqui.permissions().readonly() && aqui.modified().unwrap().elapsed().unwrap() < Duration::from_secs(60));
    cancion.escribir(0, b"otra", Some(1)).unwrap();
    cancion.quitar().unwrap();
    assert!(suya.exists() && crate::disco::libre(&c.0).is_some_and(|n| n > 1_000_000));
}

/// Con el disco lleno se tiene que poder borrar: hay un sitio guardado para eso.
#[test]
fn hay_sitio_guardado_para_poder_borrar() {
    let c = Carpeta::nueva();
    let a = Almacen::abrir(&c.0);
    a.copia_del_dia();
    assert_eq!(fs::metadata(c.0.join("reserva")).unwrap().len(), RESERVA_MIDE as u64);
    assert_eq!(a.aligerar(&json!({ ANA: [["a", null]] }).to_string()), Ok(1));
    assert!(c.0.join("reserva").exists() && a.cajas() == [ANA]);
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
fn un_reloj_mal_puesto_no_hace_vieja_la_copia_de_hoy() {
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
    // Las siete últimas en hacerse y, de las otras, una por semana.
    assert!((100..105).all(hay) && hay(909) && hay(908) && hay(907) && !hay(906));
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
    assert_eq!(p.almacen().leer().n, 0);
    let pagina = p.pagina(html, true);
    assert!(pagina.contains("\"mudar\":false") && pagina.contains("\"viejo\":true"));
    assert!(pagina.contains("[\\u003c/script>]") && !pagina.contains("[</script>]"));
    assert!(pagina.find("frame-almacen").unwrap() < pagina.find("<title>").unwrap());
    // En qué está escrita, antes que nada y entre lo primero que mira el motor.
    assert!(pagina.find("<meta charset=\"utf-8\">").is_some_and(|i| i < 1024 && i < pagina.find("frame-almacen").unwrap()));
    assert_eq!(p.pedir(&k, "guardar", &json!({ EQUIPO: [["tema", "claro"]] }).to_string()), "1");
    // Pasado un mes, lo del motor web ya no hace falta.
    fs::write(c.0.join("mudado"), (ahora_ms() - VIEJO_MS - 1).to_string()).unwrap();
    assert!(p.pagina(html, false).contains("\"viejo\":false"));
}

#[test]
fn lo_preparado_es_lo_mismo_y_solo_vale_si_nadie_escribio_despues() {
    let c = Carpeta::nueva();
    let p = Puente::con_llave(Almacen::abrir(&c.0), "k".into());
    let guarda = |p: &Puente, t: &str| assert!(p.pedir("k", "guardar", &json!({ EQUIPO: [["tema", t]] }).to_string()).parse::<u64>().is_ok());
    p.preparar(); // sin estrenar no hay nada que preparar: la primera página es la que muda
    assert!(p.pagina("<head></head>", true).contains("\"mudar\":true"));
    assert_eq!(p.pedir("k", "mudar", &json!({ EQUIPO: { "tema": "<oscuro> ñ" } }).to_string()), "0");
    let p = Puente::con_llave(p.almacen().clone(), "k".into());
    p.preparar();
    let (hecha, leida) = (p.pagina("<head></head>", true), p.pagina("<head></head>", true));
    assert!(hecha == leida && hecha.contains("\\u003coscuro> ñ"));
    // Y es un JSON con todo dentro.
    let datos: Value = serde_json::from_str(hecha.split_once("data-tilde=\"ñ\">").unwrap().1.split_once("</script>").unwrap().0).unwrap();
    assert_eq!((&datos["mapa"]["tema"], &datos["tilde"], &datos["llave"]), (&json!("<oscuro> ñ"), &json!("ñ"), &json!("k")));
    let p = Puente::con_llave(p.almacen().clone(), "k".into());
    p.preparar();
    guarda(&p, "claro");
    assert!(p.pagina("<head></head>", true).contains("claro"));
}

// ------------------------------------------------------------
// Los archivos
// ------------------------------------------------------------

use archivos::{barrer, lista, Sitio};

fn sitio(c: &Carpeta, camino: &str) -> Sitio {
    Sitio::de(&c.0, camino).unwrap_or_else(|| panic!("no vale: {camino}"))
}
fn dentro(c: &Carpeta, caja: &str, camino: &str) -> Vec<u8> {
    fs::read(c.0.join(caja).join("archivos").join(camino)).unwrap()
}

#[test]
fn un_archivo_llega_a_trozos_y_nunca_hay_medio() {
    let c = Carpeta::nueva();
    let cancion = sitio(&c, &format!("{ANA}/cancion/c1.mp3"));
    cancion.escribir(0, b"uno", None).unwrap();
    assert_eq!(lista(&c.caja(ANA))["cancion"].keys().collect::<Vec<_>>(), ["c1.mp3.parte"]);
    // Un trozo que no sigue al anterior no entra, y el que falta sí.
    assert_eq!(cancion.escribir(9, b"no", None), Err(Falla::Viejo));
    cancion.escribir(3, b" y dos", Some(1_700_000_000_123)).unwrap();
    assert_eq!(dentro(&c, ANA, "cancion/c1.mp3"), b"uno y dos");
    assert_eq!(lista(&c.caja(ANA))["cancion"]["c1.mp3"], (9, 1_700_000_000_123));
    // Otra versión, de otro tipo: queda solo la nueva. Y la receta de una imagen va en su nombre.
    sitio(&c, &format!("{ANA}/cancion/c1.flac")).escribir(0, b"mejor", Some(5)).unwrap();
    assert_eq!(lista(&c.caja(ANA))["cancion"].keys().collect::<Vec<_>>(), ["c1.flac"]);
    let foto = |n: &str| sitio(&c, &format!("{ANA}/imagen/{n}"));
    foto("courseImage_a@12ab34cd.jpg").escribir(0, b"galeria", Some(1)).unwrap();
    foto("courseImage_ab.jpg").escribir(0, b"otra asignatura", Some(1)).unwrap();
    foto("courseImage_a.png").escribir(0, b"propia", Some(2)).unwrap();
    assert_eq!(lista(&c.caja(ANA))["imagen"].keys().collect::<Vec<_>>(), ["courseImage_a.png", "courseImage_ab.jpg"]);
    foto("courseImage_a").quitar().unwrap();
    assert_eq!(lista(&c.caja(ANA))["imagen"].keys().collect::<Vec<_>>(), ["courseImage_ab.jpg"]);
    // Empezar otra vez un archivo a medias no arrastra lo de antes.
    cancion.escribir(0, b"cortado a la mit", None).unwrap();
    cancion.escribir(0, b"nuevo", Some(1)).unwrap();
    assert_eq!(dentro(&c, ANA, "cancion/c1.mp3"), b"nuevo");
}

#[test]
fn un_trozo_que_llega_sin_esperar_entra_como_los_demas() {
    let c = Carpeta::nueva();
    let p = Puente::con_llave(Almacen::abrir(c.0.clone()), "k".into());
    // Los bytes van tal cual: con saltos de línea, ceros y lo que no es texto.
    let (uno, dos): (&[u8], &[u8]) = (&[0, b'\n', 255, 7], b"\n\n fin");
    let pieza = |desde: usize, total: usize, bytes: &[u8]| [format!("{ANA}/cancion/c1.mp3\n{desde} {total} 1700000000123\n").as_bytes(), bytes].concat();
    assert_eq!(p.trozo("otra", &pieza(0, 10, uno)).0, "llave");
    assert_eq!(p.trozo("k", b"sin medidas").0, "lote");
    assert_eq!(p.trozo("k", b"../fuera/cancion/x.mp3\n0 1 1\nx").0, "lote");
    assert_eq!(p.trozo("k", &pieza(0, 10, uno)), ("0".into(), format!("{ANA}/cancion/c1.mp3\n0 10 1700000000123").as_str()));
    assert_eq!(p.trozo("k", &pieza(9, 10, b"x")).0, "viejo");
    assert_eq!(p.trozo("k", &pieza(4, 10, b"mas de la cuenta")).0, "lote");
    assert_eq!(p.trozo("k", &pieza(4, 10, dos)), ("1".into(), format!("{ANA}/cancion/c1.mp3\n4 10 1700000000123").as_str()));
    assert_eq!(dentro(&c, ANA, "cancion/c1.mp3"), [uno, dos].concat());
    assert_eq!(lista(&c.caja(ANA))["cancion"]["c1.mp3"], (10, 1_700_000_000_123));
}

#[test]
fn un_documento_conserva_su_nombre_y_lo_que_se_corrige_en_el() {
    let c = Carpeta::nueva();
    let nota = sitio(&c, &format!("{ANA}/documento/n1/Ensayo%20%C3%B1.docx"));
    nota.escribir(0, b"borra", None).unwrap();
    nota.escribir(5, b"dor", Some(1_700_000_000_123)).unwrap();
    let ruta = nota.ruta().unwrap();
    assert!(ruta.ends_with("documento/n1/Ensayo ñ.docx"));
    // Con la fecha de cuando cambió de verdad, y con la marca de lo que viene de fuera.
    assert_eq!(lista(&c.caja(ANA))["documento"]["n1/Ensayo%20%C3%B1.docx"], (8, 1_700_000_000_123));
    #[cfg(windows)]
    assert!(fs::read_to_string(format!("{}:Zone.Identifier", ruta.display())).unwrap().contains("ZoneId=3"));
    // Word lo guarda aquí mismo, y deja lo suyo al lado.
    fs::write(&ruta, b"corregido en Word").unwrap();
    fs::write(ruta.with_file_name("~$sayo.docx"), b"").unwrap();
    fs::write(ruta.with_file_name("~WRL0001.tmp"), b"").unwrap();
    let hay = &lista(&c.caja(ANA))["documento"];
    assert_eq!(hay.keys().collect::<Vec<_>>(), ["n1/Ensayo%20%C3%B1.docx"]);
    let vista = nota.ver(None);
    assert_eq!((vista.estado, vista.cuerpo.as_slice(), vista.total), (200, &b"corregido en Word"[..], 17));
    // Llega otro con el mismo id y otro nombre: manda el nuevo.
    sitio(&c, &format!("{ANA}/documento/n1/Final.pdf")).escribir(0, b"pdf", Some(2)).unwrap();
    sitio(&c, &format!("{ANA}/documento/n1/x")).quitar().unwrap();
    assert!(lista(&c.caja(ANA)).is_empty());
}

#[test]
fn un_adjunto_enlazado_se_lee_donde_la_persona_lo_tiene() {
    let c = Carpeta::nueva();
    let suyo = c.0.join("Tesis de Ana.txt");
    fs::write(&suyo, b"versi\xc3\xb3n 1").unwrap();
    let enlace = sitio(&c, &format!("{ANA}/adjunto/a1.enlace"));
    enlace.enlazar(&suyo).unwrap();
    assert_eq!(enlace.ver(None).cuerpo, "versión 1".as_bytes());
    fs::write(&suyo, "la versión dos, más larga").unwrap();
    let vista = enlace.ver(Some("bytes=3-9"));
    assert_eq!((vista.estado, vista.nombre.as_str(), vista.total), (206, "Tesis%20de%20Ana.txt", fs::metadata(&suyo).unwrap().len()));
    // Quitarlo de la tarea no toca el archivo de la persona.
    enlace.quitar().unwrap();
    assert!(suyo.exists() && enlace.ver(None).estado == 404);
    // Solo se enlaza lo que existe, y en un disco de este equipo.
    assert!(enlace.enlazar(&c.0.join("no está.txt")).is_err());
    #[cfg(windows)]
    for de_red in [r"\\equipo\carpeta\x.txt", "//equipo/carpeta/x.txt", r"\\?\C:\Windows\win.ini", r"\\.\C:\Windows\win.ini"] {
        assert_eq!(enlace.enlazar(Path::new(de_red)), Err(Falla::Lote), "{de_red}");
    }
}

#[test]
fn nadie_hace_un_enlace_desde_la_pagina() {
    let c = Carpeta::nueva();
    let p = Puente::con_llave(Almacen::abrir(&c.0), "k".into());
    let secreto = c.0.join("secreto.txt");
    fs::write(&secreto, "lo que nadie debe leer").unwrap();
    let ruta = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, secreto.to_string_lossy().as_bytes());
    let mide = secreto.to_string_lossy().len();
    let manda = |camino: &str| p.pedir("k", "archivo", &format!("{ANA}/{camino}\n0 {mide} 1\n{ruta}"));
    // Un enlace, no lo puede escribir.
    assert_eq!(manda("adjunto/a1.enlace"), "lote");
    // Y lo que se llame así, venga de otro equipo, de un respaldo o de un tipo inventado, es un archivo como los demás.
    for camino in ["documento/n1/apuntes.enlace", "adjunto/a2/apuntes.enlace", "imagen/courseImage_x.enlace", "cancion/c1.enlace"] {
        assert_eq!(manda(camino), "1", "{camino}");
        let vista = p.ver(&format!("k/{ANA}/{camino}"), None);
        assert_eq!(vista.cuerpo, secreto.to_string_lossy().as_bytes(), "{camino}");
    }
    // Uno de verdad al que le cambian el destino por una dirección de red no se sigue.
    let enlace = sitio(&c, &format!("{ANA}/adjunto/a3.enlace"));
    enlace.enlazar(&secreto).unwrap();
    assert_eq!(enlace.ver(None).estado, 200);
    #[cfg(windows)]
    {
        fs::write(c.caja(ANA).join("archivos/adjunto/a3.enlace"), r"\\equipo\x\y").unwrap();
        assert_eq!(enlace.ver(None).estado, 404);
    }
}

#[test]
fn nadie_se_sale_de_su_carpeta() {
    let c = Carpeta::nueva();
    for camino in [
        format!("{ANA}/cancion/../../otro.mp3"), format!("{ANA}/cancion/..%2F..%2Fx.mp3"), format!("{ANA}/documento/n1/..%2F..%2Ffoto"), format!("{ANA}/documento/n1/%2e%2e"),
        format!("{ANA}/documento/n1/C%3A%5Cx"), format!("{ANA}/cancion/con.mp3"), format!("{ANA}/cancion/com1.mp3"), format!("{ANA}/documento/n1/nul.txt"), format!("{ANA}/cancion/.oculto"),
        format!("{ANA}/cancion/x.mp3.parte"), format!("{ANA}/cancion/"), format!("{ANA}/cancion"), format!("{ANA}/Cancion/x.mp3"), format!("{ANA}/cancion/x/y.mp3"), format!("{ANA}/documento/n1/a/b"),
        "equipo/cancion/x.mp3".into(), "llaves/cancion/x.mp3".into(), "../cancion/x.mp3".into(), format!("{ANA}/documento/n1/x%00y"), format!("{ANA}/documento/n1/punto."), String::new(),
    ] {
        assert!(Sitio::de(&c.0, &camino).is_none(), "{camino}");
    }
}

#[test]
fn se_ve_entero_o_por_trozos() {
    let c = Carpeta::nueva();
    let a = sitio(&c, &format!("{ANA}/grabacion/g1.weba"));
    a.escribir(0, b"0123456789", Some(1)).unwrap();
    let trozo = |r: &str| {
        let v = a.ver(Some(r));
        (v.estado, String::from_utf8(v.cuerpo).unwrap(), v.rango.unwrap_or_default())
    };
    assert_eq!(trozo("bytes=0-3"), (206, "0123".into(), "bytes 0-3/10".into()));
    assert_eq!(trozo("bytes=4-"), (206, "456789".into(), "bytes 4-9/10".into()));
    assert_eq!(trozo("bytes=-2"), (206, "89".into(), "bytes 8-9/10".into()));
    assert_eq!(trozo("bytes=8-99"), (206, "89".into(), "bytes 8-9/10".into()));
    assert_eq!(trozo("bytes=10-").0, 416);
    assert_eq!((a.ver(None).tipo, a.ver(None).estado), ("audio/webm", 200));
    // Una página web guardada como documento no se enseña como página.
    let web = sitio(&c, &format!("{ANA}/documento/n1/trampa.html"));
    web.escribir(0, b"<script>1</script>", Some(1)).unwrap();
    assert_eq!(web.ver(None).tipo, "application/octet-stream");
    assert!(web.ver(None).cabeceras().iter().any(|(k, v)| *k == "content-security-policy" && v.starts_with("sandbox")));
}

#[test]
fn una_grabacion_cortada_sigue_ahi_y_lo_demas_a_medias_se_barre() {
    let c = Carpeta::nueva();
    sitio(&c, &format!("{ANA}/grabacion/g1.weba")).escribir(0, b"media clase", None).unwrap();
    sitio(&c, &format!("{ANA}/cancion/c1.mp3")).escribir(0, b"media", None).unwrap();
    sitio(&c, &format!("{ANA}/documento/n1/x.pdf")).escribir(0, b"medio", None).unwrap();
    let viejo = std::time::SystemTime::now() - Duration::from_secs(200_000);
    let raiz = c.caja(ANA).join("archivos");
    let envejecer = |r: &str| OpenOptions::new().write(true).open(raiz.join(r)).unwrap().set_modified(viejo).unwrap();
    barrer(&c.caja(ANA));
    assert_eq!(lista(&c.caja(ANA)).len(), 3); // recientes: alguien puede estar escribiéndolos
    ["grabacion/g1.weba.parte", "cancion/c1.mp3.parte", "documento/n1/x.pdf.parte"].iter().for_each(|r| envejecer(r));
    barrer(&c.caja(ANA));
    assert_eq!(lista(&c.caja(ANA)).keys().collect::<Vec<_>>(), ["grabacion"]);
    // Se da por terminada con lo que hay.
    sitio(&c, &format!("{ANA}/grabacion/g1.weba")).escribir(11, b"", Some(7)).unwrap();
    assert_eq!(dentro(&c, ANA, "grabacion/g1.weba"), b"media clase");
}

#[test]
fn lo_de_un_invitado_pasa_a_su_cuenta_y_eliminarla_se_lo_lleva() {
    let c = Carpeta::nueva();
    let p = Puente::con_llave(Almacen::abrir(&c.0), "k".into());
    let pon = |quien: &str, camino: &str, que: &str| {
        let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, que);
        assert_eq!(p.pedir("k", "archivo", &format!("{quien}/{camino}\n0 {} 1\n{b64}", que.len())), "1");
    };
    guarda(p.almacen(), json!({ LUIS: [[format!("t_{LUIS}"), "1"]], ANA: [[format!("t_{ANA}"), "1"]] })).unwrap();
    pon("123456789012", "cancion/c1.mp3", "una");
    pon("123456789012", "imagen/courseImage_x.jpg", "del invitado");
    pon(ANA, "imagen/courseImage_x.png", "de la cuenta");
    pon(LUIS, "cancion/suya.mp3", "de Luis");
    assert_eq!(p.pedir("k", "pasar-archivos", &format!("123456789012\n{ANA}\n")), "1");
    assert_eq!(p.pedir("k", "pasar-archivos", &format!("123456789012\n{ANA}\n")), "1"); // repetirlo no hace nada
    assert_eq!((dentro(&c, ANA, "cancion/c1.mp3"), dentro(&c, ANA, "imagen/courseImage_x.png")), (b"una".to_vec(), b"de la cuenta".to_vec()));
    assert_eq!(p.pedir("k", "pasar-archivos", &format!("{ANA}\nllaves")), "lote");
    assert_eq!((p.pedir("k", "lista", "llaves").as_str(), p.pedir("k", "lista", "123456789012").contains("courseImage_x.jpg")), ("lote", true));
    assert!(p.pedir("k", "lista", ANA).contains("\"c1.mp3\":[3,1]"));
    // La página los conoce desde el primer momento, y los pide con su llave.
    let pagina = p.pagina("<head></head>", true);
    assert!(pagina.contains("\"c1.mp3\":[3,1]"));
    assert_eq!(p.ver(&format!("k/{ANA}/cancion/c1.mp3"), None).cuerpo, b"una");
    assert_eq!(p.ver(&format!("otra/{ANA}/cancion/c1.mp3"), None).estado, 404);
    assert_eq!(p.pedir("k", "olvidar", ANA), "0");
    assert!(!c.caja(ANA).exists() && c.caja(LUIS).join("archivos/cancion/suya.mp3").exists());
}

#[test]
fn una_cancion_de_la_carpeta_de_antes_cambia_de_sitio() {
    let c = Carpeta::nueva();
    let raiz = c.0.join("datos");
    fs::create_dir_all(c.0.join("musica")).unwrap();
    fs::write(c.0.join("musica/c1.mp3"), b"audio").unwrap();
    fs::write(c.0.join("musica/c2.flac"), b"otro").unwrap();
    let p = Puente::con_llave(Almacen::abrir(&raiz), "k".into());
    // Una que no está no impide las demás; se dice, y repetirlo no estropea nada.
    assert_ne!(p.pedir("k", "adoptar-canciones", &format!("{ANA}\nno-esta.mp3\nc1.mp3\nc2.flac\n")), "1");
    assert_eq!(p.pedir("k", "adoptar-canciones", &format!("{ANA}\nc1.mp3\nc2.flac")), "1");
    assert!(!c.0.join("musica/c1.mp3").exists());
    assert_eq!(fs::read(raiz.join(ANA).join("archivos/cancion/c1.mp3")).unwrap(), b"audio");
    assert_eq!(fs::read(raiz.join(ANA).join("archivos/cancion/c2.flac")).unwrap(), b"otro");
    assert_eq!(p.pedir("k", "adoptar-canciones", &format!("{ANA}\n../../c1.mp3")), "lote");
}
