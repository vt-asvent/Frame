//! Dónde está el archivo que la persona adjunta.
//!
//! El motor web sabe la ruta de lo que se elige en un selector o se suelta encima, pero no se la dice a la página. A Frame
//! sí: la página le pasa el propio archivo (`postMessageWithAdditionalObjects`) y aquí se lee dónde está. Así un adjunto es
//! el documento de la persona, y no una copia que se queda vieja ni un permiso que caduca al cerrar.

#[cfg(windows)]
pub fn listen(window: &tauri::WebviewWindow, own: &'static [&'static str]) {
    use tauri::Manager;
    use webview2_com::WebMessageReceivedEventHandler;

    let app = window.app_handle().clone();
    let _ = window.with_webview(move |webview| {
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                // SAFETY: lo llama el motor web en su hilo, con sus propios objetos.
                unsafe { link(&app, own, &args) };
            }
            Ok(())
        }));
        // SAFETY: la ventana acaba de crearse y este es su hilo.
        unsafe {
            if let Ok(core) = webview.controller().CoreWebView2() {
                let _ = core.add_WebMessageReceived(&handler, &mut 0);
            }
        }
    });
}

#[cfg(windows)]
unsafe fn link(app: &tauri::AppHandle, own: &[&str], args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebMessageReceivedEventArgs) -> Option<()> {
    use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*};
    use windows::core::{Interface, PWSTR};

    #[derive(serde::Deserialize)]
    struct Message {
        cmd: String,
        payload: Payload,
    }
    #[derive(serde::Deserialize)]
    struct Payload {
        who: String,
        ids: Vec<String>,
    }

    let mut text = PWSTR::null();
    args.Source(&mut text).ok()?;
    if !take_pwstr(text).starts_with("http://tauri.localhost/") {
        return None;
    }
    let objects = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>().ok()?.AdditionalObjects().ok()?;
    let mut count = 0;
    objects.Count(&mut count).ok()?;
    if count == 0 {
        return None; // una orden de Tauri
    }
    let mut text = PWSTR::null();
    args.TryGetWebMessageAsString(&mut text).ok()?;
    let message: Message = serde_json::from_str(&take_pwstr(text)).ok()?;
    if message.cmd != "enlazar" {
        return None;
    }
    let Payload { who, ids } = message.payload;
    for (i, id) in ids.iter().enumerate().take(count as usize) {
        let mut path = PWSTR::null();
        let found = objects.GetValueAtIndex(i as u32).is_ok_and(|object| match object.cast::<ICoreWebView2File>() {
            Ok(file) => file.Path(&mut path).is_ok(),
            Err(_) => object.cast::<ICoreWebView2FileSystemHandle>().is_ok_and(|handle| handle.Path(&mut path).is_ok()),
        });
        // De lo que no salió de un disco no hay ruta: se contesta igual.
        let path = if found { take_pwstr(path) } else { String::new() };
        comun::almacen::app::enlazar(app, own, &who, id, std::path::Path::new(&path));
    }
    Some(())
}
