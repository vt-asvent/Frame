//! Lo que Windows pone para que los archivos de la persona sean los mismos en todos sus equipos (comun::reparto): dónde se guarda
//! la llave de su Drive y una tarea que, con Frame cerrada, la abre cada cuarto de hora, sin ventana, para dar una vuelta.

use comun::reparto::app as reparto;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use windows::core::{Result, BSTR};
use windows::Networking::Connectivity::{NetworkCostType, NetworkInformation};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::TaskScheduler::{ITaskFolder, ITaskService, TaskScheduler, TASK_CREATE_OR_UPDATE, TASK_LOGON_INTERACTIVE_TOKEN};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Shell::{FOLDERID_Documents, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
use windows::Win32::UI::WindowsAndMessaging::{PeekMessageW, MSG, PM_NOREMOVE};

/// Con esto detrás, Frame da una vuelta y se va.
pub const VUELTA: &str = "--sincronizar";
/// Al desinstalar: que Windows no la busque más.
pub const SIN_TAREA: &str = "--sin-tarea";
/// Cada cuenta de Windows tiene la suya: la segunda no podría tocar la de la primera.
fn nombre_de_la_tarea() -> String {
    let quien = std::env::var("USERNAME").unwrap_or_default();
    format!("Frame {}", quien.chars().filter(|c| c.is_alphanumeric()).collect::<String>()).trim_end().into()
}

pub fn preparar(app: &AppHandle, datos: PathBuf) {
    reparto::preparar(
        app,
        datos,
        reparto::Sistema {
            cerrar: |_, llave| sello::cerrar(llave),
            abrir: |_, sellada| sello::abrir(sellada),
            vieja: |app, extension| Some(app.path().app_data_dir().ok()?.join("extensions").join(extension).join("secret-drive-refresh.bin")),
            nombre: |_| std::env::var("COMPUTERNAME").ok().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "Windows".into()),
            se_paga: |_| se_paga(),
            aparte: |_| corregidos(),
            de_fondo: |_, si| drop(std::thread::spawn(move || tarea(si))),
        },
    );
}

/// ¿Dice Windows que esta conexión se paga por lo que se gasta?
fn se_paga() -> bool {
    let coste = || -> Result<NetworkCostType> { NetworkInformation::GetInternetConnectionProfile()?.GetConnectionCost()?.NetworkCostType() };
    matches!(coste(), Ok(NetworkCostType::Fixed | NetworkCostType::Variable))
}

/// Donde la persona ve la versión de aquí de un documento que cambió en dos equipos a la vez.
fn corregidos() -> Option<PathBuf> {
    // SAFETY: el texto que da Windows se copia y se suelta.
    unsafe {
        let ruta = SHGetKnownFolderPath(&FOLDERID_Documents, KF_FLAG_DEFAULT, None).ok()?;
        let documentos = ruta.to_string();
        CoTaskMemFree(Some(ruta.as_ptr().cast()));
        Some(PathBuf::from(documentos.ok()?).join("Frame").join("Corregidos"))
    }
}

// ------------------------------------------------------------
// Con Frame cerrada
// ------------------------------------------------------------

/// Una vuelta, sin ventana. Sin nadie que la haya encendido, la tarea sobra.
pub fn una_vuelta(datos: PathBuf) {
    // Windows enseña el cursor de espera hasta que un programa mira sus mensajes.
    // SAFETY: solo mira; la estructura es de números y vive aquí.
    unsafe { _ = PeekMessageW(&mut MSG::default(), None, 0, 0, PM_NOREMOVE) };
    match reparto::de_quien(&datos) {
        Some((persona, sellada)) => {
            if let Ok(llave) = sello::abrir(&sellada) {
                reparto::a_solas(&datos, &persona, &llave, env!("CARGO_PKG_VERSION"), se_paga(), corregidos(), &|| false);
            }
        }
        None => tarea(false),
    }
}

/// Al salir de Frame con algo a medias: que siga sola.
pub fn al_salir() {
    use std::os::windows::process::CommandExt;
    const SIN_VENTANA: u32 = 0x0800_0000;
    if reparto::queda_algo() {
        let _ = std::env::current_exe().and_then(|yo| std::process::Command::new(yo).arg(VUELTA).creation_flags(SIN_VENTANA).spawn());
    }
}

