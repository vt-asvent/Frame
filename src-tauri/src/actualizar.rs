//! La versión nueva de Frame. `latest.json` dice cuál es; el instalador se baja, se comprueba que lo firmó Asvent y se lanza
//! en silencio: Frame se cierra y él la vuelve a abrir. Las direcciones y la llave son las de `tauri.conf.json`.

use comun::red;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle};

/// ¿Lo firmó quien tiene esta llave? (minisign; las dos, como las escribe Tauri)
pub fn firmado(bytes: &[u8], firma: &str, llave: &str) -> bool {
    use base64::Engine as _;
    let texto = |b64: &str| String::from_utf8(base64::engine::general_purpose::STANDARD.decode(b64.trim()).ok()?).ok();
    let firma = texto(firma).and_then(|t| minisign_verify::Signature::decode(&t).ok());
    let llave = texto(llave).and_then(|t| minisign_verify::PublicKey::decode(&t).ok());
    matches!((firma, llave), (Some(firma), Some(llave)) if llave.verify(bytes, &firma, true).is_ok())
}

/// Lo que espera a la red, sin ocupar el hilo de la app.
pub async fn aparte<T: Send + 'static>(hacer: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(hacer).await.map_err(|e| e.to_string())?
}

struct Nueva {
    version: String,
    url: String,
    firma: String,
    instalador: Vec<u8>,
}
static NUEVA: Mutex<Option<Nueva>> = Mutex::new(None);

fn nueva() -> std::sync::MutexGuard<'static, Option<Nueva>> {
    NUEVA.lock().unwrap_or_else(|e| e.into_inner())
}

/// «2.0.10» → [2, 0, 10]. Lo que no son tres números no es una versión de Frame.
fn numeros(version: &str) -> Option<[u32; 3]> {
    let partes: Vec<u32> = version.split('.').map(|n| n.parse().ok()).collect::<Option<_>>()?;
    partes.try_into().ok()
}

/// Lo publicado, si es más nuevo que esto: se devuelve el índice entero, que la interfaz lee lo suyo.
#[tauri::command]
pub async fn update_find(app: AppHandle) -> Result<Option<serde_json::Value>, String> {
    let direcciones = app.config().plugins.0["updater"]["endpoints"].clone();
    aparte(move || {
        let mut fallo = String::new();
        for url in direcciones.as_array().into_iter().flatten().filter_map(|u| u.as_str()) {
            let mut indice = Vec::new();
            let pedido = red::Pedido { url, sitios: &red::GITHUB, cabeceras: &[], cuerpo: None, tope: 1 << 20, plazo: Duration::from_secs(20) };
            match red::pedir(&pedido, &mut |_, trozo, _| Ok(indice.extend_from_slice(trozo))) {
                Ok((200, _)) => {}
                Ok((estado, _)) => { fallo = format!("HTTP {estado}"); continue }
                Err(e) => { fallo = e; continue }
            }
            let Ok(indice) = serde_json::from_slice::<serde_json::Value>(&indice) else { fallo = "índice ilegible".into(); continue };
            let version = indice["version"].as_str().unwrap_or_default().trim_start_matches('v');
            let pieza = &indice["platforms"]["windows-x86_64"];
            let (Some(numero), Some(url), Some(firma)) = (numeros(version), pieza["url"].as_str(), pieza["signature"].as_str()) else { fallo = "índice ilegible".into(); continue };
            if Some(numero) <= numeros(env!("CARGO_PKG_VERSION")) {
                *nueva() = None;
                return Ok(None);
            }
            let mut hay = nueva();
            // La misma que ya estaba, quizá bajada y a la espera de que acabe una sesión de estudio: se conserva.
            if !hay.as_ref().is_some_and(|n| n.firma == firma) {
                *hay = Some(Nueva { version: version.into(), url: url.into(), firma: firma.into(), instalador: Vec::new() });
            }
            drop(hay);
            return Ok(Some(indice));
        }
        Err(fallo)
    })
    .await
}

/// Baja la que se encontró. Avisa de cuánto lleva y de cuánto es; si la firma no cuadra, no queda nada.
#[tauri::command]
pub async fn update_download(app: AppHandle, avance: Channel<(u64, Option<u64>)>) -> Result<(), String> {
    let (url, firma) = nueva().as_ref().map(|n| (n.url.clone(), n.firma.clone())).ok_or("No hay versión que bajar")?;
    let llave = app.config().plugins.0["updater"]["pubkey"].as_str().unwrap_or_default().to_string();
    aparte(move || {
        let bytes = red::a_la_memoria(&url, 200 << 20, Duration::from_secs(3600), &mut |van, total| drop(avance.send((van, total))))?;
        if !firmado(&bytes, &firma, &llave) {
            return Err("signature".into());
        }
        match nueva().as_mut().filter(|n| n.url == url) {
            Some(n) => { n.instalador = bytes; Ok(()) }
            None => Err("Ya hay otra versión".into()),
        }
    })
    .await
}

/// Entrega lo bajado al instalador y se cierra. Si vuelve, es que Windows no lo abrió.
#[tauri::command]
pub fn update_install(app: AppHandle) -> Result<(), String> {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOW};
    let nueva = nueva();
    let nueva = nueva.as_ref().filter(|n| !n.instalador.is_empty()).ok_or("No hay nada bajado")?;
    // Una carpeta recién hecha: nadie pudo dejar nada dentro. Se quita en el siguiente arranque (`remove_download_leftovers`).
    let azar = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let carpeta = std::env::temp_dir().join(format!("Frame-{}-updater-{azar:x}", nueva.version));
    std::fs::create_dir(&carpeta).map_err(|e| e.to_string())?;
    let programa = carpeta.join(format!("Frame-{}-installer.exe", nueva.version));
    std::fs::write(&programa, &nueva.instalador).map_err(|e| e.to_string())?;
    let ancho = |texto: &str| texto.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (abrir, programa, opciones) = (ancho("open"), ancho(&programa.to_string_lossy()), ancho("/S /R /UPDATE /ARGS"));
    // SAFETY: textos acabados en cero que viven durante la llamada.
    let salio = unsafe { ShellExecuteW(std::ptr::null_mut(), abrir.as_ptr(), programa.as_ptr(), opciones.as_ptr(), std::ptr::null(), SW_SHOW) };
    if salio as usize <= 32 {
        return Err(format!("Windows no abrió el instalador ({})", salio as usize));
    }
    app.cleanup_before_exit();
    std::process::exit(0);
}
