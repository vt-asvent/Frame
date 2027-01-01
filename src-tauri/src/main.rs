// Evita la consola en Windows en builds de producción.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    match std::env::args().nth(1).as_deref() {
        // Servidor MCP para las IA (Conexiones con IA).
        Some("--mcp") => frame_lib::ia_bridge::run_stdio(),
        // Una vuelta con Frame cerrada (Sincronizar datos).
        Some(frame_lib::sincronizar::VUELTA) => frame_lib::sincronizar::una_vuelta(frame_lib::data_folder()),
        Some(frame_lib::sincronizar::SIN_TAREA) => frame_lib::sincronizar::tarea(false),
        _ => frame_lib::run(),
    }
}
