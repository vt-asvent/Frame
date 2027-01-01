//! Hablar con el Google Drive de la persona. El permiso es `drive.file`: Frame solo ve lo que ella misma puso ahí.

use super::paquete::Entero;
use crate::red::{hablar, Envio, Pedido};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Por qué no salió. Lo que es de la conexión corta la vuelta; lo demás es de un solo archivo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mal {
    /// La persona retiró el permiso (o nunca dejó marcada la casilla de Drive): hay que volver a pedírselo.
    Permiso,
    Red,
    /// Google pide ir más despacio, o no contesta bien.
    Despacio,
    /// No cabe más en su Drive.
    Lleno,
    /// Ya no está en Drive.
    NoEsta,
    /// Llegó distinto de como salió, o no es lo que decía ser.
    Roto,
    /// No cabe más en este equipo.
    SinSitio,
    /// El disco, o el archivo cambió mientras se leía.
    Disco,
    /// Se pidió parar.
    Parar,
    Otro(String),
}

impl Mal {
    /// ¿De qué sirve seguir con lo demás?
    pub fn corta(&self) -> bool {
        matches!(self, Self::Permiso | Self::Red | Self::Despacio | Self::Parar)
    }
}

impl From<std::io::Error> for Mal {
    fn from(e: std::io::Error) -> Self {
        match e.kind() {
            std::io::ErrorKind::StorageFull | std::io::ErrorKind::QuotaExceeded => Self::SinSitio,
            _ => Self::Disco,
        }
    }
}

/// Algo de Drive.
#[derive(Debug, Clone, Default)]
pub struct Archivo {
    pub id: String,
    pub nombre: String,
    pub carpeta: bool,
    pub padre: String,
    pub mide: u64,
    /// Su huella SHA-256, que calcula Drive (vacía si no la dice).
    pub huella: String,
    /// Lo que Frame le apuntó al ponerlo. Solo lo ve ella.
    pub marcas: BTreeMap<String, String>,
    /// Cuándo se puso y cuándo cambió, con la hora de Google (ms).
    pub creado: u64,
    pub cambiado: u64,
}

pub struct Nuevo<'a> {
    pub nombre: &'a str,
    /// La carpeta en la que va. Ninguna: en la raíz de su Drive.
    pub padre: &'a str,
    pub marcas: &'a BTreeMap<String, String>,
}

/// Lo que va recibiendo una descarga. Si dice que no, se deja.
pub type Saco<'a> = dyn FnMut(&[u8]) -> Result<(), Mal> + 'a;

pub trait Drive: Sync {
    /// Todo lo que Frame tiene ahí (menos la papelera), y qué hora es para Google.
    fn lista(&self) -> Result<(Vec<Archivo>, u64), Mal>;
    /// Una carpeta, o un archivo todavía vacío.
    fn crear(&self, nuevo: &Nuevo, carpeta: bool) -> Result<Archivo, Mal>;
    /// Uno pequeño, entero.
    fn leer(&self, id: &str) -> Result<Vec<u8>, Mal>;
    /// Uno grande, desde un byte hasta el final.
    fn bajar(&self, id: &str, desde: u64, saco: &mut Saco) -> Result<(), Mal>;
    /// Pone uno nuevo. `avanza`: cada trozo que sale (para contarlo, o para parar).
    fn subir(&self, nuevo: &Nuevo, entero: &Entero, avanza: &mut Saco) -> Result<Archivo, Mal>;
    /// Cambia lo que hay en uno. Devuelve cuándo quedó.
    fn cambiar(&self, id: &str, cuerpo: &[u8]) -> Result<u64, Mal>;
    /// Lo quita. `papelera`: la persona lo puede recuperar durante un mes.
    fn quitar(&self, id: &str, papelera: bool) -> Result<(), Mal>;
    /// Cuánto cabe todavía. Nada: no tiene límite.
    fn cabe(&self) -> Result<Option<u64>, Mal>;
}

// ------------------------------------------------------------
// Horas
// ------------------------------------------------------------

