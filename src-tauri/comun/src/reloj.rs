//! Un reloj que solo avanza.

/// Milisegundos desde que se encendió el equipo, contando los que pasó dormido. No sabe de la hora: cambiarla no lo mueve.
#[cfg(windows)]
pub fn desde_encendido() -> u64 {
    extern "system" {
        fn GetTickCount64() -> u64;
    }
    // SAFETY: no recibe nada y no puede fallar.
    unsafe { GetTickCount64() }
}

#[cfg(unix)]
pub fn desde_encendido() -> u64 {
    #[repr(C)]
    struct Instante {
        segundos: i64,
        nanos: i64,
    }
    extern "C" {
        fn clock_gettime(cual: i32, donde: *mut Instante) -> i32;
    }
    /// `CLOCK_BOOTTIME`: el de siempre se para con el teléfono dormido.
    const ENCENDIDO: i32 = 7;
    let mut t = Instante { segundos: 0, nanos: 0 };
    // SAFETY: escribe un instante en el sitio que se le da, del tamaño que espera (64 bits en todos los equipos de Frame).
    unsafe { clock_gettime(ENCENDIDO, &mut t) };
    t.segundos as u64 * 1000 + t.nanos as u64 / 1_000_000
}

#[test]
fn avanza() {
    let antes = desde_encendido();
    std::thread::sleep(std::time::Duration::from_millis(60));
    let paso = desde_encendido() - antes;
    assert!((30..500).contains(&paso), "{paso}");
}
