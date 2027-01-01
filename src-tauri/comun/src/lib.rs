//! Lo que comparten Frame para Windows y para Android por debajo de la interfaz.
//!
//! Cada app pone lo suyo (ventanas y bandeja en una; servicios y permisos en la otra); lo que hacen igual está aquí una
//! sola vez, y se prueba sin ninguna de las dos.

pub mod almacen;
pub mod disco;
pub mod fallo;
pub mod guardas;
#[cfg(feature = "app")]
pub mod interfaz;
#[cfg(feature = "app")]
pub mod ordenes;
#[cfg(any(windows, target_os = "android"))]
pub mod red;
pub mod reloj;
#[cfg(any(windows, target_os = "android"))]
pub mod reparto;
pub mod visible;