/// «2026-12-31T11:25:23.224Z» en milisegundos desde 1970. Solo la hora de Greenwich, que es la que dice Google.
pub fn instante(t: &str) -> Option<u64> {
    let n = |r: std::ops::Range<usize>| t.get(r)?.parse::<i64>().ok();
    let (a, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (a, mes) = (a - i64::from(m <= 2), (m + 9) % 12);
    let siglo = a.div_euclid(400);
    let (del_siglo, del_año) = (a - siglo * 400, (153 * mes + 2) / 5 + d - 1);
    let dias = siglo * 146_097 + del_siglo * 365 + del_siglo / 4 - del_siglo / 100 + del_año - 719_468;
    let segundos = dias * 86_400 + n(11..13)? * 3600 + n(14..16)? * 60 + n(17..19)?;
    u64::try_from(segundos * 1000 + n(20..23).unwrap_or(0)).ok()
}

/// La cabecera `Date`: «Thu, 31 Dec 2026 11:25:23 GMT».
fn hora(t: &str) -> Option<u64> {
    let mes = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].iter().position(|m| t.get(8..11) == Some(m))? + 1;
    instante(&format!("{}-{mes:02}-{}T{}", t.get(12..16)?, t.get(5..7)?, t.get(17..25)?))
}

/// Para meter un texto en una dirección.
fn en_url(texto: &str) -> String {
    texto.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

// ------------------------------------------------------------
// El de verdad
// ------------------------------------------------------------

/// Con qué se entra: la llave que dio Google al aceptar la persona, y quién la pide.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Llave {
    pub correo: String,
    pub renueva: String,
    pub cliente: String,
    /// En una app instalada Google no lo considera secreto.
    pub secreto: String,
}

impl Llave {
    pub fn leer(texto: &str) -> Option<Self> {
        let v: Value = serde_json::from_str(texto).ok()?;
        let de = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        let yo = Self { correo: de("correo"), renueva: de("renueva"), cliente: de("cliente"), secreto: de("secreto") };
        (!yo.renueva.is_empty() && !yo.cliente.is_empty()).then_some(yo)
    }

    pub fn texto(&self) -> String {
        json!({ "correo": self.correo, "renueva": self.renueva, "cliente": self.cliente, "secreto": self.secreto }).to_string()
    }
}

pub struct Google {
    llave: Llave,
    /// La de entrar, que dura una hora, y hasta cuándo vale.
    acceso: Mutex<Option<(String, Instant)>>,
    api: String,
    puerta: String,
}

const SITIOS: [&str; 2] = ["www.googleapis.com", "oauth2.googleapis.com"];
const CAMPOS: &str = "id,name,mimeType,parents,size,sha256Checksum,appProperties,createdTime,modifiedTime";
const CARPETA: &str = "application/vnd.google-apps.folder";
/// Lo que se espera a una respuesta corta, y a un archivo de los grandes (con una red de pueblo).
const CORTA: Duration = Duration::from_secs(40);
const LARGA: Duration = Duration::from_secs(2 * 3600);
/// Google recuerda por dónde iba una subida: con una red que se corta, cada intento sigue donde quedó el anterior.
const INTENTOS: u32 = 6;

impl Google {
    pub fn nuevo(llave: Llave) -> Self {
        Self::en(llave, "https://www.googleapis.com", "https://oauth2.googleapis.com/token")
    }

    fn en(llave: Llave, api: &str, puerta: &str) -> Self {
        Self { llave, acceso: Mutex::default(), api: api.into(), puerta: puerta.into() }
    }

    /// Frame deja de tener permiso en ese Drive, también en los demás equipos.
    pub fn retirar(&self) {
        let _ = self.una("POST", &self.puerta.replace("/token", "/revoke"), &[("Content-Type", "application/x-www-form-urlencoded")], format!("token={}", en_url(&self.llave.renueva)).as_bytes(), &[]);
    }

