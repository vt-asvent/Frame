//! Un paquete: lo que viaja por Drive. Una canción entera (su audio, su portada, su letra y su ficha) o unas cuantas cosas
//! pequeñas, una detrás de otra, con un índice delante. Así una canción llega entera o no llega, y mil portadas no son mil subidas.

use super::libro::Version;
use serde_json::{json, Value};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::PathBuf;

const MARCA: &[u8] = b"FRAME 1\n";
/// El índice de un paquete es de unos cientos de bytes: uno de megas no es un paquete.
const INDICE_MAX: u64 = 1 << 20;

pub enum Origen {
    Bytes(Vec<u8>),
    Archivo(PathBuf),
}

pub struct Pieza {
    pub clave: String,
    pub v: Version,
    /// Cómo se llama en el disco, sin su clase: `<id>.mp3`, `<id>/Ensayo.docx`.
    pub nombre: String,
    pub mide: u64,
    /// La fecha del archivo (ms).
    pub cambio: u64,
    /// De un documento, las versiones de las que viene esta (ver [`super::aqui::Mia`]).
    pub antes: Vec<String>,
    pub de: Origen,
}

/// El paquete entero, como si ya existiera: se lee desde donde haga falta sin escribirlo en ningún sitio.
pub struct Entero {
    indice: Vec<u8>,
    piezas: Vec<Pieza>,
    pub mide: u64,
}

impl Entero {
    pub fn nuevo(piezas: Vec<Pieza>) -> Self {
        let lista: Vec<Value> = piezas.iter().map(|p| json!([p.clave, p.v.texto(), p.nombre, p.mide, p.cambio, p.antes])).collect();
        let lista = Value::from(lista).to_string().into_bytes();
        let indice = [MARCA, &(lista.len() as u32).to_le_bytes(), &lista].concat();
        let mide = indice.len() as u64 + piezas.iter().map(|p| p.mide).sum::<u64>();
        Self { indice, piezas, mide }
    }

    /// Lo que va desde `desde` hasta el final.
    pub fn leer(&self, mut desde: u64) -> io::Result<Box<dyn Read + '_>> {
        let salta = (desde as usize).min(self.indice.len());
        let mut todo: Box<dyn Read> = Box::new(&self.indice[salta..]);
        desde -= salta as u64;
        for p in &self.piezas {
            let salta = desde.min(p.mide);
            desde -= salta;
            if salta == p.mide {
                continue;
            }
            // Ni un byte más de los que se dijeron, aunque el archivo haya crecido; con menos, quien lo manda se da cuenta.
            let trozo: Box<dyn Read> = match &p.de {
                Origen::Bytes(b) => Box::new(&b[salta as usize..]),
                Origen::Archivo(ruta) => {
                    let mut f = File::open(ruta)?;
                    f.seek(SeekFrom::Start(salta))?;
                    Box::new(f.take(p.mide - salta))
                }
            };
            todo = Box::new(todo.chain(trozo));
        }
        Ok(todo)
    }
}

/// Lo que hay dentro de un paquete que llegó, y en qué byte empieza cada cosa.
pub struct Dentro {
    pub clave: String,
    pub v: Version,
    pub nombre: String,
    pub cambio: u64,
    pub antes: Vec<String>,
    pub desde: u64,
    pub mide: u64,
}

/// Nada, si no es un paquete o no cuadra con lo que mide.
pub fn abrir(f: &mut File) -> io::Result<Option<Vec<Dentro>>> {
    let total = f.metadata()?.len();
    let mut cabeza = [0u8; MARCA.len() + 4];
    f.seek(SeekFrom::Start(0))?;
    if total < cabeza.len() as u64 {
        return Ok(None);
    }
    f.read_exact(&mut cabeza)?;
    let (marca, largo) = cabeza.split_at(MARCA.len());
    let largo = u64::from(u32::from_le_bytes(largo.try_into().expect("son cuatro")));
    if marca != MARCA || largo > INDICE_MAX || largo > total {
        return Ok(None);
    }
    let mut lista = vec![0u8; largo as usize];
    f.read_exact(&mut lista)?;
    let Ok(Value::Array(lista)) = serde_json::from_slice(&lista) else { return Ok(None) };
    let (mut desde, mut dentro) = (cabeza.len() as u64 + largo, Vec::new());
    for uno in &lista {
        let (Some(clave), Some(v), Some(nombre), Some(mide)) = (uno[0].as_str(), uno[1].as_str().and_then(Version::leer), uno[2].as_str(), uno[3].as_u64()) else { return Ok(None) };
        let antes = uno[5].as_array().into_iter().flatten().filter_map(|h| Some(h.as_str()?.to_string())).collect();
        dentro.push(Dentro { clave: clave.into(), v, nombre: nombre.into(), cambio: uno[4].as_u64().unwrap_or(0), antes, desde, mide });
        let Some(sigue) = desde.checked_add(mide).filter(|fin| *fin <= total) else { return Ok(None) };
        desde = sigue;
    }
    Ok((desde == total).then_some(dentro))
}
