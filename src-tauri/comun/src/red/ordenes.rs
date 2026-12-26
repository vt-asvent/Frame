//! Lo que la página pide por aquí porque el otro sitio no la deja a ella (CORS).

use super::{pedir, Pedido};
use std::time::Duration;

/// Las listas de música por su enlace (`lib/extensions/playlist-link.ts`) y los vídeos de estudio (`lib/study-videos.ts`).
const SITIOS: [&str; 11] = [
    "open.spotify.com",
    "spotify.link",
    "spotify.app.link",
    "api.deezer.com",
    "www.deezer.com",
    "deezer.com",
    "link.deezer.com",
    "deezer.page.link",
    "www.youtube.com",
    "music.youtube.com",
    "music.apple.com",
];

/// Una página pública: adonde llegó (o adonde apunta una redirección fuera de la lista), su estado y su texto. Con `body` es un
/// POST, y solo para la página siguiente de una lista larga de YouTube.
#[tauri::command]
pub async fn web_page(url: String, lang: String, body: Option<String>) -> Result<(String, u16, String), String> {
    let idioma_bien = lang.chars().all(|c| c.is_ascii_alphanumeric() || "-,;=.".contains(c));
    let cuerpo_bien = body.as_ref().is_none_or(|b| url.starts_with("https://www.youtube.com/youtubei/v1/browse?") && b.len() <= 64 * 1024);
    if !idioma_bien || !cuerpo_bien {
        return Err("Servicio no permitido.".into());
    }
    let traer = move || {
        let mut texto = Vec::new();
        let pedido = Pedido {
            url: &url,
            sitios: &SITIOS,
            cabeceras: &[("Accept-Language", lang.as_str()), ("Content-Type", "application/json")][..if body.is_some() { 2 } else { 1 }],
            cuerpo: body.as_deref(),
            tope: 8 << 20,
            plazo: Duration::from_secs(25),
        };
        let (estado, url) = pedir(&pedido, &mut |_, trozo, _| Ok(texto.extend_from_slice(trozo)))?;
        Ok((url, estado, String::from_utf8_lossy(&texto).into_owned()))
    };
    tauri::async_runtime::spawn_blocking(traer).await.map_err(|e| e.to_string())?
}