    fn acceso(&self) -> Result<String, Mal> {
        let mut acceso = self.acceso.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((token, hasta)) = acceso.as_ref().filter(|(_, hasta)| Instant::now() < *hasta) {
            let _ = hasta;
            return Ok(token.clone());
        }
        let campos = [("client_id", &self.llave.cliente), ("client_secret", &self.llave.secreto), ("refresh_token", &self.llave.renueva)];
        let cuerpo = campos.iter().map(|(k, v)| format!("{k}={}&", en_url(v))).collect::<String>() + "grant_type=refresh_token";
        let (estado, _, dice) = self.una("POST", &self.puerta, &[("Content-Type", "application/x-www-form-urlencoded")], cuerpo.as_bytes(), &[])?;
        let dice: Value = serde_json::from_slice(&dice).unwrap_or_default();
        match dice["access_token"].as_str() {
            Some(token) => {
                let dura = dice["expires_in"].as_u64().unwrap_or(3600).saturating_sub(120);
                *acceso = Some((token.into(), Instant::now() + Duration::from_secs(dura)));
                Ok(token.into())
            }
            // La persona retiró el permiso, o Google lo caducó: repetir no lo arregla.
            None if matches!(dice["error"].as_str(), Some("invalid_grant" | "unauthorized_client" | "invalid_client")) => Err(Mal::Permiso),
            None if estado == 200 => Err(Mal::Red),
            None => Err(Mal::Despacio),
        }
    }

    /// Una petición corta, tal cual: su estado, las cabeceras pedidas y lo que dice.
    fn una(&self, verbo: &str, url: &str, cabeceras: &[(&str, &str)], cuerpo: &[u8], pide: &[&str]) -> Result<(u16, Vec<String>, Vec<u8>), Mal> {
        let pedido = Pedido { url, sitios: &SITIOS, cabeceras, cuerpo: None, tope: 64 << 20, plazo: CORTA };
        let (mut lee, mut dice) = (cuerpo, Vec::new());
        let envio = Envio { verbo, cuerpo: &mut lee, mide: cuerpo.len() as u64 };
        let (estado, pedidas) = hablar(&pedido, envio, pide, &mut |_, trozo, _| Ok(dice.extend_from_slice(trozo))).map_err(|_| Mal::Red)?;
        Ok((estado, pedidas, dice))
    }

    /// Con el permiso puesto. Si Google no acepta el de ahora, pide otro y lo repite una vez.
    fn pedir(&self, verbo: &str, url: &str, mas: &[(&str, &str)], cuerpo: &[u8], pide: &[&str]) -> Result<(u16, Vec<String>, Vec<u8>), Mal> {
        for otra_vez in [false, true] {
            let acceso = format!("Bearer {}", self.acceso()?);
            let mut cabeceras = vec![("Authorization", acceso.as_str())];
            cabeceras.extend_from_slice(mas);
            let (estado, pedidas, dice) = self.una(verbo, url, &cabeceras, cuerpo, pide)?;
            if estado == 401 && !otra_vez {
                *self.acceso.lock().unwrap_or_else(|e| e.into_inner()) = None;
                continue;
            }
            return if (200..400).contains(&estado) { Ok((estado, pedidas, dice)) } else { Err(que_paso(estado, &dice)) };
        }
        unreachable!("la segunda vez siempre contesta")
    }

    fn json(&self, verbo: &str, url: &str, mas: &[(&str, &str)], cuerpo: &[u8]) -> Result<Value, Mal> {
        // Una respuesta que se cortó a medias es la red.
        serde_json::from_slice(&self.pedir(verbo, url, mas, cuerpo, &[])?.2).map_err(|_| Mal::Red)
    }
}

/// Lo que quiso decir Google con un error.
fn que_paso(estado: u16, dice: &[u8]) -> Mal {
    let dice: Value = serde_json::from_slice(dice).unwrap_or_default();
    let mensaje = dice["error"]["message"].as_str().unwrap_or_default();
    let es = |razones: &[&str]| dice["error"]["errors"].as_array().into_iter().flatten().any(|e| e["reason"].as_str().is_some_and(|r| razones.contains(&r)));
    if estado == 401 || es(&["insufficientPermissions"]) || mensaje.contains("insufficient authentication scopes") {
        Mal::Permiso
    } else if es(&["storageQuotaExceeded"]) {
        Mal::Lleno
    } else if estado == 404 || estado == 410 || es(&["appNotAuthorizedToFile", "insufficientFilePermissions"]) {
        Mal::NoEsta
    } else if estado == 429 || estado >= 500 || es(&["rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded"]) {
        Mal::Despacio
    } else {
        Mal::Otro(format!("{estado} {}", mensaje.chars().take(120).collect::<String>()))
    }
}

