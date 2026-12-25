//! El disco donde está una carpeta.

use std::path::Path;

/// Los bytes libres que esta persona puede usar. Ninguno: no se sabe.
#[cfg(windows)]
pub fn libre(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32", kind = "raw-dylib")]
    extern "system" {
        fn GetDiskFreeSpaceExW(dir: *const u16, para_mi: *mut u64, entero: *mut u64, libre: *mut u64) -> i32;
    }
    let ruta: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut bytes = 0;
    // SAFETY: la ruta acaba en cero y solo se escribe en `bytes`; los otros dos se admiten vacíos.
    let bien = unsafe { GetDiskFreeSpaceExW(ruta.as_ptr(), &mut bytes, std::ptr::null_mut(), std::ptr::null_mut()) };
    (bien != 0).then_some(bytes)
}

#[cfg(unix)]
pub fn libre(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let ruta = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    // SAFETY: es una estructura de números, y la llena el sistema.
    let mut disco: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: la ruta acaba en cero y `disco` es del tamaño que toca.
    (unsafe { libc::statvfs(ruta.as_ptr(), &mut disco) } == 0).then(|| disco.f_bavail as u64 * disco.f_frsize as u64)
}
