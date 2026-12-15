// Meme lokura — punto de entrada de la app de Windows (Tauri 2).
// La lógica de arranque vive en lib.rs (meme_lokura_lib).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    meme_lokura_lib::run();
}