fn archivo(v: &Value) -> Option<Archivo> {
    let de = |k: &str| v[k].as_str().unwrap_or_default();
    Some(Archivo {
        id: v["id"].as_str()?.into(),
        nombre: de("name").into(),
        carpeta: de("mimeType") == CARPETA,
        padre: v["parents"][0].as_str().unwrap_or_default().into(),
        mide: de("size").parse().unwrap_or(0),
        huella: de("sha256Checksum").to_ascii_lowercase(),
        marcas: v["appProperties"].as_object().into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect(),
        creado: instante(de("createdTime")).unwrap_or(0),
        cambiado: instante(de("modifiedTime")).unwrap_or(0),
    })
}

/// Lo que se dice de algo al ponerlo.
fn ficha(nuevo: &Nuevo, tipo: &str) -> String {
    let mut v = json!({ "name": nuevo.nombre, "mimeType": tipo, "appProperties": nuevo.marcas });
    if !nuevo.padre.is_empty() {
        v["parents"] = json!([nuevo.padre]);
    }
    v.to_string()
}

/// «bytes=0-1048575»: por dónde va una subida.
fn recibido(rango: &str) -> u64 {
    rango.rsplit('-').next().and_then(|n| n.trim().parse::<u64>().ok()).map_or(0, |n| n + 1)
}

/// Cuenta lo que sale, y sabe parar.
struct Contado<'a, 'b> {
    de: Box<dyn Read + 'a>,
    avanza: &'a mut Saco<'b>,
    mal: &'a mut Option<Mal>,
}

impl Read for Contado<'_, '_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.de.read(buf).inspect_err(|_| *self.mal = Some(Mal::Disco))?;
        if n == 0 && !buf.is_empty() {
            *self.mal = Some(Mal::Disco); // se acabó antes de tiempo: cambió mientras se leía
        }
        (self.avanza)(&buf[..n]).map_err(|no| {
            *self.mal = Some(no);
            std::io::Error::other("parar")
        })?;
        Ok(n)
    }
}

impl Drive for Google {
    fn lista(&self) -> Result<(Vec<Archivo>, u64), Mal> {
        let (mut todo, mut sigue, mut ahora) = (Vec::new(), String::new(), 0);
        loop {
            let url = format!("{}/drive/v3/files?q=trashed%3Dfalse&spaces=drive&pageSize=1000&fields=nextPageToken,files({CAMPOS}){sigue}", self.api);
            let (_, pedidas, dice) = self.pedir("GET", &url, &[], b"", &["Date"])?;
            let dice: Value = serde_json::from_slice(&dice).map_err(|_| Mal::Red)?;
            todo.extend(dice["files"].as_array().ok_or(Mal::Red)?.iter().filter_map(archivo));
            ahora = ahora.max(hora(&pedidas[0]).ok_or(Mal::Red)?);
            match dice["nextPageToken"].as_str() {
                Some(t) => sigue = format!("&pageToken={}", en_url(t)),
                None => return Ok((todo, ahora)),
            }
        }
    }

    fn crear(&self, nuevo: &Nuevo, carpeta: bool) -> Result<Archivo, Mal> {
        let cuerpo = ficha(nuevo, if carpeta { CARPETA } else { "application/json" });
        archivo(&self.json("POST", &format!("{}/drive/v3/files?fields={CAMPOS}", self.api), &[("Content-Type", "application/json")], cuerpo.as_bytes())?).ok_or(Mal::Red)
    }

    fn leer(&self, id: &str) -> Result<Vec<u8>, Mal> {
        self.pedir("GET", &format!("{}/drive/v3/files/{}?alt=media", self.api, en_url(id)), &[], b"", &[]).map(|r| r.2)
    }