/// La tarea de Windows, puesta o quitada. La de la Store no puede: Windows no deja abrir su programa así.
pub fn tarea(si: bool) {
    if crate::ia_bridge::packaged() || std::env::var_os("FRAME_IDENTIDAD").is_some() {
        return;
    }
    let tarea = BSTR::from(nombre_de_la_tarea());
    let hacer = || -> Result<()> {
        // SAFETY: llamadas normales a Windows, desde un hilo suyo; los textos viven mientras dura cada una.
        unsafe {
            _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let nada = VARIANT::default();
            let servicio: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
            servicio.Connect(&nada, &nada, &nada, &nada)?;
            let carpeta: ITaskFolder = servicio.GetFolder(&BSTR::from("\\"))?;
            if !si {
                return carpeta.DeleteTask(&tarea, 0);
            }
            let Ok(yo) = std::env::current_exe() else { return Ok(()) };
            carpeta.RegisterTask(&tarea, &BSTR::from(orden(&yo.to_string_lossy())), TASK_CREATE_OR_UPDATE.0, &nada, &nada, TASK_LOGON_INTERACTIVE_TOKEN, &nada).map(drop)
        }
    };
    let _ = hacer(); // Si Windows no la deja poner, se sincroniza con Frame abierta.
}

/// Cada cuarto de hora, con red, sin prisa y de una en una; si el equipo estaba apagado, en cuanto se pueda.
fn orden(programa: &str) -> String {
    let programa = programa.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    format!(
        r#"<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
<RegistrationInfo><Author>VT Asvent</Author><Description>Mantiene iguales tus archivos de Frame en todos tus dispositivos, también con Frame cerrada. Se quita en Frame: Ajustes, Sincronizar datos.</Description></RegistrationInfo>
<Triggers><TimeTrigger><Repetition><Interval>PT15M</Interval></Repetition><StartBoundary>2027-01-01T00:00:00</StartBoundary></TimeTrigger></Triggers>
<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>true</StartWhenAvailable><RunOnlyIfNetworkAvailable>true</RunOnlyIfNetworkAvailable><ExecutionTimeLimit>PT20M</ExecutionTimeLimit><Priority>7</Priority></Settings>
<Actions><Exec><Command>{programa}</Command><Arguments>{VUELTA}</Arguments></Exec></Actions>
</Task>"#
    )
}

/// Cerrado con la cuenta de Windows de la persona (DPAPI): en otro equipo, o en otra cuenta, no se abre.
mod sello {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

    fn pasar(datos: &[u8], cerrar: bool) -> Result<Vec<u8>, String> {
        let entra = CRYPT_INTEGER_BLOB { cbData: datos.len() as u32, pbData: datos.as_ptr() as *mut u8 };
        let mut sale = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        let nada = std::ptr::null();
        // SAFETY: lo que entra vive durante la llamada; lo que sale lo reserva Windows, se copia y se suelta.
        unsafe {
            let bien = if cerrar {
                CryptProtectData(&entra, nada, nada.cast(), nada.cast(), nada.cast(), CRYPTPROTECT_UI_FORBIDDEN, &mut sale)
            } else {
                CryptUnprotectData(&entra, std::ptr::null_mut(), nada.cast(), nada.cast(), nada.cast(), CRYPTPROTECT_UI_FORBIDDEN, &mut sale)
            };
            if bien == 0 || sale.pbData.is_null() {
                return Err("Windows no pudo proteger la llave.".into());
            }
            let bytes = std::slice::from_raw_parts(sale.pbData, sale.cbData as usize).to_vec();
            LocalFree(sale.pbData.cast());
            Ok(bytes)
        }
    }

    pub fn cerrar(llave: &str) -> Result<Vec<u8>, String> {
        pasar(llave.as_bytes(), true)
    }

    pub fn abrir(sellada: &[u8]) -> Result<String, String> {
        String::from_utf8(pasar(sellada, false)?).map_err(|_| "Llave dañada.".into())
    }
}

#[cfg(test)]
mod pruebas {
    #[test]
    fn la_llave_se_cierra_y_se_abre_aqui() {
        let sellada = super::sello::cerrar("la llave de ñandú").unwrap();
        assert!(!sellada.windows(5).any(|t| t == b"llave"));
        assert_eq!(super::sello::abrir(&sellada).unwrap(), "la llave de ñandú");
        assert!(super::sello::abrir(b"otra cosa").is_err());
    }
}
