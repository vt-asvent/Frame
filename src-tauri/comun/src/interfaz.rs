//! La interfaz de Frame dentro del programa: un solo paquete en vez de un archivo comprimido por cada trozo.
//! Lo escribe scripts/paquete.ts al compilar, que explica su forma.
//!
//! Un bloque se abre cuando alguien pide algo suyo y se suelta a los pocos segundos de no usarse: al abrir Frame se
//! leen seguidos diez archivos del mismo, y después pasan horas sin pedir ninguno.

use std::borrow::Cow;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{App, Assets, Context, Runtime};

const SIN_USO: Duration = Duration::from_secs(4);

struct Abierto {
    bloque: usize,
    datos: Vec<u8>,
    uso: Instant,
}
static ABIERTO: Mutex<Option<Abierto>> = Mutex::new(None);
fn abierto() -> MutexGuard<'static, Option<Abierto>> {
    ABIERTO.lock().unwrap_or_else(|e| e.into_inner())
}

/// Dónde está un archivo: su bloque (o ninguno, si va tal cual), desde qué byte y cuántos.
type Sitio = (Option<usize>, usize, usize);

#[derive(Clone, Copy)]
pub struct Paquete {
    indice: &'static str,
    datos: &'static [u8],
}

impl Paquete {
    pub fn new(bytes: &'static [u8]) -> Self {
        let (largo, resto) = bytes.split_at(4);
        let (indice, datos) = resto.split_at(u32::from_le_bytes([largo[0], largo[1], largo[2], largo[3]]) as usize);
        Paquete { indice: std::str::from_utf8(indice).expect("el índice de la interfaz"), datos }
    }

    /// (comprimido, entero) de cada bloque.
    fn bloques(&self) -> impl Iterator<Item = (usize, usize)> {
        self.indice.lines().map_while(|linea| {
            let (comprimido, entero) = linea.strip_prefix("* ")?.split_once(' ')?;
            Some((comprimido.parse().ok()?, entero.parse().ok()?))
        })
    }

    pub fn nombres(&self) -> impl Iterator<Item = &'static str> {
        self.indice.lines().filter(|linea| !linea.starts_with('*')).filter_map(|linea| linea.splitn(4, ' ').nth(3))
    }

    fn sitio(&self, nombre: &str) -> Option<Sitio> {
        let linea = self.indice.lines().find(|linea| linea.strip_suffix(nombre).is_some_and(|antes| antes.ends_with(' ')) && !linea.starts_with('*'))?;
        let mut partes = linea.splitn(4, ' ');
        let bloque = partes.next()?.parse().ok();
        Some((bloque, partes.next()?.parse().ok()?, partes.next()?.parse().ok()?))
    }

    fn abrir(&self, bloque: usize) -> Option<Vec<u8>> {
        let (comprimido, entero) = self.bloques().nth(bloque)?;
        let desde: usize = self.bloques().take(bloque).map(|(comprimido, _)| comprimido).sum();
        let mut datos = Vec::with_capacity(entero);
        brotli_decompressor::BrotliDecompress(&mut &self.datos[desde..desde + comprimido], &mut datos).ok()?;
        (datos.len() == entero).then_some(datos)
    }

    /// Deja abierto el bloque del arranque, que es el primero: el motor web tarda en encenderse más de lo que esto dura.
    fn adelantar(&self) {
        let del_primero = self.indice.lines().find_map(|linea| linea.strip_prefix("0 ")?.splitn(3, ' ').nth(2));
        let _ = del_primero.and_then(|nombre| self.leer(nombre));
    }

    pub fn leer(&self, nombre: &str) -> Option<Cow<'static, [u8]>> {
        let (bloque, desde, bytes) = self.sitio(nombre)?;
        let Some(bloque) = bloque else {
            let sueltos: usize = self.bloques().map(|(comprimido, _)| comprimido).sum();
            return Some(Cow::Borrowed(&self.datos[sueltos + desde..sueltos + desde + bytes]));
        };
        let mut hay = abierto();
        if hay.as_ref().is_none_or(|a| a.bloque != bloque) {
            if hay.is_none() {
                let _ = std::thread::Builder::new().name("interfaz".into()).stack_size(64 * 1024).spawn(soltar);
            }
            *hay = Some(Abierto { bloque, datos: self.abrir(bloque)?, uso: Instant::now() });
        }
        let a = hay.as_mut()?;
        a.uso = Instant::now();
        Some(Cow::Owned(a.datos[desde..desde + bytes].to_vec()))
    }
}

/// Suelta el bloque abierto cuando nadie lo usa ya.
fn soltar() {
    loop {
        std::thread::sleep(SIN_USO);
        let mut hay = abierto();
        if hay.as_ref().is_none_or(|a| a.uso.elapsed() >= SIN_USO) {
            *hay = None;
            return;
        }
    }
}

struct Interfaz<R: Runtime> {
    paquete: Paquete,
    /// index.html, que prepara y guarda Tauri.
    html: Box<dyn Assets<R>>,
}

impl<R: Runtime> Assets<R> for Interfaz<R> {
    fn setup(&self, app: &App<R>) {
        self.html.setup(app);
    }

    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        match key.as_ref().trim_start_matches('/') {
            // El diccionario de Brotli, que este programa ya lleva para leer su interfaz: lo pide el lector de PDF
            // (scripts/poda-pdfjs.ts), que traía otra copia.
            "brotli.dic" => Some(Cow::Borrowed(&brotli_decompressor::dictionary::kBrotliDictionary)),
            nombre => self.paquete.leer(nombre).or_else(|| self.html.get(key)),
        }
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.html.iter()
    }

    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.html.csp_hashes(html_path)
    }
}

/// Pone el paquete en el sitio de los archivos sueltos de Tauri.
pub fn poner<R: Runtime>(context: &mut Context<R>, bytes: &'static [u8]) {
    struct Nada;
    impl<R: Runtime> Assets<R> for Nada {
        fn get(&self, _: &AssetKey) -> Option<Cow<'_, [u8]>> {
            None
        }
        fn iter(&self) -> Box<AssetsIter<'_>> {
            Box::new(std::iter::empty())
        }
        fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
            Box::new(std::iter::empty())
        }
    }
    let html = context.set_assets(Box::new(Nada));
    let paquete = Paquete::new(bytes);
    std::thread::spawn(move || paquete.adelantar());
    context.set_assets(Box::new(Interfaz { paquete, html }));
}