    fn bajar(&self, id: &str, desde: u64, saco: &mut Saco) -> Result<(), Mal> {
        let url = format!("{}/drive/v3/files/{}?alt=media", self.api, en_url(id));
        for otra_vez in [false, true] {
            let (acceso, rango) = (format!("Bearer {}", self.acceso()?), format!("bytes={desde}-"));
            let cabeceras = [("Authorization", acceso.as_str()), ("Range", rango.as_str())];
            let pedido = Pedido { url: &url, sitios: &SITIOS, cabeceras: &cabeceras[..if desde > 0 { 2 } else { 1 }], cuerpo: None, tope: u64::MAX, plazo: LARGA };
            let (mut no, mut queja) = (None, Vec::new());
            // Un servidor que no entiende de trozos lo manda desde el principio: lo que ya se tenía se salta.
            let mut salta = desde;
            let r = hablar(&pedido, Envio { verbo: "GET", cuerpo: &mut std::io::empty(), mide: 0 }, &[], &mut |estado, mut trozo, _| {
                if estado >= 400 {
                    queja.extend_from_slice(trozo);
                    return Ok(());
                }
                if estado == 200 && salta > 0 {
                    let de_mas = salta.min(trozo.len() as u64);
                    salta -= de_mas;
                    trozo = &trozo[de_mas as usize..];
                }
                saco(trozo).map_err(|e| { no = Some(e); String::new() })
            });
            return match (r, no) {
                (_, Some(no)) => Err(no),
                (Err(_), _) => Err(Mal::Red),
                (Ok((401, _)), _) if !otra_vez => {
                    *self.acceso.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    continue;
                }
                (Ok((estado, _)), _) if estado >= 400 => Err(que_paso(estado, &queja)),
                _ => Ok(()),
            };
        }
        unreachable!("la segunda vez siempre contesta")
    }

    fn subir(&self, nuevo: &Nuevo, entero: &Entero, avanza: &mut Saco) -> Result<Archivo, Mal> {
        let cuerpo = ficha(nuevo, "application/octet-stream");
        let mide = entero.mide.to_string();
        let empieza = format!("{}/upload/drive/v3/files?uploadType=resumable&fields={CAMPOS}", self.api);
        let (_, a, _) = self.pedir("POST", &empieza, &[("Content-Type", "application/json; charset=UTF-8"), ("X-Upload-Content-Length", &mide)], cuerpo.as_bytes(), &["Location"])?;
        let (a, mut desde, mut ultimo) = (&a[0], 0, Mal::Red);
        for intento in 0..INTENTOS {
            if intento > 0 {
                avanza(&[])?;
                std::thread::sleep(Duration::from_secs(if cfg!(test) { 0 } else { 1 << intento }));
                // ¿Por dónde iba? Puede que llegara entero y se perdiera la respuesta.
                match self.una("PUT", a, &[("Content-Range", &format!("bytes */{}", entero.mide))], b"", &["Range"]) {
                    Ok((308, va, _)) => desde = recibido(&va[0]).min(entero.mide),
                    Ok((200 | 201, _, dice)) => return serde_json::from_slice(&dice).ok().and_then(|v| archivo(&v)).ok_or(Mal::Red),
                    Ok((estado, _, dice)) => match que_paso(estado, &dice) { Mal::Despacio => continue, no => return Err(no) },
                    Err(_) => continue,
                }
            }
            let rango = format!("bytes {desde}-{}/{}", entero.mide.saturating_sub(1), entero.mide);
            let cabeceras = [("Content-Range", rango.as_str())];
            let pedido = Pedido { url: a, sitios: &SITIOS, cabeceras: &cabeceras, cuerpo: None, tope: 1 << 20, plazo: LARGA };
            let (mut no, mut dice) = (None, Vec::new());
            let mut cuerpo = Contado { de: entero.leer(desde)?, avanza: &mut *avanza, mal: &mut no };
            let r = hablar(&pedido, Envio { verbo: "PUT", cuerpo: &mut cuerpo, mide: entero.mide - desde }, &["Range"], &mut |_, trozo, _| Ok(dice.extend_from_slice(trozo)));
            drop(cuerpo);
            match (r, no) {
                (_, Some(no)) => return Err(no),
                (Ok((200 | 201, _)), _) => return serde_json::from_slice(&dice).ok().and_then(|v| archivo(&v)).ok_or(Mal::Red),
                (Ok((308, _)), _) | (Err(_), _) => ultimo = Mal::Red,
                (Ok((estado, _)), _) => match que_paso(estado, &dice) { Mal::Despacio => ultimo = Mal::Despacio, no => return Err(no) },
            }
        }
        Err(ultimo)
    }

