//! Lo que Windows hace por Frame: abrir algo con su programa, enseñarlo en su carpeta y dar un aviso.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::null;
use windows_sys::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows_sys::Win32::UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems, ShellExecuteExW, SHELLEXECUTEINFOW};

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

/// Un enlace, un archivo o un programa (`args`: lo que se le dice).
pub fn open(what: impl AsRef<OsStr>, args: &str) -> Result<(), String> {
    let (what, args) = (wide(what.as_ref()), wide(args.as_ref()));
    // SAFETY: lo que no se dice va a cero, y los textos acaban en cero y viven durante la llamada.
    let done = unsafe {
        let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
        info.cbSize = size_of::<SHELLEXECUTEINFOW>() as u32;
        info.lpFile = what.as_ptr();
        info.lpParameters = args.as_ptr();
        info.nShow = 1;
        ShellExecuteExW(&mut info)
    };
    if done != 0 { Ok(()) } else { Err(std::io::Error::last_os_error().to_string()) }
}

/// El Explorador en la carpeta de ese archivo, con él ya seleccionado. De una carpeta, ella misma.
pub fn reveal(path: &Path) -> Result<(), String> {
    let full = wide(std::path::absolute(path).map_err(|e| e.to_string())?.as_os_str());
    // SAFETY: el identificador se comprueba, se usa aquí y se suelta.
    let done = unsafe {
        CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32);
        let id = ILCreateFromPathW(full.as_ptr());
        if id.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let itself = [id.cast_const()];
        let done = SHOpenFolderAndSelectItems(id, path.is_dir() as u32, itself.as_ptr(), 0);
        ILFree(id);
        done
    };
    if done >= 0 { Ok(()) } else { Err(std::io::Error::from_raw_os_error(done).to_string()) }
}

/// Un aviso de Windows. Mudo: el timbre lo pone la página.
#[tauri::command(async)]
pub fn show_notice(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    let plain = |text: String| text.replace('&', "&amp;").replace('<', "&lt;").replace(|c: char| c.is_control() && c != '\n', " ");
    let xml = format!(
        r#"<toast duration="short"><visual><binding template="ToastGeneric"><text id="1">{}</text><text id="2"></text><text id="3">{}</text></binding></visual><audio silent="true"/></toast>"#,
        plain(title),
        plain(body)
    );
    let show = || {
        let toast = XmlDocument::new()?;
        toast.LoadXml(&HSTRING::from(xml))?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(&app.config().identifier))?.Show(&ToastNotification::CreateToastNotification(&toast)?)
    };
    show().map_err(|e: windows::core::Error| e.to_string())
}
