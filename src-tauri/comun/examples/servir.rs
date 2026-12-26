//! La interfaz de Frame con el almacén de verdad, sin Frame: para probarla en un navegador.
//!
//!   cargo run --example servir -- <dist> <carpeta de datos> [puerto]      → escribe el puerto
//!
//! `?ventana=2` en la dirección hace de ventana auxiliar. Lo que guarda una llega a las demás por `/__otras`, como en Frame.
//! `/__falla?espacio` hace de disco lleno (`disco`, de disco que no deja escribir; vacío, de uno sano). `espacio:llaves`, solo
//! para esa caja. `mudo`: lo hace, pero la respuesta no llega.

use comun::almacen::{Almacen, Puente, RUTA, VER};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

type Lotes = Arc<(Mutex<Vec<(String, String)>>, Condvar)>;
/// Lo que contesta un disco averiado.
static FALLA: Mutex<String> = Mutex::new(String::new());

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (dist, datos) = (PathBuf::from(&args[1]), PathBuf::from(&args[2]));
    let puente = Arc::new(Puente::con_llave(Almacen::abrir(datos), "llave-de-pruebas".into()));
    let lotes: Lotes = Arc::default();
    let puerta = TcpListener::bind(("127.0.0.1", args.get(3).and_then(|p| p.parse().ok()).unwrap_or(0))).unwrap();
    println!("{}", puerta.local_addr().unwrap().port());
    for quien in puerta.incoming().flatten() {
        let (dist, puente, lotes) = (dist.clone(), puente.clone(), lotes.clone());
        std::thread::spawn(move || atender(quien, dist, &puente, &lotes));
    }
}

fn atender(mut quien: TcpStream, dist: PathBuf, puente: &Puente, lotes: &Lotes) -> Option<()> {
    let mut lector = BufReader::new(quien.try_clone().ok()?);
    loop {
        let mut primera = String::new();
        if lector.read_line(&mut primera).ok()? == 0 {
            return None;
        }
        let ruta = primera.split(' ').nth(1)?.to_string();
        let mut cabeceras = HashMap::new();
        loop {
            let mut l = String::new();
            lector.read_line(&mut l).ok()?;
            match l.trim_end().split_once(": ") {
                Some((k, v)) => cabeceras.insert(k.to_lowercase(), v.to_string()),
                None => break,
            };
        }
        let mut cuerpo = vec![0; cabeceras.get("content-length").and_then(|n| n.parse().ok()).unwrap_or(0)];
        lector.read_exact(&mut cuerpo).ok()?;
        let (camino, resto) = ruta.split_once('?').unwrap_or((&ruta, ""));
        let mut mas = String::from("Cache-Control: no-store\r\n");
        let (estado, tipo, bytes) = if let Some(camino) = camino.strip_prefix(RUTA).and_then(|r| r.strip_prefix(VER)) {
            let trozo = Puente::trozo_de(Some(resto)).or_else(|| cabeceras.get("range").cloned());
            let vista = puente.ver(camino, trozo.as_deref());
            mas = vista.cabeceras().iter().filter(|(k, _)| *k != "content-type").map(|(k, v)| format!("{k}: {v}\r\n")).collect();
            (vista.estado, vista.tipo, vista.cuerpo)
        } else if camino.strip_prefix(RUTA) == Some("trozo") {
            let falla = FALLA.lock().unwrap().clone();
            let (r, cabeza) = puente.trozo(cabeceras.get("x-frame-llave").map_or("", String::as_str), if matches!(falla.as_str(), "" | "mudo") { &cuerpo } else { &[] });
            if falla == "mudo" {
                return None;
            }
            if r == "1" {
                lotes.0.lock().unwrap().push(("\"archivo\"".into(), format!("{cabeza:?}")));
                lotes.1.notify_all();
            }
            (200, "text/plain", if falla.is_empty() { r } else { falla }.into_bytes())
        } else if let Some(orden) = camino.strip_prefix(RUTA) {
            let cuerpo = String::from_utf8(cuerpo).ok()?;
            let falla = FALLA.lock().unwrap().clone();
            let (falla, solo) = falla.split_once(':').unwrap_or((&falla, ""));
            let guarda = matches!(orden, "guardar" | "aligerar");
            let toca = !falla.is_empty() && (guarda || orden == "archivo") && (solo.is_empty() || cuerpo.starts_with(&format!("{{\"{solo}\"")));
            let r = if toca && falla != "mudo" { falla.to_string() } else { puente.pedir(cabeceras.get("x-frame-llave").map_or("", String::as_str), orden, &cuerpo) };
            if toca && falla == "mudo" {
                return None;
            }
            let aviso = match r.as_str() {
                n if guarda && n.parse::<u64>().is_ok() => Some((r.clone(), cuerpo)),
                "1" => Some((format!("{orden:?}"), format!("{:?}", cuerpo.splitn(3, '\n').take(2).collect::<Vec<_>>().join("\n")))),
                _ => None,
            };
            if let Some(aviso) = aviso {
                lotes.0.lock().unwrap().push(aviso);
                lotes.1.notify_all();
            }
            (200, "text/plain", r.into_bytes())
        } else if camino == "/__falla" {
            *FALLA.lock().unwrap() = resto.to_string();
            (200, "text/plain", Vec::new())
        } else if camino == "/__otras" {
            // Lo que ha guardado cualquiera desde el que se pide. Espera hasta 20 s a que haya algo.
            let desde: usize = resto.parse().unwrap_or(0);
            let (lista, señal) = &**lotes;
            let (lista, _) = señal.wait_timeout_while(lista.lock().unwrap(), Duration::from_secs(20), |l| l.len() <= desde).unwrap();
            let nuevos: Vec<String> = lista.iter().skip(desde).map(|(n, l)| format!("[{n},{l}]")).collect();
            (200, "application/json", format!("[{}]", nuevos.join(",")).into_bytes())
        } else {
            let archivo = dist.join(camino.trim_start_matches('/'));
            match std::fs::read(&archivo) {
                Ok(b) if camino != "/index.html" => (200, tipo_de(camino), b),
                _ => {
                    let html = std::fs::read_to_string(dist.join("index.html")).ok()?;
                    // La misma política de seguridad con que Tauri sirve la página (pruebas/navegador.mjs): lo que allí no pasa, aquí tampoco.
                    if let Ok(politica) = std::env::var("POLITICA") {
                        mas += &format!("Content-Security-Policy: {}\r\n", puente.permiso(&politica));
                    }
                    // Sin decir en qué está escrita: que el motor la lea bien es cosa de la página (pruebas/tildes.mjs). Y con `latin1`, una vez, la lee mal.
                    let mal = FALLA.lock().unwrap().as_str() == "latin1";
                    if mal {
                        FALLA.lock().unwrap().clear();
                    }
                    (200, if mal { "text/html; charset=windows-1252" } else { "text/html" }, puente.pagina(&html, !resto.contains("ventana=2")).into_bytes())
                }
            }
        };
        write!(quien, "HTTP/1.1 {estado} OK\r\nContent-Type: {tipo}\r\nContent-Length: {}\r\n{mas}\r\n", bytes.len()).ok()?;
        quien.write_all(&bytes).ok()?;
    }
}

fn tipo_de(camino: &str) -> &'static str {
    match camino.rsplit('.').next().unwrap_or("") {
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "json" => "application/json",
        "wasm" => "application/wasm",
        "html" => "text/html; charset=utf-8",
        "txt" => "text/plain",
        _ => "application/octet-stream",
    }
}