    fn cambiar(&self, id: &str, cuerpo: &[u8]) -> Result<u64, Mal> {
        let url = format!("{}/upload/drive/v3/files/{}?uploadType=media&fields={CAMPOS}", self.api, en_url(id));
        let v = self.json("POST", &url, &[("X-HTTP-Method-Override", "PATCH"), ("Content-Type", "application/json")], cuerpo)?;
        archivo(&v).map(|a| a.cambiado).ok_or(Mal::Red)
    }

    fn quitar(&self, id: &str, papelera: bool) -> Result<(), Mal> {
        let url = format!("{}/drive/v3/files/{}", self.api, en_url(id));
        let hecho = if papelera {
            self.pedir("POST", &format!("{url}?fields=id"), &[("X-HTTP-Method-Override", "PATCH"), ("Content-Type", "application/json")], br#"{"trashed":true}"#, &[])
        } else {
            self.pedir("DELETE", &url, &[], b"", &[])
        };
        match hecho {
            Ok(_) | Err(Mal::NoEsta) => Ok(()),
            Err(no) => Err(no),
        }
    }

    fn cabe(&self) -> Result<Option<u64>, Mal> {
        let v = self.json("GET", &format!("{}/drive/v3/about?fields=storageQuota(limit,usage)", self.api), &[], b"")?;
        let n = |k: &str| v["storageQuota"][k].as_str().and_then(|n| n.parse::<u64>().ok());
        Ok(n("limit").map(|limite| limite.saturating_sub(n("usage").unwrap_or(0))))
    }
}

#[cfg(test)]
mod pruebas {
    use super::*;
    use crate::reparto::libro::Version;
    use crate::reparto::paquete::{Origen, Pieza};
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::Arc;

    #[test]
    fn las_horas_de_google() {
        assert_eq!(instante("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(instante("2026-12-31T11:25:23.224Z"), Some(1_798_716_323_224));
        assert_eq!(instante("2028-02-29T23:59:59Z"), Some(1_835_481_599_000));
        assert_eq!(hora("Thu, 31 Dec 2026 11:25:23 GMT"), Some(1_798_716_323_000));
        assert!(instante("mañana").is_none() && hora("").is_none());
    }

    /// Lo que pidió alguien: el verbo y la dirección, sus cabeceras en minúsculas y su cuerpo.
    struct Pide {
        que: String,
        cabeceras: BTreeMap<String, String>,
        cuerpo: Vec<u8>,
    }

    fn atender(mut de: TcpStream, responde: &dyn Fn(&Pide) -> Option<(u16, String, Vec<u8>)>, corta: &dyn Fn(&str) -> Option<usize>) {
        let mut lee = BufReader::new(de.try_clone().unwrap());
        let mut que = String::new();
        if lee.read_line(&mut que).is_err() || que.is_empty() {
            return;
        }
        let mut cabeceras = BTreeMap::new();
        loop {
            let mut linea = String::new();
            if lee.read_line(&mut linea).is_err() || linea.trim().is_empty() {
                break;
            }
            let (k, v) = linea.trim().split_once(':').unwrap();
            cabeceras.insert(k.to_ascii_lowercase(), v.trim().to_string());
        }
        let mide: usize = cabeceras.get("content-length").and_then(|n| n.parse().ok()).unwrap_or(0);
        let que = que.trim().trim_end_matches(" HTTP/1.1").to_string();
        // Una red que se corta a mitad de una subida: se queda lo que llegó.
        let hasta = corta(&que).unwrap_or(mide).min(mide);
        let mut cuerpo = vec![0; hasta];
        lee.read_exact(&mut cuerpo).unwrap();
        let Some((estado, mas, dice)) = responde(&Pide { que, cabeceras, cuerpo }) else { return };
        let _ = write!(de, "HTTP/1.1 {estado} X\r\nDate: Thu, 31 Dec 2026 11:25:23 GMT\r\n{mas}Content-Length: {}\r\nConnection: close\r\n\r\n", dice.len());
        let _ = de.write_all(&dice);
    }

    /// La subida se corta dos veces a medias y una vez se pierde la respuesta, y aun así llega entera y una sola vez; la bajada sigue
    /// donde quedó; y cada error de Google se entiende. Con la red de verdad (WinHTTP) contra un servidor de este equipo.
    #[test]
    #[cfg(windows)]
    fn sube_y_baja_con_una_red_que_se_corta() {
        #[derive(Default)]
        struct Mesa { llego: Vec<u8>, cortes: u32, entero: bool, permisos: u32, visto: Vec<String> }
        let mesa = Arc::new(Mutex::new(Mesa::default()));
        let puerto = TcpListener::bind("127.0.0.1:0").unwrap();
        let api = format!("http://{}", puerto.local_addr().unwrap());
        let (suya, sitio) = (mesa.clone(), api.clone());
        std::thread::spawn(move || for de in puerto.incoming().flatten() {
            let (mesa, api) = (suya.clone(), sitio.clone());
            std::thread::spawn(move || {
                const MIDE: usize = 3 << 20;
                let ficha = |n: usize| format!(r#"{{"id":"a1","name":"x","size":"{n}","sha256Checksum":"AB","createdTime":"2026-12-31T11:25:23.224Z","modifiedTime":"2026-12-31T11:25:24.000Z","appProperties":{{"de":"yo"}}}}"#).into_bytes();
                let corta = |que: &str| (que.starts_with("PUT") && mesa.lock().unwrap().cortes < 2).then_some(1 << 20);
                atender(de, &|p| {
                    let mut m = mesa.lock().unwrap();
                    m.visto.push(p.que.clone());
                    if p.que.contains("/token") {
                        m.permisos += 1;
                        assert!(String::from_utf8_lossy(&p.cuerpo).contains("refresh_token=r%2F1&grant_type=refresh_token"));
                        return Some((200, String::new(), format!(r#"{{"access_token":"t{}","expires_in":3600}}"#, m.permisos).into_bytes()));
                    }
                    if !p.que.starts_with("PUT") && p.cabeceras.get("authorization").map(String::as_str) != Some("Bearer t2") {
                        return Some((401, String::new(), b"{}".to_vec())); // el primero ya no vale
                    }
                    Some(match p.que.as_str() {
                        q if q.starts_with("POST /upload/drive/v3/files?") => (200, format!("Location: {api}/sesion\r\n"), vec![]),
                        "PUT /sesion" if p.cabeceras.get("content-range").is_some_and(|r| r.starts_with("bytes */")) => {
                            if m.entero { (200, String::new(), ficha(m.llego.len())) } else { (308, format!("Range: bytes=0-{}\r\n", m.llego.len() - 1), vec![]) }
                        }
                        "PUT /sesion" => {
                            let desde: usize = p.cabeceras["content-range"].trim_start_matches("bytes ").split('-').next().unwrap().parse().unwrap();
                            assert_eq!(desde, m.llego.len(), "sigue donde quedó");
                            m.llego.extend_from_slice(&p.cuerpo);
                            m.entero = m.llego.len() > MIDE;
                            m.cortes += 1;
                            return None; // dos cortes a medias y, a la tercera, llega entera pero la respuesta se pierde
                        }
                        q if q.starts_with("GET /drive/v3/files/a1") => match p.cabeceras.get("range") {
                            Some(r) => (206, String::new(), m.llego[r.trim_start_matches("bytes=").trim_end_matches('-').parse::<usize>().unwrap()..].to_vec()),
                            None => (200, String::new(), m.llego.clone()),
                        },
                        q if q.starts_with("GET /drive/v3/files/lleno") => (403, String::new(), br#"{"error":{"errors":[{"reason":"storageQuotaExceeded"}]}}"#.to_vec()),
                        q if q.starts_with("GET /drive/v3/files/prisa") => (403, String::new(), br#"{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}"#.to_vec()),
                        q if q.starts_with("GET /drive/v3/files/casilla") => (403, String::new(), br#"{"error":{"message":"Request had insufficient authentication scopes.","errors":[{"reason":"insufficientPermissions"}]}}"#.to_vec()),
                        q if q.starts_with("GET /drive/v3/files?") => (200, String::new(), if q.contains("pageToken=a%2Bb") { [br#"{"files":["#.as_slice(), &ficha(7), b"]}"].concat() } else { [br#"{"nextPageToken":"a+b","files":["#.as_slice(), &ficha(5), b"]}"].concat() }),
                        q if q.starts_with("GET /drive/v3/about") => (200, String::new(), br#"{"storageQuota":{"limit":"1000","usage":"400"}}"#.to_vec()),
                        q if q.starts_with("DELETE") => (204, String::new(), vec![]),
                        q if q.starts_with("POST /drive/v3/files/a1") => { assert_eq!((p.cabeceras["x-http-method-override"].as_str(), p.cuerpo.as_slice()), ("PATCH", br#"{"trashed":true}"#.as_slice())); (200, String::new(), b"{}".to_vec()) }
                        q if q.starts_with("POST /upload/drive/v3/files/a1") => { assert_eq!(p.cuerpo, b"libro"); (200, String::new(), ficha(5)) }
                        _ => (404, String::new(), b"{}".to_vec()),
                    })
                }, &corta);
            });
        });
        let google = Google::en(Llave { correo: "a@b.c".into(), renueva: "r/1".into(), cliente: "c".into(), secreto: "s".into() }, &api, &format!("{api}/token"));

        let audio: Vec<u8> = (0..3u32 << 20).map(|n| (n.wrapping_mul(2_654_435_761) >> 24) as u8).collect();
        let entero = Entero::nuevo(vec![Pieza { clave: "cancion/1".into(), v: Version::default(), nombre: "1.mp3".into(), mide: audio.len() as u64, cambio: 0, antes: vec![], de: Origen::Bytes(audio.clone()) }]);
        let marcas = BTreeMap::from([("de".to_string(), "yo".to_string())]);
        let mut salieron = 0;
        let a = google.subir(&Nuevo { nombre: "x", padre: "p", marcas: &marcas }, &entero, &mut |t| { salieron += t.len() as u64; Ok(()) }).unwrap();
        let mut debia = Vec::new();
        entero.leer(0).unwrap().read_to_end(&mut debia).unwrap();
        assert!(mesa.lock().unwrap().llego == debia && a.id == "a1" && a.marcas["de"] == "yo" && a.huella == "ab" && salieron >= entero.mide);

        let mut baja = Vec::new();
        google.bajar("a1", 0, &mut |t| if baja.len() > 1 << 20 { Err(Mal::Parar) } else { Ok(baja.extend_from_slice(t)) }).unwrap_err();
        let van = baja.len() as u64;
        google.bajar("a1", van, &mut |t| Ok(baja.extend_from_slice(t))).unwrap();
        assert!(baja == debia && van > 0);

        let (lista, ahora) = google.lista().unwrap();
        assert!(lista.iter().map(|a| a.mide).eq([5, 7]) && ahora == 1_798_716_323_000 && lista[0].cambiado == 1_798_716_324_000);
        assert_eq!(google.cabe(), Ok(Some(600)));
        assert!(google.quitar("a1", false).is_ok() && google.quitar("a1", true).is_ok() && google.quitar("no-esta", true).is_ok());
        assert_eq!(google.cambiar("a1", b"libro"), Ok(1_798_716_324_000));
        for (id, mal) in [("lleno", Mal::Lleno), ("prisa", Mal::Despacio), ("casilla", Mal::Permiso), ("nada", Mal::NoEsta)] {
            assert_eq!(google.leer(id), Err(mal), "{id}");
        }
        // Parar a media subida no es un fallo de la red: no se insiste.
        *mesa.lock().unwrap() = Mesa { cortes: 9, permisos: 2, ..Mesa::default() };
        assert_eq!(google.subir(&Nuevo { nombre: "x", padre: "p", marcas: &marcas }, &entero, &mut |_| Err(Mal::Parar)).unwrap_err(), Mal::Parar);
        assert_eq!(Google::en(Llave::default(), "http://127.0.0.1:1", "http://127.0.0.1:1/token").lista().unwrap_err(), Mal::Red);
    }
}
